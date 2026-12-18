# Operations and recovery

This is the staging operations runbook for the starter: request observability, redaction,
SLO/alert suggestions, schema migration safety, backup/restore procedure and deployment
rollback. It builds on [deployment](deployment.md), [security headers](security-headers.md),
[auth](auth.md), [Convex best practices](convex-best-practices.md), [scaling limits](scaling.md)
and [performance and telemetry](performance.md).

The repository contains no production credentials, provider snapshots, alert routes or
live services. Real backups, restores and rollbacks require the product's provider
accounts, credentials in a secret manager and an operator with authority for that
environment. Nothing in this document authorizes touching production data.

## Scope and ownership

- [src/lib/server/observability/index.ts](../src/lib/server/observability/index.ts) is a
  pure, dependency-free request-event allowlist and bounded sink dispatcher.
- [src/hooks.server.ts](../src/hooks.server.ts) owns request correlation (`requestId`) and
  security headers. The parent integration applies the wiring snippet below after the
  response is resolved; this module does not edit hooks.
- Convex is the only application database (`src/convex/schema.ts` and `src/convex/notes.ts`).
  SvelteKit and the Rust service are stateless in this template; any product-added
  storage or uploads add their own backup scope.
- Staging and production use separate Convex projects, deploy keys, origins and secrets.
  Never use a production key for staging or verification.
- Record the product's operations owner, on-call contact, provider projects, RPO/RTO and
  backup retention in the product PRD instead of inventing names here.

## Request observability

### Event contract and allowlist

Every sink receives a rebuilt event containing only these fields:

| Field        | Rule                                                                                                                                                                                                                                                    |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `routeId`    | Matched SvelteKit route ID pattern such as `/apps/[slug]` (allowed characters `[A-Za-z0-9._~()[\]-]`, at most 128 characters, no `.`/`..` segments), or `(unmatched)` when `event.route.id` is `null`/`undefined`. Invalid values drop the event.       |
| `buildId`    | Deterministic build identity, currently `templateVersion` from [src/lib/version.ts](../src/lib/version.ts) (`version.json` / `package.json`, for example `1.0.0`). Pattern `[A-Za-z0-9][A-Za-z0-9._+-]{0,63}`. No new environment variable is required. |
| `durationMs` | Finite non-negative number, rounded to whole milliseconds and clamped to `0..86,400,000`. Invalid values drop the event.                                                                                                                                |
| `status`     | Integer HTTP status in `100..599`. Invalid values drop the event.                                                                                                                                                                                       |
| `requestId`  | Server-created correlation ID (`[A-Za-z0-9_-]{1,64}`; currently a UUID v4 from `hooks.server.ts`).                                                                                                                                                      |
| `method`     | Optional allowlisted HTTP method: `GET`, `HEAD`, `POST`, `PUT`, `PATCH`, `DELETE` or `OPTIONS`. Missing or unknown methods are omitted.                                                                                                                 |

Fields are rebuilt in a fixed order and unknown keys are never copied. Passing a URL,
query string, headers, cookies, body, token, email or raw `Error` alongside valid fields
cannot leak them into the event.

### Dispatcher, sinks and retention limits

`createObservabilityDispatcher({ sink, timeoutMs?, maxInFlight?, onDrop? })` returns:

| Method          | Behavior                                                                                                                                                |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `record(input)` | Validates/sanitizes synchronously and schedules delivery without waiting for the sink. Returns `true` when accepted for delivery, `false` when dropped. |
| `flush()`       | Resolves when every in-flight delivery has settled or timed out. Useful in tests and graceful shutdown; each delivery is bounded by `timeoutMs`.        |
| `stats()`       | Returns `{ accepted, delivered, dropped, inFlight }`. `dropped` includes invalid input, overflow, sink rejection/throw and timeout.                     |

- Defaults: `timeoutMs = 250` ms (bounded to `1..5000`), `maxInFlight = 16` (validated
  `1..1024`). Invalid configuration throws at setup time, not during a request.
