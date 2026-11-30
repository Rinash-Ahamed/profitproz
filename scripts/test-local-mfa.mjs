import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

const env = { NODE_ENV: 'development' }
function compile(file, mocks) {
  const exports = {}
  vm.runInNewContext(ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, {
    exports, process: { env }, URL, Request, console,
    require: (name) => {
      if (name === 'server-only') return {}
      assert.ok(name in mocks, `Unexpected dependency: ${name}`)
      return mocks[name]
    },
  })
  return exports
}
const local = compile('src/lib/local-development.ts', {})
const request = (url, headers = {}) => new Request(url, { method: 'POST', headers, body: JSON.stringify({ email: 'admin@example.invalid', password: 'test-password' }) })
for (const host of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000']) {
  assert.equal(local.isLocalDevelopmentRequest(request(`http://${host}/api/login`)), true)
}
for (const host of ['profitproz.com', 'localhost.attacker.invalid', '192.168.1.10']) {
  assert.equal(local.isLocalDevelopmentRequest(request(`https://${host}/api/login`)), false)
}
assert.equal(local.isLocalDevelopmentRequest(request('http://localhost:3000/api/login', { origin: 'https://attacker.invalid' })), false)
assert.equal(local.isLocalDevelopmentRequest(request('http://localhost:3000/api/login', { host: 'attacker.invalid' })), false)
assert.equal(local.isLocalDevelopmentRequest(request('https://profitproz.com/api/login', { 'x-forwarded-host': 'localhost' })), false)
for (const mode of ['production', 'test']) {
  env.NODE_ENV = mode
  assert.equal(local.isLocalDevelopmentRequest(request('http://localhost/api/login')), false)
}
env.NODE_ENV = 'development'
for (const key of ['VERCEL', 'VERCEL_ENV']) {
  env[key] = '1'
  assert.equal(local.isLocalDevelopmentRequest(request('http://localhost/api/login')), false)
  delete env[key]
}

let validPassword = true
let accountAttempts = 0
let sessionTokens = 0
const user = { email: 'admin@example.invalid', role: 'admin', sessionVersion: 2 }
const route = compile('src/app/api/login/route.ts', {
  'next/server': { NextResponse: { json: (body, init) => ({ body, status: init?.status || 200, cookies: { set() {} } }) } },
  '@/lib/auth': {
    authConfig: { cookieName: 'session' }, authenticateUser: async () => validPassword ? user : null,
    createSessionToken: () => { sessionTokens++; return 'session-token' },
    getAuthConfigurationError: () => null, getConfiguredUsers: () => [], getRoleRedirect: () => '/admin',
  },
  '@/lib/firestore': {
    getAdminByEmail: async () => ({ ...user, mfaEnabled: true }),
    getSecuritySettings: async () => ({ sessionHours: 12 }), isFirestoreConfigured: () => true,
  },
  '@/lib/mfa': { createMfaLoginToken: () => 'pending-mfa', MFA_LOGIN_COOKIE: 'pending' },
  '@/lib/api-rate-limit': { limitLoginAccount: async () => { accountAttempts++; return null } },
  '@/lib/local-development': local,
})
let result = await route.POST(request('http://localhost:3000/api/login'))
assert.equal(result.body.redirectTo, '/admin')
assert.equal(result.body.mfaRequired, undefined)
assert.equal(sessionTokens, 1)
env.NODE_ENV = 'production'
result = await route.POST(request('http://localhost:3000/api/login'))
assert.equal(result.body.mfaRequired, true, 'Production requires MFA even with a loopback URL')
assert.equal(sessionTokens, 1, 'No full session before production MFA')
env.NODE_ENV = 'development'
result = await route.POST(request('https://profitproz.com/api/login'))
assert.equal(result.body.mfaRequired, true)
validPassword = false
result = await route.POST(request('http://localhost:3000/api/login'))
assert.equal(result.status, 401, 'Local shortcut never bypasses password authentication')
assert.equal(accountAttempts, 4, 'Account rate limiting remains enforced')
console.log('PASS Local development skips MFA only after password verification; production/Vercel/nonlocal MFA, host/origin checks and rate limiting preserved')
console.log('No database writes, MFA resets, real account access or external requests.')
