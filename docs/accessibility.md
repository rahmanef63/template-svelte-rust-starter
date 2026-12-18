# Accessibility and visual validation

This guide covers the automated accessibility gate, the manual WCAG 2.2 AA review
checklist, and the reproducible visual diff workflow. [DESIGN.md](../DESIGN.md) owns the
UI contract; this file explains how to verify a change against it.

## Automated accessibility checks

`tests/accessibility.e2e.ts` uses `AxeBuilder` from `@axe-core/playwright` with axe-core
4.14.1. Run it through the existing browser gate:

```sh
bun run test:e2e -- tests/accessibility.e2e.ts
bun run test:e2e -- tests/accessibility.e2e.ts --project=desktop
bun run test:e2e -- tests/accessibility.e2e.ts --project=narrow-mobile
```

The suite runs against the production preview build started by
[playwright.config.ts](../playwright.config.ts).

### What each route test asserts

For `/`, `/guide`, `/apps/dashboard`, `/apps/live-data`, `/apps/notes`,
`/apps/assistant` and `/apps/settings`:

- HTTP 200 and settled initial state (hydrated shell, clean-clone disabled states for
  notes and assistant).
- One visible level-1 heading; app routes expose the active app label as its accessible
  name. One visible `main` landmark. Document `lang` and title match public
  configuration.
- No document-level horizontal overflow at the project's viewport width (reflow smoke
  check at 320 and 390 CSS px for mobile projects; 1280 px for desktop projects).
- Axe scan with tags `wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`, `wcag22aa` and
  `best-practice`. Axe 4.14.1 ships the WCAG 2.2 AA `target-size` rule disabled by
  default; the suite explicitly enables it because 2.5.8 is in scope. The gate fails on
  **serious** or **critical** violations. Moderate and minor violations are not ignored:
  they are recorded as test annotations, and the full violations/incomplete payload is
  attached as `axe-<route>.json` for review.
- No blanket rule disables or node exclusions are configured. If a future third-party
  widget needs a narrowly scoped exception, justify it in code beside the exact selector,
  document it here, and keep the rest of the route scanned.

### Project scope and runtime

Full-route axe scans (all seven routes plus the open workspace menu state) run in
`desktop` and `narrow-mobile`. The `mobile`, `webkit` and `firefox` projects run the core
route checks on `/`, `/guide`, `/apps/dashboard` and `/apps/settings`, while keyboard,
menu, mode-control, hydration and offline tests run in every project. Tests outside a
project's scope are reported as explicitly skipped with the reason in the test name; no
required check is silently omitted. This keeps five-browser runtime reasonable while
still exercising every route at 320 px, 390 px and desktop widths in Chromium.

### Interaction and state coverage

- Keyboard: skip link becomes visible on focus, shows a non-none outline of at least
  2 px, and moves focus to `[data-app-scroll]`; workspace menu opens with Enter, closes
  with Escape and restores focus to its trigger; selecting a workspace item updates the
  trigger label and breadcrumb; settings and dashboard segmented controls expose
  `aria-pressed` and respond to Enter/Space; the native disclosure toggles with Enter.
- Hydration: workspace trigger and mode buttons stay disabled with accessible names until
  scripts resume, then accept keyboard activation. The native workspace input stays
  editable before hydration.
- Offline / PWA disabled defaults: the default build registers no service worker and
  renders no `[data-testid="pwa-controls"]` or offline notice. After `context.setOffline`
  and an `offline` event, no misleading offline UI appears and the shell remains usable.
  PWA offline behavior is opt-in via `PUBLIC_PWA_ENABLED=true` and is not part of the
  default test matrix.
- Open workspace menu axe scan runs in `desktop` and `narrow-mobile`; the menu's keyboard
  behavior is checked in every project.

### Automated coverage limits

Axe checks the DOM in its current state. It cannot prove keyboard operability, focus
order, screen-reader announcements, zoom/reflow behavior, motion preferences, touch
target usability for every custom control, or contrast over translucent/gradient
backgrounds. `incomplete` results from axe (for example color-contrast that depends on a
backdrop) require manual review. The default tests do not enable optional integrations
(Convex, Rust, auth, AI/MCP) or run axe against their populated/error states; those states
need the same axe scan when their configuration is tested. Dark theme tokens are not
exercised by default because the starter does not persist a theme switch.

## Manual WCAG 2.2 AA checklist

Run this review on desktop and narrow phone widths for any UI change. Use real keyboard
navigation and browser zoom, not only automated tests.

