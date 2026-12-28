# Platform environment targets

This guide maps every runtime and tool target in the starter to its environment
reference file, the variables it actually reads and where the values belong. A clean
clone still runs with zero credentials and no environment files: every feature stays
disabled until its variables are supplied through the executing runtime.

The complete list of application settings and their consumers lives in
[environment.md](environment.md). The two web base examples are
[.env.example](../.env.example) for local SvelteKit and
[.env.vercel.example](../.env.vercel.example) for hosted Vercel. The platform files below
are either overlays on those bases or references for separate runtimes and tools; none
of these example filenames is loaded automatically by SvelteKit, Vite, Node, Convex or
Cloudflare.

Use one build-only reference for [Vercel Preview](../.env.preview.example),
[dedicated staging](../.env.staging.example) or [Cloudflare production](../.env.production.example).
Keep the separate [live QA credentials](../.env.live-qa.example) out of these builds.

## Target matrix

| Target / platform                                       | Example file                                                                                   | Base or override                                                          | Read by                                                                                                                                                                                                                       | Deploy / test notes                                                                                                                                                                                                                                                                           |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local SvelteKit web                                     | [.env.example](../.env.example)                                                                | Base web reference                                                        | Vite/SvelteKit local dev, `src/env.ts`, public metadata and server configuration modules                                                                                                                                      | Copy to `.env.local` if it does not exist; Convex CLI may maintain `CONVEX_DEPLOYMENT` there. Zero-key default works.                                                                                                                                                                         |
| Vercel Preview and staging                              | [.env.vercel.example](../.env.vercel.example)                                                  | Base hosted reference                                                     | Vercel dashboard environment variables, `@sveltejs/adapter-vercel`, `scripts/deploy.mjs` guard                                                                                                                                | Preview uses isolated Convex preview keys; staging uses the Vercel Production target of a dedicated project. Vercel supplies `VERCEL_ENV`. See [deployment.md](deployment.md).                                                                                                                |
| Convex deployment                                       | [.env.convex.example](../.env.convex.example)                                                  | Backend-only, not an overlay                                              | `src/convex/auth.config.ts` reads `AUTH_CLIENT_ID` from the Convex deployment environment                                                                                                                                     | Set in the Convex dashboard or CLI. Match `AUTH_CLIENT_ID` with the paired web deployment. Never put `AUTH_CLIENT_SECRET`, `AUTH_SESSION_SECRET` or a WorkOS API key on Convex. Deploy key and `PUBLIC_CONVEX_URL` belong on the web/build host.                                              |
| Node, container, Docker, GCP Cloud Run                  | [.env.node.example](../.env.node.example)                                                      | Overlay on `.env.example`                                                 | `adapters.js` (`DEPLOY_TARGET`), `@sveltejs/adapter-node` (`HOST`, `PORT`, `ORIGIN`, `SHUTDOWN_TIMEOUT`), `src/lib/server/backend/client.ts` (`RUST_API_URL`)                                                                 | Node production does not auto-load `.env` files; pass host/container variables or use `node --env-file=/private/path/runtime.env build`. Docker runs non-root with `HOST=0.0.0.0`, `PORT=3000`, `NODE_ENV=production`. Cloud Run injects `PORT` and terminates TLS; use `SHUTDOWN_TIMEOUT=8`. |
| Cloudflare Workers production                           | [.env.cloudflare.example](../.env.cloudflare.example)                                          | Production build/deploy reference plus `cloudflare.config.ts` binding map | `adapters.js` (`DEPLOY_TARGET=cloudflare`), `scripts/deploy.mjs` guard (`PROJECT_ENV`, Convex deployment names/key), `cloudflare.config.ts` (`bindings.text` / `bindings.secret`)                                             | This file is not loaded by the Worker. Declare production bindings in `cloudflare.config.ts`; set secret values in Cloudflare. `--mode starter-smoke` is local fixture-only and must never be deployed. A dry-run does not validate remote bindings.                                          |
| Cloudflare local Worker dev / smoke                     | [.dev.vars.example](../.dev.vars.example)                                                      | Local Worker reference                                                    | Local Cloudflare tooling may load `.dev.vars*`; `scripts/smoke-cloudflare.mjs` writes and deletes `.dev.vars.starter-smoke`                                                                                                   | Populated `.dev.vars*` files are never read by a deployed production Worker and are ignored by Git (only `.dev.vars.example` is tracked). Use synthetic values only; never copy production credentials here.                                                                                  |
| Rust / Axum service                                     | [.env.rust.example](../.env.rust.example)                                                      | Separate service reference                                                | `backend/src/main.rs` reads `RUST_BIND`; `src/lib/server/backend/client.ts` reads `RUST_API_URL`                                                                                                                              | Run the Rust process separately from the frontend and Convex. `RUST_API_URL` is server-only (HTTPS hosted or loopback HTTP) and an empty value returns 503. `RUST_BIND` defaults to `127.0.0.1:8788`.                                                                                         |
| CI / GitHub Actions                                     | [.env.ci.example](../.env.ci.example)                                                          | Opt-in tool reference                                                     | `.github/workflows/ci.yml` (`vars.RUN_STAGING_ACCEPTANCE`, `vars.RUN_DEVICE_ACCEPTANCE`), workflow job env for adapters, and optional local script overrides                                                                  | Not application runtime. Set repository/environment variables and secrets in GitHub. Manual acceptance jobs run only on `workflow_dispatch` on the default branch when their repository variable is `true`; no production credentials belong in CI.                                           |
| Staging live acceptance                                 | [.env.live-qa.example](../.env.live-qa.example)                                                | Opt-in runner reference                                                   | `scripts/staging-run.mjs` and `scripts/staging-core.mjs` read `STAGING_*`, plus existing `CAPABILITY_ACCESS_TOKEN` and `MCP_SERVER_TOKEN`                                                                                     | Not application runtime. Live runs need an exact allowlisted HTTPS staging origin; `--fixture` ignores staging env and uses synthetic loopback fixtures. Secrets are read only from the process environment, never CLI flags, and are redacted.                                               |
| Device acceptance                                       | [.env.device.example](../.env.device.example)                                                  | Opt-in runner reference                                                   | `scripts/device-acceptance.mjs` reads `DEVICE_ACCEPTANCE_*`; `probe` reports names only for farm variables present in the shell                                                                                               | Not application runtime. Uses a loopback WebDriver/Appium endpoint and a dedicated test-tagged physical device; missing hardware exits UNTESTED. Device-farm variables are never used to connect or run tests.                                                                                |
| Shared store (Redis/Valkey REST)                        | [.env.shared-store.example](../.env.shared-store.example)                                      | Overlay on `.env.example` or hosted web base                              | `src/hooks.server.ts` → `src/lib/server/shared-store/`; `CAPABILITY_QUOTA_MODE=shared`, `MCP_RUNTIME_MODE=shared`; test fixture uses `SHARED_STORE_REDIS_URL`, `REDIS_URL`, `BRIDGE_*`                                        | Not loaded automatically from the example filename. Shared mode fails closed without a valid binding; no local fallback. Requires a durable Redis/Valkey HTTP REST `EVAL` endpoint with `noeviction`. Test bridge variables are local tests only.                                             |
| GCP / Cloud Run recipe                                  | [.env.node.example](../.env.node.example) plus recipe flags in [.env.example](../.env.example) | Node overlay on base web                                                  | `src/lib/server/integrations/config.ts` currently rejects `GCP_ENABLED=true`; `GCP_PROJECT_ID`, `GCP_LOCATION`, `GCP_STORAGE_BUCKET` are recipe-only identifiers; `GOOGLE_APPLICATION_CREDENTIALS` is optional local ADC path | Cloud Run uses the Node container image; Convex remains the system of record. Use an attached service identity on Cloud Run, not a service-account JSON key or `GOOGLE_APPLICATION_CREDENTIALS`. Flags alone do not install a GCP integration.                                                |
| Generator, upgrade, profile testing and CLI             | No dedicated env file                                                                          | CLI flags and existing build env only                                     | `scripts/scaffold.ts`, `scripts/profile-templates.ts`, `scripts/profile-ci.ts`, `scripts/upgrade.mjs`, `scripts/test-profiles.mjs`, `scripts/profile-smoke.mjs`                                                               | No credential env is required. The generator reads committed `HEAD` and excludes private env files; profile smoke builds with `DEPLOY_TARGET=node` and strips `PRIVATE_ENV_KEYS`. `upgrade` is read-only unless explicit write flags and a reviewed patch are supplied.                       |
| Local QA, visual, performance, PWA and recovery tooling | No dedicated env file                                                                          | Opt-in shell/CI variables read only by each script                        | `LOAD_SMOKE_*`, `PERF_BUDGET_*`, `PERF_LHCI_*`, `VISUAL_*`, `VISUAL_CI_*`, `QUALITY_REPORT_*`; `scripts/test-pwa.mjs` sets `NODE_ENV` internally; `scripts/recovery-drill.mjs` reads no credentials                           | Documented in [validation.md](validation.md), [performance.md](performance.md), [accessibility.md](accessibility.md) and [quality-report.md](quality-report.md). They never replace staging or production evidence.                                                                           |

