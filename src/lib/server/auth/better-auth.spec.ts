import { exportJWK, generateKeyPair, SignJWT, type JWK } from 'jose';
import { afterEach, expect, test, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { POST as tokenRoute } from '../../../routes/auth/token/+server';
import {
	betterAuthCallback,
	logoutBetterAuth,
	readBetterAuth,
	readBetterAuthIdentity,
	startBetterAuth
} from './better-auth';
import { resolveAuthConfig } from './config';

const { privateEnv, publicEnv, authCalls } = vi.hoisted(() => ({
	privateEnv: {} as Record<string, string>,
	publicEnv: { PUBLIC_SITE_URL: 'https://starter.example' },
	authCalls: { getAccessToken: 0, omitSubject: false }
}));

vi.mock('$app/env/private', () => privateEnv);
vi.mock('$app/env/public', () => publicEnv);
vi.mock('better-auth/minimal', async (importOriginal) => {
	const actual = await importOriginal<typeof import('better-auth/minimal')>();
	return {
		...actual,
		betterAuth: (...args: Parameters<typeof actual.betterAuth>) => {
			const instance = actual.betterAuth(...args);
			const original = instance.api.getAccessToken.bind(instance.api);
			const mutable = instance as unknown as {
				api: { getAccessToken: typeof original };
			};
			mutable.api.getAccessToken = (async (...callArgs: Parameters<typeof original>) => {
				authCalls.getAccessToken += 1;
				return original(...callArgs);
			}) as typeof original;
			if (authCalls.omitSubject) {
				const getSession = instance.api.getSession.bind(instance.api);
				instance.api.getSession = (async (...args: Parameters<typeof getSession>) => {
					const session = await getSession(...args);
					if (session && 'user' in session) Reflect.deleteProperty(session.user, 'googleSubject');
					return session;
				}) as typeof getSession;
			}
			return instance;
		}
	};
});

afterEach(() => {
	authCalls.omitSubject = false;
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

const origin = 'https://starter.example';
const clientId = 'fixture.apps.googleusercontent.com';
const sessionSecret = Buffer.alloc(32, 13).toString('base64url');
const testKeys = generateKeyPair('RS256', { extractable: true }).then(
	async ({ privateKey, publicKey }) => ({
		privateKey,
		key: { ...(await exportJWK(publicKey)), kid: 'fixture', alg: 'RS256', use: 'sig' } satisfies JWK
	})
);

function cookieHeader(jar: Map<string, string>): string {
	return [...jar].map(([name, value]) => name + '=' + value).join('; ');
}

function updateCookies(response: Response, jar: Map<string, string>): void {
	for (const cookie of response.headers.getSetCookie()) {
		const pair = cookie.split(';', 1)[0];
		const separator = pair.indexOf('=');
		if (/Max-Age=0(?:;|$)/i.test(cookie)) jar.delete(pair.slice(0, separator));
		else jar.set(pair.slice(0, separator), pair.slice(separator + 1));
	}
}

async function fixture() {
	const config = resolveAuthConfig({
		AUTH_ENABLED: 'true',
		AUTH_PROFILE: 'better-auth',
		AUTH_CLIENT_ID: clientId,
		AUTH_CLIENT_SECRET: 'fixture-secret',
		AUTH_SESSION_SECRET: sessionSecret,
		PUBLIC_SITE_URL: origin
	});
	if (!config.enabled) throw new Error('Auth fixture failed to enable');
	Object.assign(privateEnv, {
		AUTH_ENABLED: 'true',
		AUTH_PROFILE: 'better-auth',
		AUTH_CLIENT_ID: clientId,
		AUTH_CLIENT_SECRET: 'fixture-secret',
		AUTH_SESSION_SECRET: sessionSecret
	});
	publicEnv.PUBLIC_SITE_URL = origin;
	const { privateKey, key } = await testKeys;
	let subject = 'google-subject';
	let tokenEndpointCalls = 0;
	const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = input instanceof Request ? input.url : String(input);
		if (url === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [key] });
		if (url === 'https://oauth2.googleapis.com/token') {
			tokenEndpointCalls += 1;
			const accept =
				input instanceof Request ? await input.clone().text() : String(init?.body ?? '');
			expect(new URLSearchParams(accept).get('code_verifier')).toBeTruthy();
			const idToken = await new SignJWT({
				email: `${subject}@example.com`,
				name: 'Fixture',
				email_verified: true
			})
				.setProtectedHeader({ alg: 'RS256', kid: key.kid })
				.setIssuer('https://accounts.google.com')
				.setAudience(clientId)
				.setSubject(subject)
				.setIssuedAt()
				.setExpirationTime('1h')
				.sign(privateKey);
			return Response.json({
				access_token: 'fixture-access',
				id_token: idToken,
				token_type: 'Bearer',
				expires_in: 3600
			});
		}
		throw new Error('Unexpected provider URL');
	});
	vi.stubGlobal('fetch', fetcher);
	const request = (path: string, method = 'GET', jar: Map<string, string> = new Map()) =>
		new Request(origin + path, {
			method,
			headers: { origin, cookie: cookieHeader(jar) }
		});
	const signIn = async (nextSubject: string, jar: Map<string, string>) => {
		subject = nextSubject;
		const start = await startBetterAuth(config, request('/auth/login', 'GET', jar));
		expect(start.status).toBe(303);
		updateCookies(start, jar);
		const provider = new URL(start.headers.get('location')!);
		const callback = await betterAuthCallback(
			config,
			request(
				'/api/auth/callback/google?code=fixture&state=' +
					encodeURIComponent(provider.searchParams.get('state')!),
				'GET',
				jar
			)
		);
		expect(callback.headers.get('location')).toBe('/');
		updateCookies(callback, jar);
	};
	return {
		config,
		fetcher,
		request,
		signIn,
		tokenEndpointCalls: () => tokenEndpointCalls
	};
}

