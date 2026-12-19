import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	MAX_VITALS_BODY_BYTES,
	handleVitalsRequest,
	parseVitalsPayload
} from '../src/lib/server/vitals-ingest';
import {
	configureVitalsSink,
	createConsoleVitalsSink,
	createMemoryVitalsSink,
	createVitalsSinkDispatcher,
	flushVitalsSink,
	getVitalsSinkDispatcher,
	resetVitalsSink,
	sanitizeVitalsReport,
	statsVitalsSink
} from '../src/lib/server/vitals-sink';
import { configureQuotaLimiter, resetQuotaLimiter } from '../src/lib/server/limits/registry';
import { POST as postVitals } from '../src/routes/api/vitals/+server';
import { templateVersion } from '../src/lib/version';

const state = vi.hoisted(() => ({
	version: 'build-20261219T120000Z',
	privateEnv: {
		VITALS_ENABLED: '',
		CAPABILITY_QUOTA_MODE: ''
	} as Record<string, string | undefined>,
	publicEnv: { PUBLIC_SITE_URL: 'https://app.example' } as Record<string, string | undefined>
}));
vi.mock('$app/env', () => ({
	get version() {
		return state.version;
	}
}));
vi.mock('$app/env/private', () => state.privateEnv);
vi.mock('$app/env/public', () => state.publicEnv);

function event(overrides: Record<string, unknown> = {}) {
	return {
		name: 'LCP',
		value: 1800,
		rating: 'good',
		navigationType: 'navigate',
		routeId: '/guide',
		...overrides
	};
}

function payload(events: unknown[] = [event()]) {
	return { version: 1, events };
}

function request(
	body: unknown,
	options: {
		origin?: string | null;
		contentType?: string | null;
		headers?: Record<string, string>;
		method?: string;
		rawBody?: string;
		rawBytes?: Uint8Array;
	} = {}
): Request {
	const headers = new Headers(options.headers ?? {});
	if (options.origin !== null) headers.set('origin', options.origin ?? 'https://app.example');
	if (options.contentType !== null)
		headers.set('content-type', options.contentType ?? 'application/json');
	const init: RequestInit = {
		method: options.method ?? 'POST',
		headers
	};
	if (options.rawBytes) init.body = options.rawBytes as BodyInit;
	else if (options.rawBody !== undefined) init.body = options.rawBody;
	else if (body !== undefined) init.body = JSON.stringify(body);
	return new Request('https://app.example/api/vitals', init);
}

let memorySink: ReturnType<typeof createMemoryVitalsSink>;

beforeEach(() => {
	state.privateEnv.VITALS_ENABLED = 'true';
	state.privateEnv.CAPABILITY_QUOTA_MODE = '';
	state.publicEnv.PUBLIC_SITE_URL = 'https://app.example';
	memorySink = createMemoryVitalsSink();
	configureVitalsSink(memorySink);
	resetQuotaLimiter();
});

afterEach(async () => {
	await flushVitalsSink();
	resetVitalsSink();
	resetQuotaLimiter();
	vi.restoreAllMocks();
});