## Node, container and Cloud Run overrides

[.env.node.example](../.env.node.example) lists only the build and runtime overrides; all
application settings (`PUBLIC_*`, auth, AI/MCP, integrations, CSP) come from the base
[.env.example](../.env.example).

| Setting              | Consumer                                   | Notes                                                                                                                                                                   |
| -------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DEPLOY_TARGET=node` | `adapters.js` build selection              | Dockerfile sets the same value for its build stage. Empty or unknown values fail the build.                                                                             |
| `HOST`, `PORT`       | `@sveltejs/adapter-node` runtime           | Docker runtime sets `HOST=0.0.0.0` and `PORT=3000`; Cloud Run injects `PORT`.                                                                                           |
| `ORIGIN`             | `@sveltejs/adapter-node` trusted origin    | Must match `PUBLIC_SITE_URL` for the same environment. Use the final HTTPS origin in production; avoid trusting forwarded headers unless a trusted proxy replaces them. |
| `SHUTDOWN_TIMEOUT`   | `@sveltejs/adapter-node` graceful shutdown | Seconds to wait after SIGTERM/SIGINT before force-closing connections; default 30. Use `8` on Cloud Run because its termination window is 10 seconds.                   |
| `RUST_API_URL`       | `src/lib/server/backend/client.ts`         | Same key as the base example. Empty disables the Rust proxy (503); hosted frontends must use HTTPS.                                                                     |

Example local run and container invocation are in the header of
[.env.node.example](../.env.node.example) and in [deployment.md](deployment.md). Node
production reads no `.env` file automatically; use host/container environment injection
or `node --env-file=...`.

## Convex deployment

[.env.convex.example](../.env.convex.example) contains the single Convex deployment
runtime setting used by this starter:

- `AUTH_CLIENT_ID` — public OAuth client identifier read by `src/convex/auth.config.ts`;
  it must match the SvelteKit server value for the same environment. Google web client
  IDs and WorkOS `client_` IDs are both accepted; the `client_` prefix selects WorkOS.

The same file documents, as comments only, the web/build-host variables that must not be
put on the Convex deployment:

- `PUBLIC_CONVEX_URL` — browser-visible deployment URL read by the web build/runtime.
- `CONVEX_DEPLOY_KEY` — private deploy-key secret for preview/staging/production
  `bun run build:deploy`, with `CONVEX_EXPECTED_DEPLOYMENT`,
  `CONVEX_PRODUCTION_DEPLOYMENT`, `PROJECT_ENV` and `VERCEL_ENV` checked by
  `scripts/deploy.mjs`.
- `CONVEX_DEPLOYMENT` — CLI-managed in local `.env.local`.

Never set `AUTH_CLIENT_SECRET`, `AUTH_SESSION_SECRET` or a WorkOS API key on Convex.
See [auth.md](auth.md) and [the Convex environment guide](https://docs.convex.dev/production/environment-variables).

## Cloudflare Workers bindings

[.env.cloudflare.example](../.env.cloudflare.example) is a reference for release/build
host variables (`DEPLOY_TARGET=cloudflare`, `PROJECT_ENV=production`, the Convex deploy
guard values and `CONVEX_DEPLOY_KEY`). A deployed Worker does not read that file or any
`.dev.vars*` file.

For an unlinked build, run `DEPLOY_TARGET=cloudflare bun run build` without a
deploy key. This selects the adapter only. The full starter's linked
`build:deploy` command has a separate [release mapping](environment.md#convex-deployment).
Its logical staging target uses Vercel.

Production values belong in `cloudflare.config.ts`:

- **Text bindings (`bindings.text(...)`)** for non-secret values: `PUBLIC_SITE_URL`,
  `PUBLIC_SEO_INDEXABLE`, `PUBLIC_CONVEX_URL`, `AUTH_ENABLED`, `AUTH_PROVIDER`,
  `AUTH_PROFILE`, `AUTH_CLIENT_ID` and any other non-secret setting from the base
  example.
- **Secret bindings (`bindings.secret()`)** for credentials such as
  `AUTH_CLIENT_SECRET`, `AUTH_SESSION_SECRET` and any enabled optional provider/operator
  token from [.env.example](../.env.example). Set secret values in Cloudflare (dashboard
  or Wrangler secret commands), never in `cloudflare.config.ts` or source.

When using the optional health proxy, declare `RUST_API_URL: bindings.secret()`
in the target Worker's `env` and set a private HTTPS origin in that environment.
Keep `fetch_redirect_error` enabled. The adapter does not run the native Axum
binary. Loopback only works with a local upstream. Without a configured origin,
the proxy returns 503 and the rest of the app remains available. See
[health troubleshooting](environment.md#rust-service).

Local development may use [.dev.vars.example](../.dev.vars.example), which is dotenv
syntax for the local Cloudflare tooling. `scripts/smoke-cloudflare.mjs` creates a
transient `.dev.vars.starter-smoke` with synthetic fixture values and removes it on
exit. The local `starter-smoke` mode is never a deployable configuration. See
[Cloudflare programmatic configuration](https://developers.cloudflare.com/cf/projects/cloudflare-config/)
and [Workers secrets](https://developers.cloudflare.com/workers/configuration/secrets/).

## Rust service

[.env.rust.example](../.env.rust.example) documents the two sides of the optional
stateless Axum service:

| Setting        | Read by                                                | Notes                                                                                                                                               |
| -------------- | ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RUST_BIND`    | `backend/src/main.rs`                                  | Listener `SocketAddr`; defaults to `127.0.0.1:8788`. Bind publicly only behind private networking/TLS termination.                                  |
| `RUST_API_URL` | `src/lib/server/backend/client.ts` on SvelteKit server | Server-only origin; empty disables the proxy (503). HTTP is accepted only for loopback development; hosted services use HTTPS. Never use `PUBLIC_`. |

