# Performance and telemetry

This guide covers three separate signals:

1. Per-route initial JavaScript transfer budgets measured in headless Chromium against the
   built Node app.
2. Opt-in field Web Vitals (LCP, INP, CLS) collection through `web-vitals` with
   sanitized callback output and no default network traffic, plus the opt-in RUM
   pipeline (`initVitalsPipeline` → `POST /api/vitals` → pluggable sink / offline JSONL
   p75 aggregator) described under
   [opt-in RUM pipeline](#opt-in-rum-pipeline-a03). Everything remains off by default.
3. A Lighthouse CI preset for lab scores on the indexable public pages (`/` and
   `/guide`).

Lab measurements are regression signals, not field data. Field p75 Core Web Vitals
require real-user samples from the opt-in reporter and enough traffic to aggregate.
See [accessibility](accessibility.md) for axe coverage, [deployment](deployment.md) for
the Node build and runtime, and [environment](environment.md) for environment naming.

## Initial JS transfer budget

### Optional modules at startup

The universal [layout loader](../src/routes/+layout.ts) imports the Convex client
when a deployment URL is configured, PWA controls for enabled production builds
and the WebMCP bridge for opted-in browsers. It resolves these imports in parallel
before the layout sets up context and renders child screens. Disabled modules stay
out of the initial transfer on the measured routes. A feature screen may still
import its own dependencies, and an enabled service worker precaches immutable
assets separately.

### What it preserves and what it adds

- [scripts/smoke-node.mjs](../scripts/smoke-node.mjs) still enforces the existing
  all-route gzip cap: total compressed client JS across every route must be at most
  1 MiB. It also checks Node route status, private cache headers and disabled
  capabilities. Do not remove or weaken that assertion.
- [scripts/perf-budget.mjs](../scripts/perf-budget.mjs) adds a reproducible per-route
  initial JS transfer budget on the already-built Node app (`build/index.js`). The
  script starts and stops its own server on an isolated free loopback port; it never
  runs a build and must not be run concurrently with another build or server.

### Commands

```sh
DEPLOY_TARGET=node bun run build
node scripts/smoke-node.mjs
node scripts/perf-budget.mjs
node scripts/perf-budget.mjs --verbose
node scripts/perf-budget.mjs --landing-kib 220 --dashboard-kib 320
PERF_BUDGET_LANDING_KIB=220 PERF_BUDGET_DASHBOARD_KIB=320 node scripts/perf-budget.mjs
node scripts/perf-budget.mjs --json
```

`--verbose` prints the per-file JS resource breakdown for each measured route.
`--json` prints the measured actuals, budgets and evaluations as JSON instead of the
table. Both still return exit code 1 on a budget failure.

### Routes and defaults

| Route             | Budget group | Default budget | Optional handling                                                                                        |
| ----------------- | ------------ | -------------- | -------------------------------------------------------------------------------------------------------- |
| `/`               | `landing`    | 250 KiB        | Must return HTTP 200.                                                                                    |
| `/guide`          | `landing`    | 250 KiB        | Skipped with an explicit `SKIP` row and note when HTTP 404 (for builds where the guide route is absent). |
| `/apps/dashboard` | `dashboard`  | 350 KiB        | Must return HTTP 200.                                                                                    |

| Setting                     | CLI                   | Default | Meaning                           |
| --------------------------- | --------------------- | ------- | --------------------------------- |
| `PERF_BUDGET_LANDING_KIB`   | `--landing-kib <n>`   | `250`   | Landing budget in KiB (1024 B).   |
| `PERF_BUDGET_DASHBOARD_KIB` | `--dashboard-kib <n>` | `350`   | Dashboard budget in KiB (1024 B). |

CLI values override environment values; environment values override defaults. Values
must be positive numbers. The 250 KiB and 350 KiB defaults are initial sensible
starting points, not measurements of the current build: no build or server was run
while adding this script. Run the script once against your current Node build, read
the actual bytes printed for each route, and tune the budgets deliberately.

### Measurement method

- The script checks for `build/index.js` first and fails with
  `DEPLOY_TARGET=node bun run build` when it is missing.
- It picks a free `127.0.0.1` port, starts `node build` with `HOST`, `PORT`, `ORIGIN`,
  `PUBLIC_SITE_URL` set to the local origin, and disables optional integrations
  (`PUBLIC_CONVEX_URL`, `RUST_API_URL`, auth, AI/MCP, PostHog, PWA, payments, email,
  GCP and Cloudflare flags). Verification tokens and PostHog keys are cleared from the
  child environment. The server is stopped with `SIGTERM`, then `SIGKILL` after a
  bounded wait, including on failure.
- Playwright Chromium is imported from `@playwright/test`. The script respects
  `PLAYWRIGHT_BROWSERS_PATH` and `PLAYWRIGHT_CHROME_PATH` (the latter is passed as
  `executablePath`). Install devDependencies with `bun install` first.
- Each route gets a fresh browser context (`serviceWorkers: 'block'`) and a CDP
  session with `Network.setCacheDisabled` enabled, so browser HTTP cache is disabled
  and routes do not share cached assets.
- The route is loaded with `page.goto(..., { waitUntil: 'load' })`, which follows
  redirects to the final URL (recorded and shown as a note if the final pathname
  differs from the requested route). Initial hydration chunks are allowed to settle
  with a bounded `networkidle` wait.
- Initial JS transfer bytes come from `performance.getEntriesByType('resource')`.
  Only same-origin entries with `initiatorType === 'script'` or a `.js` / `.mjs`
  pathname are counted (this includes modulepreload and dynamic chunks fetched during
  initial hydration). Each entry contributes `transferSize` when it is greater than
  zero, otherwise `encodedBodySize`. `transferSize` includes response headers and any
  redirect overhead; `encodedBodySize` is the compressed body size. Duplicate pathnames
  are merged by keeping the largest transfer size. Only pathnames are reported, never
  query strings.
- The local adapter-node server does not add CDN compression by default, so measured
  local transfer bytes can be larger than a production CDN/brotli deployment. Use this
  as a reproducible local regression budget, not as a field RUM measurement.
- Only initial page-load JS is measured. Lazily loaded chunks requested after later
  interaction, prefetch-on-hover, and non-JavaScript assets are not included. The
  `/guide` route is skipped explicitly when it returns 404; other non-200 statuses or
  navigation errors are reported as `ERROR` and fail the run.
- Output is a per-route table with route, kind (`landing` / `dashboard`), status
  (`PASS` / `FAIL` / `SKIP` / `ERROR`), measured JS transfer in bytes and KiB, budget
  in KiB and bytes, and headroom. A failure exits non-zero and names the route,
  measured bytes, budget and the environment variable to review.

### Tuning from the first run

1. Build the Node target and run `node scripts/perf-budget.mjs --verbose`.
2. Record the actual bytes for `/`, `/guide` and `/apps/dashboard`.
3. If a budget is intentionally different for the product, set
   `PERF_BUDGET_LANDING_KIB` / `PERF_BUDGET_DASHBOARD_KIB` (or the CLI flags) in the
   command or CI environment. Do not raise a budget just to hide an unexplained bundle
   increase; inspect the per-file breakdown first.
4. Keep `node scripts/smoke-node.mjs` in the same post-build check so the all-route
   gzip limit and per-route budgets are both enforced.

## Opt-in Web Vitals collection

The wrapper lives in [src/lib/performance/vitals.ts](../src/lib/performance/vitals.ts)
and is re-exported from [src/lib/performance/index.ts](../src/lib/performance/index.ts).
It depends on `web-vitals@6.2.3` only through a dynamic `import('web-vitals')` that is
called when collection is enabled and the browser guard passes. When disabled or
unsupported, no import, observer, fetch, beacon or analytics call is made.

### Opt-in flag and layout wiring

`PUBLIC_PERF_VITALS_ENABLED` defaults to off: only the literal string `'true'` enables
collection (`isPerfVitalsEnabled`). It is declared as a public variable in `src/env.ts`
and documented as `PUBLIC_PERF_VITALS_ENABLED=false` in `.env.example` and
`.env.vercel.example`. The root layout mounts it once on the client and dispatches each
sanitized metric as a local `starter:vital` event; replace the reporter with a product
collector if intentional. Example `src/routes/+layout.svelte` snippet:

```svelte
<script lang="ts">
	import { onMount } from 'svelte';
	import * as env from '$app/env/public';
	import { initWebVitalsFromEnv } from '#lib/performance/index.ts';

	onMount(() => {
		const session = initWebVitalsFromEnv(env, {
			report: (metric) => {
				// Optional collector. Nothing is sent unless this callback sends it.
				// metric is { name, value, rating, id, navigationType } only.
			}
		});
		return () => session.stop();
	});
</script>
```

Without a `report` callback, metrics stay in the session's in-memory list
(`session.metrics()`); there is still no network traffic. Do not wire this to PostHog
or another analytics vendor by default. If you forward metrics to your own endpoint,
do it explicitly in the `report` callback and keep the payload to the five sanitized
fields.

### API

| Export                               | Behavior                                                                                                                 |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `initWebVitals(options)`             | Starts collection only when `options.enabled === true` and the browser guard passes. Returns `{ stop, ready, metrics }`. |
| `initWebVitalsFromEnv(env, options)` | Same, with `enabled` read from `env.PUBLIC_PERF_VITALS_ENABLED === 'true'`.                                              |
| `isPerfVitalsEnabled(value)`         | Returns `true` only for the literal string `'true'`.                                                                     |
| `sanitizeVital(raw)`                 | Pure sanitizer returning a frozen five-field object or `undefined`.                                                      |
| `PERF_VITALS_ENABLED_ENV`            | `'PUBLIC_PERF_VITALS_ENABLED'`.                                                                                          |

Options: `enabled` (default `false`), `report` (optional callback), `load` (injectable
loader for tests; defaults to `() => import('web-vitals')`), `reportAllChanges`
(default `false`, so only final values are reported), `onError` (optional error sink),
and `isSupported` (injectable guard). The default guard requires `window`, `document`
and `PerformanceObserver`, so server rendering and non-browser runtimes never import
the dependency.

### Sanitized metric fields and privacy

`report` receives only `{ name, value, rating, id, navigationType }`:

| Field            | Rule                                                                                                                                               |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | Allowlist: `LCP`, `INP` or `CLS`. Any other name drops the metric.                                                                                 |
| `value`          | Finite number in `VITAL_VALUE_RANGES` (`LCP/INP` 0–600000, `CLS` 0–1000); missing, negative, NaN, Infinity or out-of-range values drop the metric. |
| `rating`         | Allowlist: `good`, `needs-improvement` or `poor`; derived from the metric thresholds when absent or invalid.                                       |
| `id`             | Allowlisted characters `[A-Za-z0-9._:-]`, at most 64 characters; anything else becomes `'unknown'` so URL or token-like values cannot leak.        |
| `navigationType` | Allowlist of web-vitals navigation types plus `'unknown'`; unknown values become `'unknown'`.                                                      |

Raw `entries`, `delta`, `navigationURL`, page URLs, query strings, tokens, user ids and
custom keys are dropped. No cookies, local storage or network calls are used by the
wrapper. Loader failures, invalid modules, observer callback exceptions and reporter
callback exceptions are contained; `ready` never rejects, and an optional `onError`
receives the error without breaking the page.

### Lifecycle and cleanup

- Repeated `initWebVitals({ enabled: true, ... })` calls while a session is active
  return the same session: one dynamic import and one set of `onLCP` / `onINP` /
  `onCLS` registrations, so there are no duplicate reports.
- `session.stop()` marks callbacks inactive, clears the active-session slot and is safe
  to call repeatedly. After stop, late metric callbacks are ignored and a later
  `initWebVitals` can start a new session.
- Calling `stop()` before the dynamic import starts prevents the loader from being
  called; if the loader is already pending, stop prevents callbacks from being
  registered.
- `web-vitals@6.2.3` observers do not expose an unsubscribe function. `stop()` guards
  callbacks rather than removing the browser observers; the observers remain idle for
  the page lifetime, which is acceptable for a single opt-in mount. Do not mount the
  wrapper repeatedly per navigation.

### Focused tests

[tests/performance.test.ts](../tests/performance.test.ts) uses an injected fake
loader and fake metric callbacks (no browser, no network, no `web-vitals` load). It
verifies:

- Disabled, unsupported and throwing-guard calls do not load the dependency or call
  `fetch`.
- Injected callbacks receive sanitized `LCP`, `INP` and `CLS` fields, with entries,
  navigation URLs, query strings and tokens absent.
- Invalid metrics are dropped, unsafe ids/ratings/navigation types are replaced, and
  `fetch` is never called.
- Repeated init returns the same active session with one registration; stop ignores
  later reports; stopping before the loader resolves registers nothing; a later init
  starts a fresh session.
- Loader rejection, invalid modules, synchronous loader throws, reporter exceptions
  and throwing `onError` sinks are all contained.

Run only the focused unit test:

```sh
bunx vitest run tests/performance.test.ts
```

### Example: custom callback and optional error sink

```ts
import { initWebVitals, type SanitizedVital } from '#lib/performance/index.ts';

const samples: SanitizedVital[] = [];
const session = initWebVitals({
	enabled: true, // off by default
	report: (metric) => {
		// Forward or queue only these sanitized fields.
		samples.push(metric);
	},
	onError: () => {
		// Telemetry failures must never affect the page.
	}
});
// Later, for example on component teardown:
session.stop();
```

## Opt-in RUM pipeline (A03)

This pipeline is the end-to-end, explicitly consented path from a browser `web-vitals`
sample to a structured server sink and an offline p75 summary. It stays disabled unless
the enablement flag **and** explicit consent **and** the server flag are present; the
current checkout wires it in `+layout.svelte` with an explicit consent gate (default
off). No production traffic was collected or measured while adding this pipeline.

### Files and boundaries

| File                                                                        | Role                                                                                                                                                                              |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [src/lib/performance/vitals.ts](../src/lib/performance/vitals.ts)           | Existing `web-vitals` wrapper, metric allowlist/ranges/thresholds, route-ID sanitizer.                                                                                            |
| [src/lib/performance/consent.ts](../src/lib/performance/consent.ts)         | Explicit consent gate, opt-out signals, GPC/DNT checks, capped sampling.                                                                                                          |
| [src/lib/performance/delivery.ts](../src/lib/performance/delivery.ts)       | Payload builder and same-origin `fetch` delivery with private defaults.                                                                                                           |
| [src/lib/performance/pipeline.ts](../src/lib/performance/pipeline.ts)       | Browser lifecycle: `starter:vital`, dedupe, queue, SPA flush, pagehide/pageshow, opt-out.                                                                                         |
| [src/lib/performance/diagnostic.ts](../src/lib/performance/diagnostic.ts)   | Optional dev-only build/update/viewport diagnostic; inert in production.                                                                                                          |
| [src/lib/performance/index.ts](../src/lib/performance/index.ts)             | Barrel exports for all of the above.                                                                                                                                              |
| [src/lib/server/vitals-ingest.ts](../src/lib/server/vitals-ingest.ts)       | Strict payload validation, bounded body read, same-origin/quota checks, HTTP handler.                                                                                             |
| [src/lib/server/vitals-sink.ts](../src/lib/server/vitals-sink.ts)           | Allowlisted report event, bounded dispatcher, structured console/memory/noop sinks, registry.                                                                                     |
| [src/lib/server/vitals-aggregate.ts](../src/lib/server/vitals-aggregate.ts) | Nearest-rank p75 aggregator and JSONL CLI.                                                                                                                                        |
| [src/routes/api/vitals/+server.ts](../src/routes/api/vitals/+server.ts)     | `POST /api/vitals` adapter; reads `VITALS_ENABLED`, `PUBLIC_SITE_URL`, `CAPABILITY_QUOTA_MODE`; labels release with SvelteKit's per-build `version` (fallback `templateVersion`). |

Browser files contain no server/Node imports; server files never import browser DOM
globals. The route is a thin adapter over `handleVitalsRequest`.

### Environment flags

The following keys are consumed by the new modules and are declared in `src/env.ts`,
`.env.example`, `.env.vercel.example` and [environment.md](environment.md):

| Key                                 | Visibility | Default | Meaning                                                                                                         |
| ----------------------------------- | ---------- | ------- | --------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_PERF_VITALS_ENABLED`        | public     | `false` | Existing opt-in collection flag; only literal `'true'` enables collection.                                      |
| `PUBLIC_PERF_VITALS_REPORT_ENABLED` | public     | `false` | Additional literal `'true'` gate for network delivery to `/api/vitals`; local event still requires consent.     |
| `PUBLIC_PERF_VITALS_SAMPLE_RATE`    | public     | `0.1`   | Client sampling rate for network delivery; parsed numeric value is clamped to `[0, 1]`, invalid/negative → `0`. |
| `PUBLIC_PERF_VITALS_DIAGNOSTIC`     | public     | `false` | Optional dev-only diagnostic; effective only when `dev === true` and literal `'true'`.                          |
| `VITALS_ENABLED`                    | server     | `false` | Private server gate for `POST /api/vitals`; only literal `'true'` avoids the safe `404`.                        |

`src/routes/api/vitals/+server.ts` stays `404` unless `VITALS_ENABLED=true` is set on
the server; examples default every new flag to off (`PUBLIC_PERF_VITALS_SAMPLE_RATE=0.1`).

### Browser collector and consent contract

`initVitalsPipeline(options)` / `initVitalsPipelineFromEnv(env, options)` return
`{ stop, flush, optOut, ready, metrics, stats }`. Collection is off unless
`options.enabled === true` (or `PUBLIC_PERF_VITALS_ENABLED === 'true'`). Even when
enabled, the session is inert (no `web-vitals` import, no listeners, no requests) unless:

1. **Explicit consent is granted** through `options.consent` (`true` or a callback that
   returns literal `true`) or, when no callback is supplied,
   `<html data-perf-vitals-consent="granted">` (`dataset.perfVitalsConsent === 'granted'`).
   Missing, ambiguous or throwing consent checks fail closed.
2. **No opt-out signal applies**: `navigator.globalPrivacyControl === true`,
   `navigator.doNotTrack === '1'`, `window.doNotTrack === '1'`,
   `navigator.msDoNotTrack === '1'`, `<html data-perf-vitals-opt-out="true">`,
   `options.isOptedOut() === true`, or a page-local `session.optOut()` /
   `starter:vitals:optout` event. Opt-out clears queued metrics, removes listeners and
   blocks later requests. A request already in flight cannot be recalled.
3. The browser supports the existing guard (`window`, `document`, `PerformanceObserver`,
   overridable with `isSupported` for tests).
4. When network reporting is requested (`options.reportEnabled === true` or
   `PUBLIC_PERF_VITALS_REPORT_ENABLED === 'true'`), the configured sample rate passes
   the in-memory sampler. Sampling uses `Math.random`/injected `random` once per page
   session and stores nothing; default rate is `0.1`, max is `1`, invalid/negative
   values fail closed to `0`.

Consent/opt-out state is **not** persisted in cookies, `localStorage`,
`sessionStorage`, IndexedDB or server state. A product that wants durable consent must
persist it in its own consent manager and pass `consent: () => ...`. No cross-session
identifier, user ID, referrer, query string, raw URL or free text is collected. Route
attribution comes from `routeId: () => page.route.id` (SvelteKit route pattern, for
example `/apps/[slug]`); anything failing the allowlist pattern (queries, absolute URLs,
`..` segments, control characters, >128 chars) becomes `(unmatched)`.

Lifecycle behavior:

- The existing `starter:vital` `CustomEvent` is dispatched for each accepted sanitized
  metric (`detail` has only `{ name, value, rating, id, navigationType }`) unless
  `dispatchEvent: false`; `onMetric` is an optional additional callback. Callback and
  dispatch throws are isolated.
- Repeated `initVitalsPipeline` calls while active return the same session (one loader,
  one set of listeners/registrations). `stop()` removes `pagehide`, `pageshow` and
  `starter:vitals:optout` listeners, stops the wrapper, clears the timer and flushes
  already-consented pending metrics with `keepalive: true`; late metric callbacks are
  ignored. `optOut()` clears pending metrics and never flushes them.
- `flush()` sends queued metrics immediately; `src/routes/+layout.svelte` calls it on SPA
  navigation (`afterNavigate`). Pending metrics are also flushed after a 2 s timer,
  when the batch size (default 5) is reached, on `pagehide` (keepalive) and on `stop()`.
- `pageshow` with `persisted: true` (bfcache restore) keeps the in-memory dedupe and the
  same listener set; it never re-registers listeners or starts a new tracking session.
- Dedupe is an in-memory `Set` keyed by `routeId|name|id` (bounded; older entries
  evicted), cleared only when the page session ends. `web-vitals` observers are
  guarded by its `stop()` because the library exposes no unsubscribe; do not mount a
  second pipeline per page.
- Invalid metrics are dropped: allowlist `LCP`, `INP`, `CLS`; value must be a finite
  number within `LCP/INP ∈ [0, 600000] ms` and `CLS ∈ [0, 1000]`; missing/negative/NaN/
  Infinity/out-of-range values are rejected. Rating/navigation type are allowlisted and
  unsafe metric IDs become `'unknown'`.
- Loader rejection, invalid modules, fetch rejection/non-2xx and throwing callbacks never
  reject `ready`, never throw into the UI, and are counted in `stats().dropped`.
- `stats()` returns `{ accepted, queued, sent, requests, dropped, network }` (all page-
  session local; no persistence).

### Delivery contract (`src/lib/performance/delivery.ts`)

`deliverVitalsBatch({ events, fetchImpl?, endpoint?, origin?, keepalive? })` never throws
and never retries. Only `{ version: 1, events: [...] }` is sent; each event is rebuilt
from exactly `{ name, value, rating, navigationType, routeId }` (no metric `id`, no
URLs, no user data). Invalid events are dropped; a batch is capped at 10 events. The
endpoint defaults to `/api/vitals` and only a bounded relative absolute-path endpoint is
accepted (rejects absolute URLs, `//host`, queries, fragments, backslashes and control
characters). When an origin is supplied (the pipeline reads `location.origin`), the
endpoint is resolved and checked to stay on that exact origin. `fetch` is called with:

