import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	PERF_VITALS_DIAGNOSTIC_ENV,
	PERF_VITALS_ENABLED_ENV,
	PERF_VITALS_REPORT_ENABLED_ENV,
	PERF_VITALS_SAMPLE_RATE_ENV,
	VITALS_CONSENT_DATASET_KEY,
	VITALS_OPT_OUT_DATASET_KEY,
	VITALS_OPT_OUT_EVENT
} from '../src/lib/performance/index';
import {
	createVitalsSampler,
	isVitalsConsentGranted,
	parseVitalsSampleRate
} from '../src/lib/performance/consent';
import {
	MAX_VITALS_BATCH_EVENTS,
	VITALS_ENDPOINT,
	deliverVitalsBatch,
	isSafeVitalsEndpoint,
	resolveVitalsEndpoint,
	sanitizeVitalsDeliveryEvent
} from '../src/lib/performance/delivery';
import {
	createVitalsDiagnosticSnapshot,
	initVitalsDiagnostic
} from '../src/lib/performance/diagnostic';
import {
	initVitalsPipeline,
	initVitalsPipelineFromEnv,
	type VitalsPipelineOptions,
	type VitalsPipelineSession,
	type VitalsWindowLike
} from '../src/lib/performance/pipeline';
import {
	sanitizeVital,
	type MetricCallback,
	type SanitizedVital,
	type WebVitalsModule
} from '../src/lib/performance/vitals';

type VitalKey = 'LCP' | 'INP' | 'CLS';

interface FakeWebVitals {
	module: WebVitalsModule;
	emit: (name: VitalKey, metric: Record<string, unknown>) => void;
	count: (name: VitalKey) => number;
}

function createFakeWebVitals(): FakeWebVitals {
	const handlers: Record<VitalKey, MetricCallback[]> = { LCP: [], INP: [], CLS: [] };
	const module: WebVitalsModule = {
		onLCP(onReport) {
			handlers.LCP.push(onReport);
		},
		onINP(onReport) {
			handlers.INP.push(onReport);
		},
		onCLS(onReport) {
			handlers.CLS.push(onReport);
		}
	};
	return {
		module,
		emit(name, metric) {
			for (const callback of [...handlers[name]]) callback(metric);
		},
		count(name) {
			return handlers[name].length;
		}
	};
}

function rawMetric(name: VitalKey, overrides: Record<string, unknown> = {}) {
	const values: Record<VitalKey, number> = { LCP: 1800, INP: 120, CLS: 0.05 };
	return {
		name,
		value: values[name],
		rating: 'good',
		id: `v5-1712345678901-${name.length}`,
		navigationType: 'navigate',
		delta: values[name],
		entries: [{ name: 'https://app.example/private?token=SECRET', startTime: 10 }],
		navigationURL: 'https://app.example/dashboard?session=SECRET#frag',
		user_id: 'user-SECRET-123',
		...overrides
	};
}

function createFakeWindow() {
	const listeners = new Map<string, Set<(event: unknown) => void>>();
	const dispatched: unknown[] = [];
	const win = {
		doNotTrack: undefined as unknown,
		addEventListener(type: string, listener: (event: unknown) => void) {
			let set = listeners.get(type);
			if (!set) {
				set = new Set();
				listeners.set(type, set);
			}
			set.add(listener);
		},
		removeEventListener(type: string, listener: (event: unknown) => void) {
			listeners.get(type)?.delete(listener);
		},
		dispatchEvent(event: unknown) {
			dispatched.push(event);
			const type =
				typeof event === 'object' && event !== null
					? (event as { type?: unknown }).type
					: undefined;
			if (typeof type === 'string') {
				for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
			}
			return true;
		}
	};
	return {
		win: win as VitalsWindowLike,
		dispatched,
		listenerCount(type?: string) {
			if (type) return listeners.get(type)?.size ?? 0;
			let count = 0;
			for (const set of listeners.values()) count += set.size;
			return count;
		},
		emit(type: string, event: unknown = { type }) {
			for (const listener of [...(listeners.get(type) ?? [])]) listener(event);
		}
	};
}

