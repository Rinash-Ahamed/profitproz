// Opt-in only: point at a dedicated staging Redis, never production/business Redis.
// No .env is loaded. Only random namespaced test hashes with TTLs are written.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

async function main() {
  const endpoint = process.env.RATE_LIMIT_TEST_REDIS_REST_URL
  const token = process.env.RATE_LIMIT_TEST_REDIS_REST_TOKEN
  if (process.env.RATE_LIMIT_TEST_CONFIRM_ISOLATED !== '1' || !endpoint || !token) {
    console.log('SKIP: Set RATE_LIMIT_TEST_CONFIRM_ISOLATED=1 and RATE_LIMIT_TEST_REDIS_REST_URL/TOKEN for a dedicated staging Redis. No external requests made.')
    return
  }
  const url = new URL(endpoint)
  assert.equal(url.protocol, 'https:', 'Dedicated staging Redis must use HTTPS')
  assert.ok(!url.username && !url.password && !url.search && !url.hash)
  assert.notEqual(endpoint, process.env.RATE_LIMIT_REDIS_REST_URL, 'Do not test against the application Redis')
  assert.notEqual(endpoint, process.env.UPSTASH_REDIS_REST_URL, 'Do not test against the application Redis')
  assert.notEqual(endpoint, process.env.KV_REST_API_URL, 'Do not test against the application Redis')
  const exports = {}
  vm.runInNewContext(ts.transpileModule(readFileSync('src/lib/rate-limit-store.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText, { exports, require: () => ({}) })
  const prefix = `profitpro:rl:test:{${randomUUID()}}:`
  async function consume(buckets) {
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(10000),
      body: JSON.stringify(['EVAL', exports.RATE_LIMIT_LUA, buckets.length, ...buckets.map((b) => prefix + b.key), ...buckets.flatMap((b) => [b.limit, b.window])]),
    })
    assert.equal(response.status, 200, 'Redis HTTP request must succeed')
    const body = await response.json()
    assert.ok(!body.error && Array.isArray(body.result), 'Redis must execute the real Lua successfully')
    return body.result
  }
  const bucket = (key, limit = 5) => ({ key, limit, window: 60000 })
  const results = await Promise.all(Array.from({ length: 20 }, () => consume([bucket('concurrent')])))
  assert.equal(results.filter((result) => result[0] === 1).length, 5, 'Exact concurrent capacity in real Redis')
  assert.ok(results.filter((result) => result[0] === 0).every((result) => result[3] >= 1), 'Retry-After must be positive')
  await consume([bucket('exhausted', 1)])
  assert.equal((await consume([bucket('exhausted', 1), bucket('untouched', 1)]))[0], 0)
  assert.equal((await consume([bucket('untouched', 1)]))[0], 1, 'Atomic rejection must not consume other budgets')
  console.log('PASS: real Redis Lua, concurrent capacity and atomic multi-budget rejection. Only random expiring test keys were created; no keys were deleted.')
}
main().catch(() => { console.error('Staging Redis limiter check failed; details suppressed to protect credentials.'); process.exitCode = 1 })
