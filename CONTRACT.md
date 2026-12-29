# Project contract

This is the maintained map of shared invariants and their authoritative files. Read it
at the start of each session. It records the current template, not a hypothetical client
application. Detailed implementation guidance lives in [architecture](docs/architecture.md).

## Current baseline

- One SvelteKit app uses Svelte 5 Runes and Bun. `bun.lock` locks JavaScript packages and `backend/Cargo.lock` locks Rust crates.
- Convex is the only application database, and its frontend connection is optional. A clean clone
  starts without credentials. Status metadata is public; notes require backend ownership checks.
- The Rust/Axum service is stateless and optional at startup. SvelteKit reaches it through a private runtime origin. The small asynchronous health service uses a single Tokio runtime thread. Bound decoded upstream bytes before parsing with `src/lib/server/bounded-response.ts`.
- Feature UI lives in root `slices/<slug>/`; cross-slice imports use `#features/<slug>`
  barrels. Routes are thin framework adapters; the existing app page family uses one registry.
- Product identity is configured in `src/lib/config/app.ts` and normalized by
  `src/lib/config/product.ts` (optional author/source/date/brand assets/section slots omitted
  when absent; sample identity can be rejected explicitly for production).
- Public routes are declared once in the pure `src/lib/config/public-pages.ts` list and feed
  canonical/`og:url`/indexability, SSR, robots and sitemap in both full and reduced profiles.
  Only indexable public entries on 2xx responses emit exactly one absolute canonical and
  `og:url` (normalized pathname, no query/hash); private routes, 404s and previews emit
  neither. Public pages never read sessions or cookies; private routes remain `no-store`.
  Indexing stays opt-in (`PUBLIC_SEO_INDEXABLE=true` plus an explicit origin).
- The service worker (`src/service-worker.ts`) is opt-in through `src/lib/pwa/` and
  `PUBLIC_PWA_ENABLED=true`; automatic SvelteKit registration is disabled. Only immutable
  build assets and the neutral offline fallback may be cached; HTML, API/auth/MCP/data,
  cross-origin and mutation responses are never stored. Online immutable assets survive runtime cache failures. Resetting a form must preserve other pending work. Updates require an explicit
  `ACTIVATE_UPDATE` message and reload.
- Security headers and CSP are centralized in `src/lib/server/security-headers.ts` and
  `src/hooks.server.ts` (report-only default, strict script-src, no local HSTS). Request
  quotas use the injectable contract in `src/lib/server/limits/`; shared mode fails closed
  without a bound adapter. MCP tool access checks per-principal policy plus pluggable
  audit/idempotency boundaries and never auto-retries an uncertain mutation.
- Payments and email are disabled transport building blocks, preferring DOKU and Resend
  when selected. Google or WorkOS auth/private notes, BYOK AI and remote MCP are implemented opt-ins. GCP service
  adapters remain recipes. Node, Vercel and Cloudflare Workers have build adapters.
  Better Auth is a selectable Google sign-in profile. Cloudflare Email Sending is an alternative to Resend. PostHog pageview capture is opt-in.
- Workspace and settings examples are local UI state. They provide no identity, ownership
  or tenancy guarantee. Authenticated Google (OIDC or Better Auth) or WorkOS identities own
  private notes through `identity.tokenIdentifier`; `src/convex/notes.ts` stores and checks
  that owner value. WorkOS also requires the signed client ID for the configured default app. Payment/email lifecycle acceptance
  remains product work; provider credentials and product deployment need tenant-specific setup.
- Shared storage is an optional server-only adapter (`src/lib/server/shared-store/`,
  `SHARED_STORE_URL`/`SHARED_STORE_TOKEN`/`SHARED_STORE_PREFIX`) for atomic quota and MCP
  audit/ledger across instances via Redis/Valkey HTTP REST `EVAL`; local defaults remain
  unchanged and shared modes fail closed without a valid binding or finish lease token.
- Environment examples cover every supported local and hosted platform and are indexed
  in `docs/platform-environments.md`; every credential, token, key or verification field
  names its official HTTPS issuing link and a clearly synthetic format/prefix (or an
  explicit opaque/no-fixed-prefix note), keeps secret assignments empty, and keeps the
  zero-key default working. Populated `.env*`/`.dev.vars*` files stay ignored;
  `bun run check:env` validates examples against `src/env.ts` and platform consumers.
- RUM/Web Vitals collection is opt-in end-to-end (`PUBLIC_PERF_VITALS_ENABLED`,
  `PUBLIC_PERF_VITALS_REPORT_ENABLED`, `PUBLIC_PERF_VITALS_SAMPLE_RATE`,
  `VITALS_ENABLED`) with explicit consent/opt-out/GPC/DNT, allowlisted fields and
  same-origin collection; optional pipeline/diagnostic/observer chunks load only after
  their flags/consent, and production release uses the per-build SvelteKit version.
