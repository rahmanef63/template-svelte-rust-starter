# Auth, quotas and scaling limits

This starter separates authentication, authorization and rate limiting. A quota bucket
never grants access and an authenticated principal is not automatically authorized for
another principal's data. The default limiter is process-local; multi-instance products
must bind a shared atomic adapter or the request fails closed.

## Principals and authorization

| Principal               | Authenticated by                                          | Authorized for                                                                                       | Quota scope  |
| ----------------------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------ |
| Signed-in session       | Encrypted OIDC/Better Auth session cookie (`readSession`) | The signed-in identity only; private notes check `tokenIdentifier` ownership on the backend.         | `session`    |
| Operator bearer token   | `CAPABILITY_ACCESS_TOKEN` compared in constant time       | Capability access for a controlled installation (AI chat/config, remote MCP tools), not tenant data. | `operator`   |
| MCP server bearer token | `MCP_SERVER_TOKEN` compared in constant time              | Read-only `starter_status` on `/api/mcp/server`; kept separate from operator and user credentials.   | `mcp-server` |

- Session identity is the stable issuer/subject `tokenIdentifier`, never an editable
  email address. The quota key hashes `tokenIdentifier`; `email` is neither an
  authorization input nor a storage key.
- `requireCapabilityAccess` preserves its existing behavior: non-GET requests require a
  same-origin `Origin`, a valid operator token takes precedence, otherwise a session is
  required, and anonymous requests get `401`. Quota consumption now happens through the
  async quota contract for both operator and session principals.
- The operator token is a deployment-wide capability credential, not a per-user or
  per-role permission. A product with users, teams, roles or administrative actions must
  add an explicit authorization policy and backend ownership/membership checks.
- **Organization/tenant policy is not implemented.** Workspace and settings examples are
  local UI state only. `src/convex/notes.ts` demonstrates single-owner checks. There is no
  tenant membership model, invitation flow, role hierarchy or tenant-scoped quota. Scoped
  rate limits isolate callers but do not enforce data access; add tenant policy before
  offering multi-tenant features.

## Quota contract

`src/lib/server/limits/quota.ts` defines the async contract used by both
`requireCapabilityAccess` and the MCP server status route helper.

- Input: `{ key, limit, windowMs }`, where `key` is a branded `HashedQuotaKey` (64
  lowercase hex characters). `hashQuotaKey(scope, principal)` derives it as
  SHA-256 over a versioned prefix, the scope and the principal. Raw tokens, session
  identities and emails never enter adapter keys, storage keys or logs. Adapters reject
  non-hashed keys with `TypeError`.
- Atomic operation: `QuotaAdapter.consume(input)` checks the fixed window and, when
  allowed, increments the counter in one atomic step. It returns a discriminated result:
  - `{ allowed: true, remaining, resetAt }`
  - `{ allowed: false, remaining: 0, resetAt, retryAfterSeconds }`
  - `resetAt` is Unix milliseconds; `retryAfterSeconds` is a whole number of seconds and
    is at least `1`.
- Defaults are 20 requests per 60,000 ms per scoped principal. The local adapter also
  bounds active buckets (default 1,024) and fails as unavailable when full, matching the
  legacy burst limiter's ceiling.
- `QuotaUnavailableError` signals missing, invalid or failed limiter infrastructure.
  Callers map it to `503`; they must not retry against a local store or count the request
  as allowed.

`src/lib/server/access.ts` exports:

- `consumeRequestLimit(scope, principal)`: hashes the key, resolves the active adapter and
  returns the `QuotaDecision`. Denial is returned normally (useful when a route wants to
  set `Retry-After` from `retryAfterSeconds`); unavailable infrastructure throws.
- `requireRequestLimit(scope, principal)`: calls `consumeRequestLimit`; returns the allowed
  decision, throws HTTP `429` for denial and `503` for unavailable/invalid limiter setup.
