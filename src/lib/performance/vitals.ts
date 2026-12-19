export const VITAL_NAMES = ['LCP', 'INP', 'CLS'] as const;
export type VitalName = (typeof VITAL_NAMES)[number];
export const VITAL_RATINGS = ['good', 'needs-improvement', 'poor'] as const;
export type VitalRating = (typeof VITAL_RATINGS)[number];
export const VITAL_NAVIGATION_TYPES = [
	'navigate',
	'reload',
	'back-forward',
	'back-forward-cache',
	'prerender',
	'restore',
	'soft-navigation',
	'unknown'
] as const;
export type VitalNavigationType = (typeof VITAL_NAVIGATION_TYPES)[number];

export interface SanitizedVital {
	readonly name: VitalName;
	readonly value: number;
	readonly rating: VitalRating;
	readonly id: string;
	readonly navigationType: VitalNavigationType;
}

export type VitalReporter = (metric: SanitizedVital) => void;
export type MetricCallback = (metric: unknown) => void;
export type WebVitalsLoader = () => Promise<unknown>;

export interface WebVitalsModule {
	readonly onLCP?: (onReport: MetricCallback, opts?: { reportAllChanges?: boolean }) => void;
	readonly onINP?: (onReport: MetricCallback, opts?: { reportAllChanges?: boolean }) => void;
	readonly onCLS?: (onReport: MetricCallback, opts?: { reportAllChanges?: boolean }) => void;
}

export interface InitWebVitalsOptions {
	/** Off by default; only the literal boolean true enables collection. */
	readonly enabled?: boolean;
	/** Optional reporter. Without one, metrics stay in the session's in-memory list. */
	readonly report?: VitalReporter;
	/** Injectable loader for tests; defaults to dynamic `import('web-vitals')`. */
	readonly load?: WebVitalsLoader;
	/** Defaults to false (final values only, not every intermediate change). */
	readonly reportAllChanges?: boolean;
	/** Optional error sink; errors never escape into the host page. */
	readonly onError?: (error: unknown) => void;
	/** Injectable browser capability check for tests. */
	readonly isSupported?: () => boolean;
}

export interface WebVitalsSession {
	/** Stops reporting and releases the active-session slot. Safe to call repeatedly. */
	readonly stop: () => void;
	/** Resolves when the dynamic loader has settled (never rejects). */
	readonly ready: Promise<void>;
	/** Snapshot of sanitized metrics collected by this session. */
	readonly metrics: () => readonly SanitizedVital[];
}

export const PERF_VITALS_ENABLED_ENV = 'PUBLIC_PERF_VITALS_ENABLED';

export const VITALS_UNMATCHED_ROUTE = '(unmatched)';
export const MAX_VITALS_ROUTE_LENGTH = 128;
export const VITAL_THRESHOLDS: Record<VitalName, readonly [number, number]> = {
	LCP: [2500, 4000],
	INP: [200, 500],
	CLS: [0.1, 0.25]
};
/** Hard finite ranges accepted from untrusted metric input. */
export const VITAL_VALUE_RANGES: Record<VitalName, readonly [number, number]> = {
	LCP: [0, 600_000],
	INP: [0, 600_000],
	CLS: [0, 1_000]
};
const VITALS_ROUTE_PATTERN = /^(?:\/[A-Za-z0-9._~()[\]-]+)*\/?$/;
const DEFAULT_LOAD: WebVitalsLoader = () => import('web-vitals');
const SAFE_ID = /^[A-Za-z0-9._:-]{1,64}$/;

let activeSession: WebVitalsSession | undefined;

export function isPerfVitalsEnabled(value: string | undefined | null): boolean {
	return value === 'true';
}

function includes<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === 'string' && values.includes(value as T);
}

export function rateVital(name: VitalName, value: number): VitalRating {
	const [good, poor] = VITAL_THRESHOLDS[name];
	if (value <= good) return 'good';
	if (value <= poor) return 'needs-improvement';
	return 'poor';
}

/** True for a bounded SvelteKit route ID pattern with no query, fragment or path escaping. */
export function isAllowlistedVitalsRouteId(value: unknown): value is string {
	if (
		typeof value !== 'string' ||
		value.length === 0 ||
		value.length > MAX_VITALS_ROUTE_LENGTH ||
		!VITALS_ROUTE_PATTERN.test(value)
	)
		return false;
	return !value.split('/').some((segment) => segment === '.' || segment === '..');
}

/** Accept an allowlisted route pattern or the explicit unmatched sentinel. */
export function isAcceptedVitalsRouteId(value: unknown): value is string {
	return value === VITALS_UNMATCHED_ROUTE || isAllowlistedVitalsRouteId(value);
}

