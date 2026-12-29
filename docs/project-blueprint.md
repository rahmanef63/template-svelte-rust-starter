# Project provisioning blueprint v1

Generate public configuration with `bun scripts/print-project-blueprint.ts public-project.json`. Inputs are slug, GitHub owner, production and staging origins, authentication profile, and the Convex, storage and analytics switches. The generated steps describe dependencies. Provider account, resource discovery and verification remain part of project setup.

| Logical environment  | Hosting                  | Provider target | Convex                                                      |
| -------------------- | ------------------------ | --------------- | ----------------------------------------------------------- |
| Development          | Local Vite               | Development     | Separate development deployment                             |
| Pull request preview | Vercel                   | Preview         | Isolated preview deployment or unlinked                     |
| Staging              | Dedicated Vercel project | Production      | Production deployment of a dedicated staging Convex project |
| Production           | Cloudflare Workers       | Worker          | Production Convex project                                   |

The optional `bun run build:deploy` command requires `PROJECT_ENV`, `CONVEX_DEPLOY_KEY` and `CONVEX_EXPECTED_DEPLOYMENT`. Use `team:project` for a preview project reference. For staging and production, set `CONVEX_PRODUCTION_DEPLOYMENT` to the real production deployment name so the guard can distinguish it from staging. A dry run prints the commands after checking the mapping and key prefix. Regular `bun run build` has no provider write side effects. A regular `DEPLOY_TARGET=cloudflare bun run build` produces the Worker bundle for a real deployment without local fixture bindings; `--mode starter-smoke` is only for the local smoke recipe below and must never be deployed.

The checklist schedules production resource preparation and environment updates after staging QA.

