# PWA and offline shell

The service worker and PWA controls are **opt-in** and off by default. A production build
with `PUBLIC_PWA_ENABLED=true` registers `/service-worker.js` (module worker, scope `/`)
only after the user's browser loads the app. Development builds, non-secure origins and
`PUBLIC_PWA_ENABLED=false` builds do not register a worker or render PWA controls.

The full starter and generated `demo` include this opt-in. Generated `site`, `data` and
`rust` projects omit the worker, its settings and `bun run test:pwa`.

## What ships

| Surface                | Source                                                                                                                                    | Behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Worker registration    | `src/lib/pwa/controller.ts`, `src/lib/pwa/environment.ts`, `PwaControls`                                                                  | `src/routes/+layout.ts` imports the controls only in production with `PUBLIC_PWA_ENABLED=true`. The layout component shares the guard through context. `navigator.serviceWorker.register('/service-worker.js', { type: 'module' })`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Service worker         | `src/service-worker.ts`, `src/service-worker/policy.ts`                                                                                   | Precaches `/offline.html` and immutable `_app/immutable/*` build assets into an app-scoped cache. Navigation is network-first with cached `offline.html` fallback. Never caches HTML pages, API/auth/MCP/apps data, tokens, cross-origin responses, query-string URLs, non-GET requests or sensitive-header requests.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Cache naming           | `src/lib/config/app-id.ts`, `cachePrefix`/`cacheName` in `src/service-worker/policy.ts`                                                   | `pwa:<APP_ID>:root:<build-version>` (default `APP_ID` = `svelte-rust-starter`). Only this app prefix is touched by cleanup; foreign caches are ignored. Activation keeps the current version and up to 2 previous versions, deleting at most 8 stale app caches per activation.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Offline fallback       | `static/offline.html`                                                                                                                     | Neutral static page (`noindex`, no app data, no browser storage). Includes a retry button and reloads on `online`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Update UX              | `src/lib/pwa/PwaControls.svelte`, `src/lib/pwa/state.ts`                                                                                  | Waiting worker shows `data-testid="pwa-update-toast"` with `data-testid="pwa-reload-button"` (Reload) and `data-testid="pwa-later-button"` (Later). Copy: `A new version is available. Reload to use it.` / `Update ready. Reload to finish.` / unsaved or active-operation warning.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Update protocol        | `src/lib/pwa/controller.ts`, `src/service-worker.ts`                                                                                      | Reload sends `{ type: 'ACTIVATE_UPDATE' }` to the waiting worker. The worker calls `skipWaiting()`, claims clients and replies `{ type: 'UPDATE_ACTIVATED', version }`. `controllerchange` and the reply put the page in `needsReload`; the page never auto-reloads and waits for an explicit Reload click.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Multi-tab coordination | `BroadcastChannel` `<APP_ID>:pwa` + safe `localStorage` flag; peer TTL in `src/lib/pwa/peer-dirty.ts`                                     | Tabs exchange only `update-available`, `activate-request`, `update-activating`, `update-activated`, `activation-blocked`, `update-dismissed`, `dirty-state` and `dirty-query` messages with a random tab id (dirty messages carry only tab id, boolean and timestamp; no form values). Dirty tabs send a 10-second heartbeat, peer entries expire after 90 seconds without a refresh, and bfcache/visibility resume re-queries peers and re-announces local dirty state. The only browser storage key is `<APP_ID>:pwa:flag` (default `svelte-rust-starter:pwa:flag`), holding `{ status, at, version? }` with a sanitized token version. No tokens, URLs, form values or app data are stored.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Unsaved work guard     | `src/lib/pwa/controller.ts`, `src/lib/pwa/state.ts`, `src/lib/pwa/guard.ts`, `src/lib/pwa/editable-dirty.ts`, `src/lib/pwa/peer-dirty.ts` | Input/change events on editable controls (including checkbox/radio groups, select and contenteditable, with IME composition awareness) compare against the initial value/default and mark the tab dirty only while changed. Reverting fields to their default, emptying every edited field or a form `reset` clears dirty state; contenteditable clears when emptied. Detached or programmatically cleared fields are pruned before activation/reload so rerenders do not lock updates. Components can hold explicit `dirty`/`busy` guard tokens: notes hold `dirty` while a draft or save is pending (its managed textarea is ignored by DOM heuristics) and the Assistant holds `busy` while setup, AI streaming or MCP requests run. Tokens release on save/cancel/stop/clear, component unmount and identity changes; no draft, value or credential is broadcast. Reload/activation is blocked while a tab is dirty or busy, including peer dirty tabs discovered through `dirty-query`; `You have unsaved changes. Save or discard them before reloading.` or `An operation is still running. Wait for it to finish before reloading.` appears with Reload disabled. bfcache `pageshow` and visibility resume resync connectivity/waiting/dirty state without reloading. |

