# Security headers and CSP

[`src/hooks.server.ts`](../src/hooks.server.ts) applies defensive response headers in one
place using the dependency-free helpers in
[`src/lib/server/security-headers.ts`](../src/lib/server/security-headers.ts). The same
pure configuration feeds SvelteKit's native CSP for HTML pages and the hook fallback for
responses without a CSP header. No secrets or live services are involved.

## Header policy

| Header                                | Value                                                                              | Behavior                                                                                                     |
| ------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `X-Content-Type-Options`              | `nosniff`                                                                          | Always set.                                                                                                  |
| `X-Frame-Options`                     | `DENY`                                                                             | Always set.                                                                                                  |
| `Referrer-Policy`                     | `strict-origin-when-cross-origin`                                                  | Set only when the route did not already set `no-referrer` or another value.                                  |
| `Permissions-Policy`                  | Disables camera, microphone, geolocation, payment, USB and similar unused features | Set only when the route did not already set a value. `fullscreen` and WebAuthn stay `self`.                  |
| `X-Request-Id`                        | Server-created UUID v4                                                             | Always replaces any incoming `x-request-id`; `handleError` reuses the same correlation ID.                   |
| `Cache-Control`                       | `no-store` on `/api/` and `/auth/`                                                 | Skipped when the response already has an `immutable` cache policy.                                           |
| `Content-Security-Policy`             | Enforced policy when `SECURITY_CSP_MODE=enforce`                                   | Added only when the response has no CSP or CSP-Report-Only header already.                                   |
| `Content-Security-Policy-Report-Only` | Same policy when `SECURITY_CSP_MODE=report-only` (default)                         | Added only when the response has no CSP or CSP-Report-Only header already.                                   |
| `Strict-Transport-Security`           | `max-age=<N>[; includeSubDomains]`                                                 | Only when `SECURITY_HSTS_MAX_AGE` is configured, the request URL is HTTPS and the host is not local/private. |

Existing route-level `Referrer-Policy` and immutable `Cache-Control` values are preserved.
Local hosts (`localhost`, `*.localhost`, `*.local`, loopback/private/link-local addresses)
and `http:` requests never receive HSTS. HSTS preload is intentionally not emitted.

## CSP modes and SvelteKit CSP

SvelteKit 3.5.2 supports `csp: { mode: 'auto' | 'hash' | 'nonce', directives, reportOnly }`
in the `sveltekit()` plugin options. Use `mode: 'auto'`: dynamically rendered pages get
nonces from SvelteKit and prerendered pages get hashes. SvelteKit appends those nonces or
hashes to the `script-src` and `style-src` directives it generates, so hydration works
without `'unsafe-inline'` or `'unsafe-eval'` for scripts.

`nativeCspConfig(env, { dev })` in the helper returns a Kit-compatible object:

- `enforce` → `{ mode: 'auto', directives }`
- `report-only` → `{ mode: 'auto', reportOnly: directives }` (Kit requires `report-uri`,
  which the helper includes)
- `off` → `undefined`

The parent integration must merge this into
[`vite.config.ts`](../vite.config.ts) (the parent owns that file; this change does not edit
it):

```ts
import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { deploymentAdapter } from './adapters.js';
import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { nativeCspConfig } from './src/lib/server/security-headers.ts';

export default defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
	const csp = nativeCspConfig(env, { dev: mode === 'development' });
	return {
		plugins: [
			tailwindcss(),
			sveltekit({
				adapter: deploymentAdapter(),
				serviceWorker: { register: false },
				...(csp ? { csp } : {}),
				compilerOptions: {
					runes: ({ filename }) => (filename?.includes('node_modules') ? undefined : true)
				}
			})
		],
		server: { fs: { allow: ['slices'] } },
		test: {
			// Keep the existing Vitest project configuration unchanged.
		}
	};
});
```

With the snippet applied, SvelteKit's nonce/hash-bearing CSP header is already present on
HTML responses and the hook preserves it. The hook still emits the configured CSP on
non-HTML responses or error responses that lack one. If enforced mode is enabled without
the native snippet, the hook emits a strict static policy without a nonce; that fails
closed and can block SvelteKit's inline hydration script. Apply the snippet before
enforcing CSP, and rebuild when changing `SECURITY_CSP_MODE` because native directives are
baked at build time. `loadEnv` keeps `.env*` build values aligned with runtime values.

### Directives

The policy is intentionally narrow:

- `default-src 'self'`
- `script-src 'self'` — no `'unsafe-inline'` or `'unsafe-eval'`
- `script-src-attr 'none'`
- `style-src 'self'` — SvelteKit adds nonces or hashes for generated `<style>` blocks
- `style-src-attr 'unsafe-inline'` — narrow exception for Svelte style attributes and the
  `app.html` `style="display: contents"` wrapper