```ts
{
	method: 'POST',
	headers: { 'Content-Type': 'application/json' },
	body: JSON.stringify(payload),
	credentials: 'omit',
	referrerPolicy: 'no-referrer',
	cache: 'no-store',
	mode: 'same-origin',
	redirect: 'error',
	keepalive // true on pagehide/stop flush, otherwise false
}
```

No cookies, credentials, referrer or query parameters are forwarded; `sendBeacon` is
intentionally not used because it includes credentials. Delivery is injectable via
`fetchImpl` for isolated tests.

### Server route contract (`POST /api/vitals`)

`handleVitalsRequest` returns a bodyless `Response` with `Cache-Control: no-store` on
every path (the security-header hook also covers `/api/`). Checks in order:

| Condition                                                                               | Response                |
| --------------------------------------------------------------------------------------- | ----------------------- |
| `VITALS_ENABLED` is not literal `'true'`                                                | `404`                   |
| Method is not `POST`                                                                    | `405` (`Allow: POST`)   |
| `PUBLIC_SITE_URL` missing/invalid or `Origin` header does not exactly equal that origin | `503` / `403`           |
| `Content-Type` media type is not `application/json`                                     | `415`                   |
| `Content-Length` invalid or over 4096 bytes; streamed body over 4096 bytes (canceled)   | `413`                   |
| Quota adapter unavailable (including shared mode without a bound adapter)               | `503`                   |
| Quota denied (global hashed `vitals` key, 120 requests/60 s, process-local by default)  | `429` (+ `Retry-After`) |
| Missing body, invalid UTF-8/JSON, over 5 s read timeout, or any schema violation        | `400` / `408` / `413`   |
| `release` invalid (server config error; per-build `$app/env` version / fallback)        | `500`                   |
| Valid payload (1–10 events) recorded into the sink dispatcher                           | `204`                   |

