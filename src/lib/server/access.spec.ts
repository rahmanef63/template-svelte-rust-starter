import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import {
	consumeBurst,
	consumeRequestLimit,
	matchesSecret,
	readJsonBody,
	requireAppOrigin,
	requireCapabilityAccess,
	requireRequestLimit
} from './access';
import { hashQuotaKey, type QuotaDecision } from './limits/quota';
import { configureQuotaLimiter, resetQuotaLimiter } from './limits/registry';
import { createSharedQuotaMock } from './limits/shared-mock';

const state = vi.hoisted(() => ({
	env: { CAPABILITY_ACCESS_TOKEN: '', CAPABILITY_QUOTA_MODE: '' },
	session: vi.fn()
}));
vi.mock('$app/env/private', () => state.env);
vi.mock('$app/env/public', () => ({ PUBLIC_SITE_URL: 'https://app.example' }));
vi.mock('#lib/server/auth/session.ts', () => ({ readSession: state.session }));
beforeEach(() => {
	state.env.CAPABILITY_ACCESS_TOKEN = '';
	state.env.CAPABILITY_QUOTA_MODE = '';
	state.session.mockReset().mockResolvedValue(null);
	resetQuotaLimiter();
});
afterEach(() => resetQuotaLimiter());

test('access secrets and origins reject missing, different and unsafe values', () => {
	expect(matchesSecret('secret', 'secret')).toBe(true);
	expect(matchesSecret('secret', 'secret-longer')).toBe(false);
	expect(matchesSecret('', '')).toBe(false);
	const request = new Request('https://app.example/api', {
		headers: { origin: 'https://app.example' }
	});
	expect(() => requireAppOrigin(request, 'https://app.example')).not.toThrow();
	for (const origin of [undefined, 'https://app.example/path', 'http://app.example'])
		expect(() => requireAppOrigin(request, origin)).toThrow();
	expect(() => requireAppOrigin(new Request(request.url), 'https://app.example')).toThrow();
});

test('JSON reader checks actual UTF-8 bytes, JSON and media type', async () => {
	const request = (body: BodyInit, type = 'application/json') =>
		new Request('https://app.example/api', {
			method: 'POST',
			headers: { 'content-type': type },
			body
		});
	await expect(readJsonBody(request('{"ok":true}'))).resolves.toEqual({ ok: true });
	await expect(readJsonBody(request('"é"'), 3)).rejects.toMatchObject({ status: 413 });
	await expect(readJsonBody(request(new Uint8Array([0xff])))).rejects.toMatchObject({
		status: 400
	});
	await expect(readJsonBody(request('{'))).rejects.toMatchObject({ status: 400 });
	await expect(readJsonBody(request('{}', 'text/plain'))).rejects.toMatchObject({ status: 415 });
});

test('capability access requires a session or configured operator token and same origin', async () => {
	const event = (token = '', origin = 'https://app.example') =>
		({
			request: new Request('https://app.example/api', {
				method: 'POST',
				headers: { origin, authorization: `Bearer ${token}` }
			})
		}) as RequestEvent;
	await expect(requireCapabilityAccess(event())).rejects.toMatchObject({ status: 401 });
	state.env.CAPABILITY_ACCESS_TOKEN = 'x'.repeat(32);
	await expect(requireCapabilityAccess(event('x'.repeat(32)))).resolves.toBeUndefined();
	await expect(
		requireCapabilityAccess(event('x'.repeat(32), 'https://evil.example'))
	).rejects.toMatchObject({ status: 403 });
	state.session.mockResolvedValue({ tokenIdentifier: 'https://issuer.example|one' });
	await expect(requireCapabilityAccess(event())).resolves.toBeUndefined();
});

test('burst protection is isolated by identity and expires', () => {
	const id = crypto.randomUUID();
	const now = Date.now();
	for (let i = 0; i < 20; i++) consumeBurst(id, now);
	expect(() => consumeBurst(id, now)).toThrow();
	expect(() => consumeBurst(`${id}-other`, now)).not.toThrow();
	expect(() => consumeBurst(id, now + 60_000)).not.toThrow();
});

function capabilityEvent(
	method: 'GET' | 'POST',
	token = '',
	origin = 'https://app.example'
): RequestEvent {
	const headers = new Headers();
	if (method !== 'GET') headers.set('origin', origin);
	if (token) headers.set('authorization', `Bearer ${token}`);
	return {
		request: new Request('https://app.example/api', { method, headers })
	} as RequestEvent;
}

