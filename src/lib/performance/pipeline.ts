// Opt-in browser RUM pipeline: explicit consent + opt-out/GPC/DNT gate, in-memory
// session dedupe, sanitized local `starter:vital` event and bounded same-origin delivery.
// Nothing is loaded, listened to or sent unless enabled and explicitly consented.

import {
	DEFAULT_VITALS_SAMPLE_RATE,
	VITALS_OPT_OUT_EVENT,
	createVitalsSampler,
	isVitalsConsentGranted,
	type VitalsConsentOptions,
	type VitalsDocumentLike,
	type VitalsNavigatorLike,
	type VitalsWindowPrivacyLike
} from './consent.ts';
import {
	MAX_VITALS_BATCH_EVENTS,
	VITALS_ENDPOINT,
	deliverVitalsBatch,
	resolveVitalsEndpoint,
	type VitalsDeliveryEvent
} from './delivery.ts';
import {
	PERF_VITALS_ENABLED_ENV,
	VITALS_UNMATCHED_ROUTE,
	initWebVitals,
	isPerfVitalsEnabled,
	normalizeVitalsRouteId,
	type SanitizedVital,
	type WebVitalsLoader,
	type WebVitalsSession
} from './vitals.ts';

export const PERF_VITALS_REPORT_ENABLED_ENV = 'PUBLIC_PERF_VITALS_REPORT_ENABLED';
export const PERF_VITALS_SAMPLE_RATE_ENV = 'PUBLIC_PERF_VITALS_SAMPLE_RATE';
export const VITALS_EVENT_NAME = 'starter:vital';
export const DEFAULT_VITALS_BATCH_SIZE = 5;
export const DEFAULT_VITALS_FLUSH_DELAY_MS = 2_000;
export const DEFAULT_VITALS_MAX_QUEUE = 20;
export const MAX_VITALS_MEMORY_METRICS = 64;

export interface VitalsEventTargetLike {
	addEventListener(type: string, listener: (event: unknown) => void): void;
	removeEventListener(type: string, listener: (event: unknown) => void): void;
	dispatchEvent?(event: unknown): boolean;
}

export interface VitalsWindowLike extends VitalsEventTargetLike, VitalsWindowPrivacyLike {}

export interface VitalsLocationLike {
	readonly origin?: string;
}

export interface VitalsTimerLike {
	readonly setTimeout?: (callback: () => void, ms: number) => unknown;
	readonly clearTimeout?: (handle: unknown) => void;
}

export interface VitalsPipelineOptions extends VitalsConsentOptions {
	/** Off by default; only literal true enables collection. */
	readonly enabled?: boolean;
	/** Off by default; only literal true enables network delivery to `/api/vitals`. */
	readonly reportEnabled?: boolean;
	/** Sampling rate for network delivery, capped to [0, 1]; default 0.1. */
	readonly sampleRate?: unknown;
	readonly endpoint?: string;
	/** Returns the current SvelteKit route ID pattern (never a raw URL). */
	readonly routeId?: () => string | null | undefined;
	readonly load?: WebVitalsLoader;
	readonly reportAllChanges?: boolean;
	readonly isSupported?: () => boolean;
	readonly random?: () => number;
	readonly fetchImpl?: typeof fetch;
	readonly window?: VitalsWindowLike | null;
	readonly document?: VitalsDocumentLike | null;
	readonly navigator?: VitalsNavigatorLike | null;
	readonly location?: VitalsLocationLike | null;
	readonly setTimeout?: (callback: () => void, ms: number) => unknown;
	readonly clearTimeout?: (handle: unknown) => void;
	readonly batchSize?: number;
	readonly flushDelayMs?: number;
	readonly maxQueue?: number;
	readonly onMetric?: (metric: SanitizedVital) => void;
	readonly onError?: (error: unknown) => void;
	/** Dispatch the existing `starter:vital` CustomEvent. Defaults to true when window supports it. */
	readonly dispatchEvent?: boolean;
}

export interface VitalsPipelineStats {
	readonly accepted: number;
	readonly queued: number;
	readonly sent: number;
	readonly requests: number;
	readonly dropped: number;
	readonly network: boolean;
}

