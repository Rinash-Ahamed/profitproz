import 'server-only'

export type RateLimitBucket = { key: string; limit: number; windowSeconds: number }
export type RateLimitResult = { allowed: boolean; limit: number; remaining: number; retryAfter: number; resetAfter: number }

// One atomic operation for all budgets, using Redis time rather than instance clocks.
// Token refill avoids the double burst at fixed-window boundaries. Rejections do not
// consume tokens or extend lockouts. Only this application's expiring keys are written.
export const RATE_LIMIT_LUA = `
local time = redis.call('TIME')
local now = tonumber(time[1]) * 1000 + math.floor(tonumber(time[2]) / 1000)
local states = {}
local denied = false
local retry = 0
local selected = 1
local smallest = 2
for i, key in ipairs(KEYS) do
  local capacity = tonumber(ARGV[(i - 1) * 2 + 1])
  local window = tonumber(ARGV[(i - 1) * 2 + 2])
  local old = redis.call('HMGET', key, 'tokens', 'at')
  local tokens = capacity
  if old[1] and old[2] then
    tokens = math.min(capacity, tonumber(old[1]) + math.max(0, now - tonumber(old[2])) * capacity / window)
  end
  states[i] = { tokens, capacity, window }
  if tokens < 1 then
    denied = true
    retry = math.max(retry, math.ceil((1 - tokens) * window / capacity / 1000))
  end
  if tokens / capacity < smallest then
    smallest = tokens / capacity
    selected = i
  end
end
if not denied then
  for i, key in ipairs(KEYS) do
    redis.call('HSET', key, 'tokens', states[i][1] - 1, 'at', now)
    redis.call('PEXPIRE', key, states[i][3])
  end
end
local state = states[selected]
local remaining = math.max(0, math.floor(state[1] - (denied and 0 or 1)))
local reset = math.ceil((state[2] - state[1] + (denied and 0 or 1)) * state[3] / state[2] / 1000)
return { denied and 0 or 1, state[2], remaining, retry, reset }
`

type LocalBucket = { tokens: number; at: number; expiresAt: number }
const localBuckets = new Map<string, LocalBucket>()
let localCalls = 0
let unavailableUntil = 0
let lastWarningAt = 0

/** Per-instance token buckets; storage is bounded and entries expire. */
function consumeLocal(buckets: RateLimitBucket[], now = Date.now()): RateLimitResult {
  if (++localCalls % 64 === 0 || localBuckets.size >= 5000) {
    for (const [key, value] of localBuckets) if (value.expiresAt <= now) localBuckets.delete(key)
  }
  const states = buckets.map((bucket) => {
    const previous = localBuckets.get(bucket.key)
    const tokens = previous ? Math.min(bucket.limit, previous.tokens + Math.max(0, now - previous.at) * bucket.limit / (bucket.windowSeconds * 1000)) : bucket.limit
    return { ...bucket, tokens }
  })
  if (localBuckets.size + states.filter((state) => !localBuckets.has(state.key)).length > 5000) throw new Error('Rate limit capacity unavailable')
  const allowed = states.every((state) => state.tokens >= 1)
  const selected = states.reduce((a, b) => a.tokens / a.limit <= b.tokens / b.limit ? a : b)
  const retryAfter = Math.max(0, ...states.map((state) => Math.ceil((1 - state.tokens) * state.windowSeconds / state.limit)))
  if (allowed) for (const state of states) localBuckets.set(state.key, { tokens: state.tokens - 1, at: now, expiresAt: now + state.windowSeconds * 1000 })
  return {
    allowed, limit: selected.limit, remaining: Math.max(0, Math.floor(selected.tokens - (allowed ? 1 : 0))),
    retryAfter, resetAfter: Math.ceil((selected.limit - selected.tokens + (allowed ? 1 : 0)) * selected.windowSeconds / selected.limit),
  }
}

/** Read-only probe: does not consume budgets or create Redis keys. */
export async function checkRateLimitStoreHealth(): Promise<'memory' | 'redis'> {
  if (!process.env.RATE_LIMIT_STORE || process.env.RATE_LIMIT_STORE === 'memory') return 'memory'
  if (process.env.RATE_LIMIT_STORE !== 'redis') throw new Error('Invalid rate limit store selection')
  const { url, token } = redisConnection()
  const response = await fetch(url, {
    method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(1500),
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(['PING']),
  })
  if (!response.ok) throw new Error('Rate limit store unavailable')
  const body = await response.json() as { result?: unknown; error?: unknown }
  if (body.error || body.result !== 'PONG') throw new Error('Invalid rate limit store response')
  return 'redis'
}

function redisConnection() {
  const endpoint = process.env.RATE_LIMIT_REDIS_REST_URL || process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL
  const token = process.env.RATE_LIMIT_REDIS_REST_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN
  if (!endpoint || !token) throw new Error('Rate limit store not configured')
  const url = new URL(endpoint)
  const localTest = process.env.RATE_LIMIT_LOCAL_TEST === '1' && process.env.VERCEL !== '1' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
  if ((url.protocol !== 'https:' && !(localTest && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash) throw new Error('Invalid rate limit store URL')
  return { url, token }
}

export async function consumeRateLimit(buckets: RateLimitBucket[]): Promise<RateLimitResult> {
  // Default to local protection in every environment; Redis is explicit opt-in.
  // Existing or unrelated Redis environment variables must not break login.
  if (!process.env.RATE_LIMIT_STORE || process.env.RATE_LIMIT_STORE === 'memory') return consumeLocal(buckets)
  if (process.env.RATE_LIMIT_STORE !== 'redis') throw new Error('Invalid rate limit store selection')
  if (Date.now() < unavailableUntil) throw new Error('Rate limit store unavailable')
  try {
    const { url, token } = redisConnection()
    const response = await fetch(url, {
      method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(1500),
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(['EVAL', RATE_LIMIT_LUA, buckets.length, ...buckets.map((bucket) => bucket.key), ...buckets.flatMap((bucket) => [bucket.limit, bucket.windowSeconds * 1000])]),
    })
    if (!response.ok) throw new Error('Rate limit store request failed')
    const body = await response.json() as { result?: unknown; error?: unknown }
    const result = body.result
    if (body.error || !Array.isArray(result) || result.length !== 5 || !result.every((value) => Number.isSafeInteger(value) && value >= 0) || ![0, 1].includes(result[0]) || result[1] < 1) throw new Error('Invalid rate limit store response')
    return { allowed: result[0] === 1, limit: result[1], remaining: result[2], retryAfter: result[3], resetAfter: result[4] }
  } catch {
    // A short circuit breaker bounds latency during outages. Never log URLs,
    // credentials, IPs, account identifiers, request bodies or store errors.
    unavailableUntil = Date.now() + 5000
    if (Date.now() - lastWarningAt >= 60000) {
      lastWarningAt = Date.now()
      console.error('[rate-limit] Shared store unavailable; API requests temporarily blocked.')
    }
    throw new Error('Rate limit service unavailable')
  }
}