Validation is strict: top-level keys must be exactly `version: 1` and a non-empty
`events` array (max 10); each event must have exactly the five allowlisted keys and
valid allowlisted values/route ID. Unknown keys, extra fields, prototype-pollution
keys, out-of-range values, raw paths/URLs/queries and empty batches are rejected before
any sink call. The server never logs request bodies, headers, cookies, origin, IP or
raw errors; it assigns `release` from SvelteKit's per-build `$app/env` `version` (falling
back to `templateVersion` only when no build version exists; clients cannot spoof it). The
route consumes quota through the existing `src/lib/server/limits/` contract using
`hashQuotaKey('vitals', 'global')`; multi-instance deployments should bind the shared
adapter (`CAPABILITY_QUOTA_MODE=shared`) or add edge rate limiting.

### Pluggable sink and structured logs (`src/lib/server/vitals-sink.ts`)

`VitalsSink` is `{ kind, record(event) }`. Events are rebuilt from exactly six
allowlisted fields: `{ name, value, rating, navigationType, routeId, release }`. Sinks
ship as:

- `createConsoleVitalsSink({ write? })` — **default**; writes one JSON object per line
  via `console.info` (or the injected writer). This is the structured log line the
  aggregator consumes directly.
- `createMemoryVitalsSink({ maxEvents? })` — bounded ring for tests/single-process
  diagnostics only, not durable.
