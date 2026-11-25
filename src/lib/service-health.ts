import 'server-only'
import { checkFirestoreHealth } from './firestore'
import { checkMailHealth } from './mail'
import { checkRateLimitStoreHealth } from './rate-limit-store'
import { createSessionToken, verifySessionToken } from './session-token'
import { encryptCredentialPayload, decryptCredentialPayload } from './credential-encryption'

type ServiceCheck = { status: 'up' | 'down'; latencyMs: number }
type HealthReport = {
  status: 'healthy' | 'unhealthy'
  checkedAt: string
  services: Record<string, ServiceCheck>
}

const CACHE_MS = 30_000
let cached: { report: HealthReport; expiresAt: number } | null = null
let inFlight: Promise<HealthReport> | null = null

// Response deadline only: SDK-owned Firestore operations may finish later.
export async function withHealthTimeout<T>(operation: () => Promise<T>, timeoutMs = 3_500): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('HEALTH_CHECK_TIMEOUT')), timeoutMs) }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function check(operation: () => Promise<unknown>): Promise<ServiceCheck> {
  const start = performance.now()
  try {
    await withHealthTimeout(operation)
    return { status: 'up', latencyMs: Math.round(performance.now() - start) }
  } catch {
    // Never return SDK errors, hosts, credentials, account names or record data.
    return { status: 'down', latencyMs: Math.round(performance.now() - start) }
  }
}

export async function getServiceHealth(): Promise<HealthReport> {
  if (cached && cached.expiresAt > Date.now()) return cached.report
  if (inFlight) return inFlight
  inFlight = (async () => {
    const [firestore, email, rateLimiting, authentication, credentialEncryption] = await Promise.all([
      check(checkFirestoreHealth),
      check(checkMailHealth),
      check(checkRateLimitStoreHealth),
      check(async () => {
        const token = createSessionToken({ email: 'health-check@example.invalid', role: 'staff', sessionVersion: 0 }, 10)
        if (verifySessionToken(token)?.email !== 'health-check@example.invalid') throw new Error('AUTH_CHECK_FAILED')
      }),
      check(async () => {
        const encrypted = encryptCredentialPayload({ probe: true })
        if (!decryptCredentialPayload<{ probe: boolean }>(encrypted).probe) throw new Error('ENCRYPTION_CHECK_FAILED')
      }),
    ])
    const services = { firestore, email, rateLimiting, authentication, credentialEncryption }
    const report: HealthReport = {
      status: Object.values(services).every((service) => service.status === 'up') ? 'healthy' : 'unhealthy',
      checkedAt: new Date().toISOString(), services,
    }
    cached = { report, expiresAt: Date.now() + CACHE_MS }
    return report
  })()
  try {
    return await inFlight
  } finally {
    inFlight = null
  }
}
