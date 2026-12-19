# Validation and staging acceptance

This guide separates three levels of evidence so local signals are not reported as
production proof:

1. **Deterministic contract and negative tests** — mocked providers, synthetic keys,
   route handlers and temporary loopback fixtures. No network or live accounts.
2. **Bounded local load smoke** — [scripts/load-smoke.mjs](../scripts/load-smoke.mjs)
   sends a small fixed number of safe `GET` requests to an isolated loopback server.
3. **Manual staging acceptance matrix** — real provider sandboxes, two real test
   identities and staging credentials. Every item in that matrix is **UNTESTED/manual**
   until executed and recorded with redacted evidence.

See [auth.md](auth.md), [integrations.md](integrations.md), [ai-mcp.md](ai-mcp.md),
[deployment.md](deployment.md) and [performance.md](performance.md) for the behavior
being verified. The starter supplies transport/security building blocks, not a
complete durable order, webhook or email-outbox product workflow.

Additional opt-in acceptance runners live in [staging-tests.md](staging-tests.md)
(live staging vs localhost fixture), [device-acceptance.md](device-acceptance.md) (physical
hardware only; absent hardware is UNTESTED) and [quality-report.md](quality-report.md)
(skip audit, JS route deltas). None is production evidence without an executed,
allowlisted environment and redacted report.

## Focused commands

```sh
node --check scripts/load-smoke.mjs
bunx vitest run tests/validation.test.ts
bunx vitest run src/lib/server/access.spec.ts src/lib/server/auth
bunx vitest run src/lib/server/integrations tests/backend-health.test.ts
```

The package script is `test:load`:

```json
"test:load": "node scripts/load-smoke.mjs"
```

`test:load` expects an already-running isolated loopback server. Start one on a
non-shared port first; never point it at staging, production or a shared service:

```sh
DEPLOY_TARGET=node bun run build
HOST=127.0.0.1 PORT=4199 ORIGIN=http://127.0.0.1:4199 \
  PUBLIC_SITE_URL=http://127.0.0.1:4199 PUBLIC_SEO_INDEXABLE=false \
  PUBLIC_CONVEX_URL= RUST_API_URL= AUTH_ENABLED=false AI_ENABLED=false \
  MCP_CLIENT_ENABLED=false MCP_SERVER_ENABLED=false PAYMENTS_ENABLED=false \
  EMAIL_ENABLED=false node build
# In another terminal while the local server is running:
node scripts/load-smoke.mjs --base-url http://127.0.0.1:4199
# or via the package script:
bun run test:load
```

The default origin `http://127.0.0.1:4199` matches the isolated origin used by
[scripts/smoke-node.mjs](../scripts/smoke-node.mjs). If that port is busy, start the
isolated server on another loopback port and pass `--base-url` or
`LOAD_SMOKE_BASE_URL`.

## Local load smoke

### Safety and bounds

`scripts/load-smoke.mjs` uses Node built-ins only and makes no package or app-runtime
environment changes. It is intentionally narrow:

- **Local only:** `--base-url` / `LOAD_SMOKE_BASE_URL` must be an `http:` or `https:`
  origin whose hostname is exactly `localhost`, `127.0.0.1` or `[::1]`. Credentials,
  non-root paths, query strings and fragments are rejected, as are external hosts,
  `0.0.0.0`, `127.0.0.2`, IPv4-mapped IPv6 and lookalike names such as
  `localhost.example`.
- **Safe reads only:** only `GET` on the allowlisted public paths `/`, `/guide` and
  `/robots.txt` (via `--paths` / `LOAD_SMOKE_PATHS`). It never sends auth headers,
  cookies, request bodies, mutations, OAuth callbacks, MCP calls or provider requests.
- **No hidden retries or redirects:** each request uses `redirect: 'manual'` and an
  `AbortSignal.timeout(timeoutMs)`. Only HTTP 200 counts as success. Network errors,
  timeouts, non-200 statuses and redirects count as errors and are printed without
  retrying.
- **Bounded volume:** concurrency is an integer from 1 to 8; total requests is an
  integer from 1 to 200; timeout is 100–30,000 ms; p95 budget is 1–60,000 ms; error-rate
  budget is a fraction from 0 to 1. Invalid arguments, unknown flags and unsafe URLs
  exit non-zero before any request is sent.
- **Graceful unavailable server:** connection failures are caught, summarized as an
  error-rate breach and exit with code 1. No stack trace or secret is printed.

