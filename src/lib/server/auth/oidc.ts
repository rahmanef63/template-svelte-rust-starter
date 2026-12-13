import { exchange, workosOrigin } from './workos';
import * as client from 'openid-client';
import type { AuthConfig } from './config';

export const GOOGLE_ISSUER = 'https://accounts.google.com';
export type AuthTransaction = { verifier: string; state: string; nonce: string };
export type IdentityTokens = {
	subject: string;
	email?: string;
	idToken: string;
	idTokenExpiresAt: number;
	refreshToken?: string;
};

async function configuration(config: AuthConfig) {
	return await client.discovery(
		new URL(GOOGLE_ISSUER),
		config.clientId,
		{ client_secret: config.clientSecret, id_token_signed_response_alg: 'RS256' },
		undefined,
		{ timeout: 10, execute: [client.enableNonRepudiationChecks] }
	);
}

function identity(tokens: client.TokenEndpointResponse & client.TokenEndpointResponseHelpers) {
	const claims = tokens.claims();
	if (!tokens.id_token || !claims || typeof claims.sub !== 'string' || !claims.sub)
		throw new Error('The identity provider did not return a verified identity.');
	return {
		subject: claims.sub,
		...(claims.email_verified === true && typeof claims.email === 'string'
			? { email: claims.email }
			: {}),
		idToken: tokens.id_token,
		idTokenExpiresAt: claims.exp,
		...(tokens.refresh_token ? { refreshToken: tokens.refresh_token } : {})
	};
}

export async function beginAuthorization(config: AuthConfig) {
	const transaction = {
		verifier: client.randomPKCECodeVerifier(),
		state: client.randomState(),
		nonce: client.randomNonce()
	};
	if (config.provider === 'workos') {
		const url = new URL('/user_management/authorize', workosOrigin);
		url.search = new URLSearchParams({
			client_id: config.clientId,
			provider: 'authkit',
			response_type: 'code',
			redirect_uri: config.redirectUri,
			state: transaction.state,
			code_challenge_method: 'S256',
			code_challenge: await client.calculatePKCECodeChallenge(transaction.verifier)
		}).toString();
		return { url, transaction };
	}
	const oidc = await configuration(config);
	const url = client.buildAuthorizationUrl(oidc, {
		redirect_uri: config.redirectUri,
		scope: 'openid email',
		code_challenge: await client.calculatePKCECodeChallenge(transaction.verifier),
		code_challenge_method: 'S256',
		state: transaction.state,
		nonce: transaction.nonce,
		access_type: 'offline',
		prompt: 'select_account'
	});
	return { url, transaction };
}

export async function completeAuthorization(
	config: AuthConfig,
	url: URL,
	transaction: AuthTransaction
): Promise<IdentityTokens> {
	if (config.provider === 'workos') {
		const code = url.searchParams.get('code');
		if (
			!code ||
			url.searchParams.has('error') ||
			url.searchParams.getAll('code').length !== 1 ||
			url.searchParams.getAll('state').length !== 1 ||
			url.searchParams.get('state') !== transaction.state
		)
			throw new Error('Invalid WorkOS callback.');
		return exchange(config, { code, code_verifier: transaction.verifier });
	}
	const oidc = await configuration(config);
	return identity(
		await client.authorizationCodeGrant(oidc, url, {
			pkceCodeVerifier: transaction.verifier,
			expectedState: transaction.state,
			expectedNonce: transaction.nonce,
			idTokenExpected: true
		})
	);
}

export async function refreshIdentity(
	config: AuthConfig,
	current: IdentityTokens
): Promise<IdentityTokens> {
	if (!current.refreshToken) throw new Error('Sign in again to renew this session.');
	if (config.provider === 'workos') {
		const next = await exchange(config, { refresh_token: current.refreshToken });
		if (next.subject !== current.subject) throw new Error('The refreshed identity changed.');
		return next;
	}
	const oidc = await configuration(config);
	const tokens = await client.refreshTokenGrant(oidc, current.refreshToken);
	const next = identity(tokens);
	if (next.subject !== current.subject) throw new Error('The refreshed identity changed.');
	return { ...next, refreshToken: next.refreshToken ?? current.refreshToken };
}
