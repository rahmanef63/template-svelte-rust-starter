import { workosOrigin } from '#lib/server/auth/workos.ts';
import { error, redirect } from '@sveltejs/kit';
import { beginAuthorization, GOOGLE_ISSUER } from '#lib/server/auth/oidc.ts';
import { configuredAuth, saveTransaction } from '#lib/server/auth/session.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	const config = configuredAuth();
	if (event.url.origin !== config.origin)
		error(400, 'Open sign-in on the configured application URL.');
	if (config.profile === 'better-auth') {
		const { startBetterAuth } = await import('#lib/server/auth/better-auth.ts');
		return startBetterAuth(config, event.request);
	}
	const { url, transaction } = await beginAuthorization(config);
	const allowed = config.provider === 'workos' ? workosOrigin : GOOGLE_ISSUER;
	if (url.origin !== allowed || url.username || url.password)
		error(502, 'Invalid identity provider destination.');
	await saveTransaction(event, config, transaction);
	event.setHeaders({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
	redirect(303, url.href, { external: [allowed] });
};
