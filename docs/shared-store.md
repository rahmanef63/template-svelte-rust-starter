# Optional shared store adapter

`src/lib/server/shared-store/` is an opt-in, zero-dependency backend for the existing
quota, MCP ledger and MCP audit contracts. Startup wiring lives in
`src/hooks.server.ts` via `configureSharedStoreFromEnv`; configuration keys are declared
in `src/env.ts` and the environment examples. It is disabled by default: when
`SHARED_STORE_URL` is empty/unset, local modes and their defaults are unchanged. When a
URL is configured (or a shared mode is requested with an invalid/missing binding), shared
mode fails closed with no fallback to process-local adapters.

It speaks a minimal Redis/Valkey HTTP REST protocol using one bounded `EVAL` request per
operation (one key per script). Standard Redis/Valkey does not expose HTTP; products can
use a compatible REST endpoint (for example a self-hosted gateway or a managed
Upstash-compatible endpoint under their own account and credentials). No managed provider
is created, configured or claimed as validated here.

## Configuration

Values are passed explicitly by the caller; reading `process.env` is the caller's job.

| Key / option           | Default     | Meaning                                                                                                |
| ---------------------- | ----------- | ------------------------------------------------------------------------------------------------------ |
| `SHARED_STORE_URL`     | required    | HTTP REST endpoint. HTTPS, or HTTP only on loopback (`localhost`, `127.0.0.1`, `::1`) for local tests. |
| `SHARED_STORE_TOKEN`   | unset       | Optional private bearer token. Never logged, returned in errors or placed in keys.                     |
| `SHARED_STORE_PREFIX`  | `starter`   | Key namespace prefix: lowercase letters, digits, `_` or `-`, up to 64 characters.                      |
| `timeoutMs`            | `5000`      | Whole-request deadline including body read (1–60,000 ms).                                              |
| `maxResponseBytes`     | `65536`     | Maximum response body size (256 B–1 MiB).                                                              |
| `maxQuotaWindowMs`     | `604800000` | Maximum accepted quota fixed window (7 days default; up to 30 days).                                   |
| `leaseMs`              | `30000`     | MCP write claim lease; must stay above the 15 s remote tool deadline.                                  |
| `executionRetentionMs` | `604800000` | Retention TTL for MCP ledger records (default 7 days; must be greater than `leaseMs`; up to 90 days).  |
| `auditRetentionMs`     | `604800000` | Retention TTL for the shared audit list (default 7 days; up to 90 days).                               |
| `maxAuditEvents`       | `512`       | Audit list capacity; oldest events are dropped (1–10,000).                                             |

`fetch` is injectable for tests. Requests use `POST` with an Upstash-compatible command
array `["EVAL", script, "1", key, ...args]`, reject redirects, and accept
`{"result": ...}` or fail closed on errors/malformed payloads:

```ts
import * as privateEnv from '$app/env/private';
import { configureQuotaLimiter } from '#lib/server/limits/registry.ts';
import { configureMcpRuntime } from '#lib/server/mcp/runtime.ts';
import { configureSharedStoreFromEnv } from '#lib/server/shared-store/wiring.ts';

// Actual startup wiring in src/hooks.server.ts:
configureSharedStoreFromEnv(privateEnv, {
	configureQuota: configureQuotaLimiter,
	configureMcp: configureMcpRuntime
});
```

`configureSharedStoreFromEnv` returns `disabled` when `SHARED_STORE_URL` is absent,
`configured` after binding quota + MCP audit/ledger adapters, or `invalid` for an invalid
config (leaves local bindings unbound so shared-mode calls fail closed). `src/env.ts`,
`.env.example` and `.env.vercel.example` declare `SHARED_STORE_URL`,
`SHARED_STORE_TOKEN` and `SHARED_STORE_PREFIX`; see
[environment.md](environment.md). Never use `PUBLIC_*` for the URL or token. The adapter
modules live under `src/lib/server/` and import `node:crypto`; they are server-only.

## Contracts implemented

### Quota (`createSharedQuotaAdapter`)

Implements `QuotaAdapter.consume({ key, limit, windowMs })` with one key
`<prefix>:quota:<hashed key>`. One Lua script reads Redis `TIME` for authoritative time,
checks/increments the fixed-window `count:resetAt` value atomically, sets
`PEXPIREAT resetAt`, and returns `allowed`/`denied` with `remaining`, `resetAt` and
`retryAfterSeconds` matching the existing contract. Raw principals never enter keys,
payloads or errors. Store failures, malformed records, non-2xx responses, timeouts and
oversized responses throw `QuotaUnavailableError`; there is no local fallback. Active
keys are bounded by TTL expiry; unlike the local adapter there is no global `maxBuckets`
counter, so use store memory policy/monitoring for cardinality limits.