For managed login choose `auth: "workos"` in the blueprint. It creates separate AuthKit setup steps for staging and production using `/auth/callback`. Set both `AUTH_PROFILE` and `AUTH_PROVIDER` to `workos` and follow [the WorkOS guide](auth.md#workos-authkit).

Select `AUTH_PROFILE=google-oidc` for the existing callback at `/auth/callback`, or select `better-auth` for `/api/auth/callback/google`. Google OAuth branding, audience, test users and separate clients are configured in Google Auth Platform. Set the matching client ID in Convex; private notes are scoped to the authenticated identity's `tokenIdentifier` from `ctx.auth.getUserIdentity()`. Better Auth uses encrypted, database-free cookies with a 30-minute session. Users sign in again after switching profiles.

Enable PostHog explicitly with `PUBLIC_POSTHOG_ENABLED=true` and a public `PUBLIC_POSTHOG_KEY`. Set `PUBLIC_POSTHOG_HOST` for a different HTTPS ingestion origin. The starter sends pageviews, with autocapture, replay and person profiles disabled.

For the local Worker smoke, use `starter-smoke` mode, which receives synthetic fixture bindings from `cloudflare.config.ts`:

```sh
DEPLOY_TARGET=cloudflare bun run build --mode starter-smoke
node scripts/smoke-cloudflare.mjs
DEPLOY_TARGET=cloudflare bun run cf deploy --dry-run
```

The smoke script writes a temporary local fixture `.dev.vars.starter-smoke` and removes it on exit. CI runs the same recipe with `CLOUDFLARE_VITE_FORCE_LOCAL=true`. A regular `DEPLOY_TARGET=cloudflare bun run build` is separate: it has no fixture bindings and is the build used for a real rollout. A real staging rollout still needs its own OAuth, data ownership, analytics and enabled integration checks.

Keep secrets in each runtime's environment. Composio, SI-Coder and MSO are optional.

Rust runs as a separate optional service. Configure its private `RUST_API_URL` on each frontend runtime. See [Rust deployment](deployment.md#rust-service).

## Validate an example without credentials

- **Site** starts at `/` with indexing off. Before publishing, set a canonical HTTPS origin, register public pages, verify the rendered heading, useful answer text, accurate source links and structured data. Check canonical tags, sitemap and robots together. Search crawler and training settings are separate. No indexing or answer placement is guaranteed.
- **Data** shows a disconnected state without `PUBLIC_CONVEX_URL`. The generated status query is read-only. The fixture checks success, malformed replies, redirects, size limits and cancellation using loopback. Keep private notes gated by the [auth contract](auth.md).
- **Rust** runs `bun run dev:api` separately. Set `RUST_API_URL=http://127.0.0.1:8788` locally and request `/api/backend/health`. Leave it empty to test the disconnected response.
- **Demo** includes the full application. Visit `/guide` and `/apps/dashboard`, then run `bun run test:pwa` with Chromium installed. Historical screenshot hashes live only in the demo test fixture and cannot approve a product rollout.

Every generated workflow runs a frozen install, Bun audit, verification and a local
Workers build. Rust and demo add locked Rust checks and RustSec. Demo runs browser
and offline suites. Reduced profiles run Node smoke. No deploy step or provider
credentials are needed. See [Worker limits and rollback](deployment.md#worker-limits-and-rollback).

## Generate a clean project

Use `bun run scaffold site my-app ../my-app` to preview the file additions from committed HEAD. Append `--write` once the preview matches the brief. The destination must be new and is written once; existing paths are rejected and left untouched. Run from the repository root. The generator reads Git objects and never copies local environment files.

The generator runs `scripts/scaffold.ts`, `scripts/generator-inputs.mjs`, `scripts/git-blobs.mjs`, `scripts/example-envs.mjs`, `scripts/project-blueprint.ts`, `scripts/profile-ci.ts`, `scripts/profile-templates.ts` and `scripts/profile-smoke.mjs` from the working tree, so all inputs must match the resolved `HEAD` commit. Preview and write reject staged or unstaged changes to those generator inputs with a remediation message before creating the destination; unrelated changes and untracked files are allowed. Commit or restore generator changes before generating so `starter-origin.json` (`source`, `starterVersion`, `generator`, `profile`, `slug`, `installed`, `lastMigration`) describes the exact output. Private environment files or directories and variants (`.env*` and `.dev.vars*` except the exact root paths in [the example list](../scripts/example-envs.mjs)), and `.mso` or `.agent` state directories are excluded at any path depth before any profile selection reads files, including reduced `data` and `rust` profiles. Demo profiles keep all platform example files; reduced profiles receive a generated profile-sized `.env.example` matching their generated `src/env.ts` instead of demo-only platform examples.

| Profile | Installed                            | Local behavior                                                                                                                                        |
| ------- | ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| site    | SvelteKit and hosting adapters       | Public page without service SDKs                                                                                                                      |
| data    | Site and Convex                      | Public build status when linked; the landing page stays 200 with a fixed message when unconfigured or unavailable; private functions require identity |
| rust    | Site and Axum                        | Health proxy returns 503 until configured, validates the bounded three-field response and returns 502 when upstream fails                             |
| demo    | Starter source with all integrations | Original sample branding, integrations disabled until configured                                                                                      |

Run `bun install` and commit the new lock in a reduced profile. Demo keeps the source package identity and lock until the branding pass. Review the Worker name, metadata, brand, product version and independent Rust API version. Keep `starter-origin.json` as a record of source SHA and generator revision; the current generator revision is 3. Each generated project receives exactly one CI workflow at `.github/workflows/ci.yml` generated by `scripts/profile-ci.ts` (no source `.github`, history scans or deploy steps are copied). Reduced profiles ship `.env.example`, `verify` and `test:smoke` (Node build plus the copyable `scripts/profile-smoke.mjs`), default to `noindex`, and enable indexing only with explicit `PUBLIC_SITE_URL` and `PUBLIC_SEO_INDEXABLE=true`; the public page list stays session-free and 404 responses remain noindex. `bun run test:profiles` checks metadata, preview/write parity, private-file exclusions, overwrite safety, generated workflow commands, the isolated `data` landing-page behavior and real runtime smoke for every profile. Never regenerate over a product. Generate a sibling copy for upgrades, inspect the diff against the original source and port only reviewed changes, or use the read-only `bun run upgrade` CLI documented in [upgrading.md](upgrading.md). Test rollback by reverting the port on a disposable branch. Keep product assets, configuration and data outside that patch.

## Reproducing a generated project

Run the scaffold preview and write against the same clean commit. The generator reads
only selected committed files using bounded Git batches and fails on malformed blob
framing or dirty generator inputs. Compare the preview paths and generated files.
Verify the actual source SHA and profile in starter-origin.json. Keep the first reviewed
Bun lockfile with a reduced project and use frozen installs thereafter. A reduced profile
can have a different dependency graph from the full starter. A local Rust smoke uses a
synthetic upstream unless an actual loopback Rust process is started separately.
