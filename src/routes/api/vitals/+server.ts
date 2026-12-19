import type { RequestHandler } from '@sveltejs/kit';
import { version } from '$app/env';
import * as privateEnv from '$app/env/private';
import * as publicEnv from '$app/env/public';
import { handleVitalsRequest } from '#lib/server/vitals-ingest.ts';
import { templateVersion } from '#lib/version.ts';

// Opt-in RUM ingestion. VITALS_ENABLED defaults off in src/env.ts; the release label
// uses SvelteKit's per-build version so distinct production builds stay separable.
export const POST: RequestHandler = async ({ request }) => {
	const env = privateEnv as unknown as Readonly<Record<string, string | undefined>>;
	const pub = publicEnv as unknown as Readonly<Record<string, string | undefined>>;
	return handleVitalsRequest(request, {
		enabled: env.VITALS_ENABLED === 'true',
		origin: pub.PUBLIC_SITE_URL,
		release: version || templateVersion,
		quotaMode: env.CAPABILITY_QUOTA_MODE
	});
};