| Setting        | CLI                 | Environment                 | Default                 | Bounds        |
| -------------- | ------------------- | --------------------------- | ----------------------- | ------------- |
| Base origin    | `--base-url <url>`  | `LOAD_SMOKE_BASE_URL`       | `http://127.0.0.1:4199` | loopback only |
| Concurrency    | `--concurrency <n>` | `LOAD_SMOKE_CONCURRENCY`    | `2`                     | 1–8 integer   |
| Total requests | `--requests <n>`    | `LOAD_SMOKE_REQUESTS`       | `20`                    | 1–200 integer |
| Per-request ms | `--timeout-ms <n>`  | `LOAD_SMOKE_TIMEOUT_MS`     | `5000`                  | 100–30000     |
| p95 budget ms  | `--p95-ms <n>`      | `LOAD_SMOKE_P95_MS`         | `1000`                  | 1–60000       |
| Error-rate cap | `--max-error-rate`  | `LOAD_SMOKE_MAX_ERROR_RATE` | `0` (0%)                | 0–1 fraction  |
| Paths          | `--paths <list>`    | `LOAD_SMOKE_PATHS`          | `/,/guide,/robots.txt`  | allowlist     |

CLI values override environment values, which override defaults. `--help` prints
usage and exits 0.

### Metrics and failure behavior

The script prints base URL, paths, concurrency, total requests, error count, p50, p95,
error rate, budgets, timeout and PASS/FAIL. p50 and p95 use the nearest-rank definition
over all recorded request durations (including failed or timed-out attempts); the error
rate is `errors / requests`. The latency and error budgets are independent:

- If p95 exceeds `--p95-ms`, stderr names the metric, actual value, budget and flag/env
  to review, for example
  `LOAD SMOKE FAILED: metric "p95 latency" actual 1200.0 ms exceeds budget 1000.0 ms (--p95-ms / LOAD_SMOKE_P95_MS).`
- If `errors / requests` exceeds `--max-error-rate`, stderr names the metric, error
  count/total, actual percentage, budget and flag/env to review, for example
  `LOAD SMOKE FAILED: metric "error rate" actual 1/20 (5.00%) exceeds budget 0.00% (--max-error-rate / LOAD_SMOKE_MAX_ERROR_RATE).`

Any metric breach, invalid argument, unsafe URL or unavailable server sets exit code 1.
The summary is still printed on metric failures so actuals are visible.

### Local-only caveat

A passing load smoke proves only that a small fixed sample of safe public routes on an
isolated loopback server met the configured p95 and error budgets on that machine at
that moment. It is **not** a capacity, soak, stress, spike or production benchmark:
total requests are capped at 200, concurrency at 8, there is no duration ramp and no
external network/TLS/proxy/geography. Loopback latency differs from real deployments.
Do not report a passing run as capacity evidence or point the script at staging or
production; the loopback-only URL guard is deliberate.

## Deterministic coverage summary

Focused local tests use synthetic fixtures, injected fetch mocks and a temporary
`127.0.0.1` port-0 fixture server where needed. No live accounts, provider networks or
secrets are used. The table states what the mocks prove and what remains unproven.