### MCP execution ledger (`createSharedExecutionLedger`)

Implements the `McpExecutionLedger` method shapes with a strict shared finish extension and
a `read` helper:

- `begin(input)` atomically stores one record at `<prefix>:mcp:ledger:<execution key>`
  with `v`, `key`, `principalId`, `connection`, `tool`, `status`, `updatedAt`,
  `leaseExpiresAt` and a random per-claim `leaseToken`. `executionRef` remains the first
  16 hex characters of the digest. Existing records with a different owner/connection/tool
  fail closed as identity mismatch; `submitted` returns `conflict`, `succeeded` returns
  `duplicate`, and `uncertain` returns `uncertain` (never an automatic retry). The digest
  still comes from the unchanged `createExecutionKey` canonical JSON implementation.
- **`leaseToken` is mandatory for shared finish calls.** `complete(key, { leaseToken })`,
  `markUncertain(key, reasonCode, { leaseToken })` and `cancel(key, { leaseToken })` must
  receive the exact non-empty `leaseToken` returned by that claim's `begin()`. Missing or
  empty token rejects in the TypeScript adapter with `McpRuntimeUnavailableError` before
  any store request; a wrong or stale token rejects atomically in the Lua script (the Lua
  script explicitly refuses empty/missing tokens and has no empty-token fallback). Tokens
  from a cancelled claim are stale after the digest is claimed again and fail closed with
  the new claim's token. The record keeps its `leaseToken` through finish/uncertain
  transitions while retained so matching idempotent finishes stay distinguishable; `read`
  never returns it.
  - The local memory ledger and the `McpExecutionLedger` interface are unchanged. For
    structural compatibility with that interface, the shared methods keep the second
    `options` parameter optional at the type level, but the shared runtime always refuses
    calls without `options.leaseToken`; `SharedFinishOptions` requires `leaseToken`.
    `executeRemoteTool` in `src/lib/server/mcp/client.ts` retains the `leaseToken`
    returned by `begin()` and forwards it to `complete`, `markUncertain` and `cancel` on
    shared or lease-aware ledgers while keeping local memory-ledger calls compatible.
- Finish transitions (all after the mandatory token/identity check): `complete` only
  transitions an active `submitted` record to `succeeded` (idempotent with the matching
  token on `succeeded`; refuses `uncertain`); `markUncertain` keeps `succeeded` as a no-op
  and otherwise records `uncertain`; `cancel` deletes only an active `submitted` claim and
  otherwise returns unchanged. A finish after the lease expires transitions the record to
  `uncertain` (`reasonCode: 'lease-expired'`) and fails closed; a later `complete` still
  observes `uncertain` and never turns it into `succeeded`. Store/HTTP errors during finish
  fail closed and leave the record unchanged so the legitimate token can be retried.
- Crash/restart: a submitted record whose lease expired is converted to `uncertain` on the
  next `begin`/finish/cancel instead of being handed out again. Records carry a bounded
  retention TTL (`executionRetentionMs`, default 7 days) so storage is bounded; after that
  idempotency window expires the digest can be claimed again with a new token. Choose
  retention relative to your audit/idempotency requirements.
- `read(key)` returns a sanitized record (never returns the stored lease token) or `null`
  and fails closed on malformed stored data.

### Retention, eviction and durability

Ledger idempotency depends on the record key surviving until its retention TTL
(`executionRetentionMs`, default 7 days) or until an explicit product resolution policy
removes it. **Never enable eviction (`maxmemory-policy` such as `allkeys-lru`,
`allkeys-lfu`, `allkeys-random`, `volatile-lru`, `volatile-lfu`, `volatile-random`,
`volatile-ttl`) on a Redis/Valkey deployment storing ledger/idempotency keys, and never
rely on eviction for cleanup.** If a record is evicted (or flushed/lost) before retention,
the digest disappears and a replay can be claimed as `started` again, losing
duplicate/uncertain protection and potentially repeating a remote mutation. Use a durable
store with `maxmemory-policy noeviction` (and sufficient memory/monitoring so writes do not
fail), durable persistence such as AOF/RDB or a replicated durable managed store, and do
not share the namespace with evicting caches. The adapter fails closed on Redis write
errors/timeouts; the same eviction caution applies to quota counters (eviction resets
limits) and audit lists (eviction drops audit records).

