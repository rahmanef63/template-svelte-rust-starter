# Deployment

The starter builds for Vercel by default and also supports standalone Node and
Cloudflare Workers. Select `DEPLOY_TARGET` in the shell or hosting **build environment**.
An empty or unsupported value fails configuration. Bun manages dependencies and builds.

| Target                             | Build selection                 | Output / runtime                                   |
| ---------------------------------- | ------------------------------- | -------------------------------------------------- |
| Vercel                             | Unset or `DEPLOY_TARGET=vercel` | Vercel adapter output and supported Node functions |
| VPS, container host, GCP Cloud Run | `DEPLOY_TARGET=node`            | `build/`, started with `node build`                |
| Cloudflare Workers                 | `DEPLOY_TARGET=cloudflare`      | Cloudflare build output, run by Workers            |

Run the repository gates before publishing an image or deployment. Commit regenerated
artwork, prompts and manifests first: verification checks asset freshness and does not
create final artwork. See [assets](assets.md) and [the release checklist](../CHECKLIST.md).

## Vercel

Import the generated repository with SvelteKit as the framework and the repository root
as the root directory. Install with `bun install --frozen-lockfile`; build with
`bun run verify`. Install devDependencies because validation and build tooling need them.
Select a supported Node major with the minimum patch listed in `engines.node` and
`.node-version`.

Use [the Vercel environment example](../.env.vercel.example) in your project's
Environment Variables settings. Leave `PUBLIC_CONVEX_URL` unset for an unlinked deploy
or set it to an existing Convex deployment URL. This build only deploys the frontend.

## Standalone Node and Docker

On a Linux host with the repository's Bun and supported Node installed:

```sh
bun install --frozen-lockfile
DEPLOY_TARGET=node bun run verify
HOST=127.0.0.1 PORT=3000 ORIGIN=http://localhost:3000 node build
```

For a separate runtime directory, ship `build/`, `package.json` and `bun.lock`, then
install production dependencies with
`bun install --production --frozen-lockfile --ignore-scripts`. The ignore flag avoids
running the source project's prepare hook in a directory containing only build output.
Start it with `node build`; the runtime does not need Bun after dependency installation.
Production Node does not automatically read `.env` files. Supply host-managed variables,
or use Node's `--env-file=/path/to/runtime.env` with a private file outside the repository.