- Visual CI, device acceptance, staging integration and QA reporting are optional
  local/CI workflows with explicit fixture/hardware/live evidence labels; they never
  auto-approve visual changes, claim hardware from emulators, or turn missing baselines
  into zeros.

## Authoritative inputs

| Concern                              | Source of truth                                                         |
| ------------------------------------ | ----------------------------------------------------------------------- |
| Runtime and dependencies             | `package.json`, `bun.lock`, `.node-version`                             |
| Release identity                     | `version.json`; synchronize with `bun run version:bump`                 |
| Public brand, product and metadata   | `src/lib/config/app.ts`, `product.ts`, `public-pages.ts`, `metadata.ts` |
| Security headers and CSP             | `src/lib/server/security-headers.ts`, `src/hooks.server.ts`             |
| Quotas, MCP policy and observability | `src/lib/server/access.ts`, `limits/`, `mcp/`, `observability/`         |
| Opt-in PWA and performance           | `src/service-worker.ts`, `src/lib/pwa/`, `src/lib/performance/`         |
| Feature definitions and navigation   | Slice definitions and `slices/app-shell/registry.ts`                    |
| Theme and reusable UI                | `src/routes/layout.css`, `src/lib/components/`                          |
| Assets and generation inputs         | `assets.config.ts`; outputs follow [assets.md](docs/assets.md)          |
| Backend schema and API               | `src/convex/`; `_generated/` is CLI-produced and committed              |
| Rust service and HTTP schema         | `backend/`, `rust-toolchain.toml`, `src/lib/backend.ts`                 |
| Private integration selection        | `src/lib/server/integrations/config.ts`                                 |
| Authentication                       | `src/lib/server/auth/`, `src/convex/auth.config.ts`                     |
| AI/MCP selection and request access  | `src/lib/server/ai/`, `src/lib/server/mcp/`, `src/lib/server/access.ts` |
| Environment requirements             | [Examples and consumer matrix](docs/environment.md)                     |

Do not duplicate version pins, menus, brand constants or provider checks in other files.
Ordinary feature-local copy stays local; sharing configuration does not require turning
every value into a global option. Indexing needs `PUBLIC_SEO_INDEXABLE=true` and an
explicit origin; preview sites, 404 responses and demo app routes remain noindex without
canonical/`og:url`. Metadata and crawler documents share the SEO settings in
`src/lib/config/metadata.ts`.

## Trust and runtime boundaries

Private reads, writes and actions authenticate and authorize ownership/tenant membership
on the backend. Validate arguments, results and business limits; bound growing reads.
Public metadata is an explicit exception, never a private-feature auth pattern.

Public config, assets, prompts and browser data contain no secrets. Immutable shared
configuration is allowed; mutable user/session state shared across server requests is not.
The bounded burst limiter is a documented exception for hashed counters only, not a session
or credential store; multi-instance deployments need an external rate limit.
SvelteKit server modules and Convex actions use the environment of their executing runtime.
Convex imports cannot depend on SvelteKit aliases or environment modules. BYOK keys and
chat history stay in current request/tab memory. Tool output is untrusted data; MCP calls
require configured endpoint/tool allowlists and explicit review, never automatic model execution. See the focused
[Svelte](docs/svelte-best-practices.md) and [Convex](docs/convex-best-practices.md) rules.

## Adapting this contract to a product

The base has no product PRD or client-specific deployment commitment. When creating a
product, add `docs/PRD.md` from [the template](docs/prd-template.md), then replace this
paragraph with its link and current scope. Record the product owner, deployment/operations
owner, enabled capabilities and acceptance evidence there; never invent names or credentials.
Keep product identity in its code config and runtime values in their environment.

## Maintenance and proof

Update this contract in the same change that moves an authoritative file, changes a
shared boundary/default, activates a capability or changes its ownership model. Update
the affected detailed guide too. Routine component edits need no contract rewrite.

Checks live in `package.json` and [CHECKLIST.md](CHECKLIST.md); evidence belongs to the
actual revision and environment tested. Keep transient progress in the task/PRD, not
as a second status ledger here. Use [agent-workflow.md](docs/agent-workflow.md) to resume
from current files and preserve clear, compact handoffs.

Installed modules, runtime enablement and per-request authorization are separate decisions. Keep public pages independent of session reads. Clear assistant state on destination or credential changes. PWA, WebMCP and Web Vitals collection are off by default; the opt-in controls never persist credentials or replay writes. Shared quota/audit/ledger adapters are product-supplied bindings; the in-memory adapters and shared mock are local/test-only.

The optional [public CMS reader](src/lib/server/cms.ts) in the full starter and demo
is disabled without a server binding. It verifies published status and a trusted tenant,
slug and locale before projecting text. It grants no private access. See
[the integration contract](docs/architecture.md#optional-public-content-reader).
