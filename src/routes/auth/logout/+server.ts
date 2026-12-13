import { redirect } from '@sveltejs/kit';
import { requireAppOrigin } from '#lib/server/access.ts';
import { clearSession, configuredAuth } from '#lib/server/auth/session.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = (event) => {
	const config = configuredAuth();
	requireAppOrigin(event.request, config.origin);
	if (config.profile === 'better-auth') {
		return import('#lib/server/auth/better-auth.ts').then(({ logoutBetterAuth }) =>
			logoutBetterAuth(config, event.request)
		);
	}
	clearSession(event, config);
	event.setHeaders({ 'cache-control': 'no-store' });
	redirect(303, '/');
};