describe('POST /api/vitals route contract', () => {
	it('is off by default and rejects disabled/invalid methods with no sink writes', async () => {
		state.privateEnv.VITALS_ENABLED = 'false';
		const response = await postVitals({ request: request(payload()) } as Parameters<
			typeof postVitals
		>[0]);
		expect(response.status).toBe(404);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.text()).toBe('');
		await flushVitalsSink();
		expect(memorySink.snapshot()).toEqual([]);
		expect(statsVitalsSink().accepted).toBe(0);

		state.privateEnv.VITALS_ENABLED = 'TRUE';
		const upper = await postVitals({ request: request(payload()) } as Parameters<
			typeof postVitals
		>[0]);
		expect(upper.status).toBe(404);

		state.privateEnv.VITALS_ENABLED = 'true';
		const getResponse = await handleVitalsRequest(
			new Request('https://app.example/api/vitals', {
				method: 'GET',
				headers: { origin: 'https://app.example' }
			}),
			{ enabled: true, origin: 'https://app.example', release: '1.0.0' }
		);
		expect(getResponse.status).toBe(405);
		expect(getResponse.headers.get('allow')).toBe('POST');
	});

	it('enforces same-origin, JSON content-type, bounded body and no-store', async () => {
		const wrongOrigin = await postVitals({
			request: request(payload(), { origin: 'https://evil.example' })
		} as Parameters<typeof postVitals>[0]);
		expect(wrongOrigin.status).toBe(403);
		const noOrigin = await postVitals({
			request: request(payload(), { origin: null })
		} as Parameters<typeof postVitals>[0]);
		expect(noOrigin.status).toBe(403);
		state.publicEnv.PUBLIC_SITE_URL = '';
		const noSite = await postVitals({ request: request(payload()) } as Parameters<
			typeof postVitals
		>[0]);
		expect(noSite.status).toBe(503);
		state.publicEnv.PUBLIC_SITE_URL = 'https://app.example';

		const wrongType = await postVitals({
			request: request(payload(), { contentType: 'text/plain' })
		} as Parameters<typeof postVitals>[0]);
		expect(wrongType.status).toBe(415);
		expect(wrongType.headers.get('cache-control')).toBe('no-store');

		const declaredTooLarge = await postVitals({
			request: request(payload(), {
				headers: { 'content-length': String(MAX_VITALS_BODY_BYTES + 1) }
			})
		} as Parameters<typeof postVitals>[0]);
		expect(declaredTooLarge.status).toBe(413);
		const badLength = await postVitals({
			request: request(payload(), { headers: { 'content-length': 'not-a-number' } })
		} as Parameters<typeof postVitals>[0]);
		expect(badLength.status).toBe(413);

		const cancel = vi.fn();
		const streamBody = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array(MAX_VITALS_BODY_BYTES + 1).fill(0x20));
			},
			cancel
		});
		const streamRequest = new Request('https://app.example/api/vitals', {
			method: 'POST',
			headers: { origin: 'https://app.example', 'content-type': 'application/json' },
			body: streamBody,
			duplex: 'half'
		} as RequestInit & { duplex: 'half' });
		const streamed = await postVitals({
			request: streamRequest
		} as Parameters<typeof postVitals>[0]);
		expect(streamed.status).toBe(413);
		expect(cancel).toHaveBeenCalledOnce();
		expect(streamBody.locked).toBe(false);

		const malformed = await postVitals({
			request: request(undefined, { rawBody: '{not json' })
		} as Parameters<typeof postVitals>[0]);
		expect(malformed.status).toBe(400);
		const badUtf8 = await postVitals({
			request: request(undefined, { rawBytes: new Uint8Array([0xff, 0xfe]) })
		} as Parameters<typeof postVitals>[0]);
		expect(badUtf8.status).toBe(400);
		const noBody = await handleVitalsRequest(
			new Request('https://app.example/api/vitals', {
				method: 'POST',
				headers: { origin: 'https://app.example', 'content-type': 'application/json' }
			}),
			{ enabled: true, origin: 'https://app.example', release: '1.0.0' }
		);
		expect(noBody.status).toBe(400);
		expect(memorySink.snapshot()).toEqual([]);
	});

	it('strictly rejects malicious or invalid payloads without logging or storing them', async () => {
		const consoleSpies = [
			vi.spyOn(console, 'info').mockImplementation(() => {}),
			vi.spyOn(console, 'warn').mockImplementation(() => {}),
			vi.spyOn(console, 'error').mockImplementation(() => {})
		];
		const malicious: unknown[] = [
			null,
			[],
			{},
			{ version: 2, events: [event()] },
			{ version: 1 },
			{ version: 1, events: [] },
			{ version: 1, events: Array.from({ length: 11 }, () => event()) },
			payload([event({ name: 'FCP' })]),
			payload([event({ value: '1800' })]),
			payload([event({ value: -1 })]),
			payload([event({ value: 600_001 })]),
			payload([event({ name: 'CLS', value: 1001 })]),
			payload([{ name: 'LCP', rating: 'good', navigationType: 'navigate', routeId: '/' }]),
			payload([event({ rating: 'great' })]),
			payload([event({ navigationType: 'custom' })]),
			payload([event({ routeId: '/dashboard?token=SECRET&email=person@example.com' })]),
			payload([event({ routeId: 'https://app.example/private/SECRET' })]),
			payload([event({ routeId: '/a/../b' })]),
			payload([
				event({ secret: 'SECRET', user_id: 'SECRET', url: 'https://app.example/?q=SECRET' })
			]),
			{ ...payload(), token: 'SECRET' },
			payload([{ ...event(), entries: [{ name: 'SECRET' }] }])
		];
		for (const body of malicious) {
			const response = await postVitals({
				request: request(body, {
					headers: {
						cookie: 'session=SECRET',
						authorization: 'Bearer SECRET',
						referer: 'https://app.example/?token=SECRET'
					}
				})
			} as Parameters<typeof postVitals>[0]);
			expect(response.status, JSON.stringify(body)).toBe(400);
			expect(response.headers.get('cache-control')).toBe('no-store');
		}
		const protoPollution = await postVitals({
			request: request(undefined, {
				rawBody:
					'{"__proto__":{"polluted":true},"version":1,"events":[{"name":"LCP","value":1800,"rating":"good","navigationType":"navigate","routeId":"/guide"}]}'
			})
		} as Parameters<typeof postVitals>[0]);
		expect(protoPollution.status).toBe(400);
		await flushVitalsSink();
		expect(memorySink.snapshot()).toEqual([]);
		expect(statsVitalsSink().accepted).toBe(0);
		for (const spy of consoleSpies) {
			expect(JSON.stringify(spy.mock.calls)).not.toMatch(/SECRET|person@example/);
		}
		expect(parseVitalsPayload({ version: 1, events: [event({ value: 600_001 })] })).toMatchObject({
			ok: false
		});
		expect(parseVitalsPayload(payload())).toMatchObject({ ok: true });
	});

	it('records only allowlisted fields with server release and strips headers/cookies/PII', async () => {
		const lines: string[] = [];
		configureVitalsSink(createConsoleVitalsSink({ write: (line) => lines.push(line) }));
		const response = await postVitals({
			request: request(
				payload([
					event({ name: 'LCP', value: 1800, rating: 'good' }),
					event({ name: 'CLS', value: 0.05, rating: 'good', routeId: '/apps/[slug]' })
				]),
				{
					headers: {
						cookie: 'session=SECRET',
						authorization: 'Bearer SECRET',
						referer: 'https://app.example/?token=SECRET',
						'user-agent': 'SECRET-agent'
					}
				}
			)
		} as Parameters<typeof postVitals>[0]);
		expect(response.status).toBe(204);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.text()).toBe('');
		await flushVitalsSink();
		expect(lines).toHaveLength(2);
		for (const line of lines) {
			const parsed = JSON.parse(line) as Record<string, unknown>;
			expect(Object.keys(parsed).sort()).toEqual([
				'name',
				'navigationType',
				'rating',
				'release',
				'routeId',
				'value'
			]);
			expect(parsed.release).toBe('build-20261219T120000Z');
			expect(line).not.toMatch(/SECRET|session=|https?:\/\/|cookie|authorization/i);
		}
		expect(JSON.parse(lines[1] ?? '{}')).toMatchObject({
			name: 'CLS',
			value: 0.05,
			rating: 'good',
			navigationType: 'navigate',
			routeId: '/apps/[slug]',
			release: 'build-20261219T120000Z'
		});
	});

	it('falls back to templateVersion only when the per-build version is empty', async () => {
		const lines: string[] = [];
		const original = state.version;
		configureVitalsSink(createConsoleVitalsSink({ write: (line) => lines.push(line) }));
		state.version = '';
		try {
			const response = await postVitals({ request: request(payload()) } as Parameters<
				typeof postVitals
			>[0]);
			expect(response.status).toBe(204);
			await flushVitalsSink();
			expect(lines).toHaveLength(1);
			expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ release: templateVersion });
		} finally {
			state.version = original;
		}
	});

	it('isolates sink failures and dispatcher validation without breaking responses', async () => {
		const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
		configureVitalsSink({
			kind: 'broken-sync',
			record() {
				throw new Error('SECRET sink failure');
			}
		});
		const sync = await postVitals({ request: request(payload()) } as Parameters<
			typeof postVitals
		>[0]);
		expect(sync.status).toBe(204);
		await flushVitalsSink();
		expect(statsVitalsSink()).toMatchObject({ accepted: 1, dropped: 1, delivered: 0 });
		expect(consoleError).not.toHaveBeenCalled();

		configureVitalsSink(memorySink);
		const dispatcher = createVitalsSinkDispatcher({
			sink: createMemoryVitalsSink(),
			timeoutMs: 100
		});
		expect(dispatcher.record({ ...event(), release: '1.0.0', secret: 'SECRET' })).toBe(true);
		expect(dispatcher.record({ ...event(), name: 'FCP', release: '1.0.0' })).toBe(false);
		expect(dispatcher.record({ ...event(), routeId: '/x?secret=SECRET', release: '1.0.0' })).toBe(
			false
		);
		await dispatcher.flush();
		expect(dispatcher.stats()).toEqual({ accepted: 1, delivered: 1, dropped: 2, inFlight: 0 });
		expect(JSON.stringify(dispatcher.stats())).not.toMatch(/SECRET/);

		const asyncReject = createVitalsSinkDispatcher({
			sink: {
				kind: 'broken-async',
				async record() {
					throw new Error('SECRET async failure');
				}
			},
			timeoutMs: 100
		});
		expect(asyncReject.record({ ...event(), release: '1.0.0' })).toBe(true);
		await asyncReject.flush();
		expect(asyncReject.stats()).toEqual({ accepted: 1, delivered: 0, dropped: 1, inFlight: 0 });

		const hanging = createVitalsSinkDispatcher({
			sink: { kind: 'hang', record: () => new Promise<void>(() => {}) },
			timeoutMs: 5
		});
		expect(hanging.record({ ...event(), release: '1.0.0' })).toBe(true);
		await hanging.flush();
		expect(hanging.stats()).toEqual({ accepted: 1, delivered: 0, dropped: 1, inFlight: 0 });

		const sanitized = sanitizeVitalsReport({
			...event(),
			release: '1.0.0',
			secret: 'SECRET',
			headers: { cookie: 'SECRET' }
		});
		expect(sanitized).toEqual({
			name: 'LCP',
			value: 1800,
			rating: 'good',
			navigationType: 'navigate',
			routeId: '/guide',
			release: '1.0.0'
		});
		expect(JSON.stringify(sanitized)).not.toMatch(/SECRET|cookie/);
	});

	it('enforces quota through the existing adapter contract and fails closed when shared is unbound', async () => {
		const recorded: unknown[] = [];
		const opts = {
			enabled: true,
			origin: 'https://app.example',
			release: '1.0.0',
			quotaLimit: 2,
			quotaWindowMs: 60_000,
			record: (value: unknown) => {
				recorded.push(value);
				return true;
			}
		};
		expect((await handleVitalsRequest(request(payload()), opts)).status).toBe(204);
		expect((await handleVitalsRequest(request(payload()), opts)).status).toBe(204);
		const limited = await handleVitalsRequest(request(payload()), opts);
		expect(limited.status).toBe(429);
		expect(limited.headers.get('cache-control')).toBe('no-store');
		expect(Number(limited.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
		expect(recorded).toHaveLength(2);

		resetQuotaLimiter();
		configureQuotaLimiter({
			mode: 'shared',
			adapter: {
				kind: 'deny-test',
				async consume() {
					return {
						allowed: false,
						remaining: 0,
						resetAt: Date.now() + 60_000,
						retryAfterSeconds: 42
					};
				}
			}
		});
		state.privateEnv.CAPABILITY_QUOTA_MODE = 'shared';
		const denied = await postVitals({ request: request(payload()) } as Parameters<
			typeof postVitals
		>[0]);
		expect(denied.status).toBe(429);
		expect(denied.headers.get('retry-after')).toBe('42');
		expect(await denied.text()).toBe('');
		expect(memorySink.snapshot()).toEqual([]);

		configureQuotaLimiter(undefined);
		const unbound = await postVitals({ request: request(payload()) } as Parameters<
			typeof postVitals
		>[0]);
		expect(unbound.status).toBe(503);
		expect(unbound.headers.get('cache-control')).toBe('no-store');
		expect(getVitalsSinkDispatcher()).toBeDefined();
	});
});
