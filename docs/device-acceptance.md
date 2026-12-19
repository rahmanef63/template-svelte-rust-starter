# Physical device acceptance

This guide defines how to run real-device acceptance checks for iOS Safari and Android
Chrome and how to read the evidence without overstating it. The runner uses only Node
built-ins and the standard W3C WebDriver HTTP protocol; it adds **no dependencies**.
The package script is `bun run test:device`; probe with
`node scripts/device-acceptance.mjs probe --json`. Live hardware stays manual/opt-in: CI's
`device-acceptance` job runs only on `workflow_dispatch` on the trusted default branch
with repository variable `RUN_DEVICE_ACCEPTANCE=true`, the `device-acceptance` GitHub
Environment, and the dedicated `starter-device` self-hosted runner label. Without a
configured target it exits non-zero/UNTESTED and is never a pass.

The entrypoint is [scripts/device-acceptance.mjs](../scripts/device-acceptance.mjs) with
its loopback WebDriver client in [scripts/device-webdriver.mjs](../scripts/device-webdriver.mjs).
Unit and mock-runner validation lives in
[tests/device-acceptance.test.ts](../tests/device-acceptance.test.ts).

## Evidence levels

| Level                            | What it proves                                                                                                                          | What it does not prove                                                                     |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Hardware probe (`probe`)         | Binary presence, authorized physical device counts and configured env **names** on this machine                                         | That any browser flow passed                                                               |
| Automated WebDriver physical run | Measurements on a connected, test-tagged physical device through a local Appium/WebDriver endpoint with a driver-reported physical flag | Manual checklist items (pinch, PWA install/update, offline cold reopen, full IME behavior) |
| Manual checklist                 | Human observations on the physical device and installed PWA                                                                             | Automated repeatability; record it separately from automated checks                        |
| Local mock WebDriver tests       | Runner/config/evidence logic using `mock: true` capabilities                                                                            | Physical hardware behavior; mock runs always exit non-zero and set `hardwareClaim: false`  |

Chromium/Playwright automation and the local mock WebDriver are **not** physical devices.
An emulator or simulator is refused as physical evidence. Never mark a device row passed
from unit tests, mock runs, emulator output or a desktop browser.

## Hardware availability probe

`probe` checks availability without exposing personal data or contacting any network
service. It prints counts and env **names only**, never serial numbers, UDIDs, device
names or env values:

```sh
node scripts/device-acceptance.mjs probe
node scripts/device-acceptance.mjs probe --json
```

What it inspects:

- `adb` binary presence and `adb devices` state counts (`device` authorized, `unauthorized`,
  `offline`, other). Serials and models are discarded immediately.
- iOS tool presence (`xcrun`, `idevice_id`, `idevicedebug`, `tidevice`, `pymobiledevice3`)
  and `idevice_id -l` line count. UDIDs are discarded immediately.
- `appium` binary presence on `PATH`.
- Device-farm env **names** only when present: `BROWSERSTACK_USERNAME`,
  `BROWSERSTACK_ACCESS_KEY`, `SAUCE_USERNAME`, `SAUCE_ACCESS_KEY`, `LAMBDA_USERNAME`,
  `LAMBDA_ACCESS_KEY`, `DEVICE_FARM_URL`, `DEVICE_FARM_TOKEN`, plus configured
  `DEVICE_ACCEPTANCE_*` names. Configured farms are counted, never contacted.
- `physicalDeviceCount` = authorized Android devices + physical iOS devices. Emulators,
  simulators and mock drivers never count.
- `status` is `HARDWARE_DETECTED` when count > 0, otherwise `UNTESTED`. `physicalClaim`
  is always `false` for the probe because availability is not acceptance evidence.
- `probe` exits `0` after a successful inventory even when the count is `0`; `run`
  exits non-zero with explicit `UNTESTED` when no target is configured or reachable.

## Runner configuration and safety rules

All run options can be given as CLI flags or environment variables; CLI values win.

