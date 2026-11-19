import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import crypto from 'node:crypto'
import ts from 'typescript'
import { startRateLimitTestStore } from './rate-limit-test-store.mjs'

const require = createRequire(import.meta.url)
const { NextRequest } = require('next/server')
const secret = crypto.randomBytes(32).toString('hex')
const root = process.cwd()
const development = { NODE_ENV: 'development', AUTH_SECRET: secret }
let assertions = 0
function check(value, message) { assert.ok(value, message); assertions++ }

// Execute real source modules without loading any .env file or Firestore client.
function runtime(env, options = {}) {
  const cache = new Map()
  const logs = []
  function load(file) {
    const absolute = path.resolve(root, file)
    if (cache.has(absolute)) return cache.get(absolute)
    if (absolute.endsWith('firestore.ts')) throw new Error('Tests must never access Firestore')
    const exports = {}
    cache.set(absolute, exports)
    const localRequire = (name) => {
      if (name === 'server-only') return {}
      if (options.mocks?.[name]) return options.mocks[name]
      if (name.startsWith('.') || name.startsWith('@/')) {
        const target = name.startsWith('@/') ? path.join(root, 'src', name.slice(2)) : path.resolve(path.dirname(absolute), name)
        return load(`${target}.ts`)
      }
      return require(name)
    }
    const output = ts.transpileModule(readFileSync(absolute, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText
    vm.runInNewContext(output, {
      exports, require: localRequire, process: { env }, Buffer, Request, Response, Headers, URL, AbortSignal,
      Date: options.Date || Date, fetch: options.fetch || fetch,
      console: { error: (...args) => logs.push(args.join(' ')) },
    }, { filename: absolute })
    return exports
  }
  return { load, logs }
}

const request = (pathname, method = 'GET', headers = {}) => new NextRequest(`http://localhost${pathname}`, { method, headers })
const bucket = (key, limit = 3, windowSeconds = 60) => ({ key, limit, windowSeconds })

// Every exported HTTP method in every API route passes through the central proxy.
function routeFiles(directory) {
  return readdirSync(directory, { withFileTypes: true }).flatMap((item) => item.isDirectory() ? routeFiles(path.join(directory, item.name)) : item.name === 'route.ts' ? [path.join(directory, item.name)] : [])
}
const captured = []
const coverage = runtime({ ...development, VERCEL: '1' }, { mocks: {
  './rate-limit-store': { consumeRateLimit: async (buckets) => { captured.push(buckets); return { allowed: true, limit: 100, remaining: 99, resetAfter: 1, retryAfter: 0 } } },
} })
const proxy = coverage.load('src/proxy.ts').proxy
const files = routeFiles('src/app/api')
let methods = 0
for (const file of files) {
  const source = readFileSync(file, 'utf8')
  const pathname = '/' + path.relative('src/app', path.dirname(file)).split(path.sep).map((part) => part.startsWith('[') ? 'test-record' : part).join('/')
  for (const match of source.matchAll(/export\s+(?:async\s+)?function\s+(GET|POST|PUT|PATCH|DELETE)\b/g)) {
    const before = captured.length
    const response = await proxy(request(pathname, match[1], { 'x-vercel-forwarded-for': '192.0.2.1' }))
    check(response.status === 200 && captured.length === before + 1, `${match[1]} ${pathname} must be rate limited`)
    methods++
  }
}
check(readFileSync('src/proxy.ts', 'utf8').includes("matcher: '/api/:path*'"), 'all API paths matched')
const policy = coverage.load('src/lib/rate-limit-policy.ts').getRateLimitPolicy
check(policy('/api/submit-contact', 'POST').limit === 5, 'contact policy')
check(policy('/api/admin/staff/test/reset-password', 'PATCH').limit === 8, 'password policy')
check(policy('/api/admin/finance/export', 'GET').limit === 10, 'export policy')
check(policy('/api/admin/payroll', 'POST').limit === 6, 'payroll policy')
check(policy('/api/future-route', 'GET').limit === 180, 'future read coverage')
check(policy('/api/future-route', 'PATCH').limit === 60, 'future write coverage')

const api = coverage.load('src/lib/api-rate-limit.ts')
await api.applyApiRateLimit(request('/api/admin/tasks/first?cursor=one', 'PATCH', { 'x-vercel-forwarded-for': '192.0.2.3' }))
const first = JSON.stringify(captured.at(-1))
await api.applyApiRateLimit(request('/api/admin/tasks/second?cursor=two', 'PATCH', { 'x-vercel-forwarded-for': '192.0.2.3' }))
check(JSON.stringify(captured.at(-1)) === first, 'IDs and query strings cannot reset budgets')
await api.applyApiRateLimit(request('/api/login/', 'POST', { 'x-vercel-forwarded-for': '192.0.2.3' }))
check(captured.at(-1)[2].key.includes('login:'), 'trailing slash cannot bypass sensitive policy')
await api.applyApiRateLimit(request('/api/%6cogin', 'POST', { 'x-vercel-forwarded-for': '192.0.2.3' }))
check(captured.at(-1)[2].key.includes('login:'), 'encoded route alias cannot bypass sensitive policy')
await api.applyApiRateLimit(request('/api/test', 'GET', { 'x-vercel-forwarded-for': '2001:db8:abcd:1234::1' }))
const ipv6 = captured.at(-1)[0].key
await api.applyApiRateLimit(request('/api/test', 'GET', { 'x-vercel-forwarded-for': '2001:0db8:abcd:1234:ffff::2' }))
check(captured.at(-1)[0].key === ipv6, 'IPv6 /64 grouping')
await api.applyApiRateLimit(request('/api/test', 'GET', { 'x-vercel-forwarded-for': '192.0.2.99' }))
const plainIPv4 = captured.at(-1)[0].key
await api.applyApiRateLimit(request('/api/test', 'GET', { 'x-vercel-forwarded-for': '::ffff:192.0.2.99' }))
check(captured.at(-1)[0].key === plainIPv4, 'mapped IPv4 and native IPv4 share an identity')
check(!first.includes('192.0.2.3'), 'raw IP absent from keys')

const sessions = coverage.load('src/lib/session-token.ts')
const user = { email: 'test-user@example.invalid', role: 'admin', sessionVersion: 2 }
const token = sessions.createSessionToken(user)
check(sessions.verifySessionToken(token).email === user.email, 'session roundtrip preserved')
await api.applyApiRateLimit(request('/api/admin/tasks', 'GET', { cookie: `${sessions.authConfig.cookieName}=${token}`, 'x-vercel-forwarded-for': '192.0.2.5' }))
const accountKey = captured.at(-1)[1].key
await api.applyApiRateLimit(request('/api/admin/tasks', 'GET', { cookie: `${sessions.authConfig.cookieName}=${token}`, 'x-vercel-forwarded-for': '192.0.2.6' }))
check(captured.at(-1)[1].key === accountKey && !accountKey.includes(user.email), 'verified account survives IP changes without storing email')
check(sessions.verifySessionToken(token + 'tampered') === null, 'forged session rejected')
const expired = sessions.createSessionToken(user, -60)
check(sessions.verifySessionToken(expired) === null, 'expired session rejected')
const failedCsrf = await proxy(request('/api/admin/tasks', 'POST', { origin: 'https://other.invalid' }))
check(failedCsrf.status === 403, 'existing CSRF protection preserved')
check((await proxy(request('/api/test', 'POST', { 'content-length': '40000' }))).status === 413, 'existing body limit preserved')

// Local token bucket: concurrency, refill, multi-budget rejection and bounded state.
let now = 100000
class TestDate extends Date { static now() { return now } }
const local = runtime(development, { Date: TestDate }).load('src/lib/rate-limit-store.ts')
const localBurst = await Promise.all(Array.from({ length: 20 }, () => local.consumeRateLimit([bucket('local')])) )
check(localBurst.filter((result) => result.allowed).length === 3, 'concurrent local burst bounded')
now += 20000
check((await local.consumeRateLimit([bucket('local')])).allowed, 'continuous refill permits retry')
await local.consumeRateLimit([bucket('exhausted', 1)])
check(!(await local.consumeRateLimit([bucket('exhausted', 1), bucket('unspent', 1)])).allowed, 'atomic multi-budget rejection')
check((await local.consumeRateLimit([bucket('unspent', 1)])).allowed, 'rejection does not charge other buckets')

// Independent instances share only an isolated in-memory HTTP store; never production Redis.
const store = await startRateLimitTestStore()
try {
  const env = { NODE_ENV: 'production', AUTH_SECRET: secret, VERCEL: '0', RATE_LIMIT_STORE: 'redis', RATE_LIMIT_TRUST_PROXY: '1', RATE_LIMIT_LOCAL_TEST: '1', RATE_LIMIT_REDIS_REST_URL: store.url, RATE_LIMIT_REDIS_REST_TOKEN: store.token }
  const instances = Array.from({ length: 4 }, () => runtime(env).load('src/lib/api-rate-limit.ts'))
  const started = performance.now()
  const responses = await Promise.all(Array.from({ length: 20 }, (_, i) => instances[i % 4].applyApiRateLimit(request('/api/submit-contact', 'POST', { 'x-forwarded-for': '192.0.2.20' }))))
  check(responses.filter((response) => response.status === 200).length === 5, 'shared concurrent email budget across instances')
  const denied = responses.find((response) => response.status === 429)
  check(Number(denied.headers.get('Retry-After')) > 0 && denied.headers.get('Cache-Control').includes('no-store'), '429 has retry guidance and no-store')
  const payload = await denied.json()
  check(payload.code === 'RATE_LIMITED' && !JSON.stringify(payload).includes('192.0.2'), 'generic error payload')
  store.advance(180001)
  check((await instances[0].applyApiRateLimit(request('/api/submit-contact', 'POST', { 'x-forwarded-for': '192.0.2.20' }))).status === 200, 'refill after Retry-After')
  const loginResponses = await Promise.all(Array.from({ length: 12 }, (_, i) => instances[i % 4].limitLoginAccount(i % 2 ? 'TEST@example.invalid' : 'test@example.invalid')))
  check(loginResponses.filter((response) => response === null).length === 8, 'normalized account budget shared across IPs/instances')
  check(store.keys().every((key) => key.startsWith('profitpro:rl:v1:') && !key.includes('@')), 'only namespaced hashed limiter keys written')
  console.log(`Isolated REST double: 20 concurrent requests across 4 instances in ${Math.round(performance.now() - started)}ms (not a production latency benchmark).`)
} finally { await store.close() }

let networkCalls = 0
const failing = runtime({ NODE_ENV: 'production', AUTH_SECRET: secret, RATE_LIMIT_STORE: 'redis', RATE_LIMIT_REDIS_REST_URL: 'https://store.invalid', RATE_LIMIT_REDIS_REST_TOKEN: 'test-secret-never-log' }, { fetch: async () => { networkCalls++; throw new Error('test-secret-never-log') } })
for (let i = 0; i < 3; i++) check((await failing.load('src/lib/api-rate-limit.ts').applyApiRateLimit(request('/api/test'))).status === 503, 'outage fails closed')
check(networkCalls === 1, 'circuit breaker avoids redundant calls during outage')
check(!failing.logs.join('').includes('test-secret-never-log'), 'store errors and credentials never logged')
const missing = runtime({ NODE_ENV: 'production', AUTH_SECRET: secret, RATE_LIMIT_STORE: 'redis' }).load('src/lib/api-rate-limit.ts')
check((await missing.applyApiRateLimit(request('/api/test'))).status === 503, 'missing production store never silently falls back')
let unexpectedCalls = 0
const memory = runtime({ NODE_ENV: 'production', AUTH_SECRET: secret, RATE_LIMIT_REDIS_REST_URL: 'https://unused.invalid', RATE_LIMIT_REDIS_REST_TOKEN: 'unused' }, {
  fetch: async () => { unexpectedCalls++; throw new Error('No network calls allowed') },
}).load('src/lib/api-rate-limit.ts')
const memoryRequests = await Promise.all(Array.from({ length: 6 }, () => memory.applyApiRateLimit(request('/api/submit-contact', 'POST'))))
check(memoryRequests.filter((response) => response.status === 200).length === 5, 'default production memory mode permits requests without Redis')
check(memoryRequests[5].status === 429, 'default production memory mode still enforces limits')
check(unexpectedCalls === 0, 'default mode ignores Redis credentials and makes no external calls')

// Do not trust user-supplied forwarding headers on non-Vercel hosts by default.
const peers = []
const untrusted = runtime(development, { mocks: { './rate-limit-store': { consumeRateLimit: async (buckets) => { peers.push(buckets[0].key); return { allowed: true, limit: 1, remaining: 0, retryAfter: 0, resetAfter: 1 } } } } }).load('src/lib/api-rate-limit.ts')
await untrusted.applyApiRateLimit(request('/api/test', 'GET', { 'x-forwarded-for': '192.0.2.50' }))
await untrusted.applyApiRateLimit(request('/api/test', 'GET', { 'x-forwarded-for': '192.0.2.51' }))
check(peers[0] === peers[1], 'spoofed forwarded IP cannot reset counters')

let clientCalls = 0
const client = runtime(development, { fetch: async () => { clientCalls++; return Response.json({ message: 'Too many requests', code: 'RATE_LIMITED' }, { status: 429, headers: { 'Retry-After': '60' } }) } }).load('src/lib/client-api.ts')
await client.authenticatedFetch('/api/admin/tasks?page=1')
await client.authenticatedFetch('/api/admin/tasks?page=2')
check(clientCalls === 1, 'browser cooldown prevents redundant requests across pagination')
console.log(`PASS: ${files.length} API routes / ${methods} exported methods covered; ${assertions} security, concurrency, compatibility and safety assertions.`)
console.log('No .env loaded; no Firestore, production Redis, email or production users accessed. Real Redis Lua still requires the dedicated staging check.')