const sessions: VitalsPipelineSession[] = [];

function track(session: VitalsPipelineSession): VitalsPipelineSession {
	sessions.push(session);
	return session;
}

function baseOptions(
	overrides: Partial<VitalsPipelineOptions> = {}
): VitalsPipelineOptions & { fake: FakeWebVitals } {
	const fake = createFakeWebVitals();
	const win = createFakeWindow();
	return {
		fake,
		enabled: true,
		reportEnabled: true,
		consent: true,
		sampleRate: 1,
		load: async () => fake.module,
		isSupported: () => true,
		window: win.win,
		document: { documentElement: { dataset: {} } },
		navigator: {},
		location: { origin: 'https://app.example' },
		routeId: () => '/guide',
		flushDelayMs: 0,
		fetchImpl: vi.fn(async () => new Response(null, { status: 204 })),
		...overrides
	};
}

afterEach(() => {
	for (const session of sessions.splice(0)) session.stop();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe('vitals consent, opt-out and default-off gates', () => {
	it('defaults off and makes zero requests, loads or listeners without explicit consent', async () => {
		const fetchSpy = vi.fn();
		const load = vi.fn(async () => createFakeWebVitals().module);
		for (const options of [
			{ enabled: false, reportEnabled: true, consent: true, sampleRate: 1, load },
			{ enabled: true, reportEnabled: true, consent: false, sampleRate: 1, load },
			{ enabled: true, reportEnabled: true, sampleRate: 1, load }
		]) {
			const fakeWindow = createFakeWindow();
			const session = track(
				initVitalsPipeline({
					...options,
					isSupported: () => true,
					window: fakeWindow.win,
					document: { documentElement: { dataset: {} } },
					navigator: {},
					location: { origin: 'https://app.example' },
					fetchImpl: fetchSpy
				})
			);
			await session.ready;
			expect(session.metrics()).toEqual([]);
			expect(session.stats().requests).toBe(0);
			expect(session.stats().network).toBe(false);
			expect(fakeWindow.listenerCount()).toBe(0);
		}
		const envOff = track(
			initVitalsPipelineFromEnv(
				{
					[PERF_VITALS_ENABLED_ENV]: 'false',
					[PERF_VITALS_REPORT_ENABLED_ENV]: 'true',
					[PERF_VITALS_SAMPLE_RATE_ENV]: '1'
				},
				{ load, isSupported: () => true, fetchImpl: fetchSpy, consent: true }
			)
		);
		await envOff.ready;
		expect(load).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('requires explicit consent via DOM attribute or callback and fails closed on GPC/DNT/opt-out', async () => {
		const fetchSpy = vi.fn();
		const fake = createFakeWebVitals();
		const load = vi.fn(async () => fake.module);
		const { win } = createFakeWindow();
		expect(
			isVitalsConsentGranted({
				navigator: {},
				window: win,
				document: { documentElement: { dataset: {} } }
			})
		).toBe(false);
		expect(
			isVitalsConsentGranted({
				navigator: {},
				window: win,
				document: {
					documentElement: { dataset: { [VITALS_CONSENT_DATASET_KEY]: 'granted' } }
				}
			})
		).toBe(true);
		expect(
			isVitalsConsentGranted({
				consent: true,
				navigator: { globalPrivacyControl: true }
			})
		).toBe(false);
		expect(isVitalsConsentGranted({ consent: true, navigator: { doNotTrack: '1' } })).toBe(false);
		expect(isVitalsConsentGranted({ consent: true, window: { doNotTrack: '1' } })).toBe(false);
		expect(
			isVitalsConsentGranted({
				consent: true,
				navigator: {},
				document: {
					documentElement: { dataset: { [VITALS_OPT_OUT_DATASET_KEY]: 'true' } }
				}
			})
		).toBe(false);
		expect(
			isVitalsConsentGranted({
				consent: true,
				navigator: {},
				isOptedOut: () => true
			})
		).toBe(false);
		expect(
			isVitalsConsentGranted({
				consent: true,
				navigator: {},
				isOptedOut: () => {
					throw new Error('probe failed');
				}
			})
		).toBe(false);

		for (const options of [
			{ consent: true, navigator: { globalPrivacyControl: true } },
			{ consent: true, navigator: { doNotTrack: '1' } },
			{ consent: true, window: { ...win, doNotTrack: '1' } },
			{ consent: true, navigator: {}, isOptedOut: () => true },
			{
				consent: true,
				navigator: {},
				document: {
					documentElement: { dataset: { [VITALS_OPT_OUT_DATASET_KEY]: 'true' } }
				}
			}
		]) {
			const fakeWindow = createFakeWindow();
			const session = track(
				initVitalsPipeline({
					enabled: true,
					reportEnabled: true,
					sampleRate: 1,
					load,
					isSupported: () => true,
					window: fakeWindow.win,
					document: { documentElement: { dataset: {} } },
					location: { origin: 'https://app.example' },
					fetchImpl: fetchSpy,
					...options
				})
			);
			await session.ready;
			expect(fakeWindow.listenerCount()).toBe(0);
		}
		expect(load).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();

		// DOM attribute consent is accepted.
		const fakeWindow = createFakeWindow();
		const consented = track(
			initVitalsPipeline({
				...baseOptions(),
				consent: undefined,
				window: fakeWindow.win,
				document: {
					documentElement: { dataset: { [VITALS_CONSENT_DATASET_KEY]: 'granted' } }
				},
				navigator: {},
				fetchImpl: fetchSpy,
				load
			})
		);
		await consented.ready;
		expect(fake.count('LCP')).toBe(1);
	});

	it('caps sample rate and never sends when sampled out', async () => {
		expect(parseVitalsSampleRate(undefined)).toBe(0.1);
		expect(parseVitalsSampleRate('')).toBe(0.1);
		expect(parseVitalsSampleRate('5')).toBe(1);
		expect(parseVitalsSampleRate('-1')).toBe(0);
		expect(parseVitalsSampleRate('0.25')).toBe(0.25);
		expect(parseVitalsSampleRate('abc')).toBe(0);
		expect(parseVitalsSampleRate(Number.POSITIVE_INFINITY)).toBe(0);
		const random = vi.fn(() => 0.99);
		const sampler = createVitalsSampler({ sampleRate: 0.5, random });
		expect(sampler.shouldSample()).toBe(false);
		expect(random).toHaveBeenCalledTimes(1);
		expect(createVitalsSampler({ sampleRate: 0 }).shouldSample()).toBe(false);
		expect(createVitalsSampler({ sampleRate: 1, random }).shouldSample()).toBe(true);

		for (const sampleRate of [0, 0.2]) {
			const fake = createFakeWebVitals();
			const fakeWindow = createFakeWindow();
			const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
			const session = track(
				initVitalsPipeline({
					...baseOptions(),
					sampleRate,
					random: () => 0.9,
					window: fakeWindow.win,
					fetchImpl: fetchSpy,
					load: async () => fake.module,
					routeId: () => '/'
				})
			);
			await session.ready;
			fake.emit('LCP', rawMetric('LCP'));
			expect(session.metrics()).toHaveLength(1);
			expect(fakeWindow.dispatched).toHaveLength(1);
			await session.flush();
			expect(fetchSpy).not.toHaveBeenCalled();
			expect(session.stats().requests).toBe(0);
			session.stop();
			sessions.pop();
		}
	});
});

describe('vitals pipeline lifecycle, sanitization and delivery', () => {
	it('dispatches sanitized starter:vital and sends only allowlisted fields with private fetch options', async () => {
		const fake = createFakeWebVitals();
		const fakeWindow = createFakeWindow();
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		const session = track(
			initVitalsPipeline({
				...baseOptions(),
				window: fakeWindow.win,
				fetchImpl: fetchSpy,
				load: async () => fake.module,
				routeId: () => '/apps/[slug]'
			})
		);
		await session.ready;
		fake.emit('LCP', rawMetric('LCP', { id: 'v5-safe-1' }));
		fake.emit('INP', rawMetric('INP', { id: 'v5-safe-2' }));
		fake.emit(
			'CLS',
			rawMetric('CLS', { id: 'v5-safe-3', value: 0.2, rating: 'needs-improvement' })
		);
		expect(fakeWindow.dispatched).toHaveLength(3);
		const event = fakeWindow.dispatched[0] as { type: string; detail: SanitizedVital };
		expect(event.type).toBe('starter:vital');
		expect(Object.keys(event.detail).sort()).toEqual([
			'id',
			'name',
			'navigationType',
			'rating',
			'value'
		]);
		expect(JSON.stringify(fakeWindow.dispatched)).not.toMatch(
			/SECRET|user_id|https?:\/\/|token|session=|\?/
		);
		await session.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit];
		expect(url).toBe(VITALS_ENDPOINT);
		expect(init.method).toBe('POST');
		expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
		expect(init.credentials).toBe('omit');
		expect(init.referrerPolicy).toBe('no-referrer');
		expect(init.cache).toBe('no-store');
		expect(init.mode).toBe('same-origin');
		expect(init.redirect).toBe('error');
		expect(init.keepalive).toBe(false);
		const body = JSON.parse(String(init.body)) as {
			version: number;
			events: Array<Record<string, unknown>>;
		};
		expect(body).toEqual({
			version: 1,
			events: [
				{
					name: 'LCP',
					value: 1800,
					rating: 'good',
					navigationType: 'navigate',
					routeId: '/apps/[slug]'
				},
				{
					name: 'INP',
					value: 120,
					rating: 'good',
					navigationType: 'navigate',
					routeId: '/apps/[slug]'
				},
				{
					name: 'CLS',
					value: 0.2,
					rating: 'needs-improvement',
					navigationType: 'navigate',
					routeId: '/apps/[slug]'
				}
			]
		});
		const serialized = String(init.body);
		expect(serialized).not.toMatch(/SECRET|https?:\/\/|token|session=|\?|user_id|v5-safe/);
		expect(session.stats()).toMatchObject({ accepted: 3, sent: 3, requests: 1 });
	});

	it('keeps the local starter:vital event and lifecycle working when reporting is disabled', async () => {
		const fake = createFakeWebVitals();
		const fakeWindow = createFakeWindow();
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		const session = track(
			initVitalsPipeline({
				...baseOptions(),
				reportEnabled: false,
				window: fakeWindow.win,
				fetchImpl: fetchSpy,
				load: async () => fake.module,
				routeId: () => '/guide'
			})
		);
		await session.ready;
		expect(fake.count('LCP')).toBe(1);
		expect(fakeWindow.listenerCount('pagehide')).toBe(1);
		fake.emit('LCP', rawMetric('LCP', { id: 'local-only-1' }));
		expect(fakeWindow.dispatched).toHaveLength(1);
		expect(fakeWindow.dispatched[0]).toMatchObject({
			type: 'starter:vital',
			detail: {
				name: 'LCP',
				value: 1800,
				rating: 'good',
				id: 'local-only-1',
				navigationType: 'navigate'
			}
		});
		expect(session.metrics()).toHaveLength(1);
		expect(session.stats()).toMatchObject({
			accepted: 1,
			queued: 0,
			sent: 0,
			requests: 0,
			network: false
		});
		await session.flush();
		fakeWindow.emit('pagehide', { type: 'pagehide' });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('drops invalid metrics, normalizes bad route IDs, dedupes in-memory and bounds ranges', async () => {
		expect(
			sanitizeVital({ name: 'LCP', value: 600_000, id: 'ok', navigationType: 'navigate' })
		).toMatchObject({ value: 600_000 });
		expect(sanitizeVital({ name: 'LCP', value: 600_001, id: 'ok' })).toBeUndefined();
		expect(sanitizeVital({ name: 'INP', value: 600_001, id: 'ok' })).toBeUndefined();
		expect(sanitizeVital({ name: 'CLS', value: 1001, id: 'ok' })).toBeUndefined();
		expect(sanitizeVital({ name: 'CLS', value: 1000, id: 'ok' })).toMatchObject({ value: 1000 });
		expect(sanitizeVital({ name: 'LCP' })).toBeUndefined();
		expect(sanitizeVital({ name: 'FCP', value: 10 })).toBeUndefined();
		expect(sanitizeVital({ name: 'LCP', value: Number.NaN, id: 'ok' })).toBeUndefined();
		expect(
			sanitizeVital({ name: 'LCP', value: Number.POSITIVE_INFINITY, id: 'ok' })
		).toBeUndefined();
		expect(sanitizeVital({ name: 'LCP', value: -1, id: 'ok' })).toBeUndefined();

		const fake = createFakeWebVitals();
		const fakeWindow = createFakeWindow();
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		let route = '/dashboard?token=SECRET';
		const session = track(
			initVitalsPipeline({
				...baseOptions(),
				window: fakeWindow.win,
				fetchImpl: fetchSpy,
				load: async () => fake.module,
				routeId: () => route
			})
		);
		await session.ready;
		fake.emit('LCP', rawMetric('LCP', { name: 'FCP' }));
		fake.emit('LCP', rawMetric('LCP', { value: Number.NaN }));
		fake.emit('LCP', rawMetric('LCP', { value: -1 }));
		fake.emit('LCP', rawMetric('LCP', { value: 600_001 }));
		fake.emit('INP', rawMetric('INP', { value: Number.NaN }));
		expect(session.metrics()).toEqual([]);
		expect(fakeWindow.dispatched).toEqual([]);
		await session.flush();
		expect(fetchSpy).not.toHaveBeenCalled();

		fake.emit('LCP', rawMetric('LCP', { id: 'dup-1' }));
		fake.emit('LCP', rawMetric('LCP', { id: 'dup-1' }));
		expect(session.metrics()).toHaveLength(1);
		expect(session.stats().dropped).toBe(1);
		await session.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const firstBody = JSON.parse(
			String((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body)
		) as {
			events: Array<{ routeId: string }>;
		};
		expect(firstBody.events[0]?.routeId).toBe('(unmatched)');

		route = '/apps/[slug]';
		fake.emit('INP', rawMetric('INP', { id: 'dup-1' }));
		expect(session.metrics()).toHaveLength(2);
		await session.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(2);
	});

	it('handles repeated init, SPA flush, pagehide keepalive, bfcache pageshow and unmount cleanup', async () => {
		const first = createFakeWebVitals();
		const second = createFakeWebVitals();
		const fakeWindow = createFakeWindow();
		let loadCount = 0;
		const load = vi.fn(async () => {
			loadCount += 1;
			return loadCount === 1 ? first.module : second.module;
		});
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		const options = baseOptions({
			window: fakeWindow.win,
			fetchImpl: fetchSpy,
			load,
			routeId: () => '/'
		});
		const a = track(initVitalsPipeline(options));
		await a.ready;
		const b = initVitalsPipeline(options);
		expect(b).toBe(a);
		await b.ready;
		expect(load).toHaveBeenCalledTimes(1);
		expect(fakeWindow.listenerCount('pagehide')).toBe(1);
		expect(fakeWindow.listenerCount('pageshow')).toBe(1);
		expect(fakeWindow.listenerCount(VITALS_OPT_OUT_EVENT)).toBe(1);

		first.emit('LCP', rawMetric('LCP', { id: 'life-1' }));
		fakeWindow.emit('pagehide', { type: 'pagehide' });
		await a.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const pageHideInit = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
		expect(pageHideInit.keepalive).toBe(true);

		fakeWindow.emit('pageshow', { type: 'pageshow', persisted: true });
		expect(fakeWindow.listenerCount('pagehide')).toBe(1);
		expect(fakeWindow.listenerCount('pageshow')).toBe(1);
		first.emit('INP', rawMetric('INP', { id: 'life-2' }));
		await a.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(2);

		first.emit('CLS', rawMetric('CLS', { id: 'life-3', value: 0.05 }));
		a.stop();
		expect(fakeWindow.listenerCount()).toBe(0);
		await a.flush();
		expect(fetchSpy).toHaveBeenCalledTimes(3);
		const stopInit = (fetchSpy.mock.calls[2] as unknown as [string, RequestInit])[1];
		expect(stopInit.keepalive).toBe(true);
		first.emit('LCP', rawMetric('LCP', { id: 'late' }));
		expect(a.metrics()).toHaveLength(3);
		const c = track(initVitalsPipeline({ ...options, load: async () => second.module }));
		expect(c).not.toBe(a);
		await c.ready;
		expect(load).toHaveBeenCalledTimes(1);
		expect(second.count('LCP')).toBe(1);
		// A fresh page session has fresh in-memory dedupe and repeats the same metric id.
		second.emit('LCP', rawMetric('LCP', { id: 'life-1' }));
		expect(c.metrics()).toHaveLength(1);
		expect(c.metrics()[0]?.id).toBe('life-1');
	});

	it('opt-out clears pending metrics, removes listeners and blocks later requests', async () => {
		const fake = createFakeWebVitals();
		const fakeWindow = createFakeWindow();
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		const session = track(
			initVitalsPipeline({
				...baseOptions(),
				window: fakeWindow.win,
				fetchImpl: fetchSpy,
				load: async () => fake.module,
				routeId: () => '/'
			})
		);
		await session.ready;
		fake.emit('LCP', rawMetric('LCP', { id: 'opt-1' }));
		expect(session.stats().queued).toBe(1);
		session.optOut();
		expect(fakeWindow.listenerCount()).toBe(0);
		expect(session.stats().queued).toBe(0);
		expect(session.stats().network).toBe(false);
		await session.flush();
		expect(fetchSpy).not.toHaveBeenCalled();
		fake.emit('INP', rawMetric('INP', { id: 'opt-2' }));
		expect(session.metrics()).toHaveLength(1);

		const fake2 = createFakeWebVitals();
		const fakeWindow2 = createFakeWindow();
		const fetch2 = vi.fn(async () => new Response(null, { status: 204 }));
		const second = track(
			initVitalsPipeline({
				...baseOptions(),
				window: fakeWindow2.win,
				fetchImpl: fetch2,
				load: async () => fake2.module,
				routeId: () => '/'
			})
		);
		await second.ready;
		fake2.emit('LCP', rawMetric('LCP', { id: 'evt-1' }));
		fakeWindow2.win.dispatchEvent?.({ type: VITALS_OPT_OUT_EVENT });
		expect(fakeWindow2.listenerCount()).toBe(0);
		await second.flush();
		expect(fetch2).not.toHaveBeenCalled();
	});

	it('bounds the queue, isolates failures and rejects non-relative endpoints', async () => {
		const fake = createFakeWebVitals();
		const fakeWindow = createFakeWindow();
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		const session = track(
			initVitalsPipeline({
				...baseOptions(),
				window: fakeWindow.win,
				fetchImpl: fetchSpy,
				load: async () => fake.module,
				maxQueue: 2,
				batchSize: 10,
				routeId: () => '/'
			})
		);
		await session.ready;
		fake.emit('LCP', rawMetric('LCP', { id: 'q-1' }));
		fake.emit('INP', rawMetric('INP', { id: 'q-2' }));
		fake.emit('CLS', rawMetric('CLS', { id: 'q-3' }));
		expect(session.stats()).toMatchObject({ accepted: 3, queued: 2, dropped: 1 });
		await session.flush();
		const body = JSON.parse(
			String((fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1].body)
		) as {
			events: Array<{ name: string }>;
		};
		expect(body.events.map((event) => event.name)).toEqual(['LCP', 'INP']);
		session.stop();

		const failingFake = createFakeWebVitals();
		const errors: unknown[] = [];
		const failing = track(
			initVitalsPipeline({
				...baseOptions(),
				load: async () => failingFake.module,
				fetchImpl: vi.fn(async () => {
					throw new Error('network down');
				}),
				onError: (error) => {
					errors.push(error);
					throw new Error('sink failed');
				},
				onMetric: () => {
					throw new Error('metric callback failed');
				},
				routeId: () => '/'
			})
		);
		await failing.ready;
		expect(() => failingFake.emit('LCP', rawMetric('LCP', { id: 'fail-1' }))).not.toThrow();
		await expect(failing.flush()).resolves.toBeUndefined();
		expect(failing.stats().dropped).toBeGreaterThanOrEqual(1);
		expect(errors.length).toBeGreaterThanOrEqual(1);
		failing.stop();

		const badFetch = vi.fn();
		const badSession = track(
			initVitalsPipeline({
				...baseOptions(),
				fetchImpl: badFetch,
				endpoint: 'https://evil.example/collect',
				routeId: () => '/'
			})
		);
		await badSession.ready;
		expect(badSession.stats().network).toBe(false);
		await badSession.flush();
		expect(badFetch).not.toHaveBeenCalled();
		badSession.stop();
	});

	it('contains loader and invalid-module failures without throwing', async () => {
		const errors: unknown[] = [];
		const failed = track(
			initVitalsPipeline({
				...baseOptions(),
				load: async () => {
					throw new Error('chunk failed');
				},
				onError: (error) => errors.push(error),
				routeId: () => '/'
			})
		);
		await expect(failed.ready).resolves.toBeUndefined();
		expect(errors).toHaveLength(1);
		failed.stop();
		const invalid = track(
			initVitalsPipeline({
				...baseOptions(),
				load: async () => ({ onLCP: 'not-a-function' }),
				onError: (error) => errors.push(error),
				routeId: () => '/'
			})
		);
		await invalid.ready;
		expect(errors).toHaveLength(2);
	});
});

describe('vitals delivery module isolation', () => {
	const event = {
		name: 'LCP',
		value: 1800,
		rating: 'good',
		navigationType: 'navigate',
		routeId: '/'
	} as const;

	it('validates endpoints strictly and enforces same-origin resolution', async () => {
		expect(isSafeVitalsEndpoint('/api/vitals')).toBe(true);
		for (const bad of [
			'https://evil.example/collect',
			'//evil.example/collect',
			'/api/vitals?token=1',
			'/api/vitals#frag',
			'api/vitals',
			'/api\\vitals',
			''
		]) {
			expect(isSafeVitalsEndpoint(bad)).toBe(false);
		}
		expect(resolveVitalsEndpoint('/api/vitals', 'https://app.example')).toBe('/api/vitals');
		expect(
			resolveVitalsEndpoint('https://evil.example/api/vitals', 'https://app.example')
		).toBeUndefined();
		expect(resolveVitalsEndpoint('/api/vitals', 'javascript:alert(1)')).toBeUndefined();
		const fetchSpy = vi.fn();
		await expect(deliverVitalsBatch({ events: [], fetchImpl: fetchSpy })).resolves.toMatchObject({
			delivered: false,
			reason: 'no_events'
		});
		await expect(
			deliverVitalsBatch({ events: [event], endpoint: 'https://evil.example', fetchImpl: fetchSpy })
		).resolves.toMatchObject({ delivered: false, reason: 'invalid_endpoint' });
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('drops invalid events, caps batch size and reports fetch failures without throwing', async () => {
		expect(
			sanitizeVitalsDeliveryEvent({
				...event,
				name: 'FCP',
				navigationURL: 'https://app.example/?token=SECRET',
				user_id: 'SECRET'
			})
		).toBeUndefined();
		expect(
			sanitizeVitalsDeliveryEvent({ ...event, routeId: '/apps/[slug]?query=1' })
		).toBeUndefined();
		expect(sanitizeVitalsDeliveryEvent(event)).toEqual(event);
		const fetchSpy = vi.fn(async () => new Response(null, { status: 204 }));
		await expect(
			deliverVitalsBatch({ events: [{ ...event, value: -1 }], fetchImpl: fetchSpy })
		).resolves.toMatchObject({ delivered: false, reason: 'invalid_events' });
		expect(fetchSpy).not.toHaveBeenCalled();
		const many = Array.from({ length: 15 }, (_, index) => ({ ...event, value: index + 1 }));
		const result = await deliverVitalsBatch({ events: many, fetchImpl: fetchSpy });
		expect(result).toMatchObject({ delivered: true, eventCount: MAX_VITALS_BATCH_EVENTS });
		expect(fetchSpy).toHaveBeenCalledTimes(1);
		const init = (fetchSpy.mock.calls[0] as unknown as [string, RequestInit])[1];
		expect(init.credentials).toBe('omit');
		expect(init.referrerPolicy).toBe('no-referrer');
		const body = JSON.parse(String(init.body)) as { events: unknown[] };
		expect(body.events).toHaveLength(MAX_VITALS_BATCH_EVENTS);

		await expect(
			deliverVitalsBatch({
				events: [event],
				fetchImpl: vi.fn(async () => new Response(null, { status: 403 }))
			})
		).resolves.toMatchObject({ delivered: false, reason: 'response_error', status: 403 });
		await expect(
			deliverVitalsBatch({
				events: [event],
				fetchImpl: vi.fn(async () => {
					throw new Error('offline');
				})
			})
		).resolves.toMatchObject({ delivered: false, reason: 'failed' });
	});
});

describe('dev-only vitals diagnostic', () => {
	it('is inert outside dev and exposes only build/update/viewport in dev', () => {
		const diagnosticInput = {
			build: '1.0.0',
			update: 'current',
			width: 390.4,
			height: 844,
			devicePixelRatio: 3,
			session: 'SECRET',
			user: 'SECRET'
		};
		const snapshot = createVitalsDiagnosticSnapshot(diagnosticInput);
		expect(snapshot).toEqual({
			build: '1.0.0',
			update: 'current',
			viewport: { width: 390, height: 844, devicePixelRatio: 3 }
		});
		expect(Object.keys(snapshot).sort()).toEqual(['build', 'update', 'viewport']);
		expect(JSON.stringify(snapshot)).not.toMatch(/SECRET|session|user/);
		expect(
			createVitalsDiagnosticSnapshot({
				build: 'bad build!',
				update: 'other',
				width: 999_999,
				height: -1,
				devicePixelRatio: 999
			})
		).toEqual({
			build: 'unknown',
			update: 'unknown',
			viewport: { width: 65_535, height: 0, devicePixelRatio: 16 }
		});

		const fakeWindow = createFakeWindow();
		Object.assign(fakeWindow.win, {
			innerWidth: 1024,
			innerHeight: 768,
			devicePixelRatio: 2
		});
		const env = { [PERF_VITALS_DIAGNOSTIC_ENV]: 'true' };
		const callbacks: unknown[] = [];
		const production = initVitalsDiagnostic({
			dev: false,
			env,
			buildId: '1.0.0',
			update: 'current',
			window: fakeWindow.win,
			onSnapshot: (value) => callbacks.push(value)
		});
		expect(production.snapshot()).toBeUndefined();
		expect(fakeWindow.listenerCount('resize')).toBe(0);
		production.stop();
		expect(() => fakeWindow.emit('resize', { type: 'resize' })).not.toThrow();
		expect(callbacks).toHaveLength(0);

		const flagOff = initVitalsDiagnostic({
			dev: true,
			env: { [PERF_VITALS_DIAGNOSTIC_ENV]: 'false' },
			window: fakeWindow.win
		});
		expect(flagOff.snapshot()).toBeUndefined();
		expect(fakeWindow.listenerCount('resize')).toBe(0);

		const dev = initVitalsDiagnostic({
			dev: true,
			env,
			buildId: '1.0.0',
			update: () => 'available',
			window: fakeWindow.win,
			onSnapshot: (value) => callbacks.push(value)
		});
		expect(fakeWindow.listenerCount('resize')).toBe(1);
		expect(dev.snapshot()).toEqual({
			build: '1.0.0',
			update: 'available',
			viewport: { width: 1024, height: 768, devicePixelRatio: 2 }
		});
		fakeWindow.emit('resize', { type: 'resize' });
		expect(callbacks).toHaveLength(1);
		expect(JSON.stringify(dev.snapshot())).not.toMatch(/cookie|session|user|token/i);
		dev.stop();
		expect(fakeWindow.listenerCount('resize')).toBe(0);
		expect(dev.snapshot()).toBeUndefined();
		dev.stop();
	});
});
