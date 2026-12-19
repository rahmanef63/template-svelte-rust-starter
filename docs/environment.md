# Environment reference

A clean clone runs without credentials. Each example lists value formats and their sources.

| Example                                         | Where to set values                                                                                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [`.env.example`](../.env.example)               | Local SvelteKit in `.env.local`. If Convex CLI already created the file, add the entries you need.                                        |
| [`.env.vercel.example`](../.env.vercel.example) | [Vercel dashboard](https://vercel.com/dashboard) → Project → Settings → Environment Variables. Select the appropriate Vercel environment. |
| [`.env.convex.example`](../.env.convex.example) | [Convex dashboard](https://dashboard.convex.dev/) → select the deployment → Settings → Environment Variables.                             |

The provider examples are references for separate dashboards. Store credentials as
private environment variables. `PUBLIC_` values are visible in the browser.

## Public settings

| Setting                             | Default            | Actual consumer                                                                                                                                          |
| ----------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_CONVEX_URL`                 | Empty              | Root layout connects the browser to the selected Convex deployment.                                                                                      |
| `PUBLIC_SITE_URL`                   | Empty              | Canonical/social URLs, auth redirect and API origin checks. HTTPS origin, no path; HTTP loopback allowed locally. Required for auth/AI/MCP client.       |
| `PUBLIC_SEO_INDEXABLE`              | `false`            | Metadata and crawler endpoints; true requires an origin. Only indexable public routes emit canonical/`og:url`; preview, 404 and app routes emit neither. |
| `PUBLIC_GOOGLE_SITE_VERIFICATION`   | Empty              | Google verification meta content only.                                                                                                                   |
| `PUBLIC_BING_SITE_VERIFICATION`     | Empty              | Bing verification meta content only.                                                                                                                     |
| `PUBLIC_TWITTER_SITE`               | Empty              | Optional `@handle` in Twitter/X metadata.                                                                                                                |
| `PUBLIC_SEO_OAI_SEARCHBOT`          | `inherit`          | Optional `allow`, `disallow` or `inherit` policy for the OAI-SearchBot user agent in `robots.txt`.                                                       |
| `PUBLIC_SEO_GPTBOT_TRAINING`        | `inherit`          | Optional `allow`, `disallow` or `inherit` model-training policy for GPTBot; separate from search attribution and unchanged by default.                   |
| `PUBLIC_PWA_ENABLED`                | `false`            | Opt-in service worker registration and PWA controls for enabled production builds; no worker is registered by default.                                   |
| `PUBLIC_WEBMCP_ENABLED`             | `false`            | Experimental opt-in WebMCP read-only starter metadata action; unsupported browsers keep the normal UI.                                                   |
| `PUBLIC_PERF_VITALS_ENABLED`        | `false`            | Opt-in sanitized Web Vitals (LCP/INP/CLS) collection; requires explicit consent/opt-out checks.                                                          |
| `PUBLIC_PERF_VITALS_REPORT_ENABLED` | `false`            | Second opt-in gate for same-origin `/api/vitals` delivery; still requires explicit consent and sample selection.                                         |
| `PUBLIC_PERF_VITALS_SAMPLE_RATE`    | `0.1`              | Client sampling rate for network RUM delivery, clamped to `[0, 1]`.                                                                                      |
| `PUBLIC_PERF_VITALS_DIAGNOSTIC`     | `false`            | Dev-only sanitized build/update/viewport diagnostic; inert in production.                                                                                |
| `PUBLIC_POSTHOG_ENABLED`            | `false`            | Enables client-side pageview capture.                                                                                                                    |
| `PUBLIC_POSTHOG_KEY`                | Empty              | Public PostHog project token for pageview capture.                                                                                                       |
| `PUBLIC_POSTHOG_HOST`               | US Cloud ingestion | HTTPS PostHog ingestion origin for the project's region.                                                                                                 |

`src/lib/config/metadata.ts` validates public settings. Preview environments stay noindex.
Google/Bing tokens are verification content, not API credentials. See
[Google verification](https://support.google.com/webmasters/answer/9008080) and
[robots metadata](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag).
Public pages (`/` and `/guide`) never read sessions or cookies; they share one typed
public-route list with sitemap and robots output. See [discovery.md](discovery.md) for
crawler policy and `llms.txt`, [pwa.md](pwa.md) for the opt-in service worker checklist,
and [agent-tools.md](agent-tools.md) for optional agent tooling.

## Auth: implemented, off by default

`src/lib/server/auth/config.ts` validates these settings on the SvelteKit server.
Follow [auth.md](auth.md) for the matching Convex issuer/audience setup and test boundaries.

| Setting               | Default       | Actual consumer                                                                               |
| --------------------- | ------------- | --------------------------------------------------------------------------------------------- |
| `AUTH_ENABLED`        | `false`       | Enables configured login routes and safe session data.                                        |
| `AUTH_PROVIDER`       | `google`      | Use `google` or `workos`.                                                                     |
| `AUTH_PROFILE`        | `google-oidc` | Use `google-oidc`, `better-auth` or `workos`.                                                 |
| `AUTH_CLIENT_ID`      | Empty         | Google web or WorkOS client ID. Match the Convex runtime.                                     |
| `AUTH_CLIENT_SECRET`  | Empty         | Private confidential-client credential for code exchange.                                     |
| `AUTH_SESSION_SECRET` | Empty         | 32 random bytes encoded as base64url; encrypts bounded HTTP-only session/transaction cookies. |

Each implemented auth profile fixes its issuer from code and the selected provider/client.
Google profiles (`google-oidc` and `better-auth`) use `https://accounts.google.com`;
WorkOS uses `https://api.workos.com/user_management/<AUTH_CLIENT_ID>` (the same `client_`
prefix selects the Convex verifier in `src/convex/auth.config.ts`). Legacy recipe placeholders
`AUTH_ISSUER_URL` and `AUTH_AUDIENCE` are removed; arbitrary issuers are not supported
by changing an environment string. Private notes are scoped to `identity.tokenIdentifier`
(issuer and subject), so changing provider or client ID requires migrating subjects and sessions.

## AI and MCP: implemented, off by default

The SvelteKit server validates selection in `src/lib/server/ai/config.ts` and
`src/lib/server/mcp/config.ts`. [AI/MCP setup](ai-mcp.md) documents limits and Composio.

| Setting                   | Default      | Actual consumer                                                                                                                                                              |
| ------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AI_ENABLED`              | `false`      | Enables bounded BYOK chat streaming.                                                                                                                                         |
| `AI_MODELS_JSON`          | Empty        | Approved model IDs grouped by `openai`, `anthropic`, `google`; no automatically selected model.                                                                              |
| `CAPABILITY_ACCESS_TOKEN` | Empty        | Optional private operator bearer credential, at least 32 characters. Signed-in sessions provide per-user access.                                                             |
| `CAPABILITY_QUOTA_MODE`   | `local`      | `local` (process-local burst buckets) or `shared` (requires a bound shared adapter; missing binding fails closed with 503).                                                  |
| `SHARED_STORE_URL`        | Empty        | Optional Redis/Valkey HTTP REST `EVAL` endpoint for shared quota + MCP audit/ledger; HTTPS or loopback HTTP; unset keeps local mode. See [shared-store.md](shared-store.md). |
| `SHARED_STORE_TOKEN`      | Empty        | Optional bearer token for `SHARED_STORE_URL`; never `PUBLIC_*`, never logged.                                                                                                |
| `SHARED_STORE_PREFIX`     | `starter`    | Namespace prefix for shared quota, ledger and audit keys.                                                                                                                    |
| `MCP_POLICY_MODE`         | `read-write` | MCP server/tool policy: `read-only`, `read-write` (legacy manual review) or `strict` (rejects writes).                                                                       |
| `MCP_RUNTIME_MODE`        | `local`      | `local` in-memory audit/ledger adapters or `shared` (requires bound shared adapters; fails closed).                                                                          |
| `MCP_CLIENT_ENABLED`      | `false`      | Enables discovery and manually confirmed calls to configured remote servers.                                                                                                 |
| `MCP_SERVERS_JSON`        | Empty        | Private aliases, fixed public HTTPS URLs, `bearer`/`x-api-key`, exact tool allowlists. Never put credentials in endpoint URLs.                                               |
| `MCP_SERVER_ENABLED`      | `false`      | Enables the read-only `/api/mcp/server` endpoint.                                                                                                                            |
| `MCP_SERVER_TOKEN`        | Empty        | Separate private bearer credential for the MCP server, at least 32 characters.                                                                                               |

Provider keys and remote MCP credentials come from the current request and stay in memory;
they are not stored in Convex, browser storage or server fallback environment variables.
The application relays them to the selected provider, so use a trusted HTTPS deployment.
Do not enable request-body logging for these routes. `CAPABILITY_QUOTA_MODE` defaults to
`local` (process-local burst counters) and accepts `shared` only when a product binds a
distributed adapter; shared mode without a bound adapter fails closed with 503. See
[scaling.md](scaling.md) for the quota contract and multi-instance guidance.

## Opt-in RUM collector

`POST /api/vitals` is disabled by default and returns 404 unless explicitly enabled.

| Setting          | Default | Actual consumer                                                                                          |
| ---------------- | ------- | -------------------------------------------------------------------------------------------------------- |
| `VITALS_ENABLED` | `false` | Server gate for `POST /api/vitals`; requires same-origin JSON, bounded body, strict allowlist and quota. |

The browser path requires both `PUBLIC_PERF_VITALS_ENABLED=true` and
`PUBLIC_PERF_VITALS_REPORT_ENABLED=true`, plus explicit consent (for example
`<html data-perf-vitals-consent="granted">` from a product consent manager); GPC/DNT and
opt-out suppress collection/delivery. See [performance.md](performance.md) for privacy,
sampling and aggregation details.

## Security headers and CSP

`src/lib/server/security-headers.ts`, `src/hooks.server.ts` and the SvelteKit native CSP
config consume these private settings. Invalid values fall back safely; HSTS is never
sent on local or HTTP requests. See [security-headers.md](security-headers.md).

| Setting                            | Default           | Actual consumer                                                                                              |
| ---------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------ |
| `SECURITY_CSP_MODE`                | `report-only`     | `off`, `report-only` or `enforce`; build-time native CSP and hook fallback share this mode.                  |
| `SECURITY_CSP_REPORT_URI`          | `/api/csp-report` | Same-origin route (implemented with bounded 16 KiB body, no payload logging) or an explicit HTTPS collector. |
| `SECURITY_CSP_CONNECT_SRC`         | Empty             | Optional validated HTTPS/WSS/loopback origins added to `connect-src`; malformed lists are rejected.          |
| `SECURITY_HSTS_MAX_AGE`            | unset (`0`)       | Enables HSTS only on non-local HTTPS requests; maximum 63072000 seconds.                                     |
| `SECURITY_HSTS_INCLUDE_SUBDOMAINS` | `false`           | Adds `includeSubDomains` only when HSTS is enabled.                                                          |

## Payment and email: transport adapters

`src/lib/server/integrations/config.ts` consumes only the requested capability.
These are callable server transports, not public checkout/email workflows.

| Setting                             | Default   | Actual consumer                                                                |
| ----------------------------------- | --------- | ------------------------------------------------------------------------------ |
| `PAYMENTS_ENABLED`                  | `false`   | DOKU transport/signature utility activation.                                   |
| `PAYMENT_PROVIDER`                  | `doku`    | Only the implemented DOKU adapter is accepted.                                 |
| `DOKU_ENVIRONMENT`                  | `sandbox` | Fixed sandbox/production provider endpoints.                                   |
| `DOKU_CLIENT_ID`, `DOKU_SECRET_KEY` | Empty     | Required merchant identity and private signing credential.                     |
| `EMAIL_ENABLED`                     | `false`   | Transactional email transport.                                                 |
| `EMAIL_PROVIDER`                    | `resend`  | Select `resend` or `cloudflare`.                                               |
| `CLOUDFLARE_EMAIL_TOKEN`            | Empty     | Private send-only token. Also set `CLOUDFLARE_ACCOUNT_ID` for Cloudflare mail. |
| `RESEND_API_KEY`, `EMAIL_FROM`      | Empty     | Private send key and verified sender.                                          |

Pass the executing runtime's environment explicitly. Convex Node actions cannot import
SvelteKit environment modules. Product order transitions, webhook deduplication, outbox
and real merchant/mail acceptance follow [integrations.md](integrations.md).

## Hosting and optional cloud services

| Setting                                                               | Default             | Actual consumer                                                                                                        |
| --------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `DEPLOY_TARGET`                                                       | `vercel` when unset | `adapters.js`: `vercel`, `cloudflare`, or `node`. Docker selects Node.                                                 |
| `ORIGIN`                                                              | Unset               | Node adapter runtime trusted application origin; align with `PUBLIC_SITE_URL`.                                         |
| `PORT`, `HOST`                                                        | Adapter defaults    | Node server listen settings; Docker listens on `0.0.0.0:3000`.                                                         |
| `GCP_ENABLED`, `CLOUDFLARE_ENABLED`                                   | `false`             | Resolver guards for unimplemented application service adapters; these flags do not deploy infrastructure.              |
| `GCP_PROJECT_ID`, `GCP_LOCATION`, `GCP_STORAGE_BUCKET`                | Empty               | Recipe-only identifiers for a future selected GCP service.                                                             |
| `GOOGLE_APPLICATION_CREDENTIALS`                                      | Omitted             | Optional local ADC file path used by Google tooling when installed. Cloud Run uses an attached service identity.       |
| `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_ZONE_ID`, `CLOUDFLARE_API_TOKEN` | Empty               | Account ID also selects the Cloudflare email account. Zone and generic API token are optional infrastructure settings. |

The Node artifact/container is suitable for VPS or Cloud Run. The Workers build uses
the configuration in [deployment.md](deployment.md). R2 and Turnstile require their
own bindings and application integration.

## Convex deployment

| Setting                                                      | Runtime                                        | Consumer                                                                                                |
| ------------------------------------------------------------ | ---------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `CONVEX_DEPLOYMENT`                                          | CLI-managed local `.env.local`                 | Selects the linked development deployment.                                                              |
| `PUBLIC_CONVEX_URL`                                          | Web frontend                                   | Points the browser to a Convex deployment. A linked build supplies it through the CLI.                  |
| `CONVEX_DEPLOY_KEY`                                          | Hosting/CI secret store                        | Authorizes the linked build to deploy Convex. Scope preview and deployment keys separately.             |
| `PROJECT_ENV`, `VERCEL_ENV`                                  | Build host                                     | Logical environment and Vercel's system environment for the deployment guard.                           |
| `CONVEX_EXPECTED_DEPLOYMENT`, `CONVEX_PRODUCTION_DEPLOYMENT` | Build host                                     | Expected project or deployment and the production deployment name used to check environment separation. |
| `AUTH_CLIENT_ID`                                             | Convex backend deployment and SvelteKit server | Matching Google web or WorkOS client ID for JWT verification.                                           |

The [deploy key guide](https://docs.convex.dev/cli/deploy-key-types) explains which key to
generate. See the [environment mapping](project-blueprint.md) to pair web and Convex
deployments. Update the relevant example when the application starts consuming a new variable.

## Rust service

| Setting        | Runtime          | Purpose                                                                                         |
| -------------- | ---------------- | ----------------------------------------------------------------------------------------------- |
| `RUST_API_URL` | SvelteKit server | Optional Axum origin. HTTP is accepted for loopback development. Use HTTPS for hosted services. |
| `RUST_BIND`    | Rust process     | Listener address. Defaults to `127.0.0.1:8788`.                                                 |

Supply deployment credentials only to trusted release jobs. Keep local environment files out of verification workspaces. The verification subprocess receives an allowlist of build variables.
