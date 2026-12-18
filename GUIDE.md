# Developer guide

[Back to the starter](README.md) · [Agent instructions](AGENTS.md) · [MCP setup](MCP.md)

## What ships

- Svelte 5 Runes enforced by the compiler and a legacy-syntax guard.
- Root feature slices, thin routes and one typed registry for navigation and page metadata.
- Desktop rail, mobile dock, accessible menu and shared shadcn-svelte/app UI primitives.
- Single-file product identity (`app.ts` + `product.ts`) with optional sections, canonical/social metadata, a shared public-route list and eight replaceable asset placeholders.
- SSR `/guide` discovery page with safe JSON-LD, typed public-page SEO policies (including separate search/training crawler directives) and opt-in PWA runtime/controls (off by default).
- Defensive security headers with native CSP, fail-closed shared quota contract, MCP permission/audit/idempotency boundaries, structured request events, recovery drill, upgrade CLI and generated minimal CI for every scaffold profile.
- Asset generation/check commands and brand-aware prompts for final artwork.
- Convex subscriptions, committed generated types and owner-scoped notes.
- Rust/Axum service with a typed health endpoint integrated into the SvelteKit live-data screen.
- Optional Google or WorkOS sign-in, BYOK chat and manually reviewed MCP calls using maintained SDKs.
- Lazy feature screens with initial server rendering, dynamic skeletons and safe error recovery.
- Disabled server transport adapters for basic DOKU Checkout/signature verification and Resend or Cloudflare email.
- Type-aware ESLint/import boundaries, Vitest, Playwright, CI, version checks and MIT licensing.

| Capability     | Included                                                                         | Configuration or product acceptance                                                         |
| -------------- | -------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Backend / auth | Convex realtime, Google OIDC, Better Auth or WorkOS, and owner-scoped notes CRUD | Own Convex deployment, matching identity configuration; tenant sharing is product-specific. |
| AI chatbot     | BYOK OpenAI/Anthropic/Google streaming, cancel and recovery                      | Approve current model IDs; users provide their own keys.                                    |
| MCP            | Official SDK client, manual tool review, read-only status server                 | Configure private HTTPS aliases and exact tools; Composio direct-tool setup is documented.  |
| Payments       | DOKU transport and signature verification                                        | Orders, webhook deduplication, fulfillment and merchant sandbox acceptance.                 |
| Email          | Resend or Cloudflare Email Sending                                               | Authorized triggers, verified sender and durable delivery/outbox acceptance.                |
| Rust service   | Axum health and a same-origin SvelteKit request                                  | Run the native service locally or on a separate HTTPS host.                                 |
| Hosting        | Vercel, Cloudflare Workers and Node/container frontend targets                   | Configure frontend, Convex, and Rust for each application environment.                      |

All optional capabilities are **disabled by default**. BYOK credentials and conversation
history stay in current request/tab memory; no shared server key pays for user requests.
Workspace switching/settings remain local examples. Product-specific provider credentials,
account setup and real external acceptance are required before public activation.
[Read the integration boundaries](docs/integrations.md).

## Quick start

