# Quality report and QA maintenance

[scripts/quality-report.mjs](../scripts/quality-report.mjs) and its pure helper library
[scripts/quality-report-lib.mjs](../scripts/quality-report-lib.mjs) turn existing report
files into a lightweight QA summary: Playwright skip audit per project and reason, JS
transfer per route versus a previous/base report, and an optional visual-ci summary.
The script never runs tests, browsers, builds, servers or network requests; it only reads
JSON files (bounded to 32 MiB each) and optionally writes `report.json` + `summary.md`.

Unit fixtures live in [tests/quality-report.test.ts](../tests/quality-report.test.ts).
The repository exposes the script as `bun run quality:report -- ...`; CI runs it after
the Playwright JSON and `perf:budget --json` steps, writes reports under the persistent,
gitignored `qa-artifacts/` directory (separate from Playwright's `test-results/` output
directory, which later dev/PWA runs may clean), and uploads `qa-artifacts/quality-report/`.
Commands and output fields below are the contract.

## Skip audit

### Input and usage

Playwright's JSON reporter includes every test per configured project, its status and
skip annotations. Produce it in the CI job that already runs the suite, then feed the
file to the report script:

```sh
mkdir -p qa-artifacts
PLAYWRIGHT_JSON_OUTPUT_NAME=qa-artifacts/playwright-report.json \
  bunx playwright test --reporter=json

bun run quality:report -- \
  --playwright-json qa-artifacts/playwright-report.json \
  --no-artifact
```

Generating the Playwright JSON itself runs the e2e suite; the quality script does not.
For local development, tests in `tests/quality-report.test.ts` use synthetic reporter
JSON fixtures only, with no browser, build or server.

### Current 32-skip audit

The committed [playwright.config.ts](../playwright.config.ts) defines five projects
(`narrow-mobile`, `mobile`, `desktop`, `webkit`, `firefox`). The current suite has **32
actual skipped test-project entries**, all intentional and project-scoped:

| Project         | Skipped | Categories and reasons                                                                                           |
| --------------- | ------: | ---------------------------------------------------------------------------------------------------------------- |
| `narrow-mobile` |       1 | `desktop-density-on-mobile` 1: compact desktop input sizing is skipped in mobile projects.                       |
| `mobile`        |       5 | `accessibility-project-scope` 4 (three non-core axe routes + open-menu axe); `desktop-density-on-mobile` 1.      |
| `desktop`       |       6 | `mobile-only-viewport` 5 (four phone viewports + mobile text floor); `mobile-only-viewport` 1 (mobile app dock). |
| `webkit`        |      10 | `accessibility-project-scope` 4 (three non-core axe routes + open-menu axe); `mobile-only-viewport` 6.           |
| `firefox`       |      10 | `accessibility-project-scope` 4 (three non-core axe routes + open-menu axe); `mobile-only-viewport` 6.           |
| **Total**       |  **32** | `accessibility-project-scope` 12; `mobile-only-viewport` 18; `desktop-density-on-mobile` 2.                      |

No test was removed or softened. The skip decisions stay in the test files; the report
only verifies that each skipped test matches the allowlist.

### Allowlist and unexpected skips

The built-in allowlist has six rules, one per skip reason family:

- `axe-route-project-scope` (`accessibility-project-scope`): `tests/accessibility.e2e.ts`
  full-route axe tests skipped in `mobile`, `webkit`, `firefox` with the documented reason.
- `axe-menu-project-scope` (`accessibility-project-scope`): open workspace menu axe test
  skipped in `mobile`, `webkit`, `firefox`.
- `mobile-input-viewport` (`mobile-only-viewport`): four viewport input tests skipped in
  `desktop`, `webkit`, `firefox`.
- `mobile-input-text-floor` (`mobile-only-viewport`): mobile text floor test skipped in
  `desktop`, `webkit`, `firefox`.
- `desktop-input-density` (`desktop-density-on-mobile`): desktop density test skipped in
  `mobile`, `narrow-mobile`.
- `mobile-dock` (`mobile-only-viewport`): mobile dock test skipped in `desktop`, `webkit`,
  `firefox`.

A skip is expected only when **file, title pattern, exact project name and a non-empty
reason pattern** all match one rule. Otherwise it is reported as unexpected:

