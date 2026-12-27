import { bindings, defineConfig } from 'cf/config';

export default defineConfig(({ mode }) => ({
	worker: {
		name: 'svelte-rust-starter',
		compatibilityDate: '2026-12-01',
		compatibilityFlags: ['nodejs_compat', 'fetch_redirect_error'],
		workersDev: false,
		previewUrls: false,
		// Local smoke runs receive synthetic values only. Declare product bindings per environment.
		env:
			mode === 'starter-smoke'
				? {
						PUBLIC_SITE_URL: bindings.secret(),
						PUBLIC_SEO_INDEXABLE: bindings.secret(),
						PUBLIC_CONVEX_URL: bindings.secret(),
						RUST_API_URL: bindings.secret(),
						AUTH_ENABLED: bindings.secret(),
						AUTH_PROFILE: bindings.secret(),
						AUTH_CLIENT_ID: bindings.secret(),
						AUTH_CLIENT_SECRET: bindings.secret(),
						AUTH_SESSION_SECRET: bindings.secret(),
						AI_ENABLED: bindings.secret(),
						MCP_CLIENT_ENABLED: bindings.secret(),
						MCP_SERVER_ENABLED: bindings.secret()
					}
				: {}
	}
}));