| Area                              | Check                                                                                                                            | Automated or visual support                                                                                                                   |
| --------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1.1 Non-text content            | Decorative images have empty alt; meaningful images have useful alt; icon-only controls have accessible names.                   | Axe covers basic image/button/name rules.                                                                                                     |
| 1.3.1 Info and relationships      | Headings outline sections; lists, tables, labels, landmarks and `aria-current` are semantically correct.                         | Axe + route semantics cover landmarks and names; heading hierarchy and table structure need manual review.                                    |
| 1.3.4 / 1.4.10 Reflow             | At 320 CSS px and 400% zoom there is no horizontal document scroll; tables/rails scroll inside their own container.              | Route tests check document overflow at configured widths; zoom is manual.                                                                     |
| 1.4.1 Use of color                | Status, focus, errors and active modes are understandable without color alone.                                                   | Manual.                                                                                                                                       |
| 1.4.3 / 1.4.11 Contrast           | Text, controls, focus ring and boundaries meet 4.5:1 / 3:1 in light and dark tokens. Check translucent topbar and muted panels.  | Axe checks many contrast pairs in light mode; dark mode and translucent backgrounds are manual.                                               |
| 1.4.4 / 1.4.12 Text spacing       | Resize text and apply increased line/letter/word spacing without clipping or overlap.                                            | Manual.                                                                                                                                       |
| 2.1.1 Keyboard                    | Every action, including workspace switch, mode buttons, disclosure, notes and assistant controls, works with keyboard only.      | Keyboard tests cover shell, modes, disclosure; full screen flows are manual and covered in `tests/assistant.e2e.ts` / `tests/starter.e2e.ts`. |
| 2.1.2 No keyboard trap            | Focus can leave menus, dialogs and forms with Tab/Escape.                                                                        | Manual; workspace Escape covered.                                                                                                             |
| 2.4.1 Bypass blocks               | Skip link reaches the scrollable app content; landmarks identify page regions.                                                   | Automated keyboard test and axe.                                                                                                              |
| 2.4.2 Page title                  | Each route has a meaningful unique title.                                                                                        | Route tests.                                                                                                                                  |
| 2.4.3 Focus order                 | Tab order follows visual order on mobile dock, desktop rail, topbar and forms.                                                   | Manual.                                                                                                                                       |
| 2.4.7 Focus visible               | Every keyboard-focusable control shows a visible focus indicator in all supported browsers.                                      | Skip link checked automatically; other controls manual (also inspect `:focus-visible` styles).                                                |
| 2.4.11 Focus not obscured         | Focused controls are not hidden behind the sticky topbar or mobile dock.                                                         | Manual at 320 px and with keyboard scrolling.                                                                                                 |
| 2.5.3 Label in name               | Visible labels match accessible names; icon-only buttons have clear names.                                                       | Axe + role selectors; manual copy review.                                                                                                     |
| 2.5.8 Target size (minimum)       | Controls are at least 24x24 CSS px, or meet an exception; primary touch controls follow the shared approximately 44 px contract. | Axe `target-size` (WCAG 2.2 AA) runs; visual/touch review is manual.                                                                          |
| 2.2.2 Pause, stop, hide           | Loading/streaming states can be stopped; no unavoidable moving content.                                                          | Assistant stop-generation flow in `tests/assistant.e2e.ts`; motion manual.                                                                    |
| 2.3.3 Animation from interactions | Motion respects `prefers-reduced-motion`; state is not conveyed only by animation.                                               | `tests/mobile-shell.e2e.ts` checks reduced-motion durations; manual visual review.                                                            |
| 3.2.2 On input                    | Changing input does not unexpectedly navigate or submit.                                                                         | Manual; workspace and mode tests show explicit state changes.                                                                                 |
| 3.3.1 / 3.3.2 Errors and labels   | Inputs have explicit labels; errors appear beside the field and explain recovery; no sensitive values are persisted.             | Axe for labels; error flows in `tests/assistant.e2e.ts` and notes UI; manual review of new forms.                                             |
| 4.1.2 Name, role, value           | Native controls or correct ARIA state (`aria-pressed`, `aria-current`, `aria-busy`) are exposed.                                 | Axe + interaction tests.                                                                                                                      |
| 4.1.3 Status messages             | Loading, saved, error and offline status use appropriate live regions without stealing focus.                                    | Manual review plus existing loading/status tests.                                                                                             |

Also review every visible string in context, including empty/error states, at 320 px and
desktop width. Record failing states and fix them in the same change; do not record
unexercised flows as passed.

## Visual diff workflow

`scripts/visual-check.mjs` captures deterministic Playwright Chromium screenshots and
compares them with stored baselines. It **never** starts a server or build, so it can run
against any already-running instance without competing with `test:e2e`.

### Screens and viewports

- Viewports (CSS pixels, device scale factor 1, light color scheme, `en-US`, UTC,
  reduced motion, animations disabled): `narrow` 320x640, `mobile` 390x844, `desktop`
  1280x800.
- Routes/states: `/`, `/guide`, `/apps/dashboard`, `/apps/live-data`, `/apps/notes`,
  `/apps/assistant`, `/apps/settings`, plus dashboard Interaction kit mode, settings
  disclosure open, and dashboard workspace menu open. That is 10 screens x 3 viewports =
  30 PNG captures per run.
- Each screenshot is full-page PNG at CSS scale; app shell routes remain viewport-height
  because the shell owns `[data-app-scroll]`.

### Commands

Start a production preview build in one terminal (same build used by Playwright e2e):

```sh
bun run build
bun run preview -- --host 127.0.0.1 --port 4197
```