| Area                                   | Tests                                                                                                 | What mocks/fixtures prove                                                                                                                                                                                                                                                                                                                                                                                                                   | What they do not prove                                                                                                                                                                                                              |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Capability access and session boundary | `src/lib/server/access.spec.ts`, `src/lib/server/auth/session.spec.ts`, `tests/validation.test.ts`    | 401 without operator token/session, 403 cross-origin mutation, 429 scoped operator/session quotas, hashed quota keys, shared-limiter fail-closed 503, encrypted bounded cookies, tamper/expiry clearing, one-hour absolute session limit, a valid session cookie reaches `/api/ai/config` while a tampered cookie gets 401.                                                                                                                 | Real browser cookie flow over HTTPS, real Convex audience verification, real provider revocation or multi-device logout, distributed rate limits.                                                                                   |
| OAuth callback and login guards        | `src/lib/server/auth/routes.spec.ts`, `oidc.spec.ts`, `providers.spec.ts`, `tests/validation.test.ts` | Invalid/missing/tampered login transaction and wrong state return 400 without calling provider fetch; disabled login returns 404; wrong-origin login returns 400; WorkOS login builds the fixed endpoint redirect with PKCE/state; mocked Google OIDC rejects bad state/nonce/signature/audience/expiry and refresh subject changes; mocked AuthKit rejects a mismatched client token.                                                      | Real Google/WorkOS/Better Auth consent screens, real redirect URI registration, real token refresh/logout behavior, provider-side session persistence, two real users on staging.                                                   |
| MCP server/client guards               | `tests/mcp-policy.test.ts`, `tests/validation.test.ts`                                                | Disabled MCP routes return 404; MCP server returns 503 for incomplete setup, 401 for missing/wrong bearer, 403 for wrong origin, 429 when its rate limit is exceeded; policies, audit/ledger redaction, duplicate/conflict/uncertain outcomes and abort handling work with mocked remote MCP responses.                                                                                                                                     | Real remote MCP server behavior, cancellation propagation to an external tool, real operator/session identity configuration in staging, live policy/audit storage.                                                                  |
| AI route and provider failures         | `src/lib/server/ai/chat.spec.ts`, `tests/validation.test.ts`                                          | Disabled AI returns 404; unauthenticated/foreign-origin/bad-body requests are rejected; provider fetch stays on fixed official hosts with redirects disabled; mocked upstream HTTP 503 and timeout produce a generic redacted NDJSON error, never echo the key or response body, and make one upstream call per request (`maxRetries: 0`).                                                                                                  | Real provider keys, real streaming/network conditions, provider account quotas or moderation, real 60-second timeout behavior in the browser.                                                                                       |
| Payment and email adapters             | `src/lib/server/integrations/integrations.spec.ts`, `providers.spec.ts`, `tests/validation.test.ts`   | Disabled integrations throw without fetch; invalid inputs/config reject before fetch; DOKU signature matches an independent vector and tampering/wrong merchant/path/body fails; DOKU request is fixed-host/server-priced with persisted attempt ID; mocked 429/503/invalid JSON/timeout fail once with generic messages and no secret/body echo; Resend repeats identical payload/idempotency key; Cloudflare checks recipient acceptance. | Real DOKU sandbox merchant/channel setup, real DOKU notification retry schedule/signature, durable order/dedupe transitions, actual payment settlement, real Resend/Cloudflare delivery, bounces/complaints or provider dashboards. |
| Backend health proxy                   | `tests/backend-health.test.ts`                                                                        | Mocked upstream schema/size limits, non-2xx, stream error and abort map to 502; missing/invalid `RUST_API_URL` maps to 503 without fetch.                                                                                                                                                                                                                                                                                                   | A deployed Rust service, real network timeout, reverse-proxy behavior or health under load.                                                                                                                                         |
| Load-smoke script                      | `tests/validation.test.ts`                                                                            | Loopback URL validation rejects external/unsafe URLs; option bounds and env/CLI precedence; nearest-rank p50/p95 and actionable failure messages; GET-only/no-retry/no-redirect request shape; unavailable-server handling; CLI help/invalid args; pass and budget-failure runs against a closed, temporary `127.0.0.1` fixture server.                                                                                                     | Real app-server performance, staging/production latency, capacity, soak behavior or browser performance (covered separately by `perf-budget`/Lighthouse).                                                                           |

The deterministic tests do not prove any real external integration lifecycle. In
particular, the starter's `verifyPaymentNotification` verifies signature authenticity
only; it does not persist/dedupe events, authorize an order, verify that an amount
matches an order, or prevent replay. `sendEmail` returns provider acceptance, not
inbox delivery, and has no outbox/retry scheduler. `createCheckout` creates a hosted
checkout session only and is not proof of payment.

## Real staging acceptance matrix

All rows below are **UNTESTED/manual**. They require a staging deployment and the
listed provider sandboxes/accounts. Do not mark a row passed from local unit tests or
a local load smoke. If durable order/webhook/outbox state is absent in the product,
mark the affected row **BLOCKED/product work**, not passed.

### Prerequisites

- A staging deployment of the exact commit under test on an HTTPS staging origin
  with `PUBLIC_SITE_URL` and `ORIGIN` set to that origin. Use a dedicated staging
  Convex project/deployment; never reuse production data or credentials.
- Two distinct test identities (A and B) that are not shared production accounts.
  The selected auth profile must be configured on both web and Convex according to
  [auth.md](auth.md).
- Provider sandboxes/credentials provisioned in the staging secret store only:
  - Google OAuth test client with the staging callback URI and test users; WorkOS
    staging client/environment if `AUTH_PROVIDER=workos`; Better Auth uses the Google
    staging client and `/api/auth/callback/google`.
  - DOKU **sandbox** merchant with `DOKU_CLIENT_ID`, `DOKU_SECRET_KEY`,
    `DOKU_ENVIRONMENT=sandbox` and BCA VA/QRIS enabled; a publicly reachable staging
    webhook path (or controlled staging tunnel) registered for notifications.
  - Resend API key with a verified test sending domain or Cloudflare Email Sending
    account/token with a verified test destination, as selected.
  - A controlled remote MCP test server with a configured alias, tool allowlist,
    bearer/API-key credential and a deliberately slow cancellable test tool. Mocked
    MCP endpoints are not staging evidence.