The included [Dockerfile](../Dockerfile) builds the Node target, installs the exact Bun
version from `packageManager`, and copies only build output and production dependencies
into a non-root Node runtime. `.dockerignore` excludes local environments and build
artifacts. No service credentials or public production origin are baked into the image.
[The Node example](../.env.node.example) lists the build/runtime overrides
(`DEPLOY_TARGET`, `HOST`, `PORT`, `ORIGIN`, `SHUTDOWN_TIMEOUT`, `RUST_API_URL`) on top of
[the web base example](../.env.example); see
[platform environments](platform-environments.md#node-container-and-cloud-run-overrides).

```sh
docker build --pull -t svelte-rust-starter:local .
docker run --rm --name svelte-rust-starter-local \
  -p 127.0.0.1:3000:3000 \
  -e ORIGIN=http://localhost:3000 \
  svelte-rust-starter:local
```

For a managed registry with a private certificate authority, use a reviewed CA
bundle outside the build context. Pass it to BuildKit with
`docker build --secret id=registry_ca,src=/path/to/ca.pem -t svelte-rust-starter:local .`.
Only the dependency install steps mount the [build secret](https://docs.docker.com/build/building/secrets/).
TLS verification stays enabled. The runtime image does not receive the bundle.

The default base tracks the supported Node 26 image. For reproducible production
images, pass `--build-arg NODE_IMAGE=<reviewed-node-image@sha256:digest>` and deliberately
update that digest for runtime security patches. Build on the target architecture or
use the host's supported multi-platform builder.

Put a TLS reverse proxy or managed ingress in front of the Node server. Set `ORIGIN`
to its final HTTPS origin and `PUBLIC_SITE_URL` to the same public origin. `ORIGIN`
controls SvelteKit request URLs and form-origin checks; `PUBLIC_SITE_URL` controls app
metadata and configured authentication redirects. Prefer explicit `ORIGIN` over
trusting arbitrary forwarded host/protocol headers. Configure trusted-proxy address
headers only when the proxy strips/replaces client-supplied values.

Preserve streaming responses through the proxy for AI chat; buffering the entire
response defeats incremental output. Run the Node process under the host's supervisor
or container lifecycle, and keep runtime files ephemeral: persistent data belongs in
Convex or an explicitly implemented storage integration.

## GCP Cloud Run

Use the same Node container image. Cloud Run is a hosting choice; it does not replace
Convex or require enabling optional GCP application services.

Publish the image to the product's registry and configure a Cloud Run **service** with
that image, its public origin, and runtime secrets. The server binds `0.0.0.0` and
honors the injected `PORT`; Cloud Run terminates TLS. Set `ORIGIN` and `PUBLIC_SITE_URL`
to the service's final public HTTPS origin before enabling authentication. Map secrets
through the platform's secret facilities, not build arguments.

Set the host's request timeout to accommodate the app's bounded streaming requests,
and use `SHUTDOWN_TIMEOUT=8` to finish adapter shutdown within Cloud Run's termination
window. Verify the configured origin, cookie behavior, response streaming and backend
connection on an actual revision. Container portability is not evidence that a GCP
account, IAM policy, domain or live service has been deployed.

The starter's in-memory abuse counters are per instance. Configure shared quotas/rate
limits when the product needs enforcement across scaled instances; do not treat one
process's counter as a distributed limit.

## Cloudflare Workers

Set `DEPLOY_TARGET=cloudflare` to build with the pinned Cloudflare adapter. The
adapter supplies the Worker entry point and static assets. The project configuration
sets a compatibility date and enables `nodejs_compat`. The demo, data and Rust profiles also
enable `fetch_redirect_error`. Keep this flag when updating an existing Worker that
uses the Rust health proxy or the data profile status query. Without it, the runtime can reject `redirect: 'error'`
before contacting the API and return a misleading 502. Keep redirects disabled.

```sh
DEPLOY_TARGET=cloudflare bun run build --mode starter-smoke
node scripts/smoke-cloudflare.mjs
DEPLOY_TARGET=cloudflare bun run cf deploy --dry-run
```

Only the local starter-smoke mode declares fixture bindings. Never deploy that mode. Declare the selected production bindings in cloudflare.config.ts before release. Use text bindings for public settings and secret references for credentials. Keep local fixture files out of version control. See [the Cloudflare reference](../.env.cloudflare.example) for release/build inputs and the production binding map, and [the local Worker reference](../.dev.vars.example) for local-only `.dev.vars` values; a deployed Worker never reads `.dev.vars*`. See [platform environments](platform-environments.md#cloudflare-workers-bindings).

Use the [environment mapping](project-blueprint.md) to
select the frontend and Convex deployments that belong together. Verify the enabled
auth and provider flows on the intended host before rollout. The Rust service runs
separately and the Worker connects to it over HTTPS.

### Worker limits and rollback

1. Review the selected account, unique Worker name, bindings, routes, compatibility date and [flags](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#reject-redirects-in-fetch). Keep preview URLs and workers.dev disabled unless intentionally provisioned. Never put private HTML in [static assets](https://developers.cloudflare.com/workers/static-assets/routing/worker-script/) that may bypass request hooks.
2. For the [Workers Free limits](https://developers.cloudflare.com/workers/platform/limits/), plan for 10 ms CPU per HTTP request, 128 MB per isolate shared across concurrent requests and 50 external subrequests per invocation including redirects. Keep fan-out and retries bounded. The health proxy and generated status page each make one upstream call, refuse redirects and cap decoded replies at 4 KiB and 16 KiB respectively. Payment and mail JSON replies are limited to 64 KiB. Reconcile uncertain writes before retrying.
3. Set `CLOUDFLARE_VITE_FORCE_LOCAL=true` and `CF_SEND_TELEMETRY=false` for the smoke recipe above. Finish with the [clean CLI dry run](https://developers.cloudflare.com/cf/projects/) without `--prebuilt`. A bundle check measures neither traffic nor deployed CPU. Measure request CPU, subrequests, memory errors and tail latency on an authorized staging deployment before raising traffic.
4. Record the current Worker version ID, source SHA and binding names. Verify the last version can still read the schema and access its dependencies. Test the candidate with synthetic data, redirects, noindex, error responses and an older open tab. If checks regress, select the recorded version on the [Worker deployments page](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) and confirm the exact environment. This sends all traffic to that version. Retest the same flows. Data, bindings and secret rotation require their own recovery plan.

The native Axum service runs separately. Its single-thread Tokio runtime suits
nonblocking health checks. Benchmark again before adding blocking or CPU-heavy
handlers. A Rust/Wasm Worker with a service binding requires its own [compiled
module](https://developers.cloudflare.com/workers/runtime-apis/webassembly/),
request adapter and auth contract. No generated profile runs Axum inside an isolate.

## Web and Convex deployment

For a linked deployment, use `bun run build:deploy` and the
[environment mapping](project-blueprint.md). Vercel Preview uses an isolated Convex
preview key. Staging uses the Vercel Production target of a dedicated Vercel project
with a deploy key from its own staging Convex project. The product's production
deployment uses Cloudflare and the product's production Convex project.

The command runs the offline gate before contacting Convex. Then `convex deploy`
supplies `PUBLIC_CONVEX_URL` to the web build. The deployment guard checks that the
logical environment, adapter and key prefix match. The [Vercel environment example](../.env.vercel.example)
shows where to configure these inputs and how to get them.

For a standalone Node host, deploy Convex independently and set the resulting
`PUBLIC_CONVEX_URL` on the web app. Use the [standalone Node steps](#standalone-node-and-docker)
to build and run the frontend.

Use isolated Convex preview backends with preview credentials. If they are unavailable,
use an unlinked frontend preview. CI receives no production credentials. Keep backend
keys, provider keys and private data out of untrusted preview environments.

## Runtime environment and indexing

Set frontend variables on the web host. Set backend variables on the intended Convex
deployment using [the Convex environment example](../.env.convex.example). Consult the
[environment reference](environment.md) and [integration guide](integrations.md) for
activation requirements. [Platform environments](platform-environments.md) maps every
target to its example or override: [Node/container](../.env.node.example),
[Cloudflare Workers](../.env.cloudflare.example),
[local Worker dev](../.dev.vars.example), [Rust](../.env.rust.example),
[shared store](../.env.shared-store.example), [CI](../.env.ci.example),
[staging acceptance](../.env.live-qa.example) and
[device acceptance](../.env.device.example). These files are references or opt-in
runner/tool configuration; they are not loaded automatically by the application. Keep
resolved private config out of page data, logs and public endpoints.

`PUBLIC_SITE_URL` is a public HTTP(S) origin without path, query, fragment or credentials;
production uses HTTPS. It supplies canonical/`og:url` and absolute social-image URLs.
Leave it unset on previews to omit absolute social URLs; canonical and `og:url` are
omitted on previews, 404 responses and non-public routes regardless. `PUBLIC_SEO_INDEXABLE`
defaults false; enable it only when the public production site should be indexed. Demo
`/apps/*` routes remain noindex without canonical/`og:url`. These directives do not
provide access control.

Optional credentials and features remain disabled until configured. Test the enabled
authentication, private-data, AI/MCP and provider flows in their real environment.
DOKU/Resend transports still need durable operation records, callback handling and
sandbox lifecycle verification before becoming a product's public payment/email flow.

## Rust service

Build and run the Axum service separately from the SvelteKit frontend and
Convex deployment:

```sh
cargo build --locked --release --manifest-path backend/Cargo.toml
RUST_BIND=127.0.0.1:8788 backend/target/release/starter-api
```

Set `RUST_API_URL` on the SvelteKit runtime. For hosted frontends, expose the
Rust process through an HTTPS origin and use a separate origin for staging.
[The Rust example](../.env.rust.example) documents `RUST_BIND` for the Rust process and
`RUST_API_URL` for the SvelteKit server. See
[platform environments](platform-environments.md#rust-service).
The sample runs without a database. Convex remains the source of truth for
notes and subscriptions. Validate Axum's `/health` and the SvelteKit live-data
screen after deploying.

## Verify and recover

Verify the expected commit, landing/app/error routes, keyboard/mobile behavior,
metadata and sharing images on the deployed domain. Confirm preview noindex behavior
and the intended Convex deployment/version. Exercise success, rejection, cancellation
and expiry paths for the product's enabled capabilities.

Roll back the frontend to a known-good image or commit. Check backend compatibility
before rolling back functions or schema. Data migrations need a separate recovery plan;
frontend rollback cannot restore data or undo external payments/emails. Preserve
operation IDs and reconcile uncertain provider outcomes during incidents.

References: [Node adapter](https://svelte.dev/docs/kit/adapter-node),
[Vercel adapter](https://svelte.dev/docs/kit/adapter-vercel),
[Cloud Run container contract](https://docs.cloud.google.com/run/docs/container-contract),
[Cloudflare adapter](https://svelte.dev/docs/kit/adapter-cloudflare),
[Workers Node compatibility](https://developers.cloudflare.com/workers/runtime-apis/nodejs/),
[Convex on Vercel](https://docs.convex.dev/production/hosting/vercel).

Test the non-root Node image and repeat Worker smoke and dry-run before release. A dry-run does not validate remote bindings, custom domains or provider credentials.