export interface VitalsPipelineSession {
	/** Stop collection, remove all listeners and flush pending metrics best-effort. Safe to repeat. */
	readonly stop: () => void;
	/** Flush queued metrics now without waiting for the timer. Never rejects. */
	readonly flush: () => Promise<void>;
	/** Permanently opt out for this page session: clear pending metrics, remove listeners, no more requests. */
	readonly optOut: () => void;
	/** Resolves when the dynamic web-vitals loader has settled (never rejects). */
	readonly ready: Promise<void>;
	/** Snapshot of sanitized metrics collected in this page session only. */
	readonly metrics: () => readonly SanitizedVital[];
	readonly stats: () => VitalsPipelineStats;
}

export function isPerfVitalsReportEnabled(value: string | undefined | null): boolean {
	return value === 'true';
}

function defaultIsSupported(): boolean {
	return (
		typeof window !== 'undefined' &&
		typeof document !== 'undefined' &&
		typeof PerformanceObserver !== 'undefined'
	);
}

function createInertPipelineSession(): VitalsPipelineSession {
	const metrics: readonly SanitizedVital[] = Object.freeze([]);
	return {
		stop() {},
		flush: () => Promise.resolve(),
		optOut() {},
		ready: Promise.resolve(),
		metrics: () => metrics,
		stats: () => ({
			accepted: 0,
			queued: 0,
			sent: 0,
			requests: 0,
			dropped: 0,
			network: false
		})
	};
}

function positiveInteger(value: number | undefined, fallback: number, max: number): number {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value < 1) return fallback;
	return Math.min(max, value);
}

function nonNegativeInteger(value: number | undefined, fallback: number, max: number): number {
	if (value === undefined) return fallback;
	if (!Number.isFinite(value) || value < 0) return fallback;
	return Math.min(max, Math.trunc(value));
}

let activePipeline: VitalsPipelineSession | undefined;