| Setting            | CLI                 | Environment                         | Rules                                                                                                                                                                            |
| ------------------ | ------------------- | ----------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| WebDriver endpoint | `--endpoint`        | `DEVICE_ACCEPTANCE_ENDPOINT`        | Required. Loopback `http(s)` origin only (`localhost`, `127.0.0.1`, `[::1]`); no credentials, path, query or fragment. Redirects are refused and requests use a bounded timeout. |
| Staging origin     | `--staging-url`     | `DEVICE_ACCEPTANCE_STAGING_URL`     | Required. Exact `https` origin, no path/query/wildcard/credentials. Must exactly match one allowlist entry.                                                                      |
| Exact allowlist    | `--allowed-origins` | `DEVICE_ACCEPTANCE_ALLOWED_ORIGINS` | Required. Comma-separated exact HTTPS origins; no wildcards, suffixes or prefix matching.                                                                                        |
| Dedicated test tag | `--device-tag`      | `DEVICE_ACCEPTANCE_DEVICE_TAG`      | Required. Must start with `test-`/`test_` or `ci-`/`ci_`; personal untagged device names are refused.                                                                            |
| Platform           | `--platform`        | `DEVICE_ACCEPTANCE_PLATFORM`        | Required. `ios-safari` or `android-chrome`.                                                                                                                                      |
| Build label        | `--build`           | `DEVICE_ACCEPTANCE_BUILD`           | Optional, default `unknown`. Letters, digits, `.`, `_`, `+`, `-`; stored in evidence filename. Use the commit SHA or release build.                                              |
| Evidence directory | `--evidence-dir`    | `DEVICE_ACCEPTANCE_EVIDENCE_DIR`    | Optional, default `.device-acceptance`. Prefer a path outside the repository or a temp directory; never commit evidence.                                                         |
| Request timeout    | `--timeout-ms`      | `DEVICE_ACCEPTANCE_TIMEOUT_MS`      | Optional, integer 500–120000 ms, default `15000`.                                                                                                                                |

Additional invariants:

- The route is fixed to `/apps/settings` (the real settings slice with the
  `#workspace-name` input). If the page exposes **zero** visible editable controls the run
  fails with `FAILED CHECK editable-controls-present`.
- Every run creates a **fresh dedicated WebDriver session** and always deletes it in a
  `finally` block. Existing sessions are not reused.
- The runner sends only fixed capability sets plus the dedicated tag:
  - `ios-safari`: `browserName=Safari`, `platformName=iOS`, `appium:automationName=XCUITest`,
    `appium:noReset=false`, `appium:newCommandTimeout=180`, `appium:deviceName=<test tag>`.
  - `android-chrome`: `browserName=Chrome`, `platformName=Android`,
    `appium:automationName=UiAutomator2`, `appium:noReset=false`, `appium:newCommandTimeout=180`,
    `appium:deviceName=<test tag>`.
- **Dedicated target verification fails closed**: returned session capabilities must report
  the expected `platformName`, `browserName`, matching `automationName`
  (`XCUITest`/`UiAutomator2`) and a tag/`deviceName` exactly equal to the configured
  `test-*`/`ci-*` tag. Missing tag, wrong tag/device name (for example a personal device),
  or driver/platform/browser mismatch produces `target-refused` / `REFUSED_TARGET` exit `7`
  with no navigation, no measurements and `hardwareClaim: false`.
- No arbitrary URL can be injected: navigation is limited to the allowlisted staging
  origin at `/apps/settings` and the fixed public `/guide` route for the bfcache back probe.
  Every navigation and URL-changing step is verified through WebDriver `GET /url`: the
  final URL must be the **exact same allowlisted HTTPS origin and expected path** with no
  foreign origin, extra path, query string, fragment or credentials. A redirect or foreign
  final URL fails closed (`route-url-exact-allowlist`, `location-exact-allowlist-after-input`,
  `location-exact-allowlist-after-rotation`, `guide-url-exact-allowlist`,
  `back-url-exact-allowlist`) and stops further page actions.
- The endpoint must be loopback. Bind the local Appium server to `127.0.0.1`; do not expose
  it on `0.0.0.0`, a LAN interface or the internet.

## Running on a real device

### Prerequisites

