import crypto from 'crypto'
import 'server-only'

export type UserRole = 'admin' | 'staff'

export type SessionUser = {
  email: string
  role: UserRole
  mustChangePassword?: boolean
  sessionVersion: number
  expiresAt?: number
  clientAccess?: {
    revenueManagement: boolean
    otaOnboarding: boolean
  }
}

const SESSION_COOKIE = process.env.NODE_ENV === 'production' ? '__Host-profitpro_session' : 'profitpro_session'
const ONE_DAY_SECONDS = 60 * 60 * 24

export const authConfig = {
  cookieName: SESSION_COOKIE,
  maxAge: ONE_DAY_SECONDS,
}

function getAuthSecret() {
  const secret = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET
  if (!secret && process.env.NODE_ENV === 'production') throw new Error('AUTH_SECRET is required in production.')
  if (secret && process.env.NODE_ENV === 'production' && Buffer.byteLength(secret) < 32) throw new Error('AUTH_SECRET must contain at least 32 bytes.')
  return secret || 'profitpro-local-dev-secret'
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a)
  const right = Buffer.from(b)

  if (left.length !== right.length) {
    return false
  }

  return crypto.timingSafeEqual(left, right)
}

export function createSessionToken(user: SessionUser, maxAge = authConfig.maxAge) {
  const payload = Buffer.from(
    JSON.stringify({
      email: user.email,
      role: user.role,
      mustChangePassword: user.mustChangePassword || false,
      sessionVersion: user.sessionVersion,
      exp: Math.floor(Date.now() / 1000) + maxAge,
    })
  ).toString('base64url')

  const signature = crypto
    .createHmac('sha256', getAuthSecret())
    .update(payload)
    .digest('base64url')

  return `${payload}.${signature}`
}

export function verifySessionToken(token?: string): SessionUser | null {
  if (!token) {
    return null
  }

  const [payload, signature] = token.split('.')

  if (!payload || !signature) {
    return null
  }

  const expectedSignature = crypto
    .createHmac('sha256', getAuthSecret())
    .update(payload)
    .digest('base64url')

  if (!safeEqual(signature, expectedSignature)) {
    return null
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))

    if (
      typeof decoded.email !== 'string' ||
      (decoded.role !== 'admin' && decoded.role !== 'staff') ||
      typeof decoded.mustChangePassword !== 'boolean' ||
      !Number.isInteger(decoded.sessionVersion) ||
      typeof decoded.exp !== 'number' ||
      decoded.exp < Math.floor(Date.now() / 1000)
    ) {
      return null
    }

    return {
      email: decoded.email,
      role: decoded.role,
      mustChangePassword: decoded.mustChangePassword,
      sessionVersion: decoded.sessionVersion,
      expiresAt: decoded.exp * 1000,
    }
  } catch {
    return null
  }
}