- `missing-skip-reason`: skipped without a skip/fixme description.
- `unmatched-skip`: reason present, but project/file/title/reason does not match a rule
  (for example a new project, removed reason or a new unconditional/conditional skip).

Unexpected skips fail the report (exit `1`) and are listed in the human table and JSON
`skips.unexpectedSkips`; they are still counted, not filtered out. A custom allowlist can
be supplied with `--skip-allowlist <file>`:

```json
{
	"schema": 1,
	"rules": [
		{
			"id": "product-rule",
			"category": "product-scope",
			"description": "Why this skip is intentional.",
			"files": ["tests/product.e2e.ts"],
			"titlePatterns": ["^synthetic test$"],
			"projects": ["desktop"],
			"reasonPatterns": ["^synthetic reason$"]
		}
	]
}
```

Allowlist entries are validated strictly (schema `1`, non-empty arrays, valid regular
expressions, unique ids, no wildcard projects). Update the allowlist only with a
reviewed reason; never remove a test or broaden a rule to silence an unexpected skip.

### Skip baseline

`--base-playwright-json <path>` adds per-project `previousSkipped` and `delta` when both
reports contain the same projects. Without a baseline (or when project sets differ), the
baseline is `unavailable` and `previousSkipped`/`delta` are `null` / `UNKNOWN`, never `0`.

## CI summary

### Inputs and output

```sh
# Existing post-build measurements; perf-budget builds nothing and starts its own server.
mkdir -p qa-artifacts
DEPLOY_TARGET=node bun run build
node scripts/perf-budget.mjs --json > qa-artifacts/perf-budget-current.json

# CI downloads the visual job's short-lived artifact containing perf-base.json measured
# from the isolated base build (isolated git archive; no second baseline build).
bun run quality:report -- \
  --playwright-json qa-artifacts/playwright-report.json \
  --perf-json qa-artifacts/perf-budget-current.json \
  --base-perf-json qa-artifacts/visual-ci/run-20260101T000000Z-1234/perf-base.json \
  --artifact-dir qa-artifacts/quality-report
```

CI's `browser` job depends on the `visual` job and downloads the actual `visual-ci`
artifact. CI reads `run-*/report.json` and its sibling `perf-base.json` from one run.
Multiple runs are ambiguous and fail the step. Individual reports inside
`before-capture/` and `after-capture/` describe only one side of the comparison.
The CLI rejects those files as `--visual-ci-json` inputs.
When `perf-base.json` is present it is passed as `--base-perf-json`; when the
visual baseline was skipped or unavailable, no synthetic baseline is substituted and the
JS baseline is reported as `UNKNOWN` with a warning. Optional baseline Playwright and
visual-ci inputs remain available locally for equivalent comparisons.

- Human output is Markdown on stdout; `--json` prints the JSON report instead.
- `--artifact-dir` (default `test-results/quality-report`, override with
  `QUALITY_REPORT_ARTIFACT_DIR`) writes lightweight `report.json` and `summary.md`.
  `--no-artifact` disables writes.
- Input flags also have `QUALITY_REPORT_*` environment fallbacks and `--key=value` form;
  run `bun run quality:report -- --help`.
- The visual-ci adapter is file-based and loose: it reads only `result`, `ok`, full
  40-hex `base`/`head`, numeric `summary` fields (`compared`, `added`, `removed`,
  `errors`, `failures`, `approved`) and safe numeric `counts`. It never imports
  `scripts/visual-ci-lib.mjs` or other A02 files and drops unknown fields/warnings.
- No secret/PII-bearing fields are copied: Playwright attachments, stdout, stderr,
  errors and non-skip annotations stay out of the report; perf resource lists and
  query/hash fragments are dropped; visual warning text and unknown fields are dropped.

### JS per-route comparison semantics

- Comparable paths are normalized to a pathname: origin, query, hash and trailing slash
  are stripped (`https://host/guide/?token=...` becomes `/guide`), so route matching never
  carries query strings or host details.
- A delta is reported only when **both** current and baseline entries have `status: "ok"`
  and a finite non-negative `transferBytes`. Results carry `deltaBytes`, `deltaKib`,
  `deltaPercent` (null when baseline bytes are 0) and `change`
  (`regression`/`improvement`/`unchanged`/`UNKNOWN`).