### MCP audit sink (`createSharedAuditSink`)

Implements `McpAuditEventSink.record(event)` using the existing
`sanitizeMcpAuditEvent` allowlist before encoding; extra caller fields such as arguments,
tokens or headers are stripped before any network request. Events are appended to one
list `<prefix>:mcp:audit` with `RPUSH`, trimmed to `maxAuditEvents` with `LTRIM`, and
expired with `PEXPIRE auditRetentionMs`. Invalid events throw `TypeError` before network
access; store failures and malformed snapshots throw `McpRuntimeUnavailableError`.
`snapshot(limit?)` is a bounded diagnostics/contract-test helper that sanitizes stored
records again.

## Local Redis HTTP bridge fixture and tests

Unit tests use injected `fetch` stubs and run without a datastore:

```sh
./node_modules/.bin/vitest run tests/shared-store.test.ts
```

Real datastore contract tests use the local fixture bridge
`tests/shared-store-redis-bridge.mjs` (test-only, accepts only one-key `EVAL`, optional
`BRIDGE_TOKEN` bearer check) against a real Redis/Valkey server. With Docker:

```sh
docker run --rm -d --name starter-shared-store-redis \
	-p 127.0.0.1:6379:6379 redis:7.4-alpine
REDIS_URL=redis://127.0.0.1:6379 BRIDGE_PORT=8791 BRIDGE_TOKEN=synthetic-test-token \
	node tests/shared-store-redis-bridge.mjs
SHARED_STORE_URL=http://127.0.0.1:8791 \
SHARED_STORE_TOKEN=synthetic-test-token \
SHARED_STORE_PREFIX=shared-store-test \
	bun tests/shared-store.integration.ts
docker stop starter-shared-store-redis
```

Alternatively, let the integration script start the bridge itself from a running local
Redis:

```sh
SHARED_STORE_REDIS_URL=redis://127.0.0.1:6379 \
SHARED_STORE_PREFIX=shared-store-test \
	bun tests/shared-store.integration.ts
```

The integration script spawns independent worker processes (`tests/shared-store.worker.ts`)
using the real adapter modules and covers: cross-process quota races and real-time window
expiry; duplicate claims, owner/tool/argument digest separation and cross-process finish;
missing/empty token rejection, wrong token, stale token after cancel plus reclaim,
cancel-before-submit, uncertain never retried and strict finishes; complete after lease
expiry staying `uncertain`, crash/restart lease expiry, retention TTL cleanup; finish
backend errors through the application path against real Redis (HTTP 401 wrong bridge token
and unreachable endpoint) leaving claims unchanged; cross-process audit redaction/bounds;
and fail-closed invalid config and wrong token without fallback.

The worker also runs `executeRemoteTool` end-to-end with the real shared ledger and audit
sink plus an isolated loopback-only MCP protocol stub (no real network or provider calls),
counting `tools/call` dispatches per process:

- Parallel and independent-process identical writes (same canonical arguments) dispatch
  the remote `tools/call` exactly once; other callers fail with `conflict`, and replay
  after success fails with `duplicate` without dispatching. Same-process parallel calls
  use the same shared claim.
- A finish backend failure after a successful remote dispatch (injected HTTP 401 on the
  `complete` Lua request, or a wrong finish token) makes `executeRemoteTool` record audit
  `uncertain` with `ledger-complete-failed` and throw `McpRuntimeUnavailableError`; the
  shared ledger record remains `submitted` (the client does not mark it uncertain on finish
  failure). Immediate replay from another process fails with `conflict` and no dispatch;
  after the lease expires, replay fails with `uncertain` and no dispatch while the record
  is converted to `uncertain`/`lease-expired`.
- A `complete` after the lease expired during an in-flight remote call leaves the record
  `uncertain`/`lease-expired`, audits `uncertain`/`ledger-complete-failed`, throws
  `McpRuntimeUnavailableError`, and replay returns `uncertain` without redispatch.
- Abort before `tools/call` cancels the shared claim with the lease token (record removed)
  and a later identical call can claim and dispatch once; remote transport failure marks
  the record `uncertain` via `markUncertain` with the lease token, audits `uncertain`, and
  replay from another process fails `uncertain` without redispatch.

The fixture bridge and tests are local/test-only; they do not validate a managed provider,
network outage behavior beyond local refusal/timeout, or production store
hardening/eviction behavior.