A successful reset releases only reverted fields. Canceling reset or resetting
an unrelated form leaves other pending edits and active IME composition protected.
Use the explicit guard for managed state. A full or unavailable cache cannot discard
a successful online chunk response. Installation still requires a complete precache,
and network failures remain visible. Browser emulation does not certify installation,
OS eviction, sharing or recovery on a physical device.

## Configuration

| Setting                    | Default             | Notes                                                                                                                                                                  |
| -------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_PWA_ENABLED`       | `false`             | Set `true` at build and runtime for an enabled production Node build. Keep `false` for the default disabled build; no service worker request or controls are rendered. |
| `PUBLIC_SITE_URL`          | Empty               | Use the real HTTPS origin in production. Local smoke uses `http://127.0.0.1:<port>`.                                                                                   |
| `PUBLIC_SEO_INDEXABLE`     | `false`             | Keep `false` for smoke/preview; demo `/apps/*`, `/api/*`, `/auth/*` and the offline page remain noindex.                                                               |
| `DEPLOY_TARGET`            | `vercel` when unset | Smoke builds explicitly use `DEPLOY_TARGET=node` and start the generated `build/` output with `node build`.                                                            |
| `PLAYWRIGHT_BROWSERS_PATH` | Playwright default  | Optional browser cache directory respected by Playwright.                                                                                                              |
| `PLAYWRIGHT_CHROME_PATH`   | Unset               | Optional explicit Chromium executable path; when set, `tests/pwa-smoke.ts` passes it as `executablePath`.                                                              |

`PUBLIC_PWA_ENABLED` is declared as a public environment variable in `src/env.ts`; the
production build reads it at runtime as well as build time. Disabled builds must be built
and started with `PUBLIC_PWA_ENABLED=false`.

### PWA namespace ID for forks

`src/lib/config/app-id.ts` exports the single pure constant `APP_ID` (default
`svelte-rust-starter`). It is the only source for the service worker cache prefix/scope key
(`SW_APP_ID`), browser channel and storage flag (`PWA_APP_ID`), and smoke tests. Demo
branding changes in `src/lib/config/app.ts` or `product.ts` do **not** change `APP_ID`:
the internal browser namespace stays stable across rebrands, so existing installations keep
their update channel and caches. A fork shipped as a separate product/domain may keep the
default or change `APP_ID` deliberately (ASCII letters, digits, dots, dashes or underscores)
before the first PWA release. Changing it starts a fresh cache/channel/flag namespace;
cleanup only deletes caches with the **current** `APP_ID` prefix and never touches other
applications' caches. Old caches/flags under the previous prefix remain until the old app
version's rollback or manual site-data cleanup removes them; document that migration for
existing users rather than wildcard-deleting Cache Storage.

## Automated browser smoke test

`tests/pwa-smoke.ts` holds the Playwright/Chromium checks and exports
`runEnabledPwaSmoke` and `runDisabledPwaSmoke`. `scripts/test-pwa.mjs` is the standalone
runner that builds, stages, serves and cleans up. Neither file is matched by Vitest
(`tests/**/*.test.ts`) or the default Playwright config (`**/*.e2e.{ts,js}`), so the
standard disabled test suites never require `PUBLIC_PWA_ENABLED=true`. The browser CI
job and `scripts/verify-release.mjs` run `bun run test:pwa` alongside `test:e2e` and
`test:dev`, so the two-tab dirty-peer and update/rollback checks are release-gated.

### Package script

The runner is standalone and invoked through the `test:pwa` package script:

```json
"test:pwa": "node scripts/test-pwa.mjs"
```

Run it with `bun run test:pwa` or `node scripts/test-pwa.mjs`. `--help` prints usage.

### What `scripts/test-pwa.mjs` does

