import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import { NextRequest, NextResponse } from 'next/server'
import { authConfig, verifySessionToken } from './session-token'
import { MFA_LOGIN_COOKIE, verifyMfaLoginToken } from './mfa'
import { getRateLimitPolicy } from './rate-limit-policy'
import { consumeRateLimit, type RateLimitBucket } from './rate-limit-store'

function hashIdentity(value: string) {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET
  if (!secret && process.env.NODE_ENV === 'production') throw new Error('Rate limit identity secret unavailable')
  return createHmac('sha256', secret || 'profitpro-local-dev-secret').update(value).digest('hex')
}

/** Account budget spans IPs and instances; all attempts count, not just failures. */
export async function limitLoginAccount(email: string): Promise<NextResponse | null> {
  try {
    const environment = process.env.VERCEL_ENV || process.env.NODE_ENV || 'development'
    const result = await consumeRateLimit([{ key: `profitpro:rl:v1:{${environment}}:login-account:${hashIdentity(email.trim().toLowerCase())}`, limit: 8, windowSeconds: 900 }])
    if (result.allowed) return null
    const retryAfter = Math.max(1, result.retryAfter)
    return NextResponse.json({ message: 'Too many requests. Please try again shortly.', code: 'RATE_LIMITED', retryAfter }, {
      status: 429, headers: { 'Retry-After': String(retryAfter), 'Cache-Control': 'private, no-store, max-age=0',
        'X-RateLimit-Limit': String(result.limit), 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(Math.ceil(Date.now() / 1000) + result.resetAfter) },
    })
  } catch {
    return NextResponse.json({ message: 'Service temporarily unavailable. Please try again shortly.', code: 'RATE_LIMIT_UNAVAILABLE' }, {
      status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'private, no-store, max-age=0' },
    })
  }
}

function clientAddress(request: NextRequest) {
  // Vercel overwrites this header. Never accept arbitrary forwarded headers on
  // other hosts unless a trusted reverse proxy has explicitly been configured.
  const header = process.env.VERCEL === '1' ? request.headers.get('x-vercel-forwarded-for')
    : process.env.RATE_LIMIT_TRUST_PROXY === '1' ? request.headers.get('x-forwarded-for') : null
  const ip = header?.split(',')[0]?.trim() || ''
  const version = isIP(ip)
  if (!version) return 'untrusted-peer'
  if (version === 4) return ip
  // Group IPv6 by /64 so rotating privacy addresses cannot reset budgets.
  const normalized = new URL(`http://[${ip}]/`).hostname.slice(1, -1)
  const [left, right] = normalized.split('::')
  const first = left ? left.split(':') : []
  const last = right ? right.split(':') : []
  const parts = normalized.includes('::') ? [...first, ...Array(8 - first.length - last.length).fill('0'), ...last] : first
  if (parts.slice(0, 5).every((part) => parseInt(part, 16) === 0) && parseInt(parts[5], 16) === 0xffff) {
    const high = parseInt(parts[6], 16)
    const low = parseInt(parts[7], 16)
    return [high >> 8, high & 255, low >> 8, low & 255].join('.')
  }
  return parts.slice(0, 4).map((part) => part.padStart(4, '0')).join(':')
}

export async function applyApiRateLimit(request: NextRequest): Promise<NextResponse> {
  try {
    // Normalize aliases; budget keys never contain route IDs or query strings.
    const pathname = decodeURIComponent(request.nextUrl.pathname).replace(/\/+$/, '').toLowerCase() || '/'
    const method = request.method.toUpperCase()
    const policy = getRateLimitPolicy(pathname, method)
    const peer = hashIdentity(`ip:${clientAddress(request)}`)
    const session = verifySessionToken(request.cookies.get(authConfig.cookieName)?.value)
    const identity = session ? hashIdentity(`account:${session.role}:${session.email.trim().toLowerCase()}`) : peer
    const policyIdentity = ['login', 'mfa-login', 'contact'].includes(policy.name) ? peer : identity
    const environment = process.env.VERCEL_ENV || process.env.NODE_ENV || 'development'
    const prefix = `profitpro:rl:v1:{${environment}}:`
    const buckets: RateLimitBucket[] = [
      { key: `${prefix}peer:${peer}`, limit: 1200, windowSeconds: 60 },
      { key: `${prefix}${session ? 'user' : 'anonymous'}:${identity}`, limit: session ? 300 : 120, windowSeconds: 60 },
      { key: `${prefix}${policy.name}:${policyIdentity}`, limit: policy.limit, windowSeconds: policy.windowSeconds },
    ]
    if (policy.name === 'mfa-login') {
      const pending = verifyMfaLoginToken(request.cookies.get(MFA_LOGIN_COOKIE)?.value)
      if (pending) buckets.push({ key: `${prefix}mfa-account:${hashIdentity(pending.email.trim().toLowerCase())}`, limit: 8, windowSeconds: 900 })
    }
    const result = await consumeRateLimit(buckets)
    const response = result.allowed ? NextResponse.next() : NextResponse.json(
      { message: 'Too many requests. Please try again shortly.', code: 'RATE_LIMITED', retryAfter: Math.max(1, result.retryAfter) },
      { status: 429 },
    )
    response.headers.set('X-RateLimit-Limit', String(result.limit))
    response.headers.set('X-RateLimit-Remaining', String(result.remaining))
    response.headers.set('X-RateLimit-Reset', String(Math.ceil(Date.now() / 1000) + result.resetAfter))
    if (!result.allowed) {
      response.headers.set('Retry-After', String(Math.max(1, result.retryAfter)))
      response.headers.set('Cache-Control', 'private, no-store, max-age=0')
    }
    return response
  } catch {
    return NextResponse.json({ message: 'Service temporarily unavailable. Please try again shortly.', code: 'RATE_LIMIT_UNAVAILABLE' }, {
      status: 503, headers: { 'Retry-After': '5', 'Cache-Control': 'private, no-store, max-age=0' },
    })
  }
}