- `img-src 'self' data:`; `font-src 'self'`; `media-src 'self'`
- `connect-src 'self' https://*.convex.cloud wss://*.convex.cloud https://us.i.posthog.com https://eu.i.posthog.com`
  plus validated `PUBLIC_CONVEX_URL` / `PUBLIC_POSTHOG_HOST` origins and
  `SECURITY_CSP_CONNECT_SRC` entries; development builds also add `ws://localhost:*`
  and `ws://127.0.0.1:*` for Vite HMR
- `object-src 'none'`; `frame-src 'none'`; `frame-ancestors 'none'`
- `worker-src 'self'`; `manifest-src 'self'` — covers the opt-in PWA service worker and
  manifest while `serviceWorker: { register: false }` keeps registration opt-in
- `base-uri 'self'`; `form-action 'self'`
- `report-uri <SECURITY_CSP_REPORT_URI>` (default `/api/csp-report`)

### Integration compatibility

- **SvelteKit hydration**: native `mode: 'auto'` nonces/hashes allow generated scripts and
  styles. `style-src-attr 'unsafe-inline'` is limited to style attributes; scripts remain
  strict.
- **Google OIDC, Better Auth, WorkOS**: `/auth/login` is a server-side 303 redirect to the
  provider; top-level navigation is not restricted by `default-src` or `form-action`.
  Token exchange happens server-to-server and is unaffected by browser CSP. Same-origin
  `/auth/logout` form POSTs are allowed by `form-action 'self'`. If a product adds a
  browser form POST directly to an external provider origin, extend `form-action`
  explicitly for that origin.
- **Convex**: the bundled `convex-svelte` client connects over HTTPS/WebSocket to the
  configured deployment (standard `*.convex.cloud` hosts are allowed; validated
  `PUBLIC_CONVEX_URL` adds its exact HTTPS/WSS origin), and `/auth/token` is same-origin.
- **PostHog**: `analytics.ts` imports the bundled `posthog-js` module and posts to the
  configured HTTPS ingestion host; US/EU defaults plus a validated
  `PUBLIC_POSTHOG_HOST` origin are allowed.
- **AI and MCP**: browsers call only same-origin `/api/ai/*` and `/api/mcp/*` routes; remote
  providers and MCP servers are reached server-side and need no browser CSP allowance.
- **Custom integrations**: add explicit `https://`/`wss://` origins through
  `SECURITY_CSP_CONNECT_SRC`; do not add `'unsafe-inline'`/`'unsafe-eval'` to `script-src`
  or broad `*` sources.

## Environment settings

These variables are read by the hook at request time and by `nativeCspConfig` at build
time. Invalid values fall back safely instead of widening or injecting headers.

| Variable                           | Default           | Validation and behavior                                                                                                                                                   |
| ---------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SECURITY_CSP_MODE`                | `report-only`     | `off`, `report-only` or `enforce` (case-insensitive trim). Unset, empty or invalid values use `report-only`.                                                              |
| `SECURITY_CSP_REPORT_URI`          | `/api/csp-report` | Same-origin absolute path (not `//`) or `https://` URL. Rejects whitespace, control characters, `;`, quotes, backslashes and credentials; invalid values use the default. |
| `SECURITY_CSP_CONNECT_SRC`         | empty             | Comma/space list of up to 16 `https://`/`wss://` origins (subdomain wildcards allowed) or loopback `http://`/`ws://`. Any malformed token rejects the whole list.         |
| `SECURITY_HSTS_MAX_AGE`            | unset (`0`)       | Integer `0`–`63072000` seconds; `0`, unset or invalid disables HSTS. Emitted only on non-local HTTPS requests.                                                            |
| `SECURITY_HSTS_INCLUDE_SUBDOMAINS` | `false`           | Only `true` enables `; includeSubDomains` when a positive max age is configured.                                                                                          |

Existing public settings `PUBLIC_CONVEX_URL` and `PUBLIC_POSTHOG_HOST` are additionally
validated when present and only their safe HTTPS/WSS or loopback origins are added. Invalid
values are ignored and the default `*.convex.cloud`/PostHog allowances remain.

### Required wiring outside this change

The hook reads settings through `$app/env/private` and `$app/env/public`. Values are only
populated for variables declared in `src/env.ts`. The parent/scaffold owner must add:

```ts
SECURITY_CSP_MODE: { schema },
SECURITY_CSP_REPORT_URI: { schema },
SECURITY_CSP_CONNECT_SRC: { schema },
SECURITY_HSTS_MAX_AGE: { schema },
SECURITY_HSTS_INCLUDE_SUBDOMAINS: { schema }
```

to the existing `variables` object in [`src/env.ts`](../src/env.ts), and add the same five
entries to the generated environment templates in `scripts/scaffold.ts` and
`scripts/profile-templates.ts` (`envSource`). Until they are declared, hooks still apply
the safe defaults, but environment overrides are not visible to the runtime.

Reduced profiles (`site`, `data`, `rust`) copy `src/hooks.server.ts` as a common file, so
the helper must also be copied for every profile (the demo profile already copies the
whole repository):