- `createNoopVitalsSink()` — discards all events.
- `configureVitalsSink(customSink | undefined)` — install a product adapter at server
  startup (not per request); `resetVitalsSink()` restores the console sink. The default
  dispatcher (`createVitalsSinkDispatcher`) bounds timeouts (250 ms default), in-flight
  deliveries (16 default), and isolates throws/rejections/timeouts as dropped events;
  `flushVitalsSink()`, `recordVitalsEvent()`, `statsVitalsSink()` are exported. `record`
  never blocks the request and route handlers still return `204` if the sink fails.

Example structured log line (no URL/headers/cookies; exactly the sink fields):

```json
{
	"name": "LCP",
	"value": 1800,
	"rating": "good",
	"navigationType": "navigate",
	"routeId": "/guide",
	"release": "1.0.0"
}
```

The `"release": "1.0.0"` value above is a synthetic example; production builds use
SvelteKit's per-build `$app/env` `version` (falling back to `templateVersion` only if it
is empty), so events from different production builds remain distinguishable.

Product adapters must define their own bounded buffer, retention, access control and
PII review; this repository ships no external telemetry destination or credentials.

### Offline p75 aggregator and thresholds (`src/lib/server/vitals-aggregate.ts`)

`aggregateVitalsJsonl(text, { minSamples? })`, `aggregateVitalsEvents(events, options)`,
`parseVitalsJsonl(text)`, `nearestRankPercentile(values, 0.75)` and
`formatVitalsAggregateTable(result)` are pure/importable. Each JSONL line is parsed and
rebuilt through the same allowlist; malformed, overlong or invalid lines are counted in
`skippedLines` and never echoed. Groups are keyed by `routeId`, `name` and `release`
and report `{ sampleCount, p75, rating, threshold: { good, poor }, sufficientSamples,
meetsGoodThreshold }`.