- A synchronous sink throw, rejected promise, malformed thenable or timeout is caught and
  counted as dropped; it never rejects a request and never writes to the console from the
  library. `onDrop` receives only `'invalid' | 'overflow' | 'rejected' | 'timeout'`, never
  an error object or payload; a throwing `onDrop` is also swallowed.
- There is no unbounded queue or retry buffer: when `maxInFlight` deliveries are pending,
  new events are dropped immediately and the request continues. A slow sink can occupy at
  most `maxInFlight` slots for at most `timeoutMs` each.
- Built-in sinks:
  - `createNoopEventSink()` discards events (silent default for tests or disabled logging).
  - `createConsoleEventSink({ write? })` writes one JSON line per event via `console.info`
    (or the injected writer). It serializes only the sanitized allowlist.
  - `createMemoryEventSink({ maxEvents? })` is a bounded in-memory ring (default 256
    events, oldest dropped) with `snapshot()` copies and `clear()`. It is for tests and
    single-process diagnostics only, is lost on restart and must not be treated as durable
    retention.
- Retention and sampling are operator-owned. Platform logs retain console lines according
  to the host's log retention; external sinks must define their own bounded buffer,
  retention, access control and PII review before forwarding events. High-volume routes
  can be sampled at the sink/exporter without changing the event contract.

### Hook wiring (parent integration)

Apply after `resolve` and security headers, with `buildId` taken from the deterministic
package version (no new environment variable):

```ts
import {
	createConsoleEventSink,
	createObservabilityDispatcher
} from '#lib/server/observability/index.ts';
import { templateVersion } from '#lib/version.ts';

const requestEvents = createObservabilityDispatcher({
	sink: createConsoleEventSink(),
	timeoutMs: 250,
	maxInFlight: 16
});

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.requestId = crypto.randomUUID();
	const startedAt = performance.now();
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%app.locale%', appConfig.locale)
	});
	applySecurityHeaders(response.headers, {
		pathname: event.url.pathname,
		protocol: event.url.protocol,
		hostname: event.url.hostname,
		requestId: event.locals.requestId,
		config: resolveSecurityHeadersConfig({ ...privateEnv, ...publicEnv })
	});
	requestEvents.record({
		routeId: event.route.id,
		buildId: templateVersion,
		durationMs: performance.now() - startedAt,
		status: response.status,
		requestId: event.locals.requestId,
		method: event.request.method
	});
	return response;
};
```

Swap `createConsoleEventSink()` for `createNoopEventSink()` when output should be silent,
or pass a product sink implementing `{ kind, record(event) }`. Keep `handleError` logging
correlation fields only (request ID, status, method, route), never the raw exception.
The request event is recorded after the response resolves; if `resolve` throws, the
existing `handleError` path records the correlation ID. `method` and `routeId` are
validated by the dispatcher, so `null` route IDs become `(unmatched)`.

### Redaction rules

Redaction is allowlist reconstruction, not regex-scrubbing free-form logs.

Never log or forward:

- Query strings, fragments, concrete URL paths/path parameters, referrers or full URLs.
- Request or response bodies, form fields, JSON payloads, AI prompts/completions, file
  contents or uploaded data.
- Headers, cookies, `Authorization`, `Cookie`, `Set-Cookie`, session IDs or CSRF/state
  values.
- Credentials and tokens: provider API keys, OAuth authorization codes, PKCE verifiers,
  state/nonce values, access/ID/refresh tokens, Convex deploy keys, operator/MCP bearer
  tokens, webhook secrets or session secrets.
- PII or user identifiers: email addresses, names, IP addresses, user agents, device IDs
  or exact account IDs. `requestId` is a random server correlation value, not a user ID.
- Raw error objects, stack traces, upstream provider error bodies or exception messages;
  they can include credentials or request payloads. Correlate failures with `requestId`
  (also returned in the generic 500 payload as `id`) and allowlisted fields only.

`POST /api/csp-report` accepts a bounded body and never logs or stores its contents.
Request events for that route contain only the route ID, status, duration, method,
request ID and build ID. If the host, proxy or a third-party log pipeline captures URLs,
headers or bodies, configure its redaction/access logging separately; application-level
redaction does not control ingress logs. Do not paste raw logs, tokens or provider
responses into incident tickets or chat.