1. Acquires a per-checkout lock file in the OS temp directory and refuses to run if another
   smoke run is active. **Do not run this concurrently with other builds, gates or agents in
   this checkout**: `build/` and `.svelte-kit/` are shared build output. The script rebuilds
   sequentially.
2. Preserves any existing `build/` output in the temp directory and restores it in
   `finally`; if no `build/` existed, the script removes the output it created.
3. Runs three sequential builds with `bun run build` and explicit environment:
   - **A**: `DEPLOY_TARGET=node PUBLIC_PWA_ENABLED=true` (install, offline, cache checks)
   - **B**: `DEPLOY_TARGET=node PUBLIC_PWA_ENABLED=true` (second SvelteKit build version for update checks)
   - **C**: `DEPLOY_TARGET=node PUBLIC_PWA_ENABLED=false` (disabled default checks)
     Each build is moved to an isolated temp stage directory (minimal `package.json` with
     `type: "module"`, symlinked `node_modules`, copied `build/`) and verified for a distinct
     service-worker hash and `_app/version.json` version between A and B.
4. Picks dynamic free loopback ports (never `4173`, `4197`, `4198`, `4199`, `4201`, `3199`
   or `4005`) for the app and for a tiny cross-origin JSON fixture. It starts the built
   Node app with `HOST=127.0.0.1`, `PORT=<free>`, `ORIGIN=http://127.0.0.1:<port>`,
   `PUBLIC_SITE_URL=http://127.0.0.1:<port>`, `PUBLIC_SEO_INDEXABLE=false`,
   `PUBLIC_PWA_ENABLED=true|false` and disabled optional integrations (`AUTH_ENABLED=false`,
   `AI_ENABLED=false`, `MCP_CLIENT_ENABLED=false`, `MCP_SERVER_ENABLED=false`,
   `PUBLIC_POSTHOG_ENABLED=false`, empty `PUBLIC_CONVEX_URL`/`RUST_API_URL`).
5. Restarts build B on the same port and reuses the same Chromium context so the old page
   and waiting worker survive the restart.
6. Kills servers in `finally`, closes the fixture and removes temp directories; exits
   non-zero on failure with actionable diagnostics (registration/toast/browser state and
   captured build/server log tails).

**Expected runtime:** typically about 1–3 minutes on a developer machine; the three
production builds dominate (300 s timeout per build, 30 s server startup, 5 s stop grace).
No network services, credentials or secrets are used; all requests are loopback and
synthetic.

### Checks performed

Enabled builds (A→B):

- `navigator.serviceWorker.ready` and controller are present after registration (reloads
  once if a browser needs a fresh document for control); scope is `<origin>/`; exactly one
  registration exists and every active/waiting/installing script URL is
  `<origin>/service-worker.js`.
- Initial cache contains exactly the app-scoped cache for build A, with only
  `/offline.html` and `/_app/immutable/*` entries; offline entry is neutral HTML; assets
  are basic 200 non-HTML/JSON responses without unsafe cache headers, cookies, query
  strings or request secrets.
- Requests while online include `/api/*` (config, health, MCP), `/auth/*` (login/token),
  `/apps/*` data and route requests, HTML responses, query-string URLs, `Authorization`
  and `Range` requests, POST mutations, non-immutable brand assets and a cross-origin
  fixture. Afterward Cache Storage is unchanged, contains no forbidden path or secret
  body, and storage checks confirm no non-framework `sessionStorage` keys (SvelteKit
  owns its `sveltekit:*` keys), no IndexedDB, no cookies and no unexpected `localStorage`
  keys; the only allowed `localStorage` key is the sanitized PWA flag.
- With the network offline, press Enter on **Try again** on desktop and tap it in a
  separate 390 × 844 Chromium touch context. Each retry must receive a new worker
  response, preserve the requested URL and show the neutral `noindex` fallback without
  overflow. Restoring the connection must reopen settings automatically. The smoke
  test never navigates on behalf of the online listener. Emulation leaves the
  installed-device checks below to a physical device.
- After server restart with build B on the same port, `registration.update()` detects the
  waiting worker and shows the update toast copy/buttons. Later dismisses the toast while
  keeping the waiting worker and current page (marker and navigation count unchanged).
- A second tab opened while the update waits shows the toast, does not auto-reload, and
  does not disturb the first tab's Later dismissal.
