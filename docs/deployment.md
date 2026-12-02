# Deploy the frontend and Rust API

SvelteKit builds for Vercel by default. Set `DEPLOY_TARGET=cloudflare` for a
Cloudflare Worker or `DEPLOY_TARGET=node` for a standalone Node server.
The Rust API runs as a separate native process with an attached SQLite volume.
Stable staging can use a dedicated Vercel frontend and its own Rust service and
database. Production can use the Cloudflare frontend for another Rust service.

## Rust API

Build from the repository root. The build uses the pinned Rust toolchain and links SQLite into the binary.

```sh
cargo build --locked --release --manifest-path backend/Cargo.toml
RUST_BIND=127.0.0.1:8788 RUST_DB_PATH=/var/lib/starter/notes.sqlite3 backend/target/release/starter-api
```

The host service account needs write access to the database directory. Use
persistent storage and a backup procedure for the SQLite database. Run a single
deployment instance per database. Terminate HTTPS at a reverse proxy when the
frontend runs on another host. Use a local loopback address for local HTTP.
Set a unique `RUST_API_TOKEN` on both services to enable private notes.
`GET /health` checks the running process and database without account data.

## Frontend

Set `RUST_API_URL` as a private runtime origin and set `PUBLIC_SITE_URL` to
the browser-facing origin. Configure optional Google credentials using the
[auth guide](auth.md). Keep each environment's configuration in its own runtime.

- Vercel uses the SvelteKit preset and a frozen Bun install.
- Cloudflare builds with `DEPLOY_TARGET=cloudflare bun run build`. Run
  `node scripts/smoke-cloudflare.mjs` and `bun run wrangler deploy --dry-run`
  for local verification and rename the Worker before publishing.
- Node builds with `DEPLOY_TARGET=node bun run build` and runs with
  `node build`. The root Dockerfile builds the same frontend. Configure
  an explicit `ORIGIN` for a standalone server.

Verify the exact frontend and API revisions before routing traffic. Exercise
the live-data screen, Google sign-in and cross-account notes isolation in an
isolated staging environment before production. Review migrations and back
up SQLite before updating a deployment.