## SLOs, alerts and Web Vitals

These are suggested starting points for staging and production; calibrate thresholds
with real traffic and write the agreed targets into the product PRD. No alert routing
or monitoring credentials are included in the starter.

| Signal                     | Suggested objective                                                                                             | Measurement source                                                                                                                                         | Alert suggestion                                                                                                                             |
| -------------------------- | --------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Availability               | 99.9% of requests non-5xx per rolling 30 days (production); staging can use a looser target.                    | Observability events (`status < 500`) or edge access logs; synthetic checks for `/` and `/guide`.                                                          | Page when 5xx ratio exceeds 2% for 5 minutes or a synthetic check fails 2–3 consecutive probes; ticket on slower burn.                       |
| Request latency            | Suggested p95 under 500 ms for non-streaming HTML/API/JSON routes; exclude or split streaming `/api/ai/chat`.   | `durationMs` grouped by `routeId` and `method` from the injected sink/exporter.                                                                            | Ticket when p95 exceeds the agreed baseline by 50% for 15 minutes; page if p99 stays above 2 s or availability drops.                        |
| Error rate                 | 5xx rate below 1%; track 4xx separately because auth 401/403 and validation 400 are expected.                   | Observability `status` buckets; `handleError` correlation logs; `/api/backend/health` 502s.                                                                | Page on >1% 5xx for 5 minutes or a sustained spike in 5xx on one route; alert on `/api/backend/health` failures.                             |
| Rust API health            | `/api/backend/health` returns 200 when `RUST_API_URL` is configured; `/health` returns expected build metadata. | Synthetic probe of `/api/backend/health` and direct Rust `/health`; 502 count from request events.                                                         | Page when direct `/health` fails or `/api/backend/health` 502 ratio >1% for 5 minutes; check Rust service separately.                        |
| Web Vitals (field p75)     | Good thresholds: LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1 at p75.                                                | Opt-in `web-vitals` reporter samples (`LCP`, `INP`, `CLS`) aggregated by a real-user collector; see [performance.md](performance.md#lab-versus-field-p75). | Alert when p75 is `poor` for 24 hours or degrades for a rolling 7-day window with enough samples per route/device; split mobile and desktop. |
| Observability drops (opt.) | Sink delivery drops below 1% over 15 minutes.                                                                   | Custom sink/exporter built from dispatcher `stats()` or `onDrop` calls.                                                                                    | Ticket on elevated timeout/overflow/rejected drops; never page from a request path because drops are isolated.                               |

Field Web Vitals require enabling the opt-in reporter (`PUBLIC_PERF_VITALS_ENABLED=true`)
and a product-owned collector; the default is off and sends nothing. The sanitized
reporter fields and collector caveats are documented in
[performance.md](performance.md#opt-in-web-vitals-collection). Lab budgets or Lighthouse
scores are **not** field p75. `PUBLIC_POSTHOG_ENABLED` is also opt-in and only captures
pageviews when configured; do not assume PostHog or any RUM data exists in a fresh clone.
Alert notifications must go through the product's existing notification/secret channels,
not hardcoded webhooks or credentials in this repository.

## Schema migrations safety

Convex is the source of truth. A frontend, Rust or Convex function rollback does not undo
changes already written to the database.

1. Before migrating, take and verify a backup using the product's provider procedure
   below. Record the current schema version, backup ID and restore test result.
2. Evolve the schema in **expand → deploy compatible code → backfill → contract** order:
   widen validation/fields first, deploy code that reads both old and new shapes, update
   existing rows in bounded batches, verify a representative populated dataset, then
   tighten validators or remove obsolete fields only after the rollback window.
3. Never clear tables, delete columns or replace production data merely to make schema
   deployment pass validation. Keep `notes` ownership checks (`identity.tokenIdentifier`)
   and indexed bounded reads intact; do not expose owner IDs through APIs.
4. Deploy and test on an isolated staging Convex project with representative data before
   production. Generate Convex types with `bun run convex:codegen` after selecting a
   development deployment; commit generated files and never edit them by hand.
5. Make each migration phase independently rollback-safe:
   - Expanded schema/backfill: old code remains compatible; rollback frontend/Rust or
     functions without reverting the widened schema.
   - Contract/removal: only after all deployed consumers use the new shape and the
     rollback window has closed. If already applied, rollback requires a verified data
     restore or a new forward migration, not just an old code deploy.
6. Keep a version marker in backups and note schema compatibility before restoring an
   older backup. A backup from an older schema may need forward migration before current
   code can read it. Provider identity changes also change `tokenIdentifier`; follow the
   migration limits in [auth.md](auth.md) and verify ownership mapping after any restore.
7. Checkout `src/convex/schema.ts` and every affected function together, run the focused
   backend checks/tests owned by the change, and confirm staging reads/writes plus
   cross-owner denial before production rollout.

## Backup and restore

### Real production backups (out of scope here)

Real production backup/restore requires provider snapshots or exports and credentials.
Decide with the product owner:

- **Scope:** the Convex deployment (all product tables, including notes and any
  product-added tables) plus any product-owned external storage/uploads or integrations.
  SvelteKit and the Rust service are stateless and need only deployable artifacts; do not
  back up secrets in the same set unless the secret manager explicitly requires it.
- **RPO/RTO:** backup frequency, acceptable data loss, restore time, retention period and
  who can authorize a restore. Record these in the product PRD.
- **Provider mechanism:** use Convex's supported backup/export or the hosting provider's
  consistent snapshot facility with credentials stored in the environment's secret
  manager. This template cannot provision snapshots, backup buckets, KMS keys or
  cross-region copies.
- **Protection:** encrypt backups at rest and in transit, restrict restore access, keep
  staging and production backups separate, and never commit backups or credentials.

A backup set (synthetic reference format used by the drill) contains:

- `manifest.json` with `format: "starter-recovery-backup"`, `schemaVersion`, `createdAt`,
  `owner: { ownerId, tenantId }` and `files: [{ path, bytes, sha256 }]`.
- `metadata/schema.json`: schema version marker consistent with the manifest.
- `metadata/ownership.json`: ownership/tenant metadata and bounded ACL entries consistent
  with the manifest owner.
- `data/*`: application JSON/binary data files referenced by the manifest with sizes and
  lowercase hex SHA-256 integrity hashes.

Paths must be relative, canonical POSIX paths under the backup root (no absolute paths,
backslashes, `..`, `.` segments or symlinks). The exact provider format may differ, but
the same invariants apply: schema marker, ownership metadata, manifest, integrity hashes
and path safety.

### Restore procedure

1. Declare the incident/change and obtain authorization for the target environment;
   preserve the failed state and logs (correlation IDs only, per redaction rules) for
   diagnosis. Freeze writes if the product requires a point-in-time cutover.
2. Select the backup ID and verify its schema version against the target code. If the
   backup is older, run the planned migration on the restored copy, not on live data.
3. **Never restore over live data in place.** Restore into a new isolated directory,
   project or database first, using credentials from the secret manager.
4. Validate the manifest, schema marker, ownership metadata, path safety and every
   SHA-256/size hash **before** loading or writing restored data. Reject missing metadata,
   unsupported schema versions, corrupted files and unsafe paths with actionable errors.
5. Restore to an empty target only. Refuse overwriting existing files and leave any
   pre-existing target untouched on failure.
6. Verify byte-for-byte file integrity, JSON-equivalence for JSON data and preserved
   ownership/ACL metadata. Re-run application checks: auth sign-in, create/edit/delete a
   private note, confirm a second account cannot read it, `/api/backend/health`, public
   routes and observability events.
7. Switch traffic or promote the restored environment only after verification, then
   monitor errors, latency and logs. Keep the original backup until retention expires;
   remove temporary restored copies containing data when done.
8. Record the backup ID, restore start/end time, verification evidence, traffic switch
   and follow-up actions. If restore fails, keep traffic on the unaffected environment;
   do not delete the original backup.

### Synthetic recovery drill

Run the safe, dependency-light drill directly or through the package script (parent adds
`"test:recovery": "node scripts/recovery-drill.mjs"`):

```sh
node scripts/recovery-drill.mjs
node scripts/recovery-drill.mjs --keep
node scripts/recovery-drill.mjs --help
# Once the package script is present:
bun run test:recovery
```

The drill uses only `node:` builtins and creates a fresh `starter-recovery-drill-*` temp
directory under the OS temp directory. It never reads environment credentials, network
services or real backups. It creates a synthetic backup set (5 files: schema marker,
ownership metadata, JSON notes/settings, binary payload and manifest), validates schema,
ownership and hashes, restores into a new target, and asserts byte-for-byte and JSON
equality plus preserved ownership and file list. Negative checks confirm nonzero failure
with actionable messages for corrupted bytes/hash mismatch, missing manifest, missing
ownership metadata, missing backup file, wrong schema version, schema marker mismatch,
ownership mismatch, path traversal/absolute/backslash entries and overwrite refusal for
non-empty targets. The temp directory is removed in `finally` unless `--keep` is passed,
in which case the kept path is printed for inspection.

The drill proves the synthetic validate/restore logic and failure handling only. It does
not prove real Convex provider snapshots, encryption/KMS, production data volume or
restore time, network credentials, access control or cross-region recovery.

## Rollback runbook (staging, production needs change approval)

### Preconditions

- Confirm the target environment and identity (staging project/key versus production).
  Staging and production must use separate Convex projects, deploy keys, origins and
  secrets. Never copy production credentials into staging.
- Record the current revision (git SHA), deployed build version (`version.json` /
  `/health` / Convex `starter.status`), affected routes, first-failure time and sample
  `requestId`s. Keep raw secrets and user payloads out of the incident record.
- Identify the last known-good frontend build, Rust image/binary and Convex functions
  deployment that are compatible with the **current** database schema.
- Freeze unrelated deployments and migrations during the rollback window. In staging,
  perform the drill within the authorized staging environment; in production, require
  explicit change/incident approval and follow the product's provider runbooks.

### 1. Frontend rollback

- **Vercel:** promote or redeploy the last known-good deployment in the Vercel project
  (dashboard or provider CLI) or redeploy the previous commit with `bun run verify`.
  Confirm `PUBLIC_CONVEX_URL` still points to the intended staging/production Convex
  deployment and `PUBLIC_SITE_URL` matches the public origin.
- **Node / Docker / Cloud Run:** deploy the previous known-good image digest, or rebuild
  the previous commit with `DEPLOY_TARGET=node bun run build`. Keep runtime variables
  `ORIGIN`, `PUBLIC_SITE_URL`, `PUBLIC_CONVEX_URL`, `RUST_API_URL` and auth/provider
  secrets host-managed; do not bake them into the image. Roll back the service revision
  or container revision and verify `/`, `/guide`, `/robots.txt`, `/sitemap.xml`, headers
  (`X-Request-Id`, configured CSP/HSTS) and `/api/backend/health` when configured.
- **Cloudflare Workers:** roll back or deploy the previous Worker version using the
  provider dashboard/CLI, rebuilding the previous commit with
  `DEPLOY_TARGET=cloudflare bun run build` if needed. Verify production bindings (not the
  `starter-smoke` fixture mode, which must never be deployed) and run the Cloudflare smoke
  checks from [deployment.md](deployment.md#cloudflare-workers).
- After frontend rollback, verify pages, navigation, metadata, auth login when enabled
  and notes owner isolation. If the frontend rollback is incompatible with a schema
  already deployed, do not force it; proceed to the compatible backend/restore path.

### 2. Rust service rollback

The Rust/Axum service is stateless in this template (`/health` only), so rollback is a
binary/image swap:

```sh
git checkout <last-known-good-sha>
cargo build --locked --release --manifest-path backend/Cargo.toml
RUST_BIND=127.0.0.1:8788 backend/target/release/starter-api
```

Or redeploy the previous container/service revision. Verify direct `GET /health` returns
`{ ok: true, stack: "Rust + Axum", version: "<expected>" }` and that SvelteKit's
`GET /api/backend/health` returns 200 with the same schema. Keep `RUST_API_URL` pointing
to the intended service. If a product adds Rust endpoints or payload contracts, check
frontend/Rust compatibility before switching traffic; roll back both sides to a matching
pair if necessary. No database restore is needed for a Rust-only rollback.

### 3. Convex functions and schema rollback

- Deploy Convex functions only with the environment's own deploy key. For linked
  deployments, `bun run build:deploy` runs the offline gate and then `convex deploy` with
  the selected environment mapping ([deployment.md](deployment.md#web-and-convex-deployment));
  for standalone Node hosts, deploy Convex independently and update `PUBLIC_CONVEX_URL`
  only if the deployment changes.
- Rollback functions by deploying the previous commit's `src/convex/` functions after
  confirming they are valid against the **current** schema and existing data. Never point
  staging at production or use production keys in CI.
- Do not clear tables or replace production data to make an old function deploy pass.
  If a schema contract/removal or data migration already ran, code rollback alone cannot
  undo it; use a verified backup restore in an isolated target (above) or a forward
  migration with an approved plan.
- Verify auth config (`AUTH_CLIENT_ID`), private notes CRUD, cross-account denial and
  `starter.status` build metadata after rollback. Preserve operation IDs and reconcile
  uncertain payment/email outcomes; rollback does not undo external side effects.

### Rollback order and verification

1. Capture evidence and freeze deploys/migrations.
2. Roll back the frontend if the defect is in frontend code and it remains compatible
   with the current backend/schema; otherwise roll back the Rust service or Convex
   functions to the matching compatible pair first.
3. Roll back Rust independently if `/health` or backend contracts are failing.
4. Roll back Convex functions only when compatible with live schema/data; otherwise stop
   and use the approved backup/restore plan.
5. Run the post-rollback checks: public routes and metadata, configured security headers,
   auth login if enabled, notes create/read/update/delete and second-account denial,
   `/api/backend/health` and Rust `/health`, expected build version, and one sanitized
   request event with `requestId`, `routeId`, `buildId`, `durationMs`, `status` and
   `method`.
6. Monitor 5xx rate, latency and availability for at least 15–30 minutes, then record
   the timeline, rollback revision/image/backup ID and follow-up. Browser/service-worker
   caches may keep older assets briefly; verify the intended version after reload.

## Tested locally versus requiring real staging or provider access

Tested in this repository without network, servers, cloud accounts or real secrets:

- `tests/observability.test.ts` — allowlisted fields and unknown-key stripping, query/token/
  PII/error redaction, route/status/duration/identifier bounds, injectable memory/noop/
  console/custom sinks, console output safety, sink throw/rejection/malformed-thenable
  isolation, timeout and overflow bounds, `flush()` and drop-reason reporting.
- `scripts/recovery-drill.mjs` (`node --check` plus execution; 21 checks) — synthetic
  temp-dir backup/restore, byte/JSON/ownership verification, corrupted bytes, missing
  manifest/ownership/file, wrong schema version, marker/ownership mismatch, path traversal
  rejection and overwrite safety.
- Documentation links and command names, plus existing focused header/access tests owned
  by other modules are verified by their owners.

**Requires real staging or provider access (not tested here):**

- Applying the hook wiring and observing real request events in a deployed runtime.
- Deploying or rolling back Vercel, Node/Cloud Run, Cloudflare Workers, the Rust service
  or Convex functions against real staging accounts.
- Real Convex/provider backup snapshots, credential handling, encryption/KMS, restore
  duration, production-sized data and multi-region recovery.
- Real Google/WorkOS auth flows, private notes isolation after a real restore, and
  provider/email/payment side effects during rollback.
- Real log/metrics pipelines, alert delivery, dashboards and historical SLO data.
- Field Web Vitals p75 collection with real traffic (requires the opt-in reporter and an
  external collector).
- Load/soak latency, DNS/TLS/domain/custom ingress behavior and production retention or
  compliance approval.