- With the second tab clean, typing in the first tab's `/apps/settings` `Workspace name`
  marks that tab dirty and blocks the clean tab's Reload with the unsaved message, disabled
  Reload button, intact waiting worker, no `controllerchange` and no navigation. Clearing
  the first tab's input allows activation again. The controller treats empty editable
  values as clean, prunes detached/re-rendered fields, expires stale peer entries and
  clears state on form reset, with unit coverage in `tests/pwa-client.test.ts`.
- Typing in `/apps/settings` `Workspace name` marks the tab dirty; pressing Reload is
  blocked with the unsaved message, disabled Reload button, intact waiting worker, no
  `controllerchange` and no navigation. **Clearing the input must allow Reload again.**
- Explicit Reload sends `ACTIVATE_UPDATE`; the waiting worker activates, emits
  `controllerchange` and `UPDATE_ACTIVATED` with build B's version; the toast changes to
  `Update ready. Reload to finish.`; the second tab waits without auto-reloading; the
  first tab observes `controllerchange` without reloading. A second explicit Reload
  navigates, loads build B's version from `/_app/version.json`, clears the toast and leaves
  only app-scoped caches including build B's cache.
- Rollback check in a fresh browser context: unregister the own registration (matching
  scope `/` and `/service-worker.js` workers), delete app-scoped caches and the PWA flag,
  reload with registration blocked, and verify no registrations, controller, caches or
  PWA flag remain while the app still renders.

Disabled build (C):

- With `PUBLIC_PWA_ENABLED=false`, `/` and `/apps/settings` request no
  `/service-worker.js`, create no registration/controller/cache storage entries, render
  no `data-testid="pwa-*"` controls and write no PWA `localStorage` flag.

### Rollback and security behavior

- `PwaController.unregisterOwnRegistration({ confirm: true })` only unregisters
  registrations whose origin/scope is this app at `/` and whose worker scripts are
  `/service-worker.js`; other registrations are left alone and `confirm !== true` returns
  `{ skipped: true, ... }`. Controller `stop()` (component teardown) never unregisters
  workers.
- Unregistering a worker does **not** delete its Cache Storage. For a full rollback, also
  delete app-scoped caches whose names start with `pwa:<APP_ID>:root:` (default
  `pwa:svelte-rust-starter:root:`) and remove `<APP_ID>:pwa:flag` (default
  `svelte-rust-starter:pwa:flag`). The smoke rollback check demonstrates this sequence. Disable `PUBLIC_PWA_ENABLED` (or stop rendering `PwaControls`) before
  reloading so the app does not register again.
- The service worker never stores HTML app documents, `/api/*`, `/auth/*`, `/apps/*`
  navigation data, `/mcp/*`, `/convex/*`, `.well-known`, token paths, query-string URLs,
  non-GET requests, cross-origin responses, responses with `no-store`/`private`,
  `Set-Cookie`, `Vary: *`, or requests with `Authorization`/`Range` headers.
- The offline page is static, `noindex`, contains no `localStorage`/`sessionStorage`/
  `indexedDB`/`document.cookie` access, and only offers a network retry/reload. Keep it
  neutral if customizing.

## Manual device and browser checklist

Chromium automation is **not** a physical device. Complete these checks on real iPhone/iPad
(Safari) and Android (Chrome) before publishing a PWA-enabled release. Use a production-like
HTTPS deployment (or trusted local certificates) with `PUBLIC_PWA_ENABLED=true`,
`PUBLIC_SITE_URL` set to the deployment origin and `PUBLIC_SEO_INDEXABLE=false` for staging.

### Install: iPhone and iPad

1. Open the site in Safari (not an in-app browser), confirm the page loads and the
   iOS install guidance appears only when non-standalone on an iOS device.
2. Tap **Share → Add to Home Screen**, confirm name/icon (apple-touch-icon), add it, and
   launch from the home screen icon. Verify it opens standalone without Safari chrome,
   respects safe areas and starts at `/`.
3. Dismiss/ignore iOS install guidance and verify it stays dismissed for the session; there
   is no `beforeinstallprompt` on iOS.
4. Close and relaunch from the home screen: verify cached immutable assets load and the
   manifest name/theme color match.

### Install: Android (Chrome)

1. Open the site in Chrome over HTTPS; wait for the install prompt (`beforeinstallprompt`)
   and verify `data-testid="pwa-install-cta"` appears with Install / Not now, or use the
   Chrome menu **Install app / Add to Home screen** if the prompt is unavailable.