- **Percentile method:** nearest-rank; ascending finite values, index
  `ceil(p * n) - 1`. For example `[1000, 2000, 3000, 4000]` has p75 `3000`.
- **Thresholds (Core Web Vitals):** LCP good ≤ `2500` ms, poor > `4000` ms; INP good ≤
  `200` ms, poor > `500` ms; CLS good ≤ `0.1`, poor > `0.25`. `rating` follows the same
  thresholds.
- **Sample sufficiency:** default `minSamples = 20`; groups below it are explicitly
  marked `sufficientSamples: false` and `insufficient samples (<N)` in the table so a
  tiny fixture is not presented as a meaningful p75. Results always carry sample count.

CLI usage (Node 26 or Bun; reads a file, `-` or stdin; never builds/serves the app):

```sh
node src/lib/server/vitals-aggregate.ts /tmp/vitals-fixture.jsonl
node src/lib/server/vitals-aggregate.ts - --min-samples 20 < /tmp/vitals-fixture.jsonl
node src/lib/server/vitals-aggregate.ts /tmp/vitals-fixture.jsonl --min-samples 20 --json
```

Example synthetic fixture (save to `/tmp/vitals-fixture.jsonl`; output is synthetic
evidence only, **not** production p75):

```jsonl
{"name":"LCP","value":1000,"rating":"good","navigationType":"navigate","routeId":"/","release":"1.0.0"}
{"name":"LCP","value":2000,"rating":"good","navigationType":"navigate","routeId":"/","release":"1.0.0"}
{"name":"LCP","value":3000,"rating":"needs-improvement","navigationType":"navigate","routeId":"/","release":"1.0.0"}
{"name":"LCP","value":4000,"rating":"needs-improvement","navigationType":"navigate","routeId":"/","release":"1.0.0"}
{"name":"INP","value":120,"rating":"good","navigationType":"navigate","routeId":"/guide","release":"1.0.0"}
```

The aggregator has no windowing, retention, dedupe across files or production traffic;
an operator must define the aggregation window, minimum traffic and storage/retention
before treating p75 as an SLO signal. The default console sink output can be piped or
copied directly into a JSONL fixture. The request-observability dispatcher also writes
JSON lines to `console.info`; those unrelated lines fail the vitals allowlist and are
counted in `skippedLines`, so filter logs to the six vitals fields when collecting a
fixture.

### Optional dev-only diagnostic (`src/lib/performance/diagnostic.ts`)

