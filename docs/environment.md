# Environment reference

A clean clone runs without credentials. Each example lists value formats and their sources.

| Example                                         | Where to set values                                                                                                                       |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| [`.env.example`](../.env.example)               | Local SvelteKit in `.env.local`. If Convex CLI already created the file, add the entries you need.                                        |
| [`.env.vercel.example`](../.env.vercel.example) | [Vercel dashboard](https://vercel.com/dashboard) → Project → Settings → Environment Variables. Select the appropriate Vercel environment. |
| [`.env.convex.example`](../.env.convex.example) | [Convex dashboard](https://dashboard.convex.dev/) → select the deployment → Settings → Environment Variables.                             |

The provider examples are references for separate dashboards. Store credentials as
private environment variables. `PUBLIC_` values are visible in the browser.

## Platform examples

Use the web example as a list of settings to choose from. Set each value once in its intended process.
Examples contain disabled defaults and deliberately invalid credential formats in comments.
Run `bun run check:env` to check the templates without making requests to providers.

- [Node and Docker](../.env.node.example) describe the web process. [Axum](../.env.rust.example) runs independently.
- [Worker development](../.dev.vars.example) and [Cloudflare builds](../.env.cloudflare.example) require matching bindings in `cloudflare.config.ts`. Never bind a deployment key.
- The [CI reference](../.env.ci.example) uses local fixtures and dry runs.
- For linked Convex builds, choose exactly one of [Vercel Preview](../.env.preview.example), [dedicated staging](../.env.staging.example) and [Cloudflare production](../.env.production.example). Enter its settings on the build host. Leave the provider-managed variables alone. See [deployment](deployment.md).
- For Google OIDC or WorkOS register `/auth/callback` on the exact site origin. Better Auth uses `/api/auth/callback/google`. Only the matching client ID belongs in Convex. See [authentication](auth.md).
- Enter provider keys in `/apps/assistant` for each session. Keep actual keys out of model JSON, MCP server lists, and public variables. See [AI and MCP](ai-mcp.md).

The demo generator includes the full example set. The site, data and Rust profiles generate a minimal `.env.example` matching their runtime schema.

## Public settings

| Setting                           | Default            | Actual consumer                                                                                                                                    |
| --------------------------------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_CONVEX_URL`               | Empty              | Root layout connects the browser to the selected Convex deployment.                                                                                |
| `PUBLIC_SITE_URL`                 | Empty              | Canonical/social URLs, auth redirect and API origin checks. HTTPS origin, no path; HTTP loopback allowed locally. Required for auth/AI/MCP client. |
| `PUBLIC_SEO_INDEXABLE`            | `false`            | Metadata and crawler endpoints; true requires an origin. Demo app routes remain noindex.                                                           |
| `PUBLIC_GOOGLE_SITE_VERIFICATION` | Empty              | Google verification meta content only.                                                                                                             |
| `PUBLIC_BING_SITE_VERIFICATION`   | Empty              | Bing verification meta content only.                                                                                                               |
| `PUBLIC_TWITTER_SITE`             | Empty              | Optional `@handle` in Twitter/X metadata.                                                                                                          |
| `PUBLIC_POSTHOG_ENABLED`          | `false`            | Enables client-side pageview capture.                                                                                                              |
| `PUBLIC_POSTHOG_KEY`              | Empty              | Public PostHog project token for pageview capture.                                                                                                 |
| `PUBLIC_POSTHOG_HOST`             | US Cloud ingestion | HTTPS PostHog ingestion origin for the project's region.                                                                                           |

`src/lib/config/metadata.ts` validates public settings. Preview environments stay noindex.
Google/Bing tokens are verification content, not API credentials. See
[Google verification](https://support.google.com/webmasters/answer/9008080) and
[robots metadata](https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag).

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

| Setting                   | Default | Actual consumer                                                                                                                |
| ------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `AI_ENABLED`              | `false` | Enables bounded BYOK chat streaming.                                                                                           |
| `AI_MODELS_JSON`          | Empty   | Approved model IDs grouped by `openai`, `anthropic`, `google`; no automatically selected model.                                |
| `CAPABILITY_ACCESS_TOKEN` | Empty   | Optional private operator bearer credential, at least 32 characters. Signed-in sessions provide per-user access.               |
| `MCP_CLIENT_ENABLED`      | `false` | Enables discovery and manually confirmed calls to configured remote servers.                                                   |
| `MCP_SERVERS_JSON`        | Empty   | Private aliases, fixed public HTTPS URLs, `bearer`/`x-api-key`, exact tool allowlists. Never put credentials in endpoint URLs. |
| `MCP_SERVER_ENABLED`      | `false` | Enables the read-only `/api/mcp/server` endpoint.                                                                              |
| `MCP_SERVER_TOKEN`        | Empty   | Separate private bearer credential for the MCP server, at least 32 characters.                                                 |

Provider keys and remote MCP credentials come from the current request and stay in memory;
they are not stored in Convex, browser storage or server fallback environment variables.
The application relays them to the selected provider, so use a trusted HTTPS deployment.
Do not enable request-body logging for these routes. Instance-local burst counters protect
small deployments; use an edge/distributed limiter before scaling replicas.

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