function tokenEvent(
	jar: Map<string, string>,
	body: unknown
): RequestEvent<Record<string, never>, '/auth/token'> {
	const url = new URL('/auth/token', origin);
	return {
		url,
		request: new Request(url, {
			method: 'POST',
			headers: {
				origin,
				'content-type': 'application/json',
				cookie: cookieHeader(jar)
			},
			body: JSON.stringify(body)
		}),
		setHeaders: vi.fn(),
		cookies: {
			get: (name: string) => jar.get(name),
			set: (name: string, value: string) => jar.set(name, value),
			delete: (name: string) => jar.delete(name)
		}
	} as unknown as RequestEvent<Record<string, never>, '/auth/token'>;
}

test('Better Auth signs in through Google and supplies the existing Convex identity', async () => {
	const { config, request, signIn } = await fixture();
	const jar = new Map<string, string>();
	await signIn('google-subject', jar);
	authCalls.getAccessToken = 0;
	expect(await readBetterAuthIdentity(config, request('/', 'GET', jar))).toBe(
		'https://accounts.google.com|google-subject'
	);
	expect(authCalls.getAccessToken).toBe(0);
	const session = await readBetterAuth(config, request('/', 'GET', jar));
	expect(authCalls.getAccessToken).toBe(1);
	expect(session).toMatchObject({
		session: {
			subject: 'google-subject',
			tokenIdentifier: 'https://accounts.google.com|google-subject',
			email: 'google-subject@example.com'
		}
	});
	expect(session?.idToken).toMatch(/^[^.]+\.[^.]+\.[^.]+$/);
	const signedOut = await logoutBetterAuth(config, request('/auth/logout', 'POST', jar));
	expect(signedOut.status).toBe(303);
	updateCookies(signedOut, jar);
	expect(await readBetterAuth(config, request('/', 'GET', jar))).toBeNull();
});

test('Better Auth A to B swap is rejected before getAccessToken and matching snapshots still work', async () => {
	const { config, request, signIn, tokenEndpointCalls } = await fixture();
	const jarA = new Map<string, string>();
	const jarB = new Map<string, string>();
	await signIn('google-subject-a', jarA);
	await signIn('google-subject-b', jarB);
	const expectedA = 'https://accounts.google.com|google-subject-a';
	const expectedB = 'https://accounts.google.com|google-subject-b';
	expect(await readBetterAuthIdentity(config, request('/', 'GET', jarA))).toBe(expectedA);
	expect(await readBetterAuthIdentity(config, request('/', 'GET', jarB))).toBe(expectedB);
	const providerCalls = tokenEndpointCalls();
	authCalls.getAccessToken = 0;
	const mismatch = await tokenRoute(tokenEvent(jarB, { expectedTokenIdentifier: expectedA }));
	expect(mismatch.status).toBe(409);
	expect(await mismatch.json()).toEqual({ error: 'session-mismatch' });
	expect(authCalls.getAccessToken).toBe(0);
	expect(tokenEndpointCalls()).toBe(providerCalls);

	const match = await tokenRoute(tokenEvent(jarB, { expectedTokenIdentifier: expectedB }));
	expect(match.status).toBe(200);
	const payload = (await match.json()) as { idToken: string; tokenIdentifier: string };
	expect(payload.tokenIdentifier).toBe(expectedB);
	expect(payload.idToken).toMatch(/^[^.]+\.[^.]+\.[^.]+$/);
	expect(authCalls.getAccessToken).toBe(1);
});

test('Better Auth expired sessions fail closed without requesting a token', async () => {
	const { signIn } = await fixture();
	const jar = new Map<string, string>();
	await signIn('google-subject', jar);
	authCalls.getAccessToken = 0;
	vi.useFakeTimers({ now: Date.now() + 31 * 60_000 });
	const expired = await tokenRoute(
		tokenEvent(jar, { expectedTokenIdentifier: 'https://accounts.google.com|google-subject' })
	);
	expect(expired.status).toBe(200);
	expect(await expired.json()).toEqual({ idToken: null, tokenIdentifier: null });
	expect(authCalls.getAccessToken).toBe(0);
});

test('legacy Better Auth cookies without a Google subject cannot request tokens', async () => {
	const { config, request, signIn } = await fixture();
	const jar = new Map<string, string>();
	await signIn('google-subject', jar);
	authCalls.omitSubject = true;
	authCalls.getAccessToken = 0;
	expect(await readBetterAuthIdentity(config, request('/', 'GET', jar))).toBeNull();
	expect(await readBetterAuth(config, request('/', 'GET', jar))).toBeNull();
	expect(authCalls.getAccessToken).toBe(0);
});