- Missing baseline file, missing route in baseline, or a baseline entry whose status is
  not `ok` (for example `/guide` HTTP 404 `skipped`, or `error`) produces:
  `baseline.status: "unavailable"`, `deltaStatus: "unavailable"`, `deltaBytes: null`,
  `deltaKib: null`, `deltaPercent: null`, `change: "UNKNOWN"`. It is never treated as
  `0` or as an improvement/regression.
- `summary.totalDeltaBytes`/`totalDeltaKib` are `null` when no route is comparable.
  Baseline-only routes are listed under `onlyInBaseline` and counted, not silently dropped.
- Exit codes: `0` report generated with no gate failures; `1` unexpected skips,
  `--fail-on-js-regression` with a regression, or `--require-baseline` with missing
  comparable baseline; `2` invalid arguments or malformed/unreadable input (with a clear
  `QUALITY REPORT ERROR:` line and no raw file contents/stack trace).
- `--require-baseline` fails if any available current section lacks a comparable baseline
  (JS routes with unavailable baseline, or skip counts without a baseline report).

### Wired command and CI flow

`package.json` provides:

```json
"quality:report": "node scripts/quality-report.mjs"
```

In CI's browser job, Playwright writes the full JSON reporter file and the post-build
budget step writes the perf report under the persistent, gitignored `qa-artifacts/`
directory (outside `test-results/`, so later dev/PWA runs cannot delete the full JSON):

```sh
mkdir -p qa-artifacts
PLAYWRIGHT_JSON_OUTPUT_NAME=qa-artifacts/playwright-report.json \
  bun run test:e2e -- --reporter=line,json

DEPLOY_TARGET=node bun run build && \
  node scripts/perf-budget.mjs --json > qa-artifacts/perf-budget-current.json
```

The `browser` job depends on the `visual` job (`pull_request`/`push` only) and downloads
its short-lived `visual-ci` artifact, which includes `perf-base.json` measured from the
isolated base build (`node scripts/perf-budget.mjs --json --root <base-root>`). It passes
that actual base report when present:

```sh
bun run quality:report -- \
  --playwright-json qa-artifacts/playwright-report.json \
  --perf-json qa-artifacts/perf-budget-current.json \
  --base-perf-json qa-artifacts/visual-ci/run-.../perf-base.json \
  --artifact-dir qa-artifacts/quality-report
```

If the visual job was skipped or its artifact/base perf file is unavailable, CI omits
`--base-perf-json`; the JS baseline is then reported as `unavailable`/`UNKNOWN`, never
zero or fabricated. CI uploads `qa-artifacts/quality-report/` with `if: always()` (7-day
retention) and keeps failure reports on failure. Optional baseline Playwright and
visual-ci reports remain available locally:

```sh
bun run quality:report -- \
  --playwright-json qa-artifacts/playwright-report.json \
  --base-playwright-json qa-artifacts/playwright-report-base.json \
  --perf-json qa-artifacts/perf-budget-current.json \
  --base-perf-json qa-artifacts/visual-ci/run-.../perf-base.json \
  --visual-ci-json qa-artifacts/visual-ci/run-.../report.json \
  --artifact-dir qa-artifacts/quality-report
```

Add `--require-baseline` when the branch policy requires a comparable baseline and
`--fail-on-js-regression` when JS deltas should gate; absolute budgets remain enforced
by `perf:budget`. On `pull_request`, do not use `pull_request_target`, keep secrets out
of the job, and do not pass `--update` or auto-approval flags.

## Migrating derived projects to Node 26.15.1, Bun 1.5 and TypeScript 6.0.3

Authoritative pins and the contract stay in [package.json](../package.json),
[.node-version](../.node-version), `bun.lock` and [CONTRACT.md](../CONTRACT.md); do not
copy a second version table into product docs. Use [upgrading.md](upgrading.md) for the
scoped upgrade helper (inspect/patch/apply-check first; local changes stay manual),
[environment.md](environment.md) for runtime variables and
[deployment.md](deployment.md) for Node image/deployment details.

