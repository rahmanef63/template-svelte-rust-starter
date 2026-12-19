import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	PERF_VITALS_ENABLED_ENV,
	initWebVitals,
	initWebVitalsFromEnv,
	isPerfVitalsEnabled,
	sanitizeVital,
	type InitWebVitalsOptions,
	type MetricCallback,
	type SanitizedVital,
	type WebVitalsModule,
	type WebVitalsSession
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
		entries: [
			{
				name: 'https://app.example/private?token=secret',
				entryType: 'largest-contentful-paint',
				startTime: 10,
				duration: 0
			}
		],
		navigationURL: 'https://app.example/dashboard?session=SECRET#frag',
		...overrides
	};
}

const sessions: WebVitalsSession[] = [];

function startVitals(options: InitWebVitalsOptions): WebVitalsSession {
	const session = initWebVitals(options);
	sessions.push(session);
	return session;
}

function startVitalsFromEnv(
	env: Readonly<Record<string, string | undefined>>,
	options: Omit<InitWebVitalsOptions, 'enabled'>
): WebVitalsSession {
	const session = initWebVitalsFromEnv(env, options);
	sessions.push(session);
	return session;
}

afterEach(() => {
	for (const session of sessions.splice(0)) session.stop();
	vi.restoreAllMocks();
});