Install [Bun](https://bun.sh/docs/installation), Node matching `.node-version`, and Git.
`package.json` declares the Bun version and supported Node ranges. Bun manages packages
and scripts; some tools and the default Vercel server runtime use Node.

1. Create a repository from the template if available, or clone the starter directly.
2. Open the cloned repository directory.
3. Run:

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:5173](http://localhost:5173). No environment file is required.

| Route             | Purpose                                 |
| ----------------- | --------------------------------------- |
| `/`               | Starter entry page                      |
| `/guide`          | Profile selection guide and references  |
| `/apps/dashboard` | Stack versions and interaction examples |
| `/apps/live-data` | Convex realtime and Rust service status |
| `/apps/notes`     | Sign-in/setup and private notes         |
| `/apps/assistant` | Optional BYOK chat and MCP tools        |
| `/apps/settings`  | Local form state and template version   |
| `/apps/<unknown>` | Real HTTP 404                           |

## Make it yours

1. Adapt [the PRD template](docs/prd-template.md) to the actual product and acceptance criteria.
2. Edit `src/lib/config/app.ts` for name, copy, locale, landing sections and optional
   product identity fields ([customization guide](docs/customization.md)); use
   `src/routes/layout.css` for UI design tokens. Optional PWA, WebMCP, Web Vitals,
   shared quotas and MCP policy are documented in their focused guides and stay off by default.
3. Edit `assets.config.ts`, then run:

```sh
bun run assets:generate
bun run assets:prompts
bun run assets:check
```

These commands create deterministic placeholders and a web manifest, generate
[agent prompts](docs/assets-prompts.md), and validate the committed files. They do not
call an AI service. Mark finished artwork `custom` before replacing a placeholder so
regeneration preserves it. [Follow the asset workflow](docs/assets.md).

4. Set `PUBLIC_SITE_URL` to the deployed HTTPS origin, without a path. It supplies
   canonical/`og:url` and absolute sharing URLs for indexable public pages only. With no
   origin or indexing off, canonical/`og:url` are omitted and pages are `noindex`. Set
   `PUBLIC_SEO_INDEXABLE=true` only for public production indexing; keep previews false.
   App examples, 404 responses and previews omit canonical/`og:url`. Google/Bing
   verification and Twitter/X attribution are optional. See the
   [environment consumer matrix](docs/environment.md).
5. Update package/repository links, README and attribution. Keep required MIT notices.
   Choose optional services only when the PRD needs them; follow [integrations.md](docs/integrations.md).

Public config and asset prompts must never contain credentials or private user data.
The web manifest supplies install metadata and icons derived from `assets.config.ts` and
the app identity. Offline behavior is opt-in through `PUBLIC_PWA_ENABLED=true` and is
validated with `bun run test:pwa` ([PWA guide](docs/pwa.md)).

## Environment examples

- [Local web app](.env.example) for `.env.local`.
- [Vercel frontend and build](.env.vercel.example) for Vercel Project Settings → Environment Variables.
- [Convex backend](.env.convex.example) for the selected Convex deployment's Environment Variables.

Each file shows the expected value format and where to get it. See the
[environment reference](docs/environment.md) for when each variable is needed.

## Connect Convex

From a second terminal at the repository root:

```sh
bun run convex:dev
```

Select **this application's own development deployment** and keep the process running.
It writes local deployment settings and generates `src/convex/_generated/`. Set the
printed deployment URL as `PUBLIC_CONVEX_URL` in `.env.local` if the CLI did not add it:

```dotenv
PUBLIC_CONVEX_URL=https://your-deployment.convex.cloud
```

Restart the web server and open `/apps/live-data`. The status query returns public
build metadata. For the authenticated CRUD example, follow [auth setup](docs/auth.md)
and open `/apps/notes`. After changing backend
functions, run `bun run convex:codegen` and commit the generated types. Read
[Convex best practices](docs/convex-best-practices.md) before adding private data.

## Connect Rust

Install [Rust with rustup](https://rust-lang.org/install/) to use the toolchain
pinned in `rust-toolchain.toml`. From another terminal at the repo root:

```sh
bun run dev:api
```

Set `RUST_API_URL=http://127.0.0.1:8788` in the SvelteKit server's `.env.local`,
then restart the frontend and open `/apps/live-data`. The page checks
`/api/backend/health`, which calls Axum's `/health` endpoint. Convex supplies
the page's realtime query and stores private notes separately from the Rust service.

## Commands and checks

| Command                                           | Purpose                                                        |
| ------------------------------------------------- | -------------------------------------------------------------- |
| `bun run dev`                                     | Start development server                                       |
| `bun run check`                                   | Svelte/backend types, version consistency and asset validation |
| `bun run lint` / `bun run format`                 | Check style and syntax / format files                          |
| `bun run test:api`                                | Test the Rust API                                              |
| `bun run test:smoke-rust`                         | Verify Rust binary resolution for default/custom target dirs   |
| `bun run test`                                    | Run Vitest unit tests                                          |
| `bun run test:e2e`                                | Build and exercise browser flows                               |
| `bun run test:dev`                                | Check development modules and keyboard navigation              |
| `bun run test:a11y`                               | Axe accessibility checks on public and app routes              |
| `bun run test:pwa`                                | Isolated production PWA build/offline/update browser smoke     |
| `bun run test:visual` / `test:visual:update`      | Capture and compare visual screenshots (same browser/fonts)    |
| `bun run perf:budget` / `perf:lighthouse`         | Per-route initial JS transfer budget / Lighthouse CI preset    |
| `bun run test:load`                               | Bounded loopback-only GET load smoke                           |
| `bun run test:recovery`                           | Synthetic temp-dir backup/restore and corruption drill         |
| `bun run test:upgrade` / `bun run upgrade`        | Upgrade CLI fixtures / read-only template upgrade inspection   |
| `bun run build` / `bun run preview`               | Build production output / preview it locally                   |
| `bun run verify`                                  | Check → lint → unit tests → production build                   |
| `bun run assets:generate`                         | Generate placeholders/manifests while preserving custom assets |
| `bun run assets:prompts` / `bun run assets:check` | Generate artwork briefs / validate asset outputs               |
| `bun run convex:dev` / `bun run convex:codegen`   | Link/watch backend / regenerate API types                      |
| `bun run build:deploy`                            | Verify, then deploy Convex and build the web app               |
| `bun run version:bump <MAJOR.MINOR.PATCH>`        | Synchronize release metadata                                   |

Use `bun run test`, not bare `bun test`, because Vitest's Vite/Svelte configuration is
required. For the web checks, run the following commands.

```sh
bun run verify
bunx playwright install chromium firefox webkit
bun run test:e2e
bun run test:dev
```

On a new Linux CI machine use `bunx playwright install --with-deps chromium firefox webkit`. GitHub CI
tests the unlinked app without deployment credentials; live backend/provider checks are
separate. On Windows, Vercel output needs symlink permission: if builds fail with
`EPERM ... symlink`, use WSL/Linux or a Windows environment with symlink support.

## Project map

```text
├── backend/                     # Rust/Axum service and Cargo.lock
├── assets.config.ts             # public asset catalog and generation briefs
├── slices/                      # app shell/registry and feature barrels
├── src/
│   ├── convex/                  # schema, functions and generated API
│   ├── lib/config/              # public app identity and metadata
│   ├── lib/server/integrations/ # private config and provider transports
│   ├── lib/components/          # UI and app layout primitives
│   └── routes/apps/[slug]/      # registry-backed route adapter
├── static/brand/                # committed placeholder/custom artwork
├── scripts/                     # asset, syntax, version and deploy checks
├── tests/                       # browser acceptance tests
├── docs/                        # product, agent and operational guides
└── .github/                     # CI and contributor templates
```

`#features/*` resolves to root `slices/*`. Add a slice, export its metadata and lazy `loadScreen`,
then register it once. [Architecture](docs/architecture.md) explains the boundaries.

## Guides

| Task                                    | Guide                                                                                                                |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Agent instructions / first product task | [AGENTS.md](AGENTS.md), [CONTRACT.md](CONTRACT.md), [agent start](docs/agent-start.md)                               |
| Efficient implementation and context    | [Ponytail, Caveman and optional RTK](docs/agent-workflow.md)                                                         |
| Requirements and acceptance             | [PRD template](docs/prd-template.md)                                                                                 |
| UI, accessibility and interaction       | [DESIGN.md](DESIGN.md), [Accessibility](docs/accessibility.md)                                                       |
| Svelte / Convex implementation          | [Svelte](docs/svelte-best-practices.md), [Convex](docs/convex-best-practices.md)                                     |
| Product config, SEO/discovery and PWA   | [Customization](docs/customization.md), [discovery](docs/discovery.md), [PWA](docs/pwa.md)                           |
| Security, scaling and MCP policy        | [Security headers](docs/security-headers.md), [scaling](docs/scaling.md), [AI/MCP](docs/ai-mcp.md)                   |
| Performance, operations and validation  | [Performance](docs/performance.md), [operations](docs/operations.md), [validation](docs/validation.md)               |
| Branding and generated artwork          | [Assets](docs/assets.md), [prompts](docs/assets-prompts.md)                                                          |
| Payment, email, auth and cloud          | [Optional integrations](docs/integrations.md), [environment](docs/environment.md), [auth](docs/auth.md)              |
| Upgrades and agent tooling              | [Upgrading](docs/upgrading.md), [agent tools](docs/agent-tools.md)                                                   |
| Hosting, release and contributions      | [Deployment](docs/deployment.md), [releasing](docs/releasing.md), [checklist](CHECKLIST.md), [security](SECURITY.md) |

The default adapter targets Vercel; `DEPLOY_TARGET=node` builds a standalone Node app,
and the Dockerfile supplies a portable nonroot container. Use `bun run verify` for a frontend build or
`bun run build:deploy` with correctly scoped Convex keys for a linked deployment.
Generated repositories have independent histories; review upstream release notes and
selectively port changes instead of replacing customized product code.

## References and license

Repository presentation and contributor tooling were informed by
[dzikrisyairozi/monorepo-fullstack-starter](https://github.com/dzikrisyairozi/monorepo-fullstack-starter).
This variant is based on the Svelte Convex Starter and adds an independent Rust service.

Implementation references: [SvelteKit](https://svelte.dev/docs/kit),
[Convex Svelte](https://docs.convex.dev/client/svelte/overview),
[Bun](https://bun.sh/docs), [shadcn-svelte](https://www.shadcn-svelte.com/docs).
Licensed under [MIT](LICENSE).

## Start a product

Preview `bun run scaffold site my-app ../my-app` and add `--write` to create a new directory from committed HEAD. See [profiles and upgrade workflow](docs/project-blueprint.md) for data, rust and demo. For a clean release rehearsal install cargo-audit 0.23.0, then install Chromium, Firefox and WebKit with Playwright and run `bun run verify:release` without deployment credentials.