Use the same clean-clone environment as the Playwright e2e `webServer` (`AUTH_ENABLED=false`,
`AI_ENABLED=false`, `MCP_*_ENABLED=false`, empty `PUBLIC_CONVEX_URL` / `RUST_API_URL`) so
conditional UI does not differ between captures. Then, in another terminal:

```sh
# Compare against existing baselines; exits non-zero on mismatch or missing baseline.
node scripts/visual-check.mjs

# Write/refresh baselines, then compare in a later run.
node scripts/visual-check.mjs --update
node scripts/visual-check.mjs

# Target a different running origin or directories.
node scripts/visual-check.mjs --base-url http://127.0.0.1:5173 \
  --baseline-dir test-results/visual-baseline \
  --artifact-dir test-results/visual-check
```

Equivalent environment variables: `VISUAL_BASE_URL` (falls back to
`PLAYWRIGHT_BASE_URL`, default `http://127.0.0.1:4197`), `VISUAL_BASELINE_DIR`
(default `test-results/visual-baseline`), `VISUAL_ARTIFACT_DIR` (default
`test-results/visual-check`), `VISUAL_MAX_DIFF_RATIO` (default `0.001`, i.e. 0.1% of
pixels) and `VISUAL_COLOR_THRESHOLD` (per-channel 0-255 tolerance, default `8`).
`PLAYWRIGHT_BROWSERS_PATH` is honored by Playwright, and `PLAYWRIGHT_CHROME_PATH` is
passed as Chromium's `executablePath`, matching `playwright.config.ts`.

Optional convenience scripts for `package.json` (not required; run the node commands
directly until added):

```json
"test:visual": "node scripts/visual-check.mjs",
"test:visual:update": "node scripts/visual-check.mjs --update"
```

### Outputs and exit behavior

- Every run creates a unique artifact directory
  `<artifact-root>/run-<UTC timestamp>-<pid>/` with `current/<viewport>/<screen>.png`,
  `diff/<viewport>/<screen>.png` for every non-zero diff, `report.json` and `report.md`.
- Compare mode never writes to the baseline directory. It exits `1` on any capture
  error, missing baseline, dimension mismatch or diff ratio above `--threshold`;
  warnings (for example baseline browser/platform mismatch) are included in both reports.
- `--update` writes baseline PNGs and `baseline.json` (schema, environment, viewports,
  screens) into the baseline directory only when every capture succeeds, and still exits
  `1` on capture errors. Review updated images before treating them as the new baseline.
- A diff image highlights changed pixels in red over a dimmed baseline; any non-zero pixel
  diff produces a diff image even when the ratio is within threshold.

### Baseline storage and CI Linux reproducibility

- Generated screenshots are **not committed**. The default baseline directory
  `test-results/visual-baseline` is inside the gitignored `test-results/`. Do not commit
  generated images or private screenshots. If a team explicitly chooses another path such
  as `tests/visual-baseline`, keep it gitignored/private and treat it as an external
  artifact rather than source.
- Baselines are only comparable when generated and checked with the same OS, Chromium
  build, Playwright version and font set. Use the CI Linux image/container (or the pinned
  Playwright Chromium on Linux with the same installed fonts) for both `--update` and
  compare. macOS/Windows fonts and antialiasing produce different pixels and are expected
  to mismatch a Linux baseline.
- Recommended CI flow: cache or restore the baseline directory from a dedicated Linux job
  or artifact keyed by OS + Playwright/Chromium version + font package set; run compare
  against a preview build; upload the per-run artifact directory (especially `report.md`,
  `report.json`, `current/` and `diff/`) on failure. Refresh baselines only in a
  deliberate job or PR (`--update`), inspect the new images, then publish the refreshed
  baseline directory as the CI cache/artifact for the matching key. Never auto-update
  baselines during a normal check.
- A full CI job could build once, start `bun run preview -- --host 127.0.0.1 --port 4197`,
  wait for readiness, run `node scripts/visual-check.mjs`, and upload
  `test-results/visual-check/`; the script itself performs a readiness check and fails
  with a clear message if the app is not reachable.

### Visual review checklist

- No clipping, overlap, hidden actions or unexpected scrollbars at 320, 390 and 1280 px.
- Sticky topbar, workspace menu, mobile dock and scroll content do not cover each other.
- Long names, mode switches and open disclosures keep readable hierarchy.
- Compare `diff/` images before accepting any intended visual change into a baseline.

## Limitations

- No physical device, touch hardware, screen reader or OS-level zoom test runs here;
  mobile projects emulate viewports/touch, and automated checks only approximate those
  experiences.
- Screenshots are Chromium headless on one Linux environment at device scale factor 1,
  light mode and reduced motion. Safari/Firefox rendering, dark mode and animated
  transitions need separate visual review.
- Axe and route tests use the clean-clone configuration (`AUTH_ENABLED=false`,
  `AI_ENABLED=false`, `MCP_*_ENABLED=false`, no Convex/Rust origin, PWA disabled). Enabled
  provider forms, authenticated notes, error/retry states and PWA offline/update UI need
  additional scans when changed.
- Automated contrast evaluation can return `incomplete` for translucent or layered
  backgrounds; verify those manually in light and dark tokens.
