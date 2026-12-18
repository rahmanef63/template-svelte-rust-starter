import { afterEach, expect, test } from 'vitest';
import { createLocalQuotaAdapter } from './local';
import {
	DEFAULT_QUOTA_LIMIT,
	QuotaUnavailableError,
	hashQuotaKey,
	isHashedQuotaKey,
	type HashedQuotaKey,
	type QuotaAllowed,
	type QuotaDecision,
	type QuotaDenied
} from './quota';
import { configureQuotaLimiter, resetQuotaLimiter, resolveQuotaAdapter } from './registry';
import { createSharedQuotaMock } from './shared-mock';

afterEach(() => resetQuotaLimiter());

function input(key: HashedQuotaKey, limit = DEFAULT_QUOTA_LIMIT, windowMs = 60_000) {
	return { key, limit, windowMs };
}

test('hashed quota keys are scoped digests and adapters reject raw keys', async () => {
	const alpha = 'https://issuer.example|alpha';
	const sessionKey = hashQuotaKey('session', alpha);
	expect(isHashedQuotaKey(sessionKey)).toBe(true);
	expect(sessionKey).toMatch(/^[0-9a-f]{64}$/);
	expect(hashQuotaKey('session', alpha)).toBe(sessionKey);
	expect(hashQuotaKey('session', 'https://issuer.example|beta')).not.toBe(sessionKey);
	expect(hashQuotaKey('operator', alpha)).not.toBe(sessionKey);
	expect(sessionKey).not.toContain('alpha');
	expect(sessionKey).not.toContain('issuer');
	const local = createLocalQuotaAdapter();
	await expect(
		local.consume(input('raw-operator-secret' as unknown as HashedQuotaKey))
	).rejects.toThrow('SHA-256');
});

test('local adapter enforces the window, isolates keys, expires and fails closed at capacity', async () => {
	let now = 1_700_000_000_000;
	const local = createLocalQuotaAdapter({ now: () => now, maxBuckets: 2 });
	const alpha = hashQuotaKey('session', 'principal-alpha');
	const beta = hashQuotaKey('session', 'principal-beta');
	const decisions: QuotaDecision[] = [];
	for (let i = 0; i < 20; i++) decisions.push(await local.consume(input(alpha)));
	expect(decisions[0]).toEqual({ allowed: true, remaining: 19, resetAt: now + 60_000 });
	expect(decisions.at(-1)).toEqual({ allowed: true, remaining: 0, resetAt: now + 60_000 });
	expect(await local.consume(input(alpha))).toEqual({
		allowed: false,
		remaining: 0,
		resetAt: now + 60_000,
		retryAfterSeconds: 60
	});
	await expect(local.consume(input(beta))).resolves.toMatchObject({ allowed: true, remaining: 19 });
	await expect(
		local.consume(input(hashQuotaKey('session', 'principal-gamma')))
	).rejects.toBeInstanceOf(QuotaUnavailableError);
	now += 59_999;
	await expect(local.consume(input(alpha))).resolves.toMatchObject({
		allowed: false,
		retryAfterSeconds: 1
	});
	now += 1;
	await expect(local.consume(input(alpha))).resolves.toEqual({
		allowed: true,
		remaining: 19,
		resetAt: now + 60_000
	});
});

test('shared mock proves atomic counters across two app instances and resets on expiry', async () => {
	let now = 1_700_000_000_000;
	const token = 'synthetic-operator-token-'.padEnd(40, 'x');
	const mock = createSharedQuotaMock({ now: () => now });
	const instanceA = mock.instance('instance-a');
	const instanceB = mock.instance('instance-b');
	const key = hashQuotaKey('operator', token);
	const decisions = await Promise.all(
		Array.from({ length: 40 }, (_, index) =>
			(index % 2 === 0 ? instanceA : instanceB).consume(input(key))
		)
	);
	const allowed = decisions.filter((decision): decision is QuotaAllowed => decision.allowed);
	const denied = decisions.filter((decision): decision is QuotaDenied => !decision.allowed);
	expect(allowed).toHaveLength(20);
	expect(denied).toHaveLength(20);
	expect(allowed.map((decision) => decision.remaining).sort((left, right) => left - right)).toEqual(
		Array.from({ length: 20 }, (_, index) => index)
	);
	for (const decision of denied)
		expect(decision).toEqual({
			allowed: false,
			remaining: 0,
			resetAt: now + 60_000,
			retryAfterSeconds: 60
		});
	const snapshot = mock.store.snapshot();
	expect(snapshot).toEqual([{ key, count: 20, resetAt: now + 60_000 }]);
	expect(isHashedQuotaKey(snapshot[0].key)).toBe(true);
	expect(JSON.stringify(snapshot)).not.toContain(token);
	await expect(
		instanceB.consume(input(hashQuotaKey('session', 'principal-beta')))
	).resolves.toMatchObject({ allowed: true, remaining: 19 });
	now += 60_000;
	await expect(instanceA.consume(input(key))).resolves.toEqual({
		allowed: true,
		remaining: 19,
		resetAt: now + 60_000
	});
});

test('shared mode without a usable binding fails closed and never falls back to local', async () => {
	resetQuotaLimiter();
	await expect(resolveQuotaAdapter('shared')).rejects.toBeInstanceOf(QuotaUnavailableError);
	await expect(resolveQuotaAdapter('remote')).rejects.toBeInstanceOf(QuotaUnavailableError);
	configureQuotaLimiter({ mode: 'local' });
	await expect(resolveQuotaAdapter('shared')).rejects.toBeInstanceOf(QuotaUnavailableError);
	expect((await resolveQuotaAdapter()).kind).toBe('local');
	configureQuotaLimiter({ mode: 'shared', provider: () => undefined });
	await expect(resolveQuotaAdapter('shared')).rejects.toBeInstanceOf(QuotaUnavailableError);
	configureQuotaLimiter({
		mode: 'shared',
		provider: () => {
			throw new Error('store unavailable');
		}
	});
	await expect(resolveQuotaAdapter('shared')).rejects.toBeInstanceOf(QuotaUnavailableError);
	const mock = createSharedQuotaMock();
	configureQuotaLimiter({ mode: 'shared', provider: async () => mock.instance('provider-shared') });
	expect((await resolveQuotaAdapter('shared')).kind).toBe('provider-shared');
	expect((await resolveQuotaAdapter()).kind).toBe('provider-shared');
	expect((await resolveQuotaAdapter('local')).kind).toBe('local');
});
