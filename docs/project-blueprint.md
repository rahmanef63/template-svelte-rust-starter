# Project provisioning blueprint v1

Generate public configuration with `bun scripts/print-project-blueprint.ts public-project.json`. Inputs are slug, GitHub owner, production and staging origins, authentication profile, and the Rust, storage and analytics switches. The generated steps describe dependencies. Provider account, resource discovery and verification remain part of project setup.

| Logical environment  | Hosting                  | Provider target | Rust                                |
| -------------------- | ------------------------ | --------------- | ----------------------------------- |
| Development          | Local Vite               | Development     | Local Axum and SQLite               |
| Pull request preview | Vercel                   | Preview         | Isolated Rust API or unlinked       |
| Staging              | Dedicated Vercel project | Production      | Dedicated staging API and SQLite    |
| Production           | Cloudflare Workers       | Worker          | Dedicated production API and SQLite |

Configure the private `RUST_API_URL` per frontend runtime. See the [deployment guide](deployment.md) for separate Rust hosting and SQLite persistence.

The checklist schedules production resource preparation and environment updates after staging QA.

Select `AUTH_PROFILE=google-oidc` for the existing callback at `/auth/callback`, or select `better-auth` for `/api/auth/callback/google`. Google OAuth branding, audience, test users and separate clients are configured in Google Auth Platform. The SvelteKit server supplies the verified Google subject to Rust. Better Auth uses encrypted, database-free cookies with a 30-minute session. Users sign in again after switching profiles.

Enable PostHog explicitly with `PUBLIC_POSTHOG_ENABLED=true` and a public `PUBLIC_POSTHOG_KEY`. Set `PUBLIC_POSTHOG_HOST` for a different HTTPS ingestion origin. The starter sends pageviews, with autocapture, replay and person profiles disabled.

Run `DEPLOY_TARGET=cloudflare bun run build`, `node scripts/smoke-cloudflare.mjs` and `bun run wrangler deploy --dry-run` to exercise local Worker routing and bindings and inspect upload size. A real staging rollout still needs its own OAuth, data ownership, analytics and enabled integration checks.

Keep secrets in each runtime's environment. Composio, SI-Coder and MSO are optional.
