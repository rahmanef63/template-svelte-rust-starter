import { beforeEach, expect, test, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST as logout } from '../../../routes/auth/logout/+server';
import { GET as callback } from '../../../routes/auth/callback/+server';

const { privateEnv, publicEnv } = vi.hoisted(() => ({
	privateEnv: {} as Record<string, string>,
	publicEnv: { PUBLIC_SITE_URL: 'https://app.example.com' }
}));
vi.mock('$env/dynamic/private', () => ({ env: privateEnv }));
vi.mock('$env/dynamic/public', () => ({ env: publicEnv }));

function event<Route extends '/auth/logout' | '/auth/callback'>(
	path: Route,
	origin = publicEnv.PUBLIC_SITE_URL
) {
	const url = new URL(path, origin || publicEnv.PUBLIC_SITE_URL);
	return {
		url,
		request: new Request(
			url,
			path === '/auth/callback' ? {} : { method: 'POST', headers: { origin } }
		),
		setHeaders: vi.fn(),
		cookies: { get: vi.fn(), set: vi.fn(), delete: vi.fn() }
	} as unknown as RequestEvent<Record<string, never>, Route>;
}

beforeEach(() => {
	Object.assign(privateEnv, {
		AUTH_ENABLED: 'true',
		AUTH_CLIENT_ID: 'test-client',
		AUTH_CLIENT_SECRET: 'test-secret',
		AUTH_SESSION_SECRET: Buffer.alloc(32, 7).toString('base64url')
	});
});

test('sign-out requires the app origin and clears the same-origin session', () => {
	expect(() => logout(event('/auth/logout', 'https://other.example'))).toThrow();
	expect(() => logout(event('/auth/logout', ''))).toThrow();
	const current = event('/auth/logout');
	expect(() => logout(current)).toThrow();
	expect(current.cookies.delete).toHaveBeenCalledWith('__Host-starter-session', expect.any(Object));
});

test('disabled auth and callbacks without a login transaction fail closed', async () => {
	await expect(callback(event('/auth/callback'))).rejects.toMatchObject({ status: 400 });
	privateEnv.AUTH_ENABLED = 'false';
	await expect(callback(event('/auth/callback'))).rejects.toMatchObject({ status: 404 });
});