describe('opt-in web vitals wrapper', () => {
	it('does not load web-vitals or call fetch when disabled, unsupported or throwing the guard', async () => {
		const fake = createFakeWebVitals();
		const load = vi.fn(async () => fake.module);
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const disabled = startVitals({ load });
		await disabled.ready;
		const envOff = startVitalsFromEnv(
			{ [PERF_VITALS_ENABLED_ENV]: 'false' },
			{ load, isSupported: () => true }
		);
		await envOff.ready;
		const unsupported = startVitals({ enabled: true, load, isSupported: () => false });
		await unsupported.ready;
		const guardThrows = startVitals({
			enabled: true,
			load,
			isSupported: () => {
				throw new Error('capability probe failed');
			}
		});
		await guardThrows.ready;
		expect(disabled.metrics()).toEqual([]);
		expect(envOff.metrics()).toEqual([]);
		expect(load).not.toHaveBeenCalled();
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('reports sanitized LCP, INP and CLS through an injected callback without network calls', async () => {
		const fake = createFakeWebVitals();
		const reported: SanitizedVital[] = [];
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		const session = startVitals({
			enabled: true,
			load: async () => fake.module,
			isSupported: () => true,
			report: (metric) => reported.push(metric)
		});
		await session.ready;
		expect(fake.count('LCP')).toBe(1);
		expect(fake.count('INP')).toBe(1);
		expect(fake.count('CLS')).toBe(1);
		fake.emit('LCP', rawMetric('LCP', { id: 'v5-1-2' }));
		fake.emit('INP', rawMetric('INP', { id: 'v5-2-3', navigationType: 'reload' }));
		fake.emit('CLS', rawMetric('CLS', { id: 'v5-3-4', value: 0.12, rating: 'needs-improvement' }));
		expect(reported).toEqual([
			{ name: 'LCP', value: 1800, rating: 'good', id: 'v5-1-2', navigationType: 'navigate' },
			{ name: 'INP', value: 120, rating: 'good', id: 'v5-2-3', navigationType: 'reload' },
			{
				name: 'CLS',
				value: 0.12,
				rating: 'needs-improvement',
				id: 'v5-3-4',
				navigationType: 'navigate'
			}
		]);
		for (const metric of reported) {
			expect(Object.keys(metric).sort()).toEqual([
				'id',
				'name',
				'navigationType',
				'rating',
				'value'
			]);
		}
		const serialized = JSON.stringify(reported);
		expect(serialized).not.toMatch(/secret|SECRET|https?:\/\/|token|session=|\?/);
		expect(session.metrics()).toEqual(reported);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('drops invalid metrics and replaces unsafe ids, ratings and navigation types', () => {
		expect(sanitizeVital(null)).toBeUndefined();
		expect(sanitizeVital({ name: 'FCP', value: 10 })).toBeUndefined();
		expect(sanitizeVital({ name: 'LCP', value: Number.NaN, id: 'v5-1-2' })).toBeUndefined();
		expect(sanitizeVital({ name: 'LCP', value: -1, id: 'v5-1-2' })).toBeUndefined();
		const sanitized = sanitizeVital({
			name: 'INP',
			value: 650,
			rating: 'great',
			id: 'https://app.example/?token=secret',
			navigationType: 'custom',
			entries: [{ name: 'https://app.example/?token=secret' }],
			navigationURL: 'https://app.example/?token=secret',
			user_id: 'u-123'
		});
		expect(sanitized).toEqual({
			name: 'INP',
			value: 650,
			rating: 'poor',
			id: 'unknown',
			navigationType: 'unknown'
		});
		expect(sanitized ? Object.isFrozen(sanitized) : false).toBe(true);
		expect(JSON.stringify(sanitized)).not.toMatch(/secret|https?:\/\/|token|u-123/);
		expect(
			sanitizeVital({ name: 'LCP', value: 5000, id: 'v5-1-2', navigationType: 'reload' })
		).toEqual({ name: 'LCP', value: 5000, rating: 'poor', id: 'v5-1-2', navigationType: 'reload' });
		expect(
			sanitizeVital({ name: 'LCP', value: 1000, rating: 'needs-improvement', id: 'v5-1-2' })
		).toEqual({
			name: 'LCP',
			value: 1000,
			rating: 'needs-improvement',
			id: 'v5-1-2',
			navigationType: 'unknown'
		});
	});

	it('keeps one active session across repeated init and ignores reports after stop', async () => {
		const first = createFakeWebVitals();
		const second = createFakeWebVitals();
		let loadCount = 0;
		const load = vi.fn(async () => {
			loadCount += 1;
			return loadCount === 1 ? first.module : second.module;
		});
		const reported: SanitizedVital[] = [];
		const options = { enabled: true, load, isSupported: () => true };
		const a = startVitals({ ...options, report: (metric) => reported.push(metric) });
		await a.ready;
		const b = startVitals({ ...options, report: () => {} });
		expect(b).toBe(a);
		await b.ready;
		expect(load).toHaveBeenCalledTimes(1);
		expect(first.count('LCP')).toBe(1);
		expect(second.count('LCP')).toBe(0);
		first.emit('LCP', rawMetric('LCP', { id: 'v5-1-1' }));
		expect(reported).toHaveLength(1);
		a.stop();
		a.stop();
		first.emit('LCP', rawMetric('LCP', { id: 'v5-1-2' }));
		expect(reported).toHaveLength(1);
		const c = startVitals({ ...options, report: (metric) => reported.push(metric) });
		expect(c).not.toBe(a);
		await c.ready;
		expect(load).toHaveBeenCalledTimes(2);
		first.emit('CLS', rawMetric('CLS', { id: 'v5-1-3' }));
		second.emit('CLS', rawMetric('CLS', { id: 'v5-2-1' }));
		expect(reported).toHaveLength(2);
		expect(reported[1]?.id).toBe('v5-2-1');
	});

	it('does not register metrics when stopped before the dynamic import resolves', async () => {
		const fake = createFakeWebVitals();
		let resolveLoader: (value: WebVitalsModule) => void = () => {};
		const loaderPromise = new Promise<unknown>((resolve) => {
			resolveLoader = resolve;
		});
		const load = vi.fn(() => loaderPromise);
		const reported: SanitizedVital[] = [];
		const session = startVitals({
			enabled: true,
			load,
			isSupported: () => true,
			report: (metric) => reported.push(metric)
		});
		session.stop();
		resolveLoader(fake.module);
		await session.ready;
		expect(load).not.toHaveBeenCalled();
		expect(fake.count('LCP')).toBe(0);
		fake.emit('LCP', rawMetric('LCP'));
		expect(reported).toHaveLength(0);
	});

	it('keeps default metrics in memory and enables only from the public env flag', async () => {
		const fake = createFakeWebVitals();
		const fetchSpy = vi.spyOn(globalThis, 'fetch');
		expect(isPerfVitalsEnabled('true')).toBe(true);
		expect(isPerfVitalsEnabled('1')).toBe(false);
		expect(isPerfVitalsEnabled(undefined)).toBe(false);
		const session = startVitalsFromEnv(
			{ [PERF_VITALS_ENABLED_ENV]: 'true' },
			{ load: async () => fake.module, isSupported: () => true }
		);
		await session.ready;
		fake.emit('CLS', rawMetric('CLS', { value: 0.2, rating: 'needs-improvement' }));
		expect(session.metrics()).toEqual([
			{
				name: 'CLS',
				value: 0.2,
				rating: 'needs-improvement',
				id: 'v5-1712345678901-3',
				navigationType: 'navigate'
			}
		]);
		expect(fetchSpy).not.toHaveBeenCalled();
	});

	it('contains loader, module, callback and reporter errors', async () => {
		const errors: unknown[] = [];
		const onError = (error: unknown) => {
			errors.push(error);
		};
		const loadFailed = startVitals({
			enabled: true,
			isSupported: () => true,
			load: async () => {
				throw new Error('chunk load failed');
			},
			onError
		});
		await expect(loadFailed.ready).resolves.toBeUndefined();
		expect(errors).toHaveLength(1);
		expect(errors[0]).toBeInstanceOf(Error);
		loadFailed.stop();

		const invalid = startVitals({
			enabled: true,
			isSupported: () => true,
			load: async () => ({ onLCP: 'nope' }),
			onError
		});
		await invalid.ready;
		expect(errors).toHaveLength(2);
		invalid.stop();

		const fake = createFakeWebVitals();
		const reporterError = new Error('reporter exploded');
		const reporterFails = startVitals({
			enabled: true,
			isSupported: () => true,
			load: async () => fake.module,
			report: () => {
				throw reporterError;
			},
			onError
		});
		await reporterFails.ready;
		expect(() => fake.emit('LCP', rawMetric('LCP'))).not.toThrow();
		expect(errors[2]).toBe(reporterError);
		expect(reporterFails.metrics()).toHaveLength(1);
		reporterFails.stop();

		const fakeSink = createFakeWebVitals();
		const sinkThrows = startVitals({
			enabled: true,
			isSupported: () => true,
			load: async () => fakeSink.module,
			report: () => {
				throw new Error('boom');
			},
			onError: () => {
				throw new Error('sink failed');
			}
		});
		await sinkThrows.ready;
		expect(() => fakeSink.emit('INP', rawMetric('INP'))).not.toThrow();
		sinkThrows.stop();

		const syncFail = startVitals({
			enabled: true,
			isSupported: () => true,
			load: () => {
				throw new Error('sync loader');
			},
			onError
		});
		await syncFail.ready;
		expect(errors).toHaveLength(4);
		expect(errors[3]).toBeInstanceOf(Error);
	});
});

interface Budgets {
	landingKib: number;
	dashboardKib: number;
}

interface BudgetOptions {
	help: boolean;
	verbose: boolean;
	json: boolean;
	root: string;
	budgets: Budgets;
}

interface RouteResult {
	path: string;
	kind: 'landing' | 'dashboard';
	optional?: boolean;
	status?: 'ok' | 'skipped' | 'error';
	transferBytes?: number;
	encodedBytes?: number;
	reason?: string;
	resources?: Array<{
		path: string;
		transferBytes: number;
		encodedBytes: number;
		decodedBytes: number;
	}>;
	finalUrl?: string;
	redirected?: boolean;
}

interface RouteEvaluation {
	outcome: 'pass' | 'fail' | 'skipped' | 'error';
	actualBytes: number;
	budgetKib: number;
	budgetBytes: number;
	exceededBy: number;
	reason?: string;
}

interface BudgetModule {
	KIB: number;
	DEFAULT_LANDING_BUDGET_KIB: number;
	DEFAULT_DASHBOARD_BUDGET_KIB: number;
	BUDGET_ENV: { landing: string; dashboard: string };
	BUDGETED_ROUTES: ReadonlyArray<{
		path: string;
		kind: 'landing' | 'dashboard';
		optional: boolean;
	}>;
	resolveBudgetOptions: (
		argv?: string[],
		env?: Record<string, string | undefined>
	) => BudgetOptions;
	routeBudgetKib: (kind: string, budgets: Budgets) => number;
	routeBudgetBytes: (kind: string, budgets: Budgets) => number;
	formatKib: (bytes: number) => string;
	evaluateRouteResult: (result: RouteResult, budgets: Budgets) => RouteEvaluation;
	evaluateBudgetResults: (
		results: RouteResult[],
		budgets: Budgets
	) => {
		ok: boolean;
		failures: string[];
		evaluations: Array<{ result: RouteResult; evaluation: RouteEvaluation }>;
	};
	formatBudgetTable: (results: RouteResult[], budgets: Budgets) => string;
	formatBudgetReport: (
		results: RouteResult[],
		budgets: Budgets,
		options?: { verbose?: boolean }
	) => string;
}

interface LighthousePreset {
	ci: {
		collect: {
			numberOfRuns: number;
			url: string[];
			settings?: { onlyCategories?: string[] };
			startServerCommand?: string;
			startServerReadyPattern?: string;
			startServerReadyTimeout?: number;
		};
		assert: {
			assertions: Record<string, [string, { minScore: number }]>;
		};
		upload: { target: string; outputDir: string };
	};
}

interface LighthouseModule {
	DEFAULT_LHCI_ORIGIN: string;
	DEFAULT_LHCI_RUNS: number;
	LHCI_ROUTES: readonly string[];
	LAB_ASSERTIONS: { performance: number; accessibility: number; seo: number };
	LIGHTHOUSE_PRESET: LighthousePreset;
	createLighthousePreset: (options?: {
		origin?: string;
		numberOfRuns?: number;
		startServer?: boolean;
	}) => LighthousePreset;
	parseLighthouseArgs: (
		argv?: string[],
		env?: Record<string, string | undefined>
	) => {
		help: boolean;
		emit?: string;
		origin: string;
		numberOfRuns: number;
		startServer: boolean;
	};
}

async function loadScript<T>(name: string): Promise<T> {
	const url = new URL(`../scripts/${name}`, import.meta.url).href;
	return (await import(/* @vite-ignore */ url)) as T;
}

describe('per-route JS transfer budget script', () => {
	it('uses explicit landing and dashboard budgets with env and CLI overrides', async () => {
		const budget = await loadScript<BudgetModule>('perf-budget.mjs');
		expect(budget.KIB).toBe(1024);
		expect(budget.DEFAULT_LANDING_BUDGET_KIB).toBe(250);
		expect(budget.DEFAULT_DASHBOARD_BUDGET_KIB).toBe(350);
		expect(budget.BUDGETED_ROUTES.map((route) => [route.path, route.kind, route.optional])).toEqual(
			[
				['/', 'landing', false],
				['/guide', 'landing', true],
				['/apps/dashboard', 'dashboard', false]
			]
		);
		expect(budget.resolveBudgetOptions([], {}).budgets).toEqual({
			landingKib: 250,
			dashboardKib: 350
		});
		expect(
			budget.resolveBudgetOptions([], {
				PERF_BUDGET_LANDING_KIB: '220',
				PERF_BUDGET_DASHBOARD_KIB: '310'
			}).budgets
		).toEqual({ landingKib: 220, dashboardKib: 310 });
		expect(
			budget.resolveBudgetOptions(['--landing-kib', '200', '--dashboard-kib=300', '--verbose'], {
				PERF_BUDGET_LANDING_KIB: '220'
			})
		).toMatchObject({ verbose: true, budgets: { landingKib: 200, dashboardKib: 300 } });
		expect(budget.resolveBudgetOptions(['--landing-kib=210'], {}).budgets.landingKib).toBe(210);
		expect(() => budget.resolveBudgetOptions(['--landing-kib', '0'], {})).toThrow(/positive/);
		expect(() => budget.resolveBudgetOptions([], { PERF_BUDGET_DASHBOARD_KIB: 'abc' })).toThrow(
			/PERF_BUDGET_DASHBOARD_KIB/
		);
		expect(() => budget.resolveBudgetOptions(['--nope'], {})).toThrow(/Unknown argument/);
		expect(budget.resolveBudgetOptions(['--help'], {}).help).toBe(true);
		expect(budget.resolveBudgetOptions(['--root', 'tmp-build'], {}).root).toContain('tmp-build');
		expect(budget.resolveBudgetOptions([], { PERF_BUDGET_ROOT: '/tmp/isolated-build' }).root).toBe(
			'/tmp/isolated-build'
		);
	});

	it('compares measured bytes against the right budget and fails actionably', async () => {
		const budget = await loadScript<BudgetModule>('perf-budget.mjs');
		const budgets = { landingKib: 100, dashboardKib: 200 };
		expect(budget.routeBudgetBytes('landing', budgets)).toBe(102400);
		expect(budget.routeBudgetBytes('dashboard', budgets)).toBe(204800);
		expect(
			budget.evaluateRouteResult(
				{ path: '/', kind: 'landing', status: 'ok', transferBytes: 102400 },
				budgets
			).outcome
		).toBe('pass');
		expect(
			budget.evaluateRouteResult(
				{ path: '/apps/dashboard', kind: 'dashboard', status: 'ok', transferBytes: 204801 },
				budgets
			)
		).toMatchObject({
			outcome: 'fail',
			actualBytes: 204801,
			budgetKib: 200,
			budgetBytes: 204800,
			exceededBy: 1
		});
		const result = budget.evaluateBudgetResults(
			[
				{ path: '/', kind: 'landing', status: 'ok', transferBytes: 90000 },
				{
					path: '/guide',
					kind: 'landing',
					status: 'skipped',
					reason: 'HTTP 404 (/guide is not present in this build)'
				},
				{ path: '/apps/dashboard', kind: 'dashboard', status: 'ok', transferBytes: 204801 }
			],
			budgets
		);
		expect(result.ok).toBe(false);
		expect(result.failures).toHaveLength(1);
		expect(result.failures[0]).toContain('/apps/dashboard');
		expect(result.failures[0]).toContain('204801 B');
		expect(result.failures[0]).toContain('200 KiB');
		expect(result.failures[0]).toContain('204800 B');
		expect(result.failures[0]).toContain('PERF_BUDGET_DASHBOARD_KIB');
		const skippedOnly = budget.evaluateBudgetResults(
			[
				{ path: '/', kind: 'landing', status: 'ok', transferBytes: 1000 },
				{
					path: '/guide',
					kind: 'landing',
					status: 'skipped',
					reason: 'HTTP 404 (/guide is not present in this build)'
				}
			],
			budgets
		);
		expect(skippedOnly.ok).toBe(true);
		expect(skippedOnly.failures).toEqual([]);
		const errored = budget.evaluateBudgetResults(
			[
				{
					path: '/',
					kind: 'landing',
					status: 'error',
					reason: 'Expected HTTP 200, got 500'
				}
			],
			budgets
		);
		expect(errored.ok).toBe(false);
		expect(errored.failures[0]).toContain('PERF BUDGET ERROR');
		expect(errored.failures[0]).toContain('Expected HTTP 200, got 500');
	});

	it('prints a per-route landing vs dashboard table with actual bytes and skip notes', async () => {
		const budget = await loadScript<BudgetModule>('perf-budget.mjs');
		const budgets = { landingKib: 250, dashboardKib: 350 };
		const results: RouteResult[] = [
			{
				path: '/',
				kind: 'landing',
				status: 'ok',
				transferBytes: 123456,
				resources: [
					{
						path: '/_app/immutable/entry.js',
						transferBytes: 120000,
						encodedBytes: 100000,
						decodedBytes: 300000
					}
				]
			},
			{
				path: '/guide',
				kind: 'landing',
				status: 'skipped',
				reason: 'HTTP 404 (/guide is not present in this build)'
			},
			{ path: '/apps/dashboard', kind: 'dashboard', status: 'ok', transferBytes: 345678 }
		];
		expect(budget.formatKib(123456)).toBe('120.6 KiB');
		const table = budget.formatBudgetTable(results, budgets);
		expect(table).toContain('Route');
		expect(table).toContain('Kind');
		expect(table).toContain('JS transfer');
		expect(table).toContain('/apps/dashboard');
		expect(table).toContain('landing');
		expect(table).toContain('dashboard');
		expect(table).toContain('123456 B (120.6 KiB)');
		expect(table).toContain('345678 B (337.6 KiB)');
		expect(table).toContain('250 KiB (256000 B)');
		expect(table).toContain('350 KiB (358400 B)');
		expect(table).toContain('PASS');
		expect(table).toContain('SKIP');
		const report = budget.formatBudgetReport(results, budgets, { verbose: true });
		expect(report).toContain('Skipped /guide: HTTP 404');
		expect(report).toContain('/_app/immutable/entry.js');
		expect(report).toContain('PERF_BUDGET_LANDING_KIB');
		expect(report).toContain('PERF_BUDGET_DASHBOARD_KIB');
	});
});

describe('Lighthouse CI preset helper', () => {
	it('provides a lab Lighthouse CI preset with score assertions for public indexable pages', async () => {
		const lhci = await loadScript<LighthouseModule>('perf-lighthouse.mjs');
		const preset = lhci.LIGHTHOUSE_PRESET;
		const collect = preset.ci.collect;
		expect(collect.url).toEqual(['http://127.0.0.1:4173/', 'http://127.0.0.1:4173/guide']);
		expect(collect.numberOfRuns).toBe(3);
		expect(collect.settings?.onlyCategories).toEqual(['performance', 'accessibility', 'seo']);
		expect(collect.startServerCommand).toContain('PUBLIC_SITE_URL=http://127.0.0.1:4173');
		expect(collect.startServerCommand).toContain('PUBLIC_SEO_INDEXABLE=true');
		expect(collect.startServerCommand).toContain('ORIGIN=http://127.0.0.1:4173');
		expect(collect.startServerCommand).toContain('node build');
		expect(collect.startServerCommand).not.toContain('bun run build');
		expect(collect.startServerReadyPattern).toBe('Listening on');
		expect(preset.ci.assert.assertions).toEqual({
			'categories:performance': ['error', { minScore: 0.9 }],
			'categories:accessibility': ['error', { minScore: 0.95 }],
			'categories:seo': ['error', { minScore: 0.95 }]
		});
		expect(preset.ci.upload).toEqual({
			target: 'filesystem',
			outputDir: 'test-results/lhci'
		});
		expect(JSON.stringify(preset)).not.toMatch(/token|secret|password|temporary-public-storage/i);
	});

	it('supports origin/runs overrides and external-server mode without starting a server', async () => {
		const lhci = await loadScript<LighthouseModule>('perf-lighthouse.mjs');
		const external = lhci.createLighthousePreset({
			origin: 'https://starter.example',
			numberOfRuns: 5,
			startServer: false
		});
		expect(external.ci.collect.url).toEqual([
			'https://starter.example/',
			'https://starter.example/guide'
		]);
		expect(external.ci.collect.numberOfRuns).toBe(5);
		expect(external.ci.collect.startServerCommand).toBeUndefined();
		expect(external.ci.collect.startServerReadyPattern).toBeUndefined();
		const local = lhci.createLighthousePreset({
			origin: 'http://127.0.0.1:4188/',
			numberOfRuns: 1
		});
		expect(local.ci.collect.url).toEqual(['http://127.0.0.1:4188/', 'http://127.0.0.1:4188/guide']);
		expect(local.ci.collect.startServerCommand).toContain('PORT=4188');
		expect(local.ci.collect.startServerCommand).toContain('ORIGIN=http://127.0.0.1:4188');
		expect(() => lhci.createLighthousePreset({ origin: 'http://example.com' })).toThrow(
			/HTTPS|loopback/
		);
		expect(() => lhci.createLighthousePreset({ origin: 'http://127.0.0.1:4173/path' })).toThrow(
			/Origin must be an http/
		);
		expect(() => lhci.createLighthousePreset({ origin: 'https://127.0.0.1:4173' })).toThrow(
			/local http/
		);
		expect(() => lhci.createLighthousePreset({ numberOfRuns: 0 })).toThrow(/positive integer/);
	});

	it('parses Lighthouse helper arguments and environment overrides', async () => {
		const lhci = await loadScript<LighthouseModule>('perf-lighthouse.mjs');
		expect(lhci.parseLighthouseArgs([], {})).toMatchObject({
			help: false,
			origin: 'http://127.0.0.1:4173',
			numberOfRuns: 3,
			startServer: true
		});
		expect(
			lhci.parseLighthouseArgs(
				[
					'--origin',
					'http://127.0.0.1:4188',
					'--runs=5',
					'--no-start-server',
					'--emit',
					'lighthouserc.json'
				],
				{}
			)
		).toMatchObject({
			origin: 'http://127.0.0.1:4188',
			numberOfRuns: 5,
			startServer: false,
			emit: 'lighthouserc.json'
		});
		expect(
			lhci.parseLighthouseArgs([], {
				PERF_LHCI_ORIGIN: 'http://127.0.0.1:4190/',
				PERF_LHCI_RUNS: '2'
			})
		).toMatchObject({ origin: 'http://127.0.0.1:4190', numberOfRuns: 2 });
		expect(() => lhci.parseLighthouseArgs(['--runs', '0'], {})).toThrow(/positive integer/);
		expect(() => lhci.parseLighthouseArgs(['--bogus'], {})).toThrow(/Unknown argument/);
		expect(() => lhci.parseLighthouseArgs([], { PERF_LHCI_RUNS: 'x' })).toThrow(/positive integer/);
		expect(lhci.parseLighthouseArgs(['--help'], {}).help).toBe(true);
	});
});
