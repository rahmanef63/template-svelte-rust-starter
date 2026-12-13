import * as env from '$app/env/private';
import { authConfiguration, readSession } from '#lib/server/auth/session.ts';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async (event) => {
	if (event.route.id === '/') {
		event.setHeaders({ 'cache-control': 'public, max-age=0, must-revalidate' });
		return { auth: { enabled: false, session: null }, rustConfigured: false };
	}
	event.depends('app:session');
	event.setHeaders({ 'cache-control': 'private, no-store' });
	return {
		auth: { enabled: authConfiguration().enabled, session: await readSession(event) },
		rustConfigured: Boolean(env.RUST_API_URL)
	};
};