- An HTTPS staging deployment of the exact build under test, with
  `PUBLIC_PWA_ENABLED=true` when verifying install/update/offline behavior. Use staging
  only, never production data or accounts.
- A **dedicated test-tagged physical device** (`test-*` / `ci-*`) whose Appium device
  name or driver-returned tag capability exactly matches `DEVICE_ACCEPTANCE_DEVICE_TAG`.
  Attach only that device to the host running Appium (or configure Appium default
  capabilities for that single tagged device). The runner sends the dedicated tag as
  `appium:deviceName` and then requires the returned capabilities to match it; a personal
  or untagged device fails closed with exit `7`. Serial numbers/UDIDs are never sent or
  stored.
- A local Appium/W3C WebDriver server bound to loopback, installed and managed by the
  operator (not a repository dependency).

### iOS Safari (physical iPhone/iPad)

1. Use a macOS host with Xcode/WebDriverAgent support, a paired/trusted physical iOS
   device and a signed WebDriverAgent build. Start Appium with the XCUITest driver bound
   to `127.0.0.1:4723`.
2. Confirm the device is the tagged test device and no simulator is booted/selected.
3. Run:

```sh
node scripts/device-acceptance.mjs probe --json
DEVICE_ACCEPTANCE_ENDPOINT=http://127.0.0.1:4723 \
DEVICE_ACCEPTANCE_STAGING_URL=https://staging.example.test \
DEVICE_ACCEPTANCE_ALLOWED_ORIGINS=https://staging.example.test \
DEVICE_ACCEPTANCE_DEVICE_TAG=test-iphone-01 \
DEVICE_ACCEPTANCE_PLATFORM=ios-safari \
DEVICE_ACCEPTANCE_BUILD="$(git rev-parse --short HEAD)" \
  node scripts/device-acceptance.mjs run --evidence-dir /tmp/device-evidence
```

### Android Chrome (physical Android phone/tablet)

1. Enable USB debugging, authorize the host and install Chrome on a tagged test device.
   Start Appium with the UiAutomator2 driver bound to `127.0.0.1:4723`.
2. Verify `adb devices` shows exactly the dedicated test device as `device`.
3. Run the same command with `DEVICE_ACCEPTANCE_PLATFORM=android-chrome` and the matching
   test tag. Do not run against an emulator image; emulator capabilities are refused.

### When no physical hardware is attached

1. Run `node scripts/device-acceptance.mjs probe --json`. Expect
   `hardware.physicalDeviceCount: 0` and `status: "UNTESTED"`.
2. Run the runner: it prints explicit `UNTESTED` and exits non-zero (`3` when no target is
   configured or the session cannot be created; `2` for invalid config). This is the
   correct result — do not replace it with a mock/emulator PASS.
3. Keep local mock tests (`bunx vitest run tests/device-acceptance.test.ts`) as runner
   validation only; they mark evidence `runner-validation` / `NONPHYSICAL` with
   `hardwareClaim: false`.
4. Provision tagged physical hardware and local Appium as above, then re-run `probe`,
   `run`, and complete the manual checklist separately.

## Automated measurements and thresholds

The runner executes JavaScript snapshots via W3C `execute/sync` and stores only numbers,
booleans and safe labels. It never stores the typed value, raw user agent, cookies or
tokens.