- Product-side durable state required by [integrations.md](integrations.md): order,
  checkout attempt, webhook event dedupe/ledger, and email delivery outbox/retry
  ownership, plus MCP audit/ledger configuration. The starter provides the transport
  and verification adapters; staging acceptance of duplicate/out-of-order/retry
  behavior requires the product workflow that uses them.
- Synthetic test data, low request volume, and an agreed cleanup list. Do not run
  `scripts/load-smoke.mjs` against staging; it is local-loopback only.
- Before testing, record the staging URL, commit SHA, Convex deployment name/version,
  feature flags and enabled providers (values only, no secrets).

### Matrix

| ID  | Flow                                               | Status          | Prerequisites                                                                                                                               | Pass criteria and evidence to record                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| --- | -------------------------------------------------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | OAuth login, refresh and logout (selected profile) | UNTESTED/manual | Staging HTTPS origin, Convex auth config, OAuth sandbox/test client, one test identity                                                      | Login redirects to the fixed provider origin and returns to `/auth/callback` (or profile callback) with a session; `/auth/token` returns uncached `{ idToken, tokenIdentifier }` only after session and fails closed on expected-identity mismatch; forced refresh succeeds or fails closed without extending the one-hour absolute limit; `/auth/logout` clears cookies and returns 303; disabled/foreign-origin token/logout rejected. Capture status codes, callback path, cookie flags (no cookie values), timestamped session expiry and redacted server logs.                                           |
| A2  | Two-user isolation                                 | UNTESTED/manual | Two distinct test identities A and B signed in separately, Convex private notes                                                             | A creates/edits/lists a note; B cannot list, update or delete A's note and gets the same not-found/denial shape as a missing ID; A's note survives B's attempt; sign-out prevents further private reads. Capture masked subjects/emails, note IDs, HTTP/Convex result statuses and redacted logs; never capture tokens.                                                                                                                                                                                                                                                                                       |
| B1  | MCP tool cancel/abort                              | UNTESTED/manual | Enabled MCP client/server config, allowlisted slow test tool, audit/ledger configured, staging test token                                   | Start a slow approved tool call, then abort/cancel the client request or browser fetch before completion. Record response status (408 if aborted before submission, or 409 uncertain/conflict after submission), audit outcome (`aborted`/`uncertain` with executionRef) and ledger state. Confirm no automatic retry, no duplicate remote execution, and that a follow-up call is blocked or explicitly reconciled until remote state is inspected. Capture tool alias/name, executionRef, redacted logs and remote test-server log.                                                                         |
| C1  | Webhook duplicate delivery (idempotent)            | UNTESTED/manual | Product webhook route with durable event dedupe + order transition; DOKU sandbox credentials; signed sandbox notification or sandbox replay | Send the same valid notification twice including concurrently. Both requests return 2xx after durable acceptance (or duplicate returns success) and effects (order transition, fulfillment trigger, email enqueue) happen exactly once. Capture event/request IDs, invoice/order ID, statuses and dedupe/ledger record; verify one fulfillment/email attempt.                                                                                                                                                                                                                                                 |
| C2  | Webhook out-of-order and delayed retry             | UNTESTED/manual | Same as C1, product state machine covering SUCCESS/FAILED transitions                                                                       | Send a valid SUCCESS notification, then a valid FAILED notification for the same order after it; paid/completed status remains terminal and is not downgraded or reversed. Send a delayed retry outside five minutes; signature remains valid and dedupe does not create a second effect. Verify unknown invoice and amount/currency mismatch are not fulfilled. Capture event order, timestamps, order status before/after, status codes and redacted logs.                                                                                                                                                  |
| D1  | DOKU signed checkout and server-side amount        | UNTESTED/manual | Sandbox merchant with BCA VA/QRIS enabled; product persists order/attempt before external call; staging webhook route                       | Buyer starts checkout; server selects price/currency and callback URL. Verify outbound DOKU request has fixed sandbox host, valid non-SNAP HMAC-SHA256 signature over exact serialized body/target, persisted `Request-Id`/invoice/amount, no browser-provided amount. Hosted URL is on expected sandbox host; retrying with same persisted attempt reuses ID. Capture order ID, invoice (masked if needed), attempt/request ID, provider reference (redacted where appropriate), status and redacted logs; no secret keys.                                                                                   |
| D2  | DOKU signature and amount mismatch rejection       | UNTESTED/manual | Same as D1; sandbox notification plus controlled tampered/mismatched notifications signed with sandbox key or test fixture                  | Valid signature + matching stored invoice/amount/currency/provider fulfills only the matching verified order. Invalid signature, wrong merchant/client ID, wrong path, unknown invoice, amount mismatch and currency mismatch are rejected/ignored with no fulfillment or terminal paid transition. Capture notification `Request-Id`, invoice/order ID, HTTP status/verification result, order state and redacted logs.                                                                                                                                                                                      |
| E1  | E-mail retry and idempotency                       | UNTESTED/manual | Product outbox/delivery record; Resend test key/verified sending domain or Cloudflare Email Sending test destination; staging app           | Trigger email for a synthetic order/delivery. On mocked/real provider timeout, 5xx or 429, preserve the same logical delivery ID/idempotency key and immutable payload; reconcile unknown outcome before retrying; verify provider logs/IDs show no duplicate send for same key. Same-key/different-payload is corrected, not blindly re-keyed; Resend 24h retention and Cloudflare one-attempt/no-idempotency-header behavior acknowledged. Capture delivery ID, idempotency key, provider message ID(s), statuses, redacted retry logs and test recipient inbox result separately from provider acceptance. |

