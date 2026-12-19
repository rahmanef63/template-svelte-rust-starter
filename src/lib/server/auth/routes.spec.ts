import { beforeEach, expect, test, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST as token } from '../../../routes/auth/token/+server';
import { POST as logout } from '../../../routes/auth/logout/+server';
import { GET as callback } from '../../../routes/auth/callback/+server';
import { refreshIdentity } from './oidc';
import { authConfiguration, establishSession } from './session';

const { privateEnv, publicEnv } = vi.hoisted(() => ({
	privateEnv: {} as Record<string, string>,
	publicEnv: { PUBLIC_SITE_URL: 'https://app.example.com' }
}));
vi.mock('$app/env/private', () => privateEnv);
vi.mock('$app/env/public', () => publicEnv);
vi.mock('./oidc', async (original) => ({
	...(await original<typeof import('./oidc')>()),
	refreshIdentity: vi.fn()
}));

function event<Route extends '/auth/token' | '/auth/logout' | '/auth/callback'>(
	path: Route,
	origin = publicEnv.PUBLIC_SITE_URL,
	body: unknown = {},
	search = ''
) {
	const values = new Map<string, string>();
	const url = new URL(path + search, publicEnv.PUBLIC_SITE_URL);
	const get = path.startsWith('/auth/callback');
	return {
		url,
		request: new Request(
			url,
			get
				? {}
				: {
						method: 'POST',
						headers: { origin, 'content-type': 'application/json' },
						body: JSON.stringify(body)
					}
		),
		setHeaders: vi.fn(),
		cookies: {
			get: (name: string) => values.get(name),
			set: (name: string, value: string) => values.set(name, value),
			delete: (name: string) => values.delete(name)
		}
	} as unknown as RequestEvent<Record<string, never>, Route>;
}

beforeEach(() => {
	vi.mocked(refreshIdentity).mockReset();
	Object.assign(privateEnv, {
		AUTH_ENABLED: 'true',
		AUTH_CLIENT_ID: 'test-client',
		AUTH_CLIENT_SECRET: 'test-secret',
		AUTH_SESSION_SECRET: Buffer.alloc(32, 7).toString('base64url')
	});
});

test('token and sign-out reject cross-origin requests, including requests with no Origin', async () => {
	await expect(token(event('/auth/token', 'https://attacker.example'))).rejects.toMatchObject({
		status: 403
	});
	expect(() => logout(event('/auth/logout', 'https://attacker.example'))).toThrow();
	await expect(token(event('/auth/token', ''))).rejects.toMatchObject({ status: 403 });
});

test('token responses are uncached and release only an ID token to a same-origin signed-in browser', async () => {
	const current = event('/auth/token');
	const config = authConfiguration();
	if (!config.enabled) throw new Error('Test auth disabled.');
	await establishSession(current, config, {
		subject: 'member',
		idToken: 'test-id-token',
		idTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
		refreshToken: 'private-refresh'
	});
	const response = await token(current);
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(await response.json()).toEqual({
		idToken: 'test-id-token',
		tokenIdentifier: 'https://accounts.google.com|member'
	});
	const matchingEvent = event('/auth/token', undefined, {
		expectedTokenIdentifier: 'https://accounts.google.com|member'
	});
	await establishSession(matchingEvent, config, {
		subject: 'member',
		idToken: 'test-id-token',
		idTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600,
		refreshToken: 'private-refresh'
	});
	const matching = await token(matchingEvent);
	expect(await matching.json()).toEqual({
		idToken: 'test-id-token',
		tokenIdentifier: 'https://accounts.google.com|member'
	});
	await expect(
		token(event('/auth/token', undefined, { forceRefreshToken: 'yes' }))
	).rejects.toMatchObject({ status: 400 });
	await expect(token(event('/auth/token', undefined, { unknown: true }))).rejects.toMatchObject({
		status: 400
	});
	for (const expectedTokenIdentifier of ['', 7, 'x'.repeat(513)]) {
		await expect(
			token(event('/auth/token', undefined, { expectedTokenIdentifier }))
		).rejects.toMatchObject({ status: 400 });
	}
});

test('token route fails closed on cross-account snapshots and expired sessions', async () => {
	const current = event('/auth/token');
	const config = authConfiguration();
	if (!config.enabled) throw new Error('Test auth disabled.');
	await establishSession(current, config, {
		subject: 'alice',
		idToken: 'alice-token',
		idTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600
	});
	const mismatchEvent = event('/auth/token', undefined, {
		expectedTokenIdentifier: 'https://accounts.google.com|bob'
	});
	await establishSession(mismatchEvent, config, {
		subject: 'alice',
		idToken: 'alice-token',
		idTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600
	});
	const mismatch = await token(mismatchEvent);
	expect(mismatch.status).toBe(409);
	expect(await mismatch.json()).toEqual({ error: 'session-mismatch' });
	expect(mismatch.headers.get('cache-control')).toBe('no-store');

	const forcedMismatch = event('/auth/token', undefined, {
		expectedTokenIdentifier: 'https://accounts.google.com|bob',
		forceRefreshToken: true
	});
	await establishSession(forcedMismatch, config, {
		subject: 'alice',
		idToken: 'alice-token',
		idTokenExpiresAt: Math.floor(Date.now() / 1000) + 10,
		refreshToken: 'alice-refresh'
	});
	const forcedResponse = await token(forcedMismatch);
	expect(forcedResponse.status).toBe(409);
	expect(refreshIdentity).not.toHaveBeenCalled();

	const expired = event('/auth/token', undefined, {
		expectedTokenIdentifier: 'https://accounts.google.com|alice'
	});
	await establishSession(expired, config, {
		subject: 'alice',
		idToken: 'alice-token',
		idTokenExpiresAt: Math.floor(Date.now() / 1000) - 5
	});
	const expiredResponse = await token(expired);
	expect(await expiredResponse.json()).toEqual({ idToken: null, tokenIdentifier: null });
});

test('disabled auth and callbacks without a login transaction fail closed', async () => {
	await expect(
		callback(event('/auth/callback', undefined, {}, '?code=unexpected&state=unexpected'))
	).rejects.toMatchObject({ status: 400 });
	privateEnv.AUTH_ENABLED = 'false';
	await expect(token(event('/auth/token'))).rejects.toMatchObject({ status: 404 });
});
