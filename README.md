![Svelte Rust Starter — Start with a site. Add data or a Rust API.](docs/starter-banner.svg)

# Svelte Rust Starter

[![CI](https://github.com/rahmanef63/template-svelte-rust-starter/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/rahmanef63/template-svelte-rust-starter/actions/workflows/ci.yml)
[![SvelteKit 3](https://img.shields.io/badge/SvelteKit-3-ff5b28)](https://svelte.dev/docs/kit)
[![Svelte 5](https://img.shields.io/badge/Svelte-5-ff5b28)](https://svelte.dev/docs/svelte)
[![License MIT](https://img.shields.io/badge/license-MIT-157c76)](LICENSE)

**One SvelteKit starter, four ways to ship.** Build a public site, connect realtime data with Convex, run a separate Rust API, or explore the full dashboard. The demo starts without accounts, API keys or an environment file.

[Quick start](#quick-start) · [Choose a profile](#choose-a-profile) · [Developer guide](GUIDE.md) · [AI agents](AGENTS.md) · [MCP](MCP.md) · [Deploy](docs/deployment.md)

## Quick start

Install Git, [Bun](https://bun.sh/docs/installation) and [Node.js](https://nodejs.org/). Match the versions in [package.json](package.json) and [.node-version](.node-version). Rust is optional for the web demo.

```sh
git clone https://github.com/rahmanef63/template-svelte-rust-starter.git
cd template-svelte-rust-starter
bun install --frozen-lockfile
bun run dev
```

Open [localhost:5173](http://localhost:5173). Try the dashboard on desktop and mobile, then open **Live data** to see how the UI handles disconnected services.

The clean clone needs no environment file. For optional services, start from [.env.example](.env.example) locally, [.env.cloudflare.example](.env.cloudflare.example) for Workers or [.env.vercel.example](.env.vercel.example) for existing Vercel projects. [docs/platform-environments.md](docs/platform-environments.md) indexes examples for Convex, Node/Docker, Cloudflare Workers, Rust, CI, staging, device acceptance and shared Redis. Each credential hint links to the official issuing page and shows a clearly synthetic format or an explicit opaque/no-fixed-prefix note; populated `.env*` and `.dev.vars*` files stay ignored. AI provider keys are BYOK in the app and are not server environment variables.

## Choose a profile

| Profile | Good for                      | Included                                              |
| ------- | ----------------------------- | ----------------------------------------------------- |
| `site`  | Landing pages, portfolios     | SvelteKit and hosting adapters                        |
| `data`  | Realtime products             | Site plus Convex and an example status query          |
| `rust`  | Services and native workloads | Site plus Axum and a typed health proxy               |
| `demo`  | Exploring the full stack      | App shell, example features and optional integrations |

From the cloned repository, preview a new project and then generate it in a **new sibling directory**. Replace `site` with any profile above.

```sh
bun run scaffold site my-app ../my-app
bun run scaffold site my-app ../my-app --write
cd ../my-app
bun install
bun run dev
```

The generator reads committed HEAD and refuses to overwrite an existing directory. Each generated project receives one minimal CI workflow, and reduced profiles include `verify` and `test:smoke`. For site, data and rust, review and commit the first lockfile. Demo already ships a lockfile, so use `bun install --frozen-lockfile` on first install. Keep `starter-origin.json` and run `bun run upgrade --help` from the template checkout. The demo preserves the sample branding until you customize it. [Profile details and upgrade workflow](docs/project-blueprint.md)

## Pick your stack

Bun runs the project scripts. SvelteKit and TypeScript handle the UI. Convex owns persistent application data. Add Rust and Axum for a separate service when the workload calls for it.

- **Sign in** with Google OIDC, Better Auth with Google or hosted WorkOS AuthKit.
- **Send mail** through Resend or Cloudflare Email Sending from an authorized server workflow.
- **Measure usage** with optional PostHog pageviews. Deploy to Cloudflare Workers, Vercel or a Node container.

[Compare free tiers and upgrade paths](docs/services.md) · [Configure sign-in](docs/auth.md) · [Connect email](docs/integrations.md) · [Releases](https://github.com/rahmanef63/template-svelte-rust-starter/releases)

## Explore the demo

- **Guide** · `/guide` compares the four profiles and links to real repository references.
- **Dashboard** · `/apps/dashboard` shows the responsive shell, desktop rail and mobile dock.
- **Live data** · `/apps/live-data` displays Convex and Rust status independently.
- **Notes** · `/apps/notes` demonstrates [sign-in and private notes](docs/auth.md) with server-side ownership checks.
- **Assistant** · `/apps/assistant` supports user-supplied provider keys and [manually confirmed MCP calls](MCP.md).
- **Settings** · `/apps/settings` illustrates local form state and version metadata.

## Make it yours

1. **Brand the app.** Edit [app identity](src/lib/config/app.ts) and the [asset catalog](assets.config.ts); see [customization](docs/customization.md) for the single-file replacement example and optional sections. Follow the [asset workflow](docs/assets.md) to keep custom artwork intact.
2. **Add a feature.** Put UI and behavior in a slice, export its public interface and register it in the [typed registry](slices/app-shell/registry.ts). Screens load on demand and support server rendering.
3. **Connect services when needed.** Convex owns persistent data. Rust runs separately. Authentication, AI, MCP, analytics, email and payment transports start disabled. See the [environment guide](docs/environment.md).
4. **Choose a host.** Build for Vercel, Cloudflare Workers or Node with Docker. Run Rust separately when enabled. [Deployment and local smoke tests](docs/deployment.md)

## Working with an AI agent

Give the agent a concrete feature and a way to prove it works. This example targets the full demo.

> Read AGENTS.md and CONTRACT.md. Add a Bookmarks screen using the existing feature registry and shared UI. Keep data local to the current page. Test keyboard navigation, an empty list and a 320px viewport. Run the relevant checks and report what passed. Leave external integrations disabled.

No MCP server is required for development. [MCP.md](MCP.md) explains the client, read-only server and credential boundaries.

## Verify a change

Run these commands from the full starter repository.

```sh
bun run verify
bunx playwright install chromium firefox webkit
bun run test:e2e
bun run test:dev
```

Optional QA commands cover accessibility, PWA production smoke, per-route JS budgets, loopback load smoke, recovery drills and upgrades; see the [command reference](GUIDE.md#commands-and-checks) and [validation](docs/validation.md). Use `bun run test:profiles` to check all four generated projects. See the [command reference](GUIDE.md#commands-and-checks) for Rust, browser prerequisites and release checks. CI uses fixtures and dry-runs. Validate real credentials and provider behavior in your own staging environment.

[Architecture](docs/architecture.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [MIT license](LICENSE) · [Third-party software](THIRD_PARTY.md) · [Community guidelines](CODE_OF_CONDUCT.md)