`initVitalsDiagnostic({ dev, env, buildId, update, viewport?, window?, onSnapshot? })`
returns `{ snapshot(), stop() }`. It is completely inert unless `dev === true` **and**
`PUBLIC_PERF_VITALS_DIAGNOSTIC === 'true'`; production passes `dev: false` (for example
SvelteKit's `$app/environment` `dev`) and gets no listener, callback or snapshot.
Snapshots contain only sanitized `{ build, update: 'available'|'current'|'unknown',
viewport: { width, height, devicePixelRatio } }`; there is no session, storage, cookie,
network call, user ID or raw URL. It listens only to `resize` in dev and removes the
listener on `stop()`.

### Integrated layout, server and hooks wiring

The [src/routes/+layout.svelte](../src/routes/+layout.svelte) mounts the pipeline below
(not the older local-only `initWebVitalsFromEnv` wrapper), keeping `starter:vital`
dispatch and adding SPA flushing:

```svelte
<script lang="ts">
	import { dev } from '$app/env';
	import * as env from '$app/env/public';
	import { page } from '$app/state';
	import { afterNavigate } from '$app/navigation';
	import { onMount } from 'svelte';
	import type { VitalsPipelineSession } from '#lib/performance/pipeline.ts';
	import { templateVersion } from '#lib/version.ts';

	let vitals: VitalsPipelineSession | undefined;
	const vitalsEnabled = env.PUBLIC_PERF_VITALS_ENABLED === 'true';
	const vitalsDiagnosticEnabled = dev === true && env.PUBLIC_PERF_VITALS_DIAGNOSTIC === 'true';
	onMount(() => {
		let stopped = false;
		let stopDiagnostic: (() => void) | undefined;
		const loadVitals = async () => {
			if (!vitalsEnabled) return;
			const { initVitalsPipelineFromEnv } = await import('#lib/performance/pipeline.ts');
			if (stopped) return;
			vitals = initVitalsPipelineFromEnv(env, {
				// Explicit consent: return true only from the product consent manager, or
				// set <html data-perf-vitals-consent="granted"> from that manager.
				consent: () => document.documentElement.dataset.perfVitalsConsent === 'granted',
				routeId: () => page.route.id
			});
		};
		const loadDiagnostic = async () => {
			if (!vitalsDiagnosticEnabled) return;
			const { initVitalsDiagnostic } = await import('#lib/performance/diagnostic.ts');
			if (stopped) return;
			const diagnostic = initVitalsDiagnostic({
				dev,
				env,
				buildId: templateVersion,
				update: 'unknown'
			});
			stopDiagnostic = () => diagnostic.stop();
		};
		if (vitalsEnabled) void loadVitals().catch(() => undefined);
		if (vitalsDiagnosticEnabled) void loadDiagnostic().catch(() => undefined);
		return () => {
			stopped = true;
			stopDiagnostic?.();
			vitals?.stop();
		};
	});
	afterNavigate(({ to }) => {
		if (to) capturePageview(env, to.url, to.route.id).catch(() => {});
		if (vitals) vitals.flush().catch(() => undefined);
	});
</script>
```

Wiring notes:

- Default-off pages do not download the optional performance pipeline, diagnostic or
  `web-vitals` observer chunks. When `PUBLIC_PERF_VITALS_ENABLED=true`, only the pipeline
  chunk is lazily imported after mount; the `web-vitals` observer chunk is still imported
  only after explicit consent passes inside the pipeline. A dev diagnostic requires both
  `dev` and `PUBLIC_PERF_VITALS_DIAGNOSTIC=true`. The `stopped` guard prevents a late
  dynamic import from starting after unmount, and the pipeline keeps its single-session
  guard so navigation/remount cannot duplicate collection or readers.
- `consent` above is optional sugar; the pipeline already defaults to reading
  `data-perf-vitals-consent="granted"` when no callback is supplied. A product consent
  manager can instead pass its own `() => consentStore.granted` callback. Do not wire a
  permanent `consent: true`.
- `afterNavigate` flushes queued metrics on SPA route changes; queued events already
  carry the route ID captured when the metric was reported. The route ID callback reads
  the current `page.route.id`, so lazy startup after a navigation never attributes a
  metric to a stale URL.
- Server sink customization is optional: the default already emits safe JSON lines.
  If a product adapter is required, call `configureVitalsSink(adapter)` once at server
  startup (for example in `src/hooks.server.ts` module scope or a server init module),
  never inside a request handler. `Cache-Control: no-store` and CSP `connect-src 'self'`
  already cover `/api/vitals`; no CSP change is needed for the same-origin endpoint.
- Do not log raw request bodies or headers in hooks/proxies; the application layer logs
  only the six sink fields and request observability logs only its existing allowlist.
- Declare the new env keys in `src/env.ts`, both example env files and
  [environment.md](environment.md) as shown above.

### Isolated tests and localhost evidence

Focused unit/isolated tests (Node/Vitest, no build or main server):

```sh
bunx vitest run tests/vitals-pipeline.test.ts tests/vitals-server.test.ts tests/vitals-aggregate.test.ts
```

The tests cover default-off/zero-request behavior, consent/GPC/DNT/opt-out, sample
rate caps, strict metric/range/schema rejection, no sensitive data in logs or payloads,
private fetch options, dedupe/lifecycle/pagehide/pageshow/stop cleanup, delivery-module
failure isolation, sink failure isolation, quota denial/unavailable, synthetic p75
calculations and CLI argument/fixture behavior, and dev-only diagnostic inertness.
They use injected fake `web-vitals` loaders, fake windows, fake fetch and synthetic
JSONL only; they do not prove a real browser run.

Browser/localhost evidence (the implementation
sub-agent did not start a build/server):

1. Start a local app with all opt-in gates enabled (adjust origin/port to match):

```sh
# Dev server example (HTTP loopback allowed by siteOrigin):
PUBLIC_SITE_URL=http://127.0.0.1:5173 \
PUBLIC_PERF_VITALS_ENABLED=true \
PUBLIC_PERF_VITALS_REPORT_ENABLED=true \
PUBLIC_PERF_VITALS_SAMPLE_RATE=1 \
VITALS_ENABLED=true \
bun run dev -- --host 127.0.0.1 --port 5173
```

(Ensure Playwright's Chromium is installed once, for example `bunx playwright install chromium`,
if it is not already present. The script below uses only synthetic local requests.)

For a built app (`DEPLOY_TARGET=node bun run build`), set the same public flags at
build time and runtime, plus `ORIGIN=http://127.0.0.1:4173` and `HOST=127.0.0.1
PORT=4173`, and start `node build`.

2. Drive Chromium with Playwright (installed devDependency; run from the repo root).
   The route rewrite adds the consent attribute to the SSR HTML so it is present before
   hydration; no storage/cookie is used:

```js
import { chromium } from '@playwright/test';

const base = 'http://127.0.0.1:5173';
const browser = await chromium.launch();
const context = await browser.newContext();
const page = await context.newPage();
const requests = [];
page.on('request', (request) => {
	if (new URL(request.url()).pathname === '/api/vitals') requests.push(request);
});
await page.route('**/*', async (route) => {
	const request = route.request();
	if (request.resourceType() !== 'document') return route.continue();
	const response = await route.fetch();
	const html = (await response.text()).replace('<html', '<html data-perf-vitals-consent="granted"');
	await route.fulfill({ response, body: html });
});
await page.goto(`${base}/`, { waitUntil: 'networkidle' });
await page.waitForTimeout(2500);
await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
await page.waitForTimeout(300);
console.log(
	'consented requests',
	requests.length,
	requests.map((r) => r.postData())
);
await browser.close();
```

Expected for the consented page: at least one `POST /api/vitals` to the same origin
with `Credentials: omit`-style cookie-free request (inspect via Playwright request
headers/cookies), JSON body `{ "version": 1, "events": [...] }` containing only
`name/value/rating/navigationType/routeId`, no URL/query/referrer/id/user fields, and
`204` plus a JSON line in server logs. Repeat with:

- no consent attribute, `PUBLIC_PERF_VITALS_ENABLED=false`,
  `PUBLIC_PERF_VITALS_REPORT_ENABLED=false`, or `VITALS_ENABLED=false` → zero
  `/api/vitals` requests (and `404` if directly posted while server flag is off);
- `context.addInitScript(() => Object.defineProperty(navigator, 'globalPrivacyControl',
{ get: () => true }))`, or `data-perf-vitals-opt-out="true"`, or
  `window.dispatchEvent(new Event('starter:vitals:optout'))` → zero requests.

3. Verify the route directly with curl (same-origin origin header must match):

```sh
curl -i -X POST http://127.0.0.1:5173/api/vitals \
  -H 'origin: http://127.0.0.1:5173' \
  -H 'content-type: application/json' \
  --data '{"version":1,"events":[{"name":"LCP","value":1800,"rating":"good","navigationType":"navigate","routeId":"/"}]}'
# Expect HTTP/1.1 204, Cache-Control: no-store; server console logs exactly:
# {"name":"LCP","value":1800,"rating":"good","navigationType":"navigate","routeId":"/","release":"<build-version>"}
# (<build-version> is the SvelteKit per-build $app/env version, not a fixed templateVersion)

curl -i -X POST http://127.0.0.1:5173/api/vitals \
  -H 'origin: https://evil.example' -H 'content-type: application/json' \
  --data '{"version":1,"events":[{"name":"LCP","value":1800,"rating":"good","navigationType":"navigate","routeId":"/"}]}'
# Expect 403 no-store and no server log line.
```

4. Capture the structured server lines to a JSONL file and run the aggregator with
   `node src/lib/server/vitals-aggregate.ts <file> --min-samples 20` (the fixture
   above shows the expected table/JSON behavior). Treat localhost samples as synthetic
   evidence; never label them production p75.

### Risks and limitations

- **Default-off wiring:** the layout, env declarations, examples and server route are
  present, but collection and delivery remain inert until both browser flags, explicit
  consent and `VITALS_ENABLED=true` are set. The route remains `404` by default.
- **Consent persistence is product-owned.** The pipeline intentionally stores no
  consent/opt-out state. A product wanting a durable consent choice must keep it in its
  own consent manager and pass a callback; GPC/DNT support depends on the browser
  exposing those signals.
- **In-flight requests cannot be canceled by opt-out.** `optOut()` clears queued
  metrics and future requests; a fetch already dispatched on the network cannot be
  recalled. `stop()` performs a best-effort keepalive flush of already-consented pending
  metrics.
- **Client sampling is advisory.** A hostile client can ignore the sample rate or send
  directly to `/api/vitals`; the server enforces strict validation, same-origin checks,
  bounded bodies and quota, but quota is a process-local hashed global bucket by
  default and is not per-user/per-IP abuse protection. Use the shared quota adapter or
  edge limits for multi-instance deployments.
- **`web-vitals` observers lack unsubscribe.** `stop()` guards callbacks and removes
  our lifecycle listeners; the library's PerformanceObserver registrations remain idle
  for the page lifetime. Do not mount multiple pipelines per page.
- **Strict payload schema is intentionally not forward-compatible.** Unknown keys are
  rejected to prevent untrusted extra fields; version or contract changes require a
  coordinated update to `delivery.ts`, `vitals-ingest.ts` and fixtures.
- **No production collector, retention, windowing or alert routing is included.** The
  console sink is a local structured log default; memory sink is bounded and not
  durable. Field p75 needs enough real traffic per route/metric/release (default
  minimum 20 samples is a reporting guard, not statistical sufficiency). No production
  numbers were measured or claimed.

## Lab versus field p75

| Aspect      | Lab (this repository)                                                                                                              | Field p75 (RUM Web Vitals)                                                                                                                                                                                                                    |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Source      | `scripts/perf-budget.mjs` local Chromium transfer budget; Lighthouse CI lab run                                                    | Opt-in `initVitalsPipeline` (mounted in the layout) samples from consented real users to `/api/vitals`/sink; `vitals-aggregate.ts` computes offline p75 from JSONL; no production collector is included                                       |
| What is met | Initial JS transfer bytes per route; Lighthouse scores performance >= 0.90, accessibility >= 0.95, SEO >= 0.95 on `/` and `/guide` | 75th percentile of LCP, INP and CLS across real page loads; "good" thresholds are LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1                                                                                                                     |
| Throttling  | Local loopback with no network throttling for `perf-budget`; Lighthouse uses its standard simulated mobile throttling/emulation    | Actual user devices, networks and geography                                                                                                                                                                                                   |
| INP         | Lighthouse approximates responsiveness with total blocking time; `perf-budget` performs no interactions. No real INP p75.          | Requires real interactions (clicks, taps, key presses) with enough samples; a page with no interactions cannot prove an INP p75.                                                                                                              |
| Traffic     | One synthetic run (or a median of `numberOfRuns` Lighthouse runs)                                                                  | Needs enough real users per page/route and a defined aggregation window (commonly a rolling 28-day window) before p75 is meaningful; the pipeline emits samples; the offline aggregator computes nearest-rank p75 and marks low-sample groups |
| Use it for  | Catching bundle regressions, missing SEO metadata and accessibility regressions in CI/local checks                                 | Judging real-user Core Web Vitals, including INP p75 and long-tail device/network behavior                                                                                                                                                    |
| Limits      | Machine- and Lighthouse-version-dependent; simulated conditions; not evidence of field performance                                 | No production traffic, durable retention/service, windowing or alert routing is included; no real-user data was collected by this change                                                                                                      |

Do not report Lighthouse lab scores or local transfer bytes as field p75. Do not
report a single user's Web Vitals sample as a p75; a p75 needs a population of page
loads. No real traffic, live URL or physical mobile device was measured while adding
these tools.

## Lighthouse CI preset

[scripts/perf-lighthouse.mjs](../scripts/perf-lighthouse.mjs) prints or emits a
Lighthouse CI preset JSON file. It exports `createLighthousePreset`,
`LIGHTHOUSE_PRESET`, `LAB_ASSERTIONS` and `parseLighthouseArgs` for reuse and tests.
LHCI expects JSON, so write the helper output to `lighthouserc.json` at the repository
root (or pass another path). The generated preset contains no credentials and no live
URLs.

### Commands

```sh
DEPLOY_TARGET=node bun run build
node scripts/perf-lighthouse.mjs --emit lighthouserc.json
bunx @lhci/cli autorun --config=lighthouserc.json
```

Print without writing a file:

```sh
node scripts/perf-lighthouse.mjs
```

Options and environment:

| Setting         | CLI                 | Default                 | Notes                                                                                               |
| --------------- | ------------------- | ----------------------- | --------------------------------------------------------------------------------------------------- |
| Local origin    | `--origin <url>`    | `http://127.0.0.1:4173` | `PERF_LHCI_ORIGIN` also works. Used for both collected URLs and the server command.                 |
| Lighthouse runs | `--runs <n>`        | `3`                     | `PERF_LHCI_RUNS` also works; LHCI reports the median. Must be a positive integer.                   |
| External server | `--no-start-server` | start server            | Omits `startServerCommand`. Serve the app yourself with the matching origin and env.                |
| Emit file       | `--emit <path>`     | stdout                  | Writes JSON (for example `lighthouserc.json`); the root preset is committed at `lighthouserc.json`. |

`@lhci/cli` is not a project dependency and is not installed by this module;
`bunx @lhci/cli` downloads/runs it temporarily. If the project wants pinned CI tooling,
add `@lhci/cli` deliberately as a devDependency and package script. LHCI starts and
stops `node build` itself using `startServerCommand`; run
`DEPLOY_TARGET=node bun run build` first so there is no competing build. The server
command uses POSIX environment assignments; on Windows use WSL or start the server
manually and emit the preset with `--no-start-server`. If port 4173 is busy, emit a
preset with another free loopback origin so both URLs and the server command match.

### Preset contents (default output)

```json
{
	"ci": {
		"collect": {
			"numberOfRuns": 3,
			"url": ["http://127.0.0.1:4173/", "http://127.0.0.1:4173/guide"],
			"settings": {
				"onlyCategories": ["performance", "accessibility", "seo"]
			},
			"startServerCommand": "HOST=127.0.0.1 PORT=4173 ORIGIN=http://127.0.0.1:4173 PUBLIC_SITE_URL=http://127.0.0.1:4173 PUBLIC_SEO_INDEXABLE=true PUBLIC_CONVEX_URL= RUST_API_URL= AUTH_ENABLED=false AI_ENABLED=false MCP_CLIENT_ENABLED=false MCP_SERVER_ENABLED=false PUBLIC_POSTHOG_ENABLED=false PUBLIC_PWA_ENABLED=false node build",
			"startServerReadyPattern": "Listening on",
			"startServerReadyTimeout": 30000
		},
		"assert": {
			"assertions": {
				"categories:performance": ["error", { "minScore": 0.9 }],
				"categories:accessibility": ["error", { "minScore": 0.95 }],
				"categories:seo": ["error", { "minScore": 0.95 }]
			}
		},
		"upload": {
			"target": "filesystem",
			"outputDir": "test-results/lhci"
		}
	}
}
```

- Public indexable routes only: `/` and `/guide`. `/apps/*` demo routes are
  `noindex` and private; they are intentionally excluded from the SEO assertion.
- Production-like local environment: `ORIGIN` and `PUBLIC_SITE_URL` use the local
  origin, and `PUBLIC_SEO_INDEXABLE=true` so public pages are indexable and canonical.
  Optional services are disabled so results do not depend on credentials.
- Assertions: performance >= 0.90, accessibility >= 0.95 and SEO >= 0.95, all at
  `error` severity. `numberOfRuns: 3` takes the median run to reduce variance.
- Lighthouse runs headless Chromium by default (the Lighthouse Chrome launcher). Set
  `CHROME_PATH` if the default browser binary is not found. Reports are written to the
  gitignored `test-results/lhci` directory (`upload.target: filesystem`); there is no
  remote upload and no token, and `temporary-public-storage` is not used.
- Do not commit credentials, LHCI tokens or private production URLs. If you point the
  config at an external server with `--no-start-server`, serve it locally or in a
  controlled environment with `PUBLIC_SITE_URL` and `PUBLIC_SEO_INDEXABLE=true` set
  appropriately; do not add authentication headers or secrets to the preset.

### Lighthouse limitations

- Lighthouse CI is a **lab** measurement with simulated throttling and browser
  emulation (Lighthouse's default mobile form factor). Scores vary with CPU load,
  Lighthouse version and machine; use `numberOfRuns` and medians, and treat threshold
  breaches as prompts to inspect, not as field proof.
- The performance score is not LCP/INP/CLS field p75. Lab INP is approximated; real
  INP p75 needs real interactions and traffic through the opt-in Web Vitals reporter.
- The accessibility score is a Lighthouse lab subset; [accessibility.md](accessibility.md)
  documents the broader axe automated gate and manual WCAG 2.2 AA review. Passing
  0.95 does not replace that gate or manual keyboard/screen-reader checks.
- SEO 0.95 depends on indexable metadata. Preview builds and `/apps/*` routes are
  intentionally `noindex`; do not add them to the assertion URL list. Ensure
  `PUBLIC_SITE_URL` is a valid origin and `PUBLIC_SEO_INDEXABLE=true` for the local
  server used by LHCI.
- No real traffic, production deployment, physical mobile device, browser farm or
  network throttling laboratory was measured by this change. Field p75 remains
  unmeasured until the opt-in reporter is enabled/consented for real traffic and a
  collector aggregates enough real user samples.

## Integrated wiring

1. `src/env.ts`, `.env.example`, `.env.vercel.example` and `docs/environment.md` declare
   the opt-in flags (`PUBLIC_PERF_VITALS_ENABLED`, `PUBLIC_PERF_VITALS_REPORT_ENABLED`,
   `PUBLIC_PERF_VITALS_SAMPLE_RATE`, `PUBLIC_PERF_VITALS_DIAGNOSTIC`, `VITALS_ENABLED`),
   all off by default.
2. `src/routes/+layout.svelte` mounts `initVitalsPipelineFromEnv` with explicit consent
   gate, route ID, SPA `flush()` and teardown `stop()`; `POST /api/vitals` remains `404`
   until `VITALS_ENABLED=true` is set.
3. `package.json` provides `perf:budget` and `perf:lighthouse`; both expect a prior
   `DEPLOY_TARGET=node bun run build` and never build internally.
4. `lighthouserc.json` contains the emitted preset (no credentials); reports stay under
   the gitignored `test-results/lhci`.
5. `scripts/smoke-node.mjs` keeps its all-route gzip limit unchanged.