### Node 22/24 → 26.15.1 and Bun 1.5

1. Record the baseline: `node -v`, `bun -v`, `git status`, current `.node-version`,
   `package.json` (`engines`, `packageManager`, `typescript`/`typescript-eslint`), CI
   setup actions and the Docker/Node base image.
2. Install Node `26.15.1` (`.node-version` currently `26.15.1`) and Bun `1.5.0`
   (`packageManager: bun@1.5.0`, `engines.node: ^26.15.1`, `engines.bun: >=1.5.0 <2`).
   Update local shells, CI Node/Bun setup and the Docker/Node base image together; align
   `@types/node` with the Node major when a product overrides it (the starter already
   pins matching types). Keep Rust toolchain files out of this change unless separately
   intended.
3. Reinstall with the declared Bun: `bun install --frozen-lockfile`. If Bun 1.5 requires
   a lockfile rewrite, run `bun install` deliberately on a migration branch, review the
   `bun.lock` diff and commit it; never hand-edit lockfiles or mix npm/pnpm/yarn locks.
4. Verify on the exact revision: `node --version` (`v26.15.1`), `bun --version` (`1.5.0`),
   `bunx tsc --version` (`6.0.3`), then `bun run verify` (check, lint, unit, build). For
   UI changes also run `bun run test:e2e` and `bun run test:dev` where Playwright browsers
   are available; for Rust changes run `bun run test:api`, formatting and Clippy. If a
   deploy target changed, run the relevant Node/Cloudflare smoke commands from
   [project-blueprint.md](project-blueprint.md) and [deployment.md](deployment.md); never
   run `build:deploy` as verification.
5. Short rollback: revert the migration commit(s) on a disposable branch, or restore the
   recorded `.node-version`, `package.json` `engines`/`packageManager`, CI/Docker setup
   and `bun.lock` from the baseline commit, then run `bun install --frozen-lockfile` with
   the previous Bun and confirm `node -v`/`bun -v`. Never force a rollback over newer
   local edits; prefer `git revert` when history is shared.

### TypeScript 6.0.3 until a peer supports 7.1.2

The starter pins `typescript` `6.0.3` with `typescript-eslint` `8.76.0`. The installed
`typescript-eslint` peer range is `typescript >=4.8.4 <6.1.0`, so TypeScript `7.1.2`
(and even 6.1+) is outside the peer range today. Keep `6.0.3`; do not upgrade TypeScript
alone, add peer overrides, or install with `--legacy-peer-deps`.

- Verify before/after: `bunx tsc --version`, inspect `node_modules/typescript-eslint/package.json`
  `peerDependencies.typescript`, then run `bun run check`, `bun run lint` (type-aware
  typescript-eslint rules) and `bun run verify`.
- Upgrade only when a `typescript-eslint` release's peer range includes `7.1.2`; upgrade
  `typescript` and `typescript-eslint` together on a branch, regenerate `bun.lock` with
  the declared Bun, review the diff, then run the same checks and focused type-aware
  lint. Roll back by reverting `package.json` and `bun.lock` and running
  `bun install --frozen-lockfile`.

## Package evidence

Focused checks for this package (fixtures only; no full e2e, build or server):

```sh
node --check scripts/quality-report-lib.mjs
node --check scripts/quality-report.mjs
bunx svelte-check --tsconfig ./tsconfig.json
bunx vitest run tests/quality-report.test.ts
bunx eslint scripts/quality-report-lib.mjs scripts/quality-report.mjs tests/quality-report.test.ts
bunx prettier --check scripts/quality-report-lib.mjs scripts/quality-report.mjs tests/quality-report.test.ts docs/quality-report.md
```

The helper is typed with JSDoc under strict `checkJs` without `@ts-nocheck` or broad
`any`, so `svelte-check` / `bun run check` type-checks it with the rest of the repo.

The unit suite covers the 32-skip audit by project/category/reason, unexpected skip
detection (wrong project, unknown reason, missing reason), custom allowlist validation,
comparable vs missing JS baseline (`unavailable`/`UNKNOWN`, null deltas), malformed
input fail-closed errors, visual-ci loose adapter, CLI exit codes (`0`/`1`/`2`),
artifact writing, and synthetic-secret non-leakage.
