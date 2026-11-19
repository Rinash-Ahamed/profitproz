# API rate limiting

## Default: no Redis required

All `/api/:path*` requests pass through `src/proxy.ts`. With `RATE_LIMIT_STORE`
unset or set to `memory`, every environment uses bounded in-memory token buckets.
No external service, additional credentials, database writes or Redis requests
are required. Existing Redis environment variables are ignored in memory mode.

This is best-effort **per-instance** protection. Counters reset on restarts and
are not shared between Vercel instances or independently bundled functions.
Do not describe it as distributed rate limiting. Keep existing Vercel WAF rules
enabled and monitor abuse. Account/IP classification, route authorization and
429 responses still apply. No production business records are changed.

## Optional upgrade: shared Redis

Set `RATE_LIMIT_STORE=redis` explicitly to opt in, then configure
`RATE_LIMIT_REDIS_REST_URL` and `RATE_LIMIT_REDIS_REST_TOKEN` as server-only variables.
Standard `UPSTASH_REDIS_REST_*` or `KV_REST_API_*` pairs are also supported.
Use a dedicated HTTPS REST Redis with EVAL, TIME, HMGET, HSET and PEXPIRE support
and a write-capable token. Never use NEXT_PUBLIC_ or commit credentials.

Only explicit Redis mode fails closed with generic 503 and Retry-After: 5 when
the store is missing or unavailable. There is no automatic outage fallback in
Redis mode. A 1.5-second timeout and five-second circuit breaker bound store work.
Test real Lua against dedicated staging Redis before enabling this mode in production.

## Budgets

Token buckets start with the stated capacity and refill continuously over the
window. Group budgets are not multiplied by each URL, query or record ID.
In memory mode, all capacities below apply per running instance.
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

All attempts count, including successful logins. Handlers still check active
accounts, roles and session revocation. Logout and session refresh use the
general write budget. Signed-in users behind a shared IP have individual account
budgets under the higher IP ceiling.

## Responses, performance and data safety

429 responses contain a generic message, code RATE_LIMITED, Retry-After in seconds,
X-RateLimit-Limit, X-RateLimit-Remaining and X-RateLimit-Reset (Unix seconds).
Reset indicates full refill; Retry-After indicates the next permitted retry.
API responses remain private/no-store. The browser API helper has a bounded,
memory-only method/path cooldown; writes are never automatically retried.

Memory mode performs synchronous budget checks with no network round trip.
State is capped at 5,000 keys; expired entries are swept automatically. If capacity
is exhausted, requests are temporarily rejected rather than growing memory unboundedly.
Optional Redis mode checks all proxy budgets in one atomic script using Redis time;
login adds a separate account check before password/database work.

Keys contain HMAC identifiers, not raw IPs, emails, credentials or request bodies.
Local keys expire; optional Redis keys have automatic TTLs. No application database
migrations, cleanup, business-record writes, mandatory pagination, result truncation,
or authentication caching are introduced. Existing tab caches, request deduplication,
paginated queries and lightweight notification polling remain intact. Legacy full-list
queries remain compatible; this does not claim all database queries are optimized.

Vercel uses its platform-provided x-vercel-forwarded-for. Other hosts ignore forwarded
headers unless RATE_LIMIT_TRUST_PROXY=1 is explicitly set behind a trusted proxy that
strips and overwrites X-Forwarded-For. Otherwise callers share an untrusted-peer budget.
Never enable proxy trust for a directly exposed origin.

## Validation and rollout

1. Run `node scripts/test-api-rate-limits.mjs`: actual modules, local memory and an
   isolated loopback HTTP double; no .env, Firestore, production Redis or mail access.
2. Verify the default production mode permits normal requests without any Redis
   configuration, still returns 429 when exhausted, and makes no store network calls.
3. Only for optional Redis mode, run `scripts/test-rate-limit-redis.mjs` against a
   dedicated staging Redis with explicit test credentials.
4. Build/lint only when requested. After a current build, the health-check script
   uses a loopback double and random session secret, never production limiter storage.
5. Redeploy, then verify login/MFA, contact, notification polling and expense/task
   workflows. Monitor 429s, resource usage and WAF events; upgrade to shared storage
   if abuse or traffic requires globally consistent limits.

RATE_LIMIT_LOCAL_TEST=1 permits HTTP only for loopback test stores outside Vercel.
It does not disable limits; never configure it on deployments.
