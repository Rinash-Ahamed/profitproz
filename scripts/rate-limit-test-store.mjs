// Isolated loopback REST double for safe integration checks. No external storage,
// environment loading, Firestore, email or production Redis access is permitted.
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

export async function startRateLimitTestStore() {
  const token = randomUUID()
  const entries = new Map()
  let offset = 0
  let calls = 0
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || request.headers.authorization !== `Bearer ${token}`) {
      response.writeHead(403).end()
      return
    }
    try {
      let raw = ''
      for await (const chunk of request) {
        raw += chunk
        if (raw.length > 65536) throw new Error('Too large')
      }
      const [command, script, count, ...args] = JSON.parse(raw)
      if (command !== 'EVAL' || !script.includes("redis.call('TIME')") || !Number.isInteger(count) || count < 1 || count > 10) throw new Error('Invalid test command')
      const now = Date.now() + offset
      const states = args.slice(0, count).map((key, i) => {
        const limit = Number(args[count + i * 2])
        const window = Number(args[count + i * 2 + 1])
        const old = entries.get(key)
        const tokens = !old || old.expiresAt <= now ? limit : Math.min(limit, old.tokens + Math.max(0, now - old.at) * limit / window)
        return { key, limit, window, tokens }
      })
      // This is a JS test double, not a Redis Lua interpreter. The real Lua must
      // also be exercised in a dedicated staging Redis before production rollout.
      const allowed = states.every((state) => state.tokens >= 1)
      const selected = states.reduce((a, b) => a.tokens / a.limit <= b.tokens / b.limit ? a : b)
      const retry = Math.max(0, ...states.map((state) => Math.ceil((1 - state.tokens) * state.window / state.limit / 1000)))
      if (allowed) for (const state of states) entries.set(state.key, { tokens: state.tokens - 1, at: now, expiresAt: now + state.window })
      const result = [Number(allowed), selected.limit, Math.max(0, Math.floor(selected.tokens - Number(allowed))), retry, Math.ceil((selected.limit - selected.tokens + Number(allowed)) * selected.window / selected.limit / 1000)]
      calls++
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ result }))
    } catch {
      response.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'Invalid isolated test request' }))
    }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    url: `http://127.0.0.1:${server.address().port}`, token,
    get calls() { return calls },
    advance(ms) { offset += ms },
    keys: () => [...entries.keys()],
    close: () => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())),
  }
}