export function initVitalsPipeline(options: VitalsPipelineOptions = {}): VitalsPipelineSession {
	if (options.enabled !== true) return createInertPipelineSession();
	if (activePipeline) return activePipeline;

	let win: VitalsWindowLike | null;
	let doc: VitalsDocumentLike | null;
	let nav: VitalsNavigatorLike | null;
	let loc: VitalsLocationLike | null;
	try {
		win =
			options.window === undefined
				? typeof window !== 'undefined'
					? (window as unknown as VitalsWindowLike)
					: null
				: options.window;
		doc =
			options.document === undefined
				? typeof document !== 'undefined'
					? (document as unknown as VitalsDocumentLike)
					: null
				: options.document;
		nav =
			options.navigator === undefined
				? typeof navigator !== 'undefined'
					? (navigator as unknown as VitalsNavigatorLike)
					: null
				: options.navigator;
		loc =
			options.location === undefined
				? typeof location !== 'undefined'
					? (location as unknown as VitalsLocationLike)
					: null
				: options.location;
	} catch {
		return createInertPipelineSession();
	}

	let optedOut = false;
	const canCollect = (): boolean => {
		if (optedOut) return false;
		try {
			return isVitalsConsentGranted({
				consent: options.consent,
				isOptedOut: options.isOptedOut,
				navigator: nav,
				window: win,
				document: doc
			});
		} catch {
			return false;
		}
	};
	// Explicit consent + no GPC/DNT/opt-out is required before anything is loaded or bound.
	if (!canCollect()) return createInertPipelineSession();

	let supported: boolean;
	try {
		supported = (options.isSupported ?? defaultIsSupported)();
	} catch {
		supported = false;
	}
	if (!supported) return createInertPipelineSession();

	const origin = typeof loc?.origin === 'string' ? loc.origin : null;
	const endpoint = resolveVitalsEndpoint(options.endpoint ?? VITALS_ENDPOINT, origin);
	const reportRequested = options.reportEnabled === true;
	const sampler = createVitalsSampler({
		sampleRate: options.sampleRate ?? DEFAULT_VITALS_SAMPLE_RATE,
		random: options.random
	});
	// Sampling only gates network delivery; local sanitized metrics remain opt-in through consent.
	const networkEnabled = reportRequested && endpoint !== undefined && sampler.shouldSample();
	const batchSize = positiveInteger(
		options.batchSize,
		DEFAULT_VITALS_BATCH_SIZE,
		MAX_VITALS_BATCH_EVENTS
	);
	const flushDelayMs = nonNegativeInteger(
		options.flushDelayMs,
		DEFAULT_VITALS_FLUSH_DELAY_MS,
		60_000
	);
	const maxQueue = positiveInteger(options.maxQueue, DEFAULT_VITALS_MAX_QUEUE, 100);
	const setTimeoutFn: (callback: () => void, ms: number) => unknown =
		options.setTimeout ?? ((callback, ms) => globalThis.setTimeout(callback, ms) as unknown);
	const clearTimeoutFn: (handle: unknown) => void =
		options.clearTimeout ??
		((handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>));

	let active = true;
	const collected: SanitizedVital[] = [];
	const seen = new Set<string>();
	const pending: VitalsDeliveryEvent[] = [];
	let timerHandle: unknown;
	let timerPending = false;
	let flushing: Promise<void> | undefined;
	let lastFlushPromise: Promise<void> = Promise.resolve();
	const stats = { accepted: 0, queued: 0, sent: 0, requests: 0, dropped: 0 };

	const safeError = (error: unknown) => {
		try {
			options.onError?.(error);
		} catch {
			// Error reporting is best-effort; collection never breaks the page.
		}
	};
	const clearFlushTimer = () => {
		if (!timerPending) return;
		timerPending = false;
		const handle = timerHandle;
		timerHandle = undefined;
		try {
			clearTimeoutFn(handle);
		} catch {
			// Timer cleanup is best-effort.
		}
	};
	const canSendNow = (): boolean => !optedOut && canCollect();
	const dropPending = () => {
		if (pending.length === 0) return;
		stats.dropped += pending.length;
		pending.length = 0;
	};
	const scheduleFlush = () => {
		if (!networkEnabled || timerPending || flushDelayMs <= 0) return;
		try {
			timerHandle = setTimeoutFn(() => {
				timerPending = false;
				timerHandle = undefined;
				void flushPending(false).catch(() => undefined);
			}, flushDelayMs);
			timerPending = true;
		} catch {
			// Timer failures do not affect the page; the next metric or lifecycle event flushes.
		}
	};
	const flushPending = (keepalive: boolean): Promise<void> => {
		clearFlushTimer();
		if (flushing) {
			return flushing.then(() => (pending.length > 0 ? flushPending(keepalive) : undefined));
		}
		const run = async () => {
			while (pending.length > 0) {
				if (!networkEnabled || !canSendNow() || !endpoint) {
					dropPending();
					return;
				}
				const batch = pending.splice(0, MAX_VITALS_BATCH_EVENTS);
				stats.requests += 1;
				const outcome = await deliverVitalsBatch({
					events: batch,
					fetchImpl: options.fetchImpl,
					endpoint,
					origin,
					keepalive
				});
				if (outcome.delivered) stats.sent += outcome.eventCount;
				else stats.dropped += batch.length;
			}
		};
		const promise = run().catch(() => undefined);
		flushing = promise;
		void promise
			.finally(() => {
				if (flushing === promise) flushing = undefined;
			})
			.catch(() => undefined);
		return promise;
	};
	const flushNow = (keepalive = false): Promise<void> => {
		if (!active && !keepalive) return lastFlushPromise;
		lastFlushPromise = flushPending(keepalive);
		return lastFlushPromise;
	};
	const remember = (key: string) => {
		if (seen.size >= 256) {
			const oldest = seen.values().next().value;
			if (oldest !== undefined) seen.delete(oldest);
		}
		seen.add(key);
	};
	const dispatchVital = (metric: SanitizedVital) => {
		if (options.dispatchEvent === false) return;
		if (!win || typeof win.dispatchEvent !== 'function') return;
		try {
			const event =
				typeof CustomEvent === 'function'
					? new CustomEvent(VITALS_EVENT_NAME, { detail: metric })
					: { type: VITALS_EVENT_NAME, detail: metric };
			win.dispatchEvent(event);
		} catch (error) {
			safeError(error);
		}
	};
	const enqueue = (event: VitalsDeliveryEvent) => {
		if (!networkEnabled) return;
		if (!canSendNow()) {
			dropPending();
			return;
		}
		if (pending.length >= maxQueue) {
			stats.dropped += 1;
			return;
		}
		pending.push(event);
		stats.queued += 1;
		if (pending.length >= batchSize) {
			clearFlushTimer();
			lastFlushPromise = flushPending(false);
			void lastFlushPromise.catch(() => undefined);
		} else {
			scheduleFlush();
		}
	};
	const readRouteId = (): string => {
		try {
			return normalizeVitalsRouteId(options.routeId?.());
		} catch (error) {
			safeError(error);
			return VITALS_UNMATCHED_ROUTE;
		}
	};
	const handleMetric = (metric: SanitizedVital) => {
		if (!active || optedOut) return;
		if (!canCollect()) {
			dropPending();
			return;
		}
		try {
			const routeId = readRouteId();
			const identity = metric.id === 'unknown' ? `${metric.rating}:${metric.value}` : metric.id;
			const dedupeKey = `${routeId}|${metric.name}|${identity}`;
			if (seen.has(dedupeKey)) {
				stats.dropped += 1;
				return;
			}
			remember(dedupeKey);
			stats.accepted += 1;
			if (collected.length < MAX_VITALS_MEMORY_METRICS) collected.push(metric);
			dispatchVital(metric);
			if (options.onMetric) {
				try {
					options.onMetric(metric);
				} catch (error) {
					safeError(error);
				}
			}
			enqueue({
				name: metric.name,
				value: metric.value,
				rating: metric.rating,
				navigationType: metric.navigationType,
				routeId
			});
		} catch (error) {
			safeError(error);
		}
	};

	const handlePageHide = () => {
		if (!active) return;
		lastFlushPromise = flushPending(true);
		void lastFlushPromise.catch(() => undefined);
	};
	const handlePageShow = (event: unknown) => {
		if (!active) return;
		const persisted =
			typeof event === 'object' &&
			event !== null &&
			(event as { persisted?: unknown }).persisted === true;
		if (!persisted) return;
		// Back-forward cache restore keeps observers and in-memory dedupe; pending was
		// already flushed on pagehide and no duplicate listeners are attached.
		clearFlushTimer();
		if (!canCollect()) dropPending();
	};
	const handleOptOutEvent = () => {
		optOut();
	};
	const listeners: Array<[string, (event: unknown) => void]> = [
		['pagehide', handlePageHide],
		['pageshow', handlePageShow],
		[VITALS_OPT_OUT_EVENT, handleOptOutEvent]
	];
	const addListeners = () => {
		if (!win || typeof win.addEventListener !== 'function') return;
		for (const [type, listener] of listeners) {
			try {
				win.addEventListener(type, listener);
			} catch {
				// Listener binding is best-effort; collection still works without lifecycle hooks.
			}
		}
	};
	const removeListeners = () => {
		if (!win || typeof win.removeEventListener !== 'function') return;
		for (const [type, listener] of listeners) {
			try {
				win.removeEventListener(type, listener);
			} catch {
				// Cleanup is best-effort.
			}
		}
	};

	const refs: { vitalsSession?: WebVitalsSession; session?: VitalsPipelineSession } = {};
	const optOut = () => {
		if (optedOut) return;
		optedOut = true;
		active = false;
		clearFlushTimer();
		dropPending();
		removeListeners();
		try {
			refs.vitalsSession?.stop();
		} catch {
			// Stopping observers is best-effort.
		}
		if (refs.session && activePipeline === refs.session) activePipeline = undefined;
	};
	const stop = () => {
		if (!active) return;
		active = false;
		clearFlushTimer();
		removeListeners();
		try {
			refs.vitalsSession?.stop();
		} catch {
			// Stopping observers is best-effort.
		}
		if (refs.session && activePipeline === refs.session) activePipeline = undefined;
		// Best-effort flush of already consented pending metrics using keepalive.
		lastFlushPromise = flushPending(true);
		void lastFlushPromise.catch(() => undefined);
	};
	addListeners();
	const vitalsSession = initWebVitals({
		enabled: true,
		report: handleMetric,
		load: options.load,
		reportAllChanges: options.reportAllChanges,
		onError: (error) => safeError(error),
		isSupported: () => supported
	});
	const session: VitalsPipelineSession = {
		stop,
		flush: () => flushNow(false),
		optOut,
		ready: vitalsSession.ready,
		metrics: () => collected.slice(),
		stats: () => ({
			accepted: stats.accepted,
			queued: pending.length,
			sent: stats.sent,
			requests: stats.requests,
			dropped: stats.dropped,
			network: networkEnabled && !optedOut
		})
	};
	refs.vitalsSession = vitalsSession;
	refs.session = session;
	activePipeline = session;
	return session;
}

export function initVitalsPipelineFromEnv(
	env: Readonly<Record<string, string | undefined>>,
	options: Omit<VitalsPipelineOptions, 'enabled' | 'reportEnabled' | 'sampleRate'> = {}
): VitalsPipelineSession {
	return initVitalsPipeline({
		...options,
		enabled: isPerfVitalsEnabled(env[PERF_VITALS_ENABLED_ENV]),
		reportEnabled: isPerfVitalsReportEnabled(env[PERF_VITALS_REPORT_ENABLED_ENV]),
		sampleRate: env[PERF_VITALS_SAMPLE_RATE_ENV]
	});
}
