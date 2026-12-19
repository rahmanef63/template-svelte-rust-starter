import { browser, dev } from '$app/env';
import * as env from '$app/env/public';
import type { LayoutLoad } from './$types';

// Resolve enabled modules before rendering children. Convex needs synchronous Svelte
// context setup, and update guards must be listening as soon as the page hydrates.
export const load = (async ({ data }) => {
	const [convex, pwa, webMcp] = await Promise.all([
		env.PUBLIC_CONVEX_URL ? import('convex-svelte') : null,
		!dev && env.PUBLIC_PWA_ENABLED === 'true' ? import('#lib/pwa/PwaControls.svelte') : null,
		browser && env.PUBLIC_WEBMCP_ENABLED === 'true'
			? import('../../tooling/agents/webmcp-starter.ts')
			: null
	]);

	return {
		...data,
		convex: convex && { setupConvex: convex.setupConvex, setupAuth: convex.setupAuth },
		PwaControls: pwa?.default,
		registerWebMcp: webMcp?.registerStarterWebMcp
	};
}) satisfies LayoutLoad;