### Evidence to capture

For every executed staging row capture, stored with the acceptance record and not in
source/logs committed to the repo:

- Commit SHA, staging origin, environment name, Convex deployment identifier/version,
  timestamp in UTC, browser/client and operator initials.
- HTTP status codes and short response summaries; redact cookies, `Authorization`,
  API keys, session values, full provider payloads and unnecessary personal data.
- Correlation identifiers: order/invoice ID, checkout attempt/`Request-Id`, provider
  reference/message ID (mask if sensitive), webhook event ID, email idempotency key,
  masked Convex subject, MCP executionRef/audit event ID.
- Redacted application/staging logs around each event (confirm no raw secrets or
  tokens leaked), and redacted provider sandbox dashboard entries where applicable.
- For failures, exact error/status and the smallest reproduction detail; mark the row
  `FAIL` or `BLOCKED` rather than inferred pass.

### Rollback and safety

1. Confirm staging-only credentials, data and callback URLs before each row. Never
   use live merchant credentials, real customer data or production webhooks.
2. If a test causes an unintended sandbox charge, fulfillment, email or MCP side
   effect, stop the sequence, preserve operation/event IDs and provider dashboard
   records, and reconcile with the provider. Do not delete evidence.
3. Turn off the affected staging capability flags (`PAYMENTS_ENABLED=false`,
   `EMAIL_ENABLED=false`, `MCP_CLIENT_ENABLED=false`, `AUTH_ENABLED=false` as
   appropriate) while investigating.
4. Roll back the staging frontend to the known-good commit/image. Check Convex
   schema/function compatibility before rolling back functions; data migrations need
   a separate recovery plan. Frontend rollback does not undo external payments,
   emails or remote MCP execution; reconcile uncertain outcomes using preserved IDs.
5. After acceptance, remove temporary test users/notes, test allowlists/tools, staging
   webhook registrations and ephemeral sandbox keys; confirm no secrets or staging
   logs were committed.

### Sandbox-dependent items

Real staging acceptance cannot be completed with unit mocks alone. It requires the
following external sandboxes/accounts, none of which were used in this change:

- Google OAuth test client/test users (or WorkOS staging environment) and a staging
  Convex deployment with matching `AUTH_CLIENT_ID`.
- DOKU sandbox merchant enabled for BCA VA/QRIS, sandbox API keys and notification
  delivery/retry behavior.
- Resend verified-domain/test key or Cloudflare Email Sending account/token and
  verified test destination.
- A controlled remote MCP test server for cancellation and duplicate-execution checks.
- A staging deployment with HTTPS, durable product order/webhook/outbox state and
  staging-only secrets.

## Optional CI wiring

1. `package.json` already provides `test:load`.
2. CI or a release smoke job (optional): start an isolated `node build` on
   `127.0.0.1:4199` with the same disabled-capability environment as
   `scripts/smoke-node.mjs`, wait for readiness, then run `node scripts/load-smoke.mjs`.
   Do not run it against a shared or deployed origin.
3. Documentation/README links: point operators to this guide and keep
   `docs/performance.md` for browser/JS/Lighthouse budgets; the load smoke is a local
   loopback signal only.
4. No new environment variables are required by the app runtime. The optional
   `LOAD_SMOKE_*` variables only configure the script; never put secrets in them or
   commit staging credentials.
