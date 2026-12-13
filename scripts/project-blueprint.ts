import { z } from 'zod';
const schema = z.strictObject({
	slug: z.string(),
	owner: z.string(),
	productionOrigin: z.string(),
	stagingOrigin: z.string(),
	auth: z.enum(['none', 'google-oidc', 'better-auth', 'workos']),
	convex: z.boolean(),
	storage: z.boolean(),
	analytics: z.boolean(),
	rust: z.boolean().optional(),
	demo: z.boolean().optional()
});
export type BlueprintInput = z.input<typeof schema>;
function origin(value: string) {
	const url = new URL(value);
	if (
		(value !== url.origin && value !== url.origin + '/') ||
		url.protocol !== 'https:' ||
		url.username ||
		url.password ||
		url.pathname !== '/' ||
		url.search ||
		url.hash ||
		url.port
	) {
		throw new Error('Enter an HTTPS origin without a path, port, query or credentials.');
	}
	return url.origin;
}

export function createBlueprint(raw: unknown) {
	const input = schema.parse(raw);
	if (input.demo && !(input.rust && input.convex && input.analytics))
		throw new Error('Demo requires Rust, analytics and Convex modules.');
	const { slug, owner, auth, convex, storage, analytics } = input;
	if (!/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/.test(slug))
		throw new Error('Use a lowercase project slug, at most 40 characters.');
	if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner))
		throw new Error('Enter the GitHub owner.');
	const authStep = auth === 'workos' ? 'workos-authkit' : 'google-oauth';
	const production = origin(input.productionOrigin);
	const staging = origin(input.stagingOrigin);
	if (production === staging) throw new Error('Staging and production must use different origins.');
	const callback =
		auth === 'google-oidc' || auth === 'workos'
			? '/auth/callback'
			: auth === 'better-auth'
				? '/api/auth/callback/google'
				: null;
	const environments = [
		{
			name: 'development',
			origin: 'http://localhost:5173',
			hosting: 'local',
			platformEnvironment: 'development',
			convexProject: convex ? slug + '-staging' : null
		},
		{
			name: 'staging',
			origin: staging,
			hosting: 'vercel',
			platformEnvironment: 'production',
			convexProject: convex ? slug + '-staging' : null
		},
		{
			name: 'production',
			origin: production,
			hosting: 'cloudflare',
			platformEnvironment: 'worker',
			convexProject: convex ? slug + '-prod' : null
		}
	].map((env) => ({
		...env,
		oauthClientName: callback ? slug + '-' + env.name : null,
		redirectUri: callback ? env.origin + callback : null,
		publicEnvironment: { PUBLIC_SITE_URL: env.origin, PUBLIC_SEO_INDEXABLE: 'false' },
		resourceOutputs: convex ? ['convexDeploymentId', 'convexUrl'] : [],
		r2Bucket: storage && env.name !== 'development' ? slug + '-' + env.name + '-assets' : null
	}));
	const steps = [
		{ id: 'brief', mode: 'manual', dependsOn: [] },
		{ id: 'repository', mode: 'api', dependsOn: ['brief'] },
		{ id: 'connections', mode: 'manual-assisted', dependsOn: ['brief'] },
		...(convex ? [{ id: 'convex', mode: 'api', dependsOn: ['connections'] }] : []),
		{ id: 'vercel-staging', mode: 'api', dependsOn: ['connections', 'repository'] },
		{ id: 'dns', mode: 'approval', dependsOn: ['vercel-staging'] },
		...(callback ? [{ id: authStep, mode: 'manual-assisted', dependsOn: ['dns'] }] : []),
		...(storage ? [{ id: 'r2', mode: 'api', dependsOn: ['connections'] }] : []),
		...(analytics ? [{ id: 'posthog', mode: 'manual-assisted', dependsOn: ['connections'] }] : []),
		{
			id: 'environment-sync',
			mode: 'approval',
			dependsOn: [
				'dns',
				...(convex ? ['convex'] : []),
				...(callback ? [authStep] : []),
				...(storage ? ['r2'] : []),
				...(analytics ? ['posthog'] : [])
			]
		},
		{ id: 'build', mode: 'agent', dependsOn: ['environment-sync'] },
		{ id: 'staging-qa', mode: 'verification', dependsOn: ['build'] },
		{
			id: 'cloudflare-production',
			mode: 'approval',
			dependsOn: ['staging-qa', 'connections', 'repository']
		},
		{ id: 'production-dns', mode: 'approval', dependsOn: ['cloudflare-production'] },
		...(convex
			? [{ id: 'convex-production', mode: 'approval', dependsOn: ['staging-qa', 'connections'] }]
			: []),
		...(callback
			? [{ id: authStep + '-production', mode: 'manual-assisted', dependsOn: ['production-dns'] }]
			: []),
		...(storage
			? [{ id: 'r2-production', mode: 'approval', dependsOn: ['staging-qa', 'connections'] }]
			: []),
		{
			id: 'production-environment-sync',
			mode: 'approval',
			dependsOn: [
				'production-dns',
				...(convex ? ['convex-production'] : []),
				...(callback ? [authStep + '-production'] : []),
				...(storage ? ['r2-production'] : []),
				...(analytics ? ['posthog'] : [])
			]
		},
		{ id: 'release', mode: 'approval', dependsOn: ['production-environment-sync'] },
		{ id: 'production-smoke', mode: 'verification', dependsOn: ['release'] },
		{ id: 'handover', mode: 'manual', dependsOn: ['production-smoke'] },
		{ id: 'maintenance', mode: 'manual', dependsOn: ['handover'] }
	];
	return {
		version: 1,
		repository: owner + '/' + slug,
		auth,
		googleBranding:
			callback && auth !== 'workos'
				? {
						homePage: production,
						privacyPolicy: production + '/privacy',
						termsOfService: production + '/terms',
						scopes: auth === 'better-auth' ? ['openid', 'email', 'profile'] : ['openid', 'email']
					}
				: null,
		environments,
		preview: {
			hosting: 'vercel',
			platformEnvironment: 'preview',
			backend: 'isolated-or-unlinked',
			indexable: false
		},
		capabilities: {
			convex,
			storage,
			analytics,
			rust: input.rust ?? false,
			demo: input.demo ?? false
		},
		steps
	};
}