Both runtimes read their own process environment; the file is a reference, not a shared
runtime loader. See [deployment.md](deployment.md#rust-service).

## CI and GitHub Actions

[.env.ci.example](../.env.ci.example) lists only the opt-in repository variables and
points to the environment-scoped job credentials:

- Repository variables: `RUN_STAGING_ACCEPTANCE`, `RUN_DEVICE_ACCEPTANCE` (default
  `false`). The workflow checks `vars.*` in `if:` conditions for manual
  `workflow_dispatch` jobs on the default branch.
- Environment `staging-acceptance`: `STAGING_*` variables/secrets documented in
  [.env.live-qa.example](../.env.live-qa.example), plus environment secrets
  `CAPABILITY_ACCESS_TOKEN` and `MCP_SERVER_TOKEN`.
- Environment `device-acceptance`: `DEVICE_ACCEPTANCE_*` variables documented in
  [.env.device.example](../.env.device.example); the workflow supplies the build SHA and
  runner temp evidence directory.
- Workflow-controlled build env: `DEPLOY_TARGET=node` for Node smoke checks,
  `DEPLOY_TARGET=cloudflare` plus `CLOUDFLARE_VITE_FORCE_LOCAL=true` for the local Worker
  smoke check, `PLAYWRIGHT_JSON_OUTPUT_NAME`, and GitHub-provided `GITHUB_SHA`,
  `GITHUB_EVENT_PATH`, `GITHUB_EVENT_NAME`, `GITHUB_REPOSITORY`, `RUNNER_TEMP`.

Configure values in GitHub under Settings → Secrets and variables → Actions; see
[GitHub variables](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-variables),
[GitHub secrets](https://docs.github.com/en/actions/how-tos/security-for-github-actions/security-guides/using-secrets-in-github-actions)
and [GitHub environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments).

## Staging live acceptance

[.env.live-qa.example](../.env.live-qa.example) contains only variables read by
`scripts/staging-run.mjs` / `scripts/staging-core.mjs` (and the two reused secret names).
It is not application runtime configuration and is not loaded automatically.

Non-secret settings (CLI flags override them):

| Setting                        | Default / allowed values                               | Consumer rule                                                                  |
| ------------------------------ | ------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `STAGING_BASE_URL`             | Required for live; exact HTTPS origin                  | Staging origin under test; no production fallback.                             |
| `STAGING_ALLOWED_ORIGINS`      | Required for live; comma-separated exact HTTPS origins | Must include `STAGING_BASE_URL` and, when set, `STAGING_CONVEX_URL`.           |
| `STAGING_CONVEX_URL`           | Optional; exact HTTPS origin                           | Must also be allowlisted; required for live Convex status and notes isolation. |
| `STAGING_AUTH_PROFILE`         | `google-oidc` (default), `better-auth` or `workos`     | Selects the fixed login redirect check.                                        |
| `STAGING_TIMEOUT_MS`           | `10000` (500–60000)                                    | Per-request deadline.                                                          |
| `STAGING_MAX_RESPONSE_BYTES`   | `524288` (4096–4194304)                                | Response body bound.                                                           |
| `STAGING_BUILD`                | `unknown`                                              | Safe build label stored in the report.                                         |
| `STAGING_ENABLE_LIVE_AI`       | `false`; must be exactly `true`                        | Opt-in before calling `/api/ai/chat`; otherwise AI cases are BLOCKED.          |
| `STAGING_ENABLE_LIVE_MCP_READ` | `false`; must be exactly `true`                        | Opt-in before executing a read-only tool via `/api/mcp/tools`.                 |
| `STAGING_MCP_ALIAS`            | Optional when staging advertises one alias             | Alias must come from staging `/api/ai/config`.                                 |
| `STAGING_MCP_SAFE_TOOL`        | Required for live MCP read                             | Must be allowlisted and pass the read-only name guard.                         |

Secret settings (empty in the example; never CLI flags; read only from the process
environment and redacted from reports):

| Setting                                            | Format / synthetic invalid example                                                                  | Source and scope                                                                                                                                                                                                                                                |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `STAGING_AUTH_COOKIE_A`, `STAGING_AUTH_COOKIE_B`   | Full `Cookie` header, opaque; `session=example.invalid-synthetic-cookie-a`                          | Manual sign-in of dedicated staging test identities via the configured auth profile ([auth.md](auth.md), [Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect), [WorkOS AuthKit](https://workos.com/docs/authkit)); staging only. |
| `STAGING_NOTES_MARKER_A`, `STAGING_NOTES_MARKER_B` | Operator-chosen distinct non-substring text; `synthetic-marker-a-not-real`                          | Pre-seeded in one staging note per account for read-only isolation checks; staging only; no provider issues this value.                                                                                                                                         |
| `STAGING_AI_API_KEY`                               | Opaque provider key, no fixed prefix; `synthetic-invalid-deepseek-key`                              | [DeepSeek API docs](https://api-docs.deepseek.com/); used only when staging advertises exact `deepseek-v4.1-flash:1214` and live AI is enabled; staging only.                                                                                                   |
| `STAGING_MCP_REMOTE_TOKEN`                         | Opaque token, no fixed prefix; `synthetic-invalid-mcp-remote-token`                                 | Approved remote MCP provider (for example [Composio single-toolkit MCP](https://docs.composio.dev/docs/single-toolkit-mcp)); forwarded only to staging `/api/mcp/tools` for the configured alias.                                                               |
| `CAPABILITY_ACCESS_TOKEN`                          | 32+ random characters; `replace-with-a-unique-32-char-or-longer-token`                              | Generated with [Node crypto](https://nodejs.org/api/crypto.html#cryptorandombytessize-callback); operator bearer for staging `/api/ai/config` and `/api/mcp/tools`; staging only.                                                                               |
| `MCP_SERVER_TOKEN`                                 | 32–4096 random characters, different from above; `replace-with-a-different-32-char-or-longer-token` | Generated with Node crypto; bearer for staging `/api/mcp/server`; staging only.                                                                                                                                                                                 |

`--fixture` ignores these variables and uses synthetic in-memory fixtures. Reports list
configured env names only. See [staging-tests.md](staging-tests.md).

## Device acceptance

[.env.device.example](../.env.device.example) contains only variables read by
`scripts/device-acceptance.mjs` (CLI flags override them). No provider credential is
required for a run.

| Setting                             | Default / rule                               | Notes                                                                      |
| ----------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- |
| `DEVICE_ACCEPTANCE_ENDPOINT`        | Required; loopback WebDriver/Appium origin   | Only `localhost`, `127.0.0.1` or `[::1]`; example `http://127.0.0.1:4723`. |
| `DEVICE_ACCEPTANCE_STAGING_URL`     | Required; exact HTTPS origin                 | Staging deployment under test; no path/query/wildcard/credentials.         |
| `DEVICE_ACCEPTANCE_ALLOWED_ORIGINS` | Required; exact HTTPS allowlist              | Must include `DEVICE_ACCEPTANCE_STAGING_URL`.                              |
| `DEVICE_ACCEPTANCE_DEVICE_TAG`      | Required; `test-*`/`test_*` or `ci-*`/`ci_*` | Must match returned WebDriver capabilities; personal tags are refused.     |
| `DEVICE_ACCEPTANCE_PLATFORM`        | Required; `ios-safari` or `android-chrome`   | Drives only the fixed route and allowlisted origin.                        |
| `DEVICE_ACCEPTANCE_BUILD`           | `unknown`                                    | Safe label stored in the evidence filename.                                |
| `DEVICE_ACCEPTANCE_EVIDENCE_DIR`    | `.device-acceptance`                         | Prefer a path outside the repository; never commit evidence.               |
| `DEVICE_ACCEPTANCE_TIMEOUT_MS`      | `15000` (500–120000)                         | Per-request timeout.                                                       |

The `probe` subcommand also reports env **names only** for `BROWSERSTACK_*`, `SAUCE_*`,
`LAMBDA_*` and `DEVICE_FARM_*` when present in the shell; the runner never connects to
those farms or reads their values. Missing hardware or an unconfigured target exits
UNTESTED. See [device-acceptance.md](device-acceptance.md).

## Shared store (Redis/Valkey HTTP REST)

[.env.shared-store.example](../.env.shared-store.example) is an overlay on the base web
environment. It enables the shared quota and MCP audit/ledger adapters and configures
the server-only endpoint:

| Setting                        | Consumer                                              | Notes                                                                                                                                                                            |
| ------------------------------ | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CAPABILITY_QUOTA_MODE=shared` | `src/lib/server/access.ts` / quota registry           | Requires a valid shared store binding; fails closed 503 otherwise.                                                                                                               |
| `MCP_RUNTIME_MODE=shared`      | `src/lib/server/mcp/runtime.ts`                       | Requires shared audit and ledger bindings; fails closed 503 otherwise.                                                                                                           |
| `SHARED_STORE_URL`             | `src/hooks.server.ts` → `configureSharedStoreFromEnv` | HTTPS REST `EVAL` endpoint, or loopback HTTP for local tests. Upstash-compatible `{"result":...}` JSON; see [Upstash REST API](https://upstash.com/docs/redis/features/restapi). |
| `SHARED_STORE_TOKEN`           | Shared store wiring                                   | Optional private bearer token; opaque, no fixed prefix; empty in the example. Never `PUBLIC_` or logged.                                                                         |
| `SHARED_STORE_PREFIX`          | Shared store keys                                     | Lowercase letters, digits, `_` or `-`, up to 64 characters; default `starter`. Use a distinct prefix per environment/store.                                                      |

The store must be durable with `maxmemory-policy noeviction`; eviction can repeat a
remote mutation or reset quotas. Test-fixture variables (`SHARED_STORE_REDIS_URL`,
`REDIS_URL`, `BRIDGE_HOST`, `BRIDGE_PORT`, `BRIDGE_TOKEN`) are read only by
`tests/shared-store.integration.ts` and `tests/shared-store-redis-bridge.mjs` on
loopback, never by the application. See [shared-store.md](shared-store.md) and
[scaling.md](scaling.md).

## GCP Cloud Run recipe

Cloud Run uses the same Node container and [.env.node.example](../.env.node.example)
overrides (`DEPLOY_TARGET=node`, `HOST=0.0.0.0`, injected `PORT`, `ORIGIN`,
`PUBLIC_SITE_URL`, `SHUTDOWN_TIMEOUT=8`). The GCP flags in
[.env.example](../.env.example) are recipe-only:

- `GCP_ENABLED` — currently rejected when set to `true` by
  `src/lib/server/integrations/config.ts` until a concrete integration exists.
- `GCP_PROJECT_ID`, `GCP_LOCATION`, `GCP_STORAGE_BUCKET` — identifiers for a future
  selected service; they do not create resources or permissions.
- `GOOGLE_APPLICATION_CREDENTIALS` — commented optional local ADC file path; do not set
  it on Cloud Run with an attached service identity and never commit JSON key contents.

Use the attached service identity with minimal IAM privileges in production. The
container contract documents the injected `PORT`, TLS termination and the 10-second
SIGTERM window ([Cloud Run container contract](https://docs.cloud.google.com/run/docs/container-contract)).
See [integrations.md](integrations.md#gcp-recipe).

## Generator, upgrade, profile and CLI tools

No platform env example is needed for these tools; they use CLI flags and the current
shell environment:

- `scripts/scaffold.ts`, `scripts/profile-templates.ts`, `scripts/profile-ci.ts` — read
  committed `HEAD` and write generated files; no credential env. `DEPLOY_TARGET=node`
  appears only in generated smoke commands.
- `scripts/upgrade.mjs`, `scripts/upgrade-lib.mjs`, `scripts/upgrade-scope.mjs`,
  `scripts/test-upgrade.mjs` — read-only inspection by default, explicit flags for
  patches/apply, local git env isolation only.
- `scripts/test-profiles.mjs`, `scripts/profile-smoke.mjs` — build profiles with
  `DEPLOY_TARGET=node`; `profile-smoke.mjs` strips `PRIVATE_ENV_KEYS` (`PUBLIC_SITE_URL`,
  `PUBLIC_SEO_INDEXABLE`, verification metadata, `PUBLIC_CONVEX_URL`, `RUST_API_URL`)
  before starting the app.
- `scripts/load-smoke.mjs`, `scripts/visual-check.mjs`, `scripts/visual-ci.mjs`,
  `scripts/quality-report.mjs`, `scripts/perf-budget.mjs`, `scripts/perf-lighthouse.mjs`,
  `scripts/test-pwa.mjs`, `scripts/recovery-drill.mjs` — optional QA/performance tools
  whose shell overrides are documented in their focused guides and listed in the matrix
  above; none is an application runtime requirement.

## Provider token formats (documentation only)

These format notes are comments/documentation only; the starter does not validate token
prefixes at runtime and never accepts a prefix as proof of authorization.

- **Cloudflare API tokens:** new user API tokens use prefix `cfut_<opaque>`; account-owned
  tokens use prefix `cfat_<opaque>`; legacy tokens are opaque with no fixed prefix.
  Synthetic invalid examples: `cfut_example-invalid-token`,
  `cfat_example-invalid-token`, `synthetic-invalid-legacy-token`. Create scoped tokens per
  [Cloudflare API tokens](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/)
  and [account-owned tokens](https://developers.cloudflare.com/fundamentals/api/get-started/account-owned-tokens/);
  scope to the selected account/zone permissions and keep in release/ops tooling unless an
  implemented integration reads `CLOUDFLARE_API_TOKEN`. Cloudflare Email Sending uses a
  dedicated send-only `CLOUDFLARE_EMAIL_TOKEN` with `CLOUDFLARE_ACCOUNT_ID` (opaque, no
  fixed prefix assumed) and the [Email REST API](https://developers.cloudflare.com/email-service/api/send-emails/rest-api/).
- **Google AI Studio BYOK keys:** new authorization keys may start with `AQ....`; older
  keys often start with `AIza...`, and other issued values may be opaque. Never assume a
  fixed prefix or put BYOK keys in environment variables; this starter keeps user provider
  keys in page/request memory. Create/copy keys at
  [Google AI Studio API keys](https://aistudio.google.com/api-keys). See
  [ai-mcp.md](ai-mcp.md).
- **Convex deploy keys:** production keys use `prod:<deployment>|<token>`; preview keys use
  `preview:<team>:<project>|<token>`. Synthetic invalid examples:
  `prod:example-production-123|example-invalid-token` and
  `preview:example-team:example-project|example-invalid-token`. Create keys in the
  deployment settings and see [Convex deploy keys](https://docs.convex.dev/cli/deploy-key-types);
  scope the key to the selected deployment/project and environment.
- **Vercel CLI tokens:** Vercel CLI tokens use prefix `vcp_...`, but this starter does not
  consume a Vercel token environment variable; Vercel deployment uses the platform's
  dashboard/CI authentication. Do not add an unused `VERCEL_TOKEN` variable.

## Credential and verification rules

- Every secret assignment in the example files has an empty value after `=`; examples
  use clearly invalid synthetic values (`example.invalid`, `example-only`, repeated
  `A` characters) to show format only.
- Each credential comment states the official HTTPS source, the expected prefix or
  opaque format, its scope and the environment where it is valid. Real values never
  belong in source, examples, docs, logs, reports or handoffs.
- `PUBLIC_*` values are browser-visible by definition; private credentials must never
  use the `PUBLIC_` prefix.
- Platform files that are not loaded automatically (`.env.node.example`,
  `.env.cloudflare.example`, `.env.rust.example`, `.env.ci.example`,
  `.env.live-qa.example`, `.env.device.example`, `.env.shared-store.example` and
  `.dev.vars.example`) are references only; supply values through the executing runtime,
  hosting dashboard, secret store or CI environment.

## Repository integration notes

These platform reference files are tracked examples: the repository `.gitignore`
allows `.env.*.example` and `.dev.vars.example` while keeping populated `.env*` and
`.dev.vars*` files private. Adjacent repository files stay in sync:

- `scripts/scaffold.ts`, `scripts/upgrade-scope.mjs` and `scripts/test-profiles.mjs`
  treat tracked `.env*.example` and `.dev.vars.example` basenames as examples rather
  than private/patchable app files. Demo projects keep every platform example; reduced
  profiles receive a generated profile-sized `.env.example` matching their generated
  `src/env.ts`.
- [environment.md](environment.md) lists the base examples and links these platform
  references.
- `scripts/check-env-examples.mjs` (`bun run check:env`, also part of `bun run check`
  and CI `verify`) and `tests/environment*.test.ts` validate the examples, distinguishing
  application keys declared in `src/env.ts` from allowlisted platform/runtime/tool keys.
- [accessibility.md](accessibility.md) documents the hash-pinned visual approval manifest
  in `.github/visual-approvals.json`; CI passes it explicitly with `--approvals` and it
  only matches its recorded base SHA and reviewed pixel hashes.
