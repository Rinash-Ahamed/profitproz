import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

// No environment files, real SDK clients, external requests or mail deliveries.
function compile(file, mocks = {}, globals = {}) {
  const exports = {}
  vm.runInNewContext(ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, {
    exports, require: (name) => {
      if (name === 'server-only') return {}
      assert.ok(name in mocks, `Unexpected dependency: ${name}`)
      return mocks[name]
    },
    Date, Buffer, Response, Promise, URL, AbortSignal, setTimeout, clearTimeout, performance,
    process: { env: {} }, ...globals,
  })
  return exports
}
const next = { NextResponse: { json: (body, init) => Response.json(body, init) } }
const publicRoute = compile('src/app/api/health/route.ts', { 'next/server': next })
const publicResponse = await publicRoute.GET()
assert.equal(publicResponse.status, 200)
assert.deepEqual(await publicResponse.json(), { status: 'up' })
assert.match(publicResponse.headers.get('cache-control'), /no-store/)

let now = Date.now()
class Clock extends Date { static now() { return now } }
let probes = 0
let fail = false
const health = compile('src/lib/service-health.ts', {
  './firestore': { checkFirestoreHealth: async () => { probes++; if (fail) throw new Error('secret-host-and-credentials') } },
  './mail': { checkMailHealth: async () => { probes++ } },
  './rate-limit-store': { checkRateLimitStoreHealth: async () => { probes++; return 'memory' } },
  './session-token': {
    createSessionToken: () => 'not-exposed-token',
    verifySessionToken: () => ({ email: 'health-check@example.invalid' }),
  },
  './credential-encryption': { encryptCredentialPayload: () => 'not-exposed-key', decryptCredentialPayload: () => ({ probe: true }) },
}, { Date: Clock })
let authorized = false
let authFailure = false
let reports = 0
const admin = compile('src/app/api/admin/health/route.ts', {
  'next/server': next,
  '@/lib/api-auth': { requireAdminSession: async () => {
    if (authFailure) throw new Error('secret-auth-details')
    return authorized ? { role: 'admin' } : null
  } },
  '@/lib/service-health': { ...health, getServiceHealth: async () => { reports++; return health.getServiceHealth() } },
})
assert.equal((await admin.GET()).status, 403)
assert.equal(reports, 0, 'Unauthorized callers must not trigger probes')
authorized = true
const concurrent = await Promise.all([admin.GET(), admin.GET(), admin.GET()])
assert.ok(concurrent.every((response) => response.status === 200))
assert.equal(probes, 3, 'Concurrent requests must coalesce dependency probes')
const body = await concurrent[0].json()
assert.equal(body.status, 'healthy')
assert.equal(Object.keys(body.services).length, 5)
assert.ok(Object.values(body.services).every((check) => check.status === 'up' && check.latencyMs >= 0))
assert.match(concurrent[0].headers.get('cache-control'), /private.*no-store/)
await admin.GET()
assert.equal(probes, 3, 'Healthy report is cached for 30 seconds')
now += 30_001
fail = true
const failed = await admin.GET()
assert.equal(failed.status, 503)
const failedBody = await failed.json()
assert.equal(failedBody.services.firestore.status, 'down')
assert.equal(failedBody.services.email.status, 'up', 'One failure must not hide other checks')
assert.ok(!JSON.stringify(failedBody).includes('secret'))
assert.ok(!JSON.stringify(body).includes('not-exposed'))
authFailure = true
const authError = await admin.GET()
assert.equal(authError.status, 503)
assert.ok(!(await authError.text()).includes('secret'))
await assert.rejects(health.withHealthTimeout(() => new Promise(() => {}), 5), /HEALTH_CHECK_TIMEOUT/)
console.log('PASS Public liveness, admin authorization, 5 service statuses, coalescing/cache expiry, 503 failures, timeout and redaction')

let options
let closed = 0
let verifies = 0
let smtpFail = false
const env = { SMTP_HOST: 'smtp.example.invalid', SMTP_USER: 'test', SMTP_PASS: 'secret' }
const mail = compile('src/lib/mail.ts', {
  './company': { company: { legalName: 'Test company', cin: 'Test CIN', registeredOffice: 'Test address' } },
  nodemailer: { createTransport: (config) => {
    options = config
    return {
      verify: async () => { verifies++; if (smtpFail) throw new Error('smtp-failure') },
      close: () => { closed++ },
      sendMail: () => assert.fail('Health must never send email'),
    }
  } },
  './html': { escapeHtml: (value) => value },
}, { process: { env } })
await mail.checkMailHealth()
assert.equal(verifies, 1)
assert.equal(closed, 1)
assert.equal(options.pool, undefined, 'Health probe must not share the delivery pool')
assert.equal(options.requireTLS, true)
assert.equal(options.dnsTimeout, 2000)
assert.equal(options.socketTimeout, 2000)
smtpFail = true
await assert.rejects(mail.checkMailHealth(), /smtp-failure/)
assert.equal(closed, 2, 'Resources cleaned up on verification failure')
delete env.SMTP_PASS
await assert.rejects(mail.checkMailHealth(), /MAIL_NOT_CONFIGURED/)
assert.equal(verifies, 2)
console.log('PASS SMTP verify-only, configuration checks, TLS, bounded timeouts and cleanup without sending mail')

const redisEnv = {}
let redisCalls = 0
let redisFailure = false
const store = compile('src/lib/rate-limit-store.ts', {}, {
  process: { env: redisEnv },
  fetch: async (url, init) => {
    redisCalls++
    assert.equal(JSON.stringify(JSON.parse(init.body)), '["PING"]')
    assert.equal(init.cache, 'no-store')
    return Response.json(redisFailure ? { error: 'secret' } : { result: 'PONG' })
  },
})
assert.equal(await store.checkRateLimitStoreHealth(), 'memory')
assert.equal(redisCalls, 0)
Object.assign(redisEnv, { RATE_LIMIT_STORE: 'redis', RATE_LIMIT_REDIS_REST_URL: 'https://redis.example.invalid', RATE_LIMIT_REDIS_REST_TOKEN: 'secret' })
assert.equal(await store.checkRateLimitStoreHealth(), 'redis')
redisFailure = true
await assert.rejects(store.checkRateLimitStoreHealth(), /Invalid rate limit store response/)
redisEnv.RATE_LIMIT_REDIS_REST_URL = 'http://unsafe.example.invalid'
await assert.rejects(store.checkRateLimitStoreHealth(), /Invalid rate limit store URL/)
assert.equal(redisCalls, 2, 'Invalid destination must not be contacted')
console.log('PASS Memory needs no Redis; Redis read-only PING, HTTPS validation and failure handling')

const firestore = readFileSync('src/lib/firestore.ts', 'utf8')
const ast = ts.createSourceFile('firestore.ts', firestore, ts.ScriptTarget.Latest, true)
const probe = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'checkFirestoreHealth').getText(ast)
assert.ok(probe.includes("collection('settings').doc('health-check').get()"))
assert.ok(!/\.set\(|\.delete\(|\.update\(|prune/.test(probe))
const policy = compile('src/lib/rate-limit-policy.ts')
assert.equal(policy.getRateLimitPolicy('/api/admin/health', 'GET').limit, 6)
console.log('PASS Firestore probe is read-only; admin diagnostics limited to 6/minute')
