import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';
import type { AuthConfig } from './config';
import type { IdentityTokens } from './oidc';
import { postJson } from '../integrations/http';

export const workosOrigin = 'https://api.workos.com';
export function issuerFor(clientId: string) {
	return workosOrigin + '/user_management/' + clientId;
}

const responseSchema = z.object({
	access_token: z.string().min(1),
	refresh_token: z.string().min(1).optional()
});

export async function exchange(
	config: AuthConfig,
	grant: { code: string; code_verifier: string } | { refresh_token: string }
): Promise<IdentityTokens> {
	const login = 'code' in grant;
	const data = responseSchema.parse(
		await postJson(
			'WorkOS',
			workosOrigin + '/user_management/authenticate',
			{},
			JSON.stringify({
				client_id: config.clientId,
				client_secret: config.clientSecret,
				grant_type: login ? 'authorization_code' : 'refresh_token',
				...grant
			})
		)
	);
	const keys = createRemoteJWKSet(new URL(workosOrigin + '/sso/jwks/' + config.clientId), {
		timeoutDuration: 5000
	});
	const { payload } = await jwtVerify(data.access_token, keys, {
		issuer: issuerFor(config.clientId),
		algorithms: ['RS256'],
		requiredClaims: ['exp', 'sub', 'client_id']
	});
	if (payload.client_id !== config.clientId || !payload.sub || !payload.exp)
		throw new Error('Invalid WorkOS identity.');
	return {
		subject: payload.sub,
		idToken: data.access_token,
		idTokenExpiresAt: payload.exp,
		...(data.refresh_token ? { refreshToken: data.refresh_token } : {})
	};
}
