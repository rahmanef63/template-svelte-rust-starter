import type { PostHog } from 'posthog-js/dist/module.no-external';

const defaultHost = 'https://us.i.posthog.com';
let client: Promise<PostHog> | undefined;

export async function capturePageview(
	env: Readonly<Record<string, string | undefined>>,
	url: URL,
	route: string | null
) {
	const token = env.PUBLIC_POSTHOG_KEY;
	if (!route || env.PUBLIC_POSTHOG_ENABLED !== 'true' || !token) return;
	try {
		const host = new URL(env.PUBLIC_POSTHOG_HOST || defaultHost);
		if (
			host.protocol !== 'https:' ||
			host.username ||
			host.password ||
			host.pathname !== '/' ||
			host.search ||
			host.hash
		)
			return;
		client ??= import('posthog-js/dist/module.no-external')
			.then(({ default: posthog }) => {
				posthog.init(token, {
					api_host: host.origin,
					autocapture: false,
					capture_pageview: false,
					capture_pageleave: false,
					disable_session_recording: true,
					disable_surveys: true,
					person_profiles: 'never',
					disable_persistence: true,
					save_referrer: false,
					property_denylist: [
						'$initial_current_url',
						'$initial_pathname',
						'$referrer',
						'$initial_referrer',
						'$entry_referrer'
					]
				});
				return posthog;
			})
			.catch((error: unknown) => {
				client = undefined;
				throw error;
			});
		(await client).capture('$pageview', { $current_url: url.origin + route, $pathname: route });
	} catch {
		// Analytics is independent of app navigation.
	}
}