| Check id                                  | What is measured                                                                                                                                          | Pass rule                                                                                                                                                      |
| ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `route-url-exact-allowlist`               | Final URL after initial navigation to `/apps/settings`, read via WebDriver `GET /url`                                                                     | Exact allowlisted HTTPS origin and path `/apps/settings`, no foreign host/path, query, fragment or credentials; failure aborts before page scripts run         |
| `editable-controls-present`               | Visible editable controls on `/apps/settings` (`#workspace-name` preferred)                                                                               | At least 1 control exists; zero controls fails the run immediately                                                                                             |
| `computed-font-size`                      | Computed `font-size` of the target control                                                                                                                | `>= 16px` (avoids iOS focus auto-zoom)                                                                                                                         |
| `visual-viewport-scale-before-typing`     | `visualViewport.scale` before focus/typing                                                                                                                | Within `1 +/- 0.05`                                                                                                                                            |
| `focus-retained-during-typing`            | Native click/tap focus + active element while WebDriver sends keys                                                                                        | Target remains active and editable                                                                                                                             |
| `native-keyboard-input-accepted`          | W3C element `send keys` through the device keyboard/IME path                                                                                              | Synthetic `acceptance probe 42` accepted (case-insensitive, value not stored)                                                                                  |
| `keyboard-appeared-during-typing`         | Positive keyboard proof: Appium `GET .../appium/device/is_keyboard_shown` true **or** real `visualViewport.height` shrink `>= max(80px, 10% of baseline)` | Keyboard appearance must be positively proven; absent proof fails as `BLOCKED` (no false pass)                                                                 |
| `visual-viewport-scale-during-typing`     | `visualViewport.scale` while keyboard input is active                                                                                                     | Within `1 +/- 0.05`                                                                                                                                            |
| `caret-and-control-not-obscured`          | Target rect against `visualViewport` offset/size, `elementFromPoint` hit test, horizontal bounds and scroll position                                      | Visible inside visual viewport, unobscured hit test, horizontally in viewport                                                                                  |
| `keyboard-closed-after-typing`            | Appium `hide_keyboard` (with blur fallback), active element and `visualViewport.height` after dismissal                                                   | Requires proven keyboard appearance, focus cleared and height restored within `max(48px, 10% of baseline height)`; otherwise `BLOCKED`/FAIL                    |
| `visual-viewport-scale-after-typing`      | `visualViewport.scale` after keyboard close                                                                                                               | Within `1 +/- 0.05`                                                                                                                                            |
| `location-exact-allowlist-after-input`    | Current URL after input/keyboard close                                                                                                                    | Still exact allowlisted staging origin and path `/apps/settings`; failure aborts further actions                                                               |
| `rotation-landscape-layout`               | Baseline `PORTRAIT` snapshot, then WebDriver `LANDSCAPE` snapshot: dimension/media/screen orientation metrics + layout                                    | Orientation metrics must actually change (portrait -> landscape, width/height swap and changed dimensions); unchanged snapshot FAILS even if layout looks fine |
| `rotation-portrait-restored`              | Orientation restored to `PORTRAIT` and re-snapshotted                                                                                                     | Metrics must change back to portrait; target present, no horizontal overflow, scale within tolerance                                                           |
| `location-exact-allowlist-after-rotation` | Current URL after rotation restore                                                                                                                        | Still exact allowlisted staging origin and path `/apps/settings`; failure aborts further actions                                                               |
| `guide-url-exact-allowlist`               | Final URL after full navigation to `/guide`                                                                                                               | Exact allowlisted staging origin and path `/guide`; failure fails closed without running page scripts or pressing Back                                         |
| `back-url-exact-allowlist`                | Final URL after WebDriver Back from `/guide`                                                                                                              | Exact allowlisted staging origin and path `/apps/settings`; failure fails closed without running bfcache scripts                                               |
| `private-navigation-back-usable`          | Full navigation `/apps/settings` -> `/guide` -> WebDriver Back; `pageshow.persisted` recorded                                                             | Back navigation ends at exact allowlisted `/apps/settings` and yields usable controls; bfcache `persisted` is reported as an observation                       |

`measurements` also records `routeUrl`, `locationAfterInput`, `locationAfterRotation`,
`beforeTyping`, `focus`, `duringTyping`, `afterTyping`, `keyboardAppearance`
(`appiumIsKeyboardShown`, `appiumProof`, `keyboardProbeError`, `viewportShrinkPx`,
`viewportShrinkThresholdPx`, `viewportShrinkProof`, `appeared`, `source`), `keyboardClosed`
(heights and tolerance), `rotation` (`preRotation`, `landscape`, `portraitRestored`,
`orientationChanged`, `error`), `pwa.standaloneAtMeasure`, `guideUrl`, `backUrl` and
`privateBfcache` (`persisted`, `pageshowSeen`, `pageStatePresent`, `navigationType`,
`urlChecks`). Private bfcache persistence is a measured observation, not a hard pass/fail
check, because some browsers (notably Safari private mode) may intentionally disable
bfcache. Record the observed boolean and verify expected behavior manually.

