import { siteOrigin } from '#lib/config/metadata.ts';

export type AuthConfig = {
	enabled: true;
	provider: 'google' | 'workos';
	profile?: 'google-oidc' | 'better-auth' | 'workos';
	clientId: string;
	clientSecret: string;
	sessionKey: Uint8Array;
	origin: string;
	redirectUri: string;
	secure: boolean;
};

export function resolveAuthConfig(
	env: Readonly<Record<string, string | undefined>>
): { enabled: false } | AuthConfig {
	const flag = env.AUTH_ENABLED || 'false';
	if (flag === 'false') return { enabled: false };
	if (flag !== 'true') throw new Error('AUTH_ENABLED must be true or false.');
	const provider = env.AUTH_PROVIDER || 'google';
	if (provider !== 'google' && provider !== 'workos')
		throw new Error('Unsupported AUTH_PROVIDER; implement and verify its OIDC integration first.');
	const profile = env.AUTH_PROFILE || (provider === 'workos' ? 'workos' : 'google-oidc');
	if (provider === 'workos') {
		if (profile !== 'workos' || !/^client_[a-zA-Z0-9]+$/.test(env.AUTH_CLIENT_ID ?? ''))
			throw new Error('WorkOS requires AUTH_PROFILE=workos and its client ID.');
	} else if (profile !== 'google-oidc' && profile !== 'better-auth')
		throw new Error('AUTH_PROFILE must be google-oidc or better-auth.');
	const required = (key: string) => {
		const value = env[key];
		if (!value?.trim() || /[\r\n]/.test(value)) throw new Error(`${key} is required.`);
		return value;
	};
	const secret = required('AUTH_SESSION_SECRET');
	const key = secret.length === 43 ? Buffer.from(secret, 'base64url') : null;
	if (
		!key ||
		key.length !== 32 ||
		key.toString('base64url') !== secret ||
		!key.some((byte) => byte !== 0)
	)
		throw new Error('AUTH_SESSION_SECRET must be 32 random bytes encoded as base64url.');
	const origin = siteOrigin(required('PUBLIC_SITE_URL'))!;
	return {
		enabled: true,
		provider,
		profile,
		clientId: required('AUTH_CLIENT_ID'),
		clientSecret: required('AUTH_CLIENT_SECRET'),
		sessionKey: new Uint8Array(key),
		origin,
		redirectUri:
			origin + (profile === 'better-auth' ? '/api/auth/callback/google' : '/auth/callback'),
		secure: new URL(origin).protocol === 'https:'
	};
}