- `requireCapabilityAccess(event)`: existing authorization guard, now consuming through
  `requireRequestLimit` for `operator` or `session`.

The MCP status route still uses the legacy sync `consumeBurst` helper until wired. The
exact change for the route owner is in `src/routes/api/mcp/server/+server.ts`: import
`requireRequestLimit` from `#lib/server/access.ts`, remove `consumeBurst`, and replace
`consumeBurst(\`mcp-server:${token}\`);`with`await requireRequestLimit('mcp-server', token);`.
The route handler is already async. That keeps the separate `MCP_SERVER_TOKEN`
authorization while sharing the same quota adapter and hashed-key contract.

`consumeBurst` remains exported for compatibility. It is still a synchronous,
process-local map with its own 20/60,000 ms buckets and is not the distributed contract.

## Local versus shared adapters

| Mode      | Implementation                                  | Persistence              | Multi-instance behavior                                                        |
| --------- | ----------------------------------------------- | ------------------------ | ------------------------------------------------------------------------------ |
| `local`   | `createLocalQuotaAdapter` (async in-memory)     | Lost on restart          | Each process has independent counters; replicas can exceed the intended limit. |
| `shared`  | Product-injected `QuotaAdapter` or provider     | Provider/store dependent | Atomic counters shared through the external store.                             |
| Test mock | `createSharedQuotaMock` in `limits/shared-mock` | Test process memory only | Simulates two app instances sharing one serialized store; **test-only**.       |

- Local mode is appropriate for local development, a single process or a small
  controlled installation. It is not a production multi-instance rate limit.
- The test mock exists only to prove the contract across two simulated app instances.
  It is an in-memory promise-queue fake, not a production shared service, has no network
  or durability, and must never be bound in a deployment.
- No production shared adapter (Redis, Durable Object, SQL, etc.) ships in this starter.
  There is no `fetch` or network client in `src/lib/server/limits/`. A product supplies a
  store client and adapter, and owns its credentials, availability and monitoring.

### Atomicity and clock requirements for a real shared adapter

A production adapter must satisfy these requirements in the external store:

1. **Atomic check-and-increment.** Use one server-side atomic operation per consume, for
   example a Redis Lua script or atomic transaction, an Upstash script, a Durable Object
   single-threaded handler, or a SQL transaction/row-lock upsert. Do not implement
   read-then-write from application code: concurrent instances would lose increments.
2. **Authoritative time.** Compute window creation, `resetAt` and `retryAfterSeconds` from
   the store's server time, not from request-supplied timestamps or individual app
   instances' clocks. Skewed app clocks otherwise split or extend windows. Keep clock
   synchronization within your store's documented bounds.
3. **Expiry and bounded keys.** Give counters a TTL at least as long as the window, purge
   or expire old keys, and bound memory/key count. The default keys are pseudonymous
   SHA-256 digests, not anonymous: still restrict store access and never log raw inputs.
4. **Fail closed.** On store timeout, connection error, misconfiguration or capacity
   exhaustion, reject with `QuotaUnavailableError` (HTTP `503`). Never silently use the
   local adapter, and avoid automatic retries after an uncertain increment unless the
   operation is idempotent; a retry can double-count or mask an outage.
5. **Fixed-window semantics.** The contract is a fixed window: a caller can burst at a
   window boundary. If the product needs smoother limits, keep the same interface but
   implement a sliding-window or token-bucket algorithm in the store and document its
   result fields.
6. **No secrets in diagnostics.** Do not include keys or principals in error messages,
   metrics labels or logs. Adapter `kind` is a diagnostic label only.

## Binding and environment setup

The starter reads the optional private flag `CAPABILITY_QUOTA_MODE`:

| Value            | Behavior                                                                                       |
| ---------------- | ---------------------------------------------------------------------------------------------- |
| unset or `local` | Use the process-local adapter unless a shared binding is injected and no explicit mode is set. |
| `shared`         | Require a bound shared adapter/provider; missing, invalid or failing setup returns `503`.      |
| any other value  | Configuration error; returns `503` rather than falling back to local.                          |