/** Replace anything that is not an allowlisted route ID with the unmatched sentinel. */
export function normalizeVitalsRouteId(value: unknown): string {
	return isAllowlistedVitalsRouteId(value) ? value : VITALS_UNMATCHED_ROUTE;
}

/**
 * Returns a plain object with five allowlisted fields. Entries, deltas, URLs,
 * navigationURL and any custom keys are intentionally dropped.
 */
export function sanitizeVital(raw: unknown): SanitizedVital | undefined {
	if (!raw || typeof raw !== 'object') return undefined;
	const record = raw as Record<string, unknown>;
	const name = record.name;
	if (!includes(VITAL_NAMES, name)) return undefined;
	const value = record.value;
	const [min, max] = VITAL_VALUE_RANGES[name];
	if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
		return undefined;
	const rating = includes(VITAL_RATINGS, record.rating) ? record.rating : rateVital(name, value);
	const rawId = record.id;
	const id = typeof rawId === 'string' && SAFE_ID.test(rawId) ? rawId : 'unknown';
	const navigationType = includes(VITAL_NAVIGATION_TYPES, record.navigationType)
		? record.navigationType
		: 'unknown';
	return Object.freeze({ name, value, rating, id, navigationType });
}

function defaultIsSupported(): boolean {
	return (
		typeof window !== 'undefined' &&
		typeof document !== 'undefined' &&
		typeof PerformanceObserver !== 'undefined'
	);
}

function createInertSession(): WebVitalsSession {
	const collected: readonly SanitizedVital[] = Object.freeze([]);
	return {
		stop() {
			// Nothing is attached when disabled or unsupported.
		},
		ready: Promise.resolve(),
		metrics: () => collected
	};
}

export function initWebVitals(options: InitWebVitalsOptions = {}): WebVitalsSession {
	if (options.enabled !== true) return createInertSession();
	if (activeSession) return activeSession;
	let supported: boolean;
	try {
		supported = (options.isSupported ?? defaultIsSupported)();
	} catch {
		supported = false;
	}
	if (!supported) return createInertSession();

	const collected: SanitizedVital[] = [];
	const report = options.report;
	let active = true;
	let resolveReady: () => void = () => {};
	const ready = new Promise<void>((resolve) => {
		resolveReady = resolve;
	});
	const safeError = (error: unknown) => {
		try {
			options.onError?.(error);
		} catch {
			// Error reporting is best-effort; collection never breaks the page.
		}
	};
	const handleMetric = (raw: unknown) => {
		if (!active) return;
		let sanitized: SanitizedVital | undefined;
		try {
			sanitized = sanitizeVital(raw);
		} catch {
			sanitized = undefined;
		}
		if (!sanitized) return;
		collected.push(sanitized);
		if (!report) return;
		try {
			report(sanitized);
		} catch (error) {
			safeError(error);
		}
	};
	const session: WebVitalsSession = {
		stop() {
			if (!active) return;
			active = false;
			if (activeSession === session) activeSession = undefined;
		},
		ready,
		metrics: () => collected.slice()
	};
	activeSession = session;
	const load = options.load ?? DEFAULT_LOAD;
	const reportOptions = { reportAllChanges: options.reportAllChanges === true };
	void Promise.resolve()
		.then(() => {
			if (!active) return undefined;
			return load();
		})
		.then((loaded) => {
			if (!active) return;
			if (!loaded || typeof loaded !== 'object') {
				safeError(new Error('web-vitals loader returned an invalid module.'));
				return;
			}
			const module = loaded as WebVitalsModule;
			let registered = 0;
			for (const key of ['onLCP', 'onINP', 'onCLS'] as const) {
				const observe = module[key];
				if (typeof observe !== 'function') continue;
				try {
					observe.call(module, handleMetric, reportOptions);
					registered += 1;
				} catch (error) {
					safeError(error);
				}
			}
			if (registered === 0) {
				safeError(new Error('web-vitals loader did not expose onLCP, onINP or onCLS.'));
			}
		})
		.catch((error: unknown) => {
			safeError(error);
		})
		.finally(() => {
			resolveReady();
		});
	return session;
}

export function initWebVitalsFromEnv(
	env: Readonly<Record<string, string | undefined>>,
	options: Omit<InitWebVitalsOptions, 'enabled'> = {}
): WebVitalsSession {
	return initWebVitals({ ...options, enabled: isPerfVitalsEnabled(env[PERF_VITALS_ENABLED_ENV]) });
}
