import 'server-only'

/** Never allow development shortcuts in production, tests or Vercel deployments. */
export function isLocalDevelopmentRequest(request: Request): boolean {
  if (process.env.NODE_ENV !== 'development' || process.env.VERCEL || process.env.VERCEL_ENV) return false
  try {
    const url = new URL(request.url)
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return false
    if (!['http:', 'https:'].includes(url.protocol)) return false
    const host = request.headers.get('host')
    if (host && host.toLowerCase() !== url.host.toLowerCase()) return false
    const origin = request.headers.get('origin')
    return !origin || origin === url.origin
  } catch { return false }
}