2. Accept install and verify the installed standalone app opens at `/` with the 192/512
   maskable icons, name and theme color; test Not now dismissal too.
3. Confirm the app does not show install UI when already installed/standalone.

### Update, resume, offline and multi-tab behavior

1. Install/open build A, leave the app open, deploy build B with a changed client asset
   version, then return to the tab or trigger an update check. Verify the update toast
   appears with Reload and Later.
2. Choose Later, switch tabs/apps and return: the current page must remain (no auto
   reload), the waiting worker stays ready, and a second open tab shows the update without
   auto-reloading.
3. Type into a form (for example `/apps/settings` Workspace name), attempt Reload, and
   verify the unsaved warning and disabled Reload button. Clear/reset the field and verify
   Reload is enabled again.
4. Tap Reload, verify the update-ready state, then tap Reload again to finish. Confirm the
   app reloads into the new version (check application version/cache names) with no stale
   chunk errors.
5. Toggle airplane mode/offline: while offline, open a new in-scope URL and verify the
   neutral offline page; return online and verify the app reloads/recovers. Background the
   app or lock the phone, resume, and verify the page remains usable and reconnect notices
   appear when connectivity returns.
6. Close every tab/window and reopen the installed app: verify the active worker version
   is retained and navigation works online and via the offline fallback.

### Rollback

1. Disable `PUBLIC_PWA_ENABLED` (or remove PwaControls) and deploy the rollback build. Note
   that clients with an existing worker keep that worker and its caches until they
   unregister or clear site data; server rollback alone does not purge cached assets.
2. On a test device, clear the site's service worker and cache storage from browser/App
   settings or run the documented rollback sequence (`unregisterOwnRegistration({ confirm: true })`,
   delete `pwa:<APP_ID>:root:*` caches, remove `<APP_ID>:pwa:flag`).
3. Reload; verify no registration/controller, no app-scoped caches, no PWA controls and
   normal network-rendered pages. Repeat on an installed home-screen app to confirm it
   falls back or needs reinstall per browser behavior.

### Cache removal and storage verification

1. In desktop Chrome DevTools → **Application → Service Workers**, confirm only the app
   worker at `/service-worker.js` (scope `/`) is present; use Unregister and Update on
   reload for diagnostics.
2. In **Application → Cache Storage**, verify only `pwa:<APP_ID>:root:<version>` keys
   exist (default `pwa:svelte-rust-starter:root:<version>`) and contain only `/offline.html` plus `_app/immutable/*` entries. Reload,
   update, and check bounded old-version retention (up to 2 previous app versions).
3. In **Application → Storage**, clear site data and verify a fresh load recreates only the
   expected cache and safe PWA flag; inspect Local Storage, Session Storage, IndexedDB and
   Cookies for no tokens or private response data (no `/api`, `/auth`, `/apps` data, MCP
   payloads or cross-origin caches).

### Lighthouse and general manual checks

1. Run Chrome DevTools **Lighthouse** (and/or PageSpeed Insights) against the HTTPS
   deployment for Performance, Accessibility, Best Practices and SEO. Note that Lighthouse
   versions differ in whether/which PWA audits are included; pair automated scores with
   the Application panel checks above (worker active/controlled, manifest parsed, icons
   fetchable, offline navigation returns the fallback, no console errors).
2. Check `/site.webmanifest`, icons, apple-touch-icon, theme-color and viewport/safe-area
   rendering at narrow mobile widths and landscape. Verify keyboard focus/activation for
   Later/Reload/install buttons and status announcements (`role="status"`, `aria-live`).
3. Test desktop Chrome, Firefox and Safari fallbacks, plus real iOS Safari and Android
   Chrome. Verify no console errors on load, update, offline navigation, reconnect and
   rollback.
4. **Limits:** The automated smoke test runs headless Chromium via Playwright and uses
   Chromium emulation for offline/service-worker behavior. It cannot prove physical-device
   install flows, iOS Safari Add to Home Screen quirks, Android WebAPK/Play Store install
   UI, OS background suspension/eviction, real storage quotas, touch gestures, battery/network
   switching or installed-app resume. Those require the manual checklist on physical
   hardware; this repository's smoke output is not device evidence.