test('capability access isolates operator and session principals, denies anonymous and expires', async () => {
	let now = 1_700_000_000_000;
	const mock = createSharedQuotaMock({ now: () => now });
	configureQuotaLimiter({ mode: 'shared', adapter: mock.instance('app-instance') });
	const operatorToken = 'operator-secret-token-for-tests-1234';
	const sessionB = 'https://issuer.example|beta';
	state.env.CAPABILITY_ACCESS_TOKEN = operatorToken;

	await expect(requireCapabilityAccess(capabilityEvent('POST'))).rejects.toMatchObject({
		status: 401
	});
	expect(mock.store.snapshot()).toHaveLength(0);

	for (let i = 0; i < 20; i++)
		await requireCapabilityAccess(capabilityEvent('POST', operatorToken));
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', operatorToken))
	).rejects.toMatchObject({ status: 429 });

	// Same raw value under the session scope must have a separate bucket.
	state.session.mockResolvedValue({
		subject: 'alpha',
		tokenIdentifier: operatorToken,
		email: 'alpha@example.com',
		expiresAt: now + 3_600_000
	});
	for (let i = 0; i < 20; i++) await requireCapabilityAccess(capabilityEvent('POST'));
	await expect(requireCapabilityAccess(capabilityEvent('POST'))).rejects.toMatchObject({
		status: 429
	});

	state.session.mockResolvedValue({
		subject: 'beta',
		tokenIdentifier: sessionB,
		expiresAt: now + 3_600_000
	});
	await expect(requireCapabilityAccess(capabilityEvent('POST'))).resolves.toBeUndefined();

	const snapshot = mock.store.snapshot();
	expect(new Set(snapshot.map(({ key }) => key))).toEqual(
		new Set([
			hashQuotaKey('operator', operatorToken),
			hashQuotaKey('session', operatorToken),
			hashQuotaKey('session', sessionB)
		])
	);
	for (const { key } of snapshot) expect(key).toMatch(/^[0-9a-f]{64}$/);
	const serialized = JSON.stringify(snapshot);
	for (const raw of [operatorToken, sessionB, 'alpha@example.com'])
		expect(serialized).not.toContain(raw);

	now += 60_000;
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', operatorToken))
	).resolves.toBeUndefined();
});

test('shared quota mode without a binding fails closed with 503 instead of falling back locally', async () => {
	state.env.CAPABILITY_ACCESS_TOKEN = 'operator-secret-token-for-tests-1234';
	state.env.CAPABILITY_QUOTA_MODE = 'shared';
	resetQuotaLimiter();
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', state.env.CAPABILITY_ACCESS_TOKEN))
	).rejects.toMatchObject({ status: 503 });
	await expect(
		requireRequestLimit('mcp-server', 'mcp-secret-token-for-tests')
	).rejects.toMatchObject({ status: 503 });

	configureQuotaLimiter({ mode: 'local' });
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', state.env.CAPABILITY_ACCESS_TOKEN))
	).rejects.toMatchObject({ status: 503 });
	state.env.CAPABILITY_QUOTA_MODE = 'remote';
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', state.env.CAPABILITY_ACCESS_TOKEN))
	).rejects.toMatchObject({ status: 503 });

	const mock = createSharedQuotaMock();
	state.env.CAPABILITY_QUOTA_MODE = 'shared';
	configureQuotaLimiter({ mode: 'shared', provider: () => undefined });
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', state.env.CAPABILITY_ACCESS_TOKEN))
	).rejects.toMatchObject({ status: 503 });
	configureQuotaLimiter({ mode: 'shared', adapter: mock.instance() });
	await expect(
		requireCapabilityAccess(capabilityEvent('POST', state.env.CAPABILITY_ACCESS_TOKEN))
	).resolves.toBeUndefined();
});

test('request limit helper shares the quota contract, returns retry data and maps denial to 429', async () => {
	const now = 1_700_000_000_000;
	const mock = createSharedQuotaMock({ now: () => now });
	configureQuotaLimiter({ mode: 'shared', adapter: mock.instance() });
	const token = 'mcp-server-secret-token-for-tests-123';
	const decisions: QuotaDecision[] = [];
	for (let i = 0; i < 20; i++) decisions.push(await consumeRequestLimit('mcp-server', token));
	expect(decisions[0]).toEqual({ allowed: true, remaining: 19, resetAt: now + 60_000 });
	expect(decisions.at(-1)).toEqual({ allowed: true, remaining: 0, resetAt: now + 60_000 });
	expect(await consumeRequestLimit('mcp-server', token)).toEqual({
		allowed: false,
		remaining: 0,
		resetAt: now + 60_000,
		retryAfterSeconds: 60
	});
	await expect(requireRequestLimit('mcp-server', token)).rejects.toMatchObject({ status: 429 });
	await expect(requireRequestLimit('session', 'principal-gamma')).resolves.toMatchObject({
		allowed: true,
		remaining: 19
	});
	await expect(consumeRequestLimit('operator', token)).resolves.toMatchObject({
		allowed: true,
		remaining: 19
	});
	const keys = mock.store.snapshot().map(({ key }) => key);
	expect(keys).toEqual(
		expect.arrayContaining([
			hashQuotaKey('mcp-server', token),
			hashQuotaKey('session', 'principal-gamma'),
			hashQuotaKey('operator', token)
		])
	);
	expect(JSON.stringify(mock.store.snapshot())).not.toContain(token);
});