The URL checks never store a foreign final URL in evidence; they store only match booleans
(`originMatches`, `pathMatches`, `cleanQueryOrFragment`, `ok`) and fixed expected paths.
Keyboard appearance is never inferred from focus or send-keys success alone: when Appium
keyboard state is unsupported, a real viewport shrink of at least `max(80px, 10% of baseline
height)` is accepted as positive proof; otherwise both `keyboard-appeared-during-typing` and
`keyboard-closed-after-typing` fail with `BLOCKED` details and the run cannot pass.
Rotation is never inferred from `setOrientation` returning success: the pre/post snapshots
must show changed orientation metrics, otherwise rotation checks fail.

## Manual checklist (always MANUAL/UNTESTED from the runner)

These items cannot be proven by the WebDriver snapshot flow and remain
`MANUAL_UNTESTED` in evidence until a human records observations on the physical device:

| Item id                  | Procedure                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manual-pinch-zoom`      | On `/apps/settings`, pinch with two fingers to zoom and back; confirm viewport scale returns to 1 and layout stays usable before automated typing.                  |
| `standalone-pwa-install` | iOS Safari **Share → Add to Home Screen** or Android Chrome install prompt/WebAPK; launch from icon and confirm standalone display, name, icons and safe areas.     |
| `standalone-pwa-update`  | Deploy build B while installed build A is open; verify update toast, **Later** keeps the page, **Reload** applies the new build without stale chunks.               |
| `offline-cold-reopen`    | Enable airplane mode and open an in-scope URL for the neutral offline fallback; kill and cold reopen the installed app; verify recovery online and retained worker. |
| `ime-composition`        | Type in Workspace name with the device default IME; check candidate bar, autocorrect, Enter/Next/Done and keyboard close/dismiss behavior.                          |
| `private-bfcache`        | In a private tab navigate `/apps/settings` → `/guide` → Back; record whether `pageshow.persisted` was true or false and confirm the page is usable.                 |

The broader PWA manual checklist (install, update, rollback, cache storage checks) lives
in [pwa.md](pwa.md#manual-device-and-browser-checklist). Record manual results alongside
the automated evidence file and keep the two statuses separate.

## Session classification, refusal and exit codes

The runner classifies returned WebDriver capabilities before running measurements:

| Classification        | Detection                                                                                                                                                                               | Hardware claim | Result / exit                                                                              |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | ------------------------------------------------------------------------------------------ |
| `emulator-refused`    | `isEmulator`/`isSimulator` true, or device name/UDID matching emulator/simulator/`sdk_gphone`/`Android SDK built for`/qemu/genymotion/virtualbox                                        | `false`        | `REFUSED_EMULATOR`, exit `4`; no navigation, session deleted, refusal evidence written     |
| `target-refused`      | Returned capabilities lack the exact configured test tag (`appium:deviceName`/tag capability), or platform/browser/driver does not match requested `ios-safari`/`android-chrome` driver | `false`        | `REFUSED_TARGET`, exit `7`; no navigation, session deleted, `targetVerification` recorded  |
| `runner-validation`   | `mock`/`fake`/`fixture`/`stub`/`headless` capability marker or device/automation/browser name pattern, after target verification passes                                                 | `false`        | Runs measurements for runner validation; `NONPHYSICAL`, exit `5` (or `1` if a check fails) |
| `physical-unverified` | No driver-reported physical flag, after target verification passes                                                                                                                      | `false`        | Runs measurements; `UNVERIFIED`, exit `6` (or `1` if a check fails)                        |
| `physical-verified`   | iOS `isSimulator: false` or Android `isEmulator: false`, no emulator/mock markers, and dedicated target verification passes                                                             | `true`         | `PASS`, exit `0` when all automated checks pass; `FAIL`, exit `1` otherwise                |

`mock: true` wins over a fake physical flag: a mock/fixture driver can never produce
`hardwareClaim: true`. Emulator refusal takes precedence over target refusal; otherwise
dedicated target verification runs before any navigation and fails closed.

| Exit code | Meaning                                                                                                              |
| --------- | -------------------------------------------------------------------------------------------------------------------- |
| `0`       | Automated checks passed on a `physical-verified` device (manual checklist still pending)                             |
| `1`       | Automated check failure or evidence write failure                                                                    |
| `2`       | Invalid configuration: prints `UNTESTED` and exits before any network request                                        |
| `3`       | No target configured or dedicated WebDriver session could not be created: prints `UNTESTED`                          |
| `4`       | Emulator/simulator refused as physical evidence                                                                      |
| `5`       | Non-physical `runner-validation` (mock/fixture) run; not hardware evidence                                           |
| `6`       | Physical device proof absent (`physical-unverified`); not hardware acceptance evidence                               |
| `7`       | Dedicated target capability/driver/platform/browser/tag verification failed (`target-refused`); no navigation occurs |

## Sanitized evidence

Evidence is written as JSON per OS, browser and build:

```text
device-acceptance__<classification>__<platform>__<os>-<version>__<browser>-<version>__build-<build>.json
```

The record contains:

- `schema`, `createdAt`, `evidenceKind`, `classification`, `classificationReasons`,
  `status`, `hardwareClaim`
- `targetVerification` (`ok`, `platformMatches`, `browserMatches`, `driverMatches`,
  `tagMatches`, `reasons` — booleans/reason enums only, no capability values)
- `automated.status`, `automated.thresholds`, `automated.checks` and
  `automated.measurements` (including `keyboardAppearance`, `rotation` orientation
  metrics, and URL allowlist match booleans)
- `manual.status: "MANUAL_UNTESTED"` and checklist item ids/procedures
- `target` (`platform`, `route`, `build`, test `deviceTag`, OS and browser name/version)
- `staging` (`origin`, exact allowlist match), `endpoint.kind: "loopback-webdriver"`
- `session` (`dedicated: true`, `deletedByRunner`, `cleanupError`)
- `limitations` including the classification-specific non-hardware notice

It deliberately contains **no** session IDs, raw capabilities, device serials/UDIDs,
device names from capabilities, cookies, tokens, raw user agents, typed values, foreign
final URLs or WebDriver response bodies. Store evidence with the acceptance record, not
in source or committed logs; prefer `--evidence-dir` outside the repository and delete
transient copies when done.

## Limitations

- Physical iOS Safari acceptance requires macOS/XCUITest/WebDriverAgent and a paired
  device; Android requires USB debugging and UiAutomator2. Without either, the runner
  reports `UNTESTED` non-zero and cannot produce hardware evidence.
- The runner does not manage Appium installation, driver versions, device pairing or
  device selection; it only drives the configured loopback endpoint and fails closed when
  the returned target capabilities/driver/tag do not match the config. If a driver does not
  echo a matching tag/device name capability, the run is refused (`target-refused`, exit 7)
  rather than assumed dedicated.
- Keyboard appearance must be positively proven by Appium `is_keyboard_shown` or real
  `visualViewport` shrink; drivers that neither expose keyboard state nor shrink the
  viewport cannot pass typing/keyboard checks.
- Rotation metrics must actually change between portrait and landscape; a driver that
  returns a static snapshot fails rotation checks.
- Browser-level redirects are detected by checking final URLs through WebDriver `GET /url`
  after every navigation and URL-changing step; only the exact allowlisted staging origin
  and fixed paths are accepted. This is not a TLS/network-layer redirect audit.
- Automated checks cannot prove PWA install/update flows, WebAPK behavior, OS background
  suspension/eviction, airplane-mode offline cold reopen, true multi-touch pinch or full
  IME candidate/autocorrect behavior — those stay manual checklist items.
- Private bfcache persistence is recorded as an observation, not asserted.
- Mock WebDriver tests validate configuration, request shape, measurements, refusals,
  keyboard/rotation/redirect negatives and sanitization only; they are not hardware evidence.
