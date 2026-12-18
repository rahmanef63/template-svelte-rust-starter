# Performance and telemetry

This guide covers three separate signals:

1. Per-route initial JavaScript transfer budgets measured in headless Chromium against the
   built Node app.
2. Opt-in field Web Vitals (LCP, INP, CLS) collection through `web-vitals` with
   sanitized callback output and no default network traffic.
3. A Lighthouse CI preset for lab scores on the indexable public pages (`/` and
   `/guide`).

Lab measurements are regression signals, not field data. Field p75 Core Web Vitals
require real-user samples from the opt-in reporter and enough traffic to aggregate.
See [accessibility](accessibility.md) for axe coverage, [deployment](deployment.md) for
the Node build and runtime, and [environment](environment.md) for environment naming.

## Initial JS transfer budget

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

### Opt-in flag and parent wiring

`PUBLIC_PERF_VITALS_ENABLED` defaults to off: only the literal string `'true'` enables
collection (`isPerfVitalsEnabled`). Add it as a public variable in `src/env.ts` and
document `PUBLIC_PERF_VITALS_ENABLED=false` in `.env.example` and
`.env.vercel.example` (these files are outside this module's ownership and must be
wired by the parent):

```ts
// src/env.ts — public settings
PUBLIC_PERF_VITALS_ENABLED: { public: true, schema },
```

Mount it once from the root layout (or app shell) on the client. Example
`src/routes/+layout.svelte` snippet:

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

| Field            | Rule                                                                                                                                        |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`           | Allowlist: `LCP`, `INP` or `CLS`. Any other name drops the metric.                                                                          |
| `value`          | Finite, non-negative number; invalid values drop the metric.                                                                                |
| `rating`         | Allowlist: `good`, `needs-improvement` or `poor`; derived from the metric thresholds when absent or invalid.                                |
| `id`             | Allowlisted characters `[A-Za-z0-9._:-]`, at most 64 characters; anything else becomes `'unknown'` so URL or token-like values cannot leak. |
| `navigationType` | Allowlist of web-vitals navigation types plus `'unknown'`; unknown values become `'unknown'`.                                               |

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

## Lab versus field p75

| Aspect      | Lab (this repository)                                                                                                              | Field p75 (RUM Web Vitals)                                                                                                                                                           |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Source      | `scripts/perf-budget.mjs` local Chromium transfer budget; Lighthouse CI lab run                                                    | Opt-in `initWebVitals` reporter samples from real users, aggregated by a collector outside this repository                                                                           |
| What is met | Initial JS transfer bytes per route; Lighthouse scores performance >= 0.90, accessibility >= 0.95, SEO >= 0.95 on `/` and `/guide` | 75th percentile of LCP, INP and CLS across real page loads; "good" thresholds are LCP <= 2.5 s, INP <= 200 ms, CLS <= 0.1                                                            |
| Throttling  | Local loopback with no network throttling for `perf-budget`; Lighthouse uses its standard simulated mobile throttling/emulation    | Actual user devices, networks and geography                                                                                                                                          |
| INP         | Lighthouse approximates responsiveness with total blocking time; `perf-budget` performs no interactions. No real INP p75.          | Requires real interactions (clicks, taps, key presses) with enough samples; a page with no interactions cannot prove an INP p75.                                                     |
| Traffic     | One synthetic run (or a median of `numberOfRuns` Lighthouse runs)                                                                  | Needs enough real users per page/route and a defined aggregation window (commonly a rolling 28-day window) before p75 is meaningful; the wrapper emits samples only, not percentiles |
| Use it for  | Catching bundle regressions, missing SEO metadata and accessibility regressions in CI/local checks                                 | Judging real-user Core Web Vitals, including INP p75 and long-tail device/network behavior                                                                                           |
| Limits      | Machine- and Lighthouse-version-dependent; simulated conditions; not evidence of field performance                                 | No traffic, aggregation, sampling policy or retention is implemented here; no real-user data was collected by this change                                                            |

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

| Setting         | CLI                 | Default                 | Notes                                                                                  |
| --------------- | ------------------- | ----------------------- | -------------------------------------------------------------------------------------- |
| Local origin    | `--origin <url>`    | `http://127.0.0.1:4173` | `PERF_LHCI_ORIGIN` also works. Used for both collected URLs and the server command.    |
| Lighthouse runs | `--runs <n>`        | `3`                     | `PERF_LHCI_RUNS` also works; LHCI reports the median. Must be a positive integer.      |
| External server | `--no-start-server` | start server            | Omits `startServerCommand`. Serve the app yourself with the matching origin and env.   |
| Emit file       | `--emit <path>`     | stdout                  | Writes JSON (for example `lighthouserc.json`); parent adds the root config if desired. |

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
  unmeasured until the opt-in reporter is wired and a collector aggregates enough real
  user samples.

## Parent wiring checklist

Files outside this module's ownership that the parent needs to change:

1. `src/env.ts`: add `PUBLIC_PERF_VITALS_ENABLED: { public: true, schema }` under the
   public variables.
2. `.env.example` and `.env.vercel.example`: add `PUBLIC_PERF_VITALS_ENABLED=false`
   (public flag, not a secret).
3. `src/routes/+layout.svelte` (or the app shell): mount `initWebVitalsFromEnv` once
   with cleanup, as shown above, passing a reporter only if an intentional collector
   exists.
4. `package.json` (optional convenience scripts): for example
   `"perf:budget": "node scripts/perf-budget.mjs"` and
   `"perf:lighthouse": "node scripts/perf-lighthouse.mjs"`. Both expect a prior
   `DEPLOY_TARGET=node bun run build`; do not chain a build inside `perf:budget` if
   other gates or servers may be running.
5. `lighthouserc.json` (optional root config): emit with
   `node scripts/perf-lighthouse.mjs --emit lighthouserc.json`; it contains no
   credentials. Generated reports stay under the gitignored `test-results/lhci`.
6. `scripts/smoke-node.mjs`: no change required; keep its all-route gzip limit.