- Copy [`src/lib/server/security-headers.ts`](../src/lib/server/security-headers.ts) into
  reduced profiles. For `scripts/scaffold.ts`, add `'src/lib/server/security-headers.ts'`
  to the `common` list. It has zero imports and no demo dependencies.
- Optionally include the same `nativeCspConfig` snippet in generated `vite.config.ts` for
  reduced profiles. Without it, default report-only still adds headers from the hook, but
  HTML pages get no nonces/hashes and will report inline hydration scripts; enforced mode
  requires the native snippet.

No new copy path or package is needed beyond that one helper file.

## CSP reporting endpoint

The default report target is the same-origin path `POST /api/csp-report`, implemented in
[`src/routes/api/csp-report/+server.ts`](../src/routes/api/csp-report/+server.ts). It
accepts `application/csp-report` and `application/reports+json` with a 16 KiB body cap and
returns `204` with `Cache-Control: no-store`. It does not parse, store or log report
contents, so URLs, cookies and headers never reach server logs. Set
`SECURITY_CSP_REPORT_URI` to an external HTTPS collector only when your product owns that
collector. Native Kit emits `report-uri` only on dynamic HTML responses; prerendered pages
use a `<meta http-equiv="content-security-policy">` tag where browsers ignore `report-uri`
and `frame-ancestors` (SvelteKit behavior). Keep `X-Frame-Options: DENY` in mind for those
assets and verify the deployed adapter. Reports are untrusted input: if a product extends
this route to aggregate, keep only directive names, blocked origins and counts.

## Report-only rollout and staging checks

1. Keep the default `SECURITY_CSP_MODE=report-only` and deploy the native CSP snippet.
2. On staging, set the same `SECURITY_CSP_MODE` in build and runtime environments and
   redeploy so native and hook policies match. Set a staging report URI if collecting
   violations.
3. Check headers without adding live calls to unit tests. For example:

   ```sh
   curl -sI https://staging.example/ | grep -iE 'content-security-policy|x-frame|x-content|referrer|permissions|x-request-id|strict-transport'
   curl -sI https://staging.example/api/backend/health | grep -i cache-control
   curl -sI http://localhost:5173/ | grep -i strict-transport-security || true
   ```

   Expect CSP-Report-Only (or CSP when enforcing), `nosniff`, frame denial, no HSTS by
   default and on localhost/HTTP, and `no-store` on API/auth unless immutable.

4. In a browser, confirm no CSP violations after hydration, then exercise sign-in (Google
   or Better Auth or WorkOS), sign-out, a private Convex note mutation, PostHog pageviews
   if enabled, and the PWA service worker if enabled.
5. Switch staging to `SECURITY_CSP_MODE=enforce`, rebuild/redeploy and repeat the checks.
   Confirm the browser console shows no blocked scripts/styles/connects.
6. Roll out to production by setting enforced mode and, only when ready, a short HSTS max
   age first.

### Rollback

- CSP: set `SECURITY_CSP_MODE=report-only` (or `off`) and rebuild/redeploy if the native
  build-time config changed. Report-only stops blocking immediately on the hook side but
  native directives revert only after rebuild. Rollback never requires injecting
  `'unsafe-inline'`/`'unsafe-eval'`.
- HSTS: set `SECURITY_HSTS_MAX_AGE=0` or remove it and redeploy. Browsers remember HSTS up
  to the previous `max-age`, so start with a short max age in staging/production and never
  enable preload without a deliberate domain-wide decision.
- If a header breaks an integration, fix the explicit allowance
  (`SECURITY_CSP_CONNECT_SRC` or a route-specific `Referrer-Policy`) or roll back to
  report-only; do not broaden `script-src`.

## Limits

- Unit tests in [`src/hooks.spec.ts`](../src/hooks.spec.ts) cover synthetic HTML, API and
  immutable responses, report-only/enforced/off selection, invalid config fallback,
  directive/header injection denial, preserved route referrer policy and local/HTTP HSTS
  denial. They do not prove a live OAuth, Convex, PostHog or PWA flow.
- HSTS depends on the adapter's trusted request URL (`event.url`); behind a proxy or load
  balancer, configure the platform's trusted origin/proto forwarding or HSTS is omitted
  when the URL is `http:`. CDN/static asset responses served outside SvelteKit may carry
  different headers; verify the deployed edge.
- Native CSP is evaluated at build time; changing directives or mode requires a rebuild.
  Runtime and build environments must agree so hooks do not skip a policy that the build
  did not emit.
- `style-src-attr 'unsafe-inline'` is a deliberate narrow allowance for framework style
  attributes. Removing inline styles in a product allows dropping it, but scripts and
  object/frame embedding stay locked down regardless.
- The CSP report endpoint rejects oversized or non-CSP content types and ignores report
  contents; tests use synthetic requests and no live report collector.
