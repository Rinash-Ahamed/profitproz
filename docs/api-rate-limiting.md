# API rate limiting

## Deployment prerequisite — configure before release

All `/api/:path*` requests pass through `src/proxy.ts`. Production requires an
HTTPS Redis REST service supporting `EVAL`, `TIME`, `HMGET`, `HSET`, and `PEXPIRE`.
Configure `RATE_LIMIT_REDIS_REST_URL` and `RATE_LIMIT_REDIS_REST_TOKEN` as **server-only**
Vercel environment variables. The standard `UPSTASH_REDIS_REST_*` or `KV_REST_API_*`
pairs are accepted too. Use a dedicated database, a write-capable token and a region
close to the app. Never use `NEXT_PUBLIC_` or commit credentials.

Missing/invalid configuration or a store outage returns generic **503** with
`Retry-After: 5`; there is no production in-memory fallback. Configure and validate
in Preview before promoting. Keep existing WAF rules enabled: application limiting
does not replace volumetric DDoS protection. The health-check script always overrides
store credentials with a loopback double and a random session secret; it cannot
exercise authenticated production data.

## Budgets

Token buckets start with the stated capacity and refill continuously over the
window. These are shared group budgets, **not multiplied by each URL or record ID**.
Rejected requests do not consume tokens or extend the waiting period.

| Requests | Capacity / refill window | Identity |
| --- | --- | --- |
| All APIs, IP ceiling | 1,200 / minute | Trusted IP (IPv6 /64) |
| All anonymous APIs combined | 120 / minute | Trusted IP |
| All signed-in APIs combined | 300 / minute | Verified account |
| General reads (GET, HEAD, OPTIONS) | 180 / minute | Account, otherwise IP |
| General writes | 60 / minute | Account, otherwise IP |
| Login | 20 / 15 minutes + 8 / 15 minutes | IP + normalized submitted account |
| MFA login | 20 / 15 minutes + 8 / 15 minutes | IP + verified pending account |
| Contact/Provy email submission | 5 / 15 minutes | IP, including signed-in callers |
| Password/reset, MFA settings, credential writes, security settings | 8 / 15 minutes | Account, otherwise IP |
| Credential reads | 20 / minute | Account, otherwise IP |
| Finance/payroll/dashboard reads | 60 / minute | Account, otherwise IP |
| Exports | 10 / 5 minutes | Account, otherwise IP |
| Payroll generation | 6 / 5 minutes | Account, otherwise IP |
| Invoice generation | 20 / minute | Account, otherwise IP |

All attempts count, including successful login attempts. Limits do not replace
route authorization: handlers still check active accounts, roles and session revocation.
Logout and session refresh inherit general write limits. Authenticated accounts
behind a shared office IP get independent account budgets under the higher IP ceiling.

## Responses, safety and performance

429 responses include a generic JSON message, `code: RATE_LIMITED`, `Retry-After`
(seconds), `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`
(Unix seconds). Reset describes full refill of the reported bucket, while
Retry-After describes the next permitted retry. API responses remain private/no-store.
The browser's shared API helper observes a bounded, memory-only cooldown for the
same method/path, without retrying writes or logging out on 429.

One Redis REST call checks all proxy budgets atomically using the Redis clock.
Login has one extra account check before database/password work. Requests use a
1.5-second store timeout and a 5-second per-instance outage circuit breaker.
The lightweight signature check does not query Firestore or authorize the request.
The signed session format and auth module exports are preserved.

Keys are HMAC hashes of identities, with an environment-specific namespace and
automatic expiry no longer than 15 minutes after the last accepted request. No raw
IP, email, cookies, payloads or credentials are stored in keys or emitted by limiter
logs. Only limiter hash fields are written. No database migrations, cleanup commands,
business-record writes, query-result truncation, or auth caching are introduced.
Existing paginated queries, short-lived tab caches, deduplication and lightweight
notification polling remain intact. Large legacy full-list/export queries remain
compatible, now with bounded access; mandatory pagination would require a separate
API/client migration. Monitor latency and Redis command costs; do not claim all
database reads are optimized or DDoS-proof.

Vercel uses its platform-provided `x-vercel-forwarded-for`. Other hosts ignore
forwarded headers unless `RATE_LIMIT_TRUST_PROXY=1` is explicitly set behind a
reverse proxy that strips and replaces them. Without this, callers share the
`untrusted-peer` budget. Never enable trust for a directly exposed origin.

## Validation / rollout

1. Run `node scripts/test-api-rate-limits.mjs`. It uses VM-loaded actual modules,
   local memory and a loopback HTTP double; no `.env`, database or mail access.
2. Use a **dedicated staging Redis**, not the business/production store, to run the
   real Lua integration check described by `scripts/test-rate-limit-redis.mjs`.
3. Build/lint only when requested by the project workflow. After a current build,
   `npm run health-check` probes safe GET responses using the isolated limiter store.
4. In Vercel Preview, verify login/MFA, contact, two accounts behind one IP,
   multi-tab notification polling, exports and normal expense/task workflows.
5. Monitor 429/503 counts, p95 API latency and Redis consumption before promoting.
   If tuning is necessary, adjust policy capacities; do not disable production
   shared storage or remove server authorization checks.

Development without Redis uses a bounded 5,000-key local limiter. When configured,
development uses Redis and fails closed on failure. `RATE_LIMIT_LOCAL_TEST=1` permits
HTTP only for loopback test stores and only outside Vercel; it does not disable limits.
Do not configure that variable on deployments.