Wiring requirements for the host/integration owner:

- Register `CAPABILITY_QUOTA_MODE: { schema }` in `src/env.ts` and document it in
  `.env.example` / `.env.vercel.example` as a non-secret mode flag. Do not add store
  credentials to template environment examples.
- The starter ships no shared store credentials or network adapter. If a product adds one,
  its private store URL/token/client configuration belongs to that product's own secret
  management and adapter initialization. Never place credentials in `PUBLIC_*` variables,
  code, logs or quota keys.

Startup binding skeleton (product-owned adapter, injected once at server startup, for
example in a server hooks/startup module that runs before requests):

```ts
import { configureQuotaLimiter } from '#lib/server/limits/registry.ts';
import { createYourStoreQuotaAdapter } from '#lib/server/your-product/quota-store.ts';

// The product adapter owns its store client and private credentials.
// The starter provides no production shared adapter or network client.
configureQuotaLimiter({
	mode: 'shared',
	adapter: createYourStoreQuotaAdapter({
		// client: yourStoreClientFromPrivateRuntimeConfig
	})
});
```

`configureQuotaLimiter` also accepts `{ mode: 'local' }` or
`{ mode: 'shared', provider: () => adapter | undefined | Promise<adapter> }`.
A provider that returns `undefined`, throws or returns a non-adapter fails closed with
`503`. `resetQuotaLimiter()` clears the binding and process-local counters and is intended
for tests.

## Rotation and lifecycle

- **Operator token (`CAPABILITY_ACCESS_TOKEN`)**: rotation replaces the configured value.
  Because keys hash the token, the new token gets a new `operator` bucket; the old token
  stops authorizing once the server reloads configuration. Old bucket state expires with
  its window. Rotate a leaked token immediately and update all trusted clients.
- **MCP server token (`MCP_SERVER_TOKEN`)**: rotate independently and update external MCP
  clients. It uses the `mcp-server` scope, so it does not share an operator bucket even if
  values collide. The old token's bucket expires with its window after the route is wired
  to `requireRequestLimit`.
- **Sessions**: application sessions are stateless encrypted cookies. The quota key comes
  from `tokenIdentifier` (issuer + subject), so refresh or a new cookie for the same
  signed-in identity keeps the same bucket. Sign-out clears this browser's cookie but does
  not revoke a copied cookie or other devices; rotating `AUTH_SESSION_SECRET` invalidates
  cookies but does not revoke already-issued provider tokens. There is no global logout,
  account suspension or device revocation in the starter; add revocable server sessions
  and backend authorization checks if required.
- **Auth provider changes**: changing provider/client ID produces a different
  `tokenIdentifier`, creating a new session bucket and requiring sign-in again. Plan
  identity migration as described in [auth.md](auth.md).
- **Quota mode changes**: switching `shared` to `local` loses cross-instance coordination;
  switching `local` to `shared` starts fresh shared counters unless the product migrates
  state. Never switch to `local` in a multi-instance deployment to work around a store
  outage.

## What still requires an external store or product policy

The starter tests prove the contract, local behavior, the test-only shared mock across two
instances, hashed key use, principal isolation, `401`/`429`/`503` behavior and expiration.
They do not prove a deployed multi-instance system. A production multi-instance product
still needs:

- a real atomic shared store adapter and its credentials/config;
- store durability, capacity/TTL policy, timeouts, monitoring and alerting;
- verified clock behavior and concurrency under real network contention or load testing;
- product quota limits (per user, per workspace/tenant, per route or cost-based quotas);
- organization/tenant ownership checks and role policy on the backend;
- revocable session/account policy if global logout or suspension is required.

See [ai-mcp.md](ai-mcp.md) for capability routes, [auth.md](auth.md) for session
identity, and [environment.md](environment.md) for environment variable conventions.
