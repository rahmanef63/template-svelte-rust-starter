// Server-side RUM sink contract, allowlist sanitizer, bounded dispatcher and
// pluggable registry. Events are rebuilt from six allowlisted fields; request
// headers, cookies, URLs, user data and raw errors can never reach a sink.

import {
	VITAL_NAVIGATION_TYPES,
	VITAL_NAMES,
	VITAL_RATINGS,
	sanitizeVital,
	type VitalNavigationType,
	type VitalName,
	type VitalRating
} from '../performance/vitals.ts';
import { isAcceptedVitalsRouteId } from '../performance/vitals.ts';

export const MAX_VITALS_RELEASE_LENGTH = 64;
export const DEFAULT_VITALS_SINK_TIMEOUT_MS = 250;
export const MAX_VITALS_SINK_TIMEOUT_MS = 5_000;
export const DEFAULT_VITALS_MAX_IN_FLIGHT = 16;
export const MAX_VITALS_IN_FLIGHT_LIMIT = 1_024;
export const DEFAULT_VITALS_MEMORY_SINK_CAPACITY = 256;
const RELEASE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

export interface VitalsReportEvent {
	readonly name: VitalName;
	readonly value: number;
	readonly rating: VitalRating;
	readonly navigationType: VitalNavigationType;
	readonly routeId: string;
	readonly release: string;
}

export type VitalsSinkDropReason = 'invalid' | 'overflow' | 'rejected' | 'timeout';

export interface VitalsSink {
	/** Diagnostic label only; never include credentials or request data. */
	readonly kind: string;
	record(event: VitalsReportEvent): void | Promise<void>;
}

export interface VitalsSinkDispatcherStats {
	readonly accepted: number;
	readonly delivered: number;
	readonly dropped: number;
	readonly inFlight: number;
}

export interface VitalsSinkDispatcher {
	record(input: unknown): boolean;
	flush(): Promise<void>;
	stats(): VitalsSinkDispatcherStats;
}

export interface VitalsSinkDispatcherOptions {
	readonly sink: VitalsSink;
	readonly timeoutMs?: number;
	readonly maxInFlight?: number;
	readonly onDrop?: (reason: VitalsSinkDropReason) => void;
}

export interface MemoryVitalsSinkOptions {
	readonly maxEvents?: number;
}

export interface MemoryVitalsSink extends VitalsSink {
	snapshot(): readonly VitalsReportEvent[];
	clear(): void;
}

export interface ConsoleVitalsSinkOptions {
	readonly write?: (line: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function includes<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === 'string' && values.includes(value as T);
}

export function isVitalsRelease(value: unknown): value is string {
	return (
		typeof value === 'string' &&
		value.length <= MAX_VITALS_RELEASE_LENGTH &&
		RELEASE_PATTERN.test(value)
	);
}

/** Rebuild one report event from allowlisted fields; invalid input returns undefined. */
export function sanitizeVitalsReport(raw: unknown): VitalsReportEvent | undefined {
	if (!isRecord(raw)) return undefined;
	const name = raw.name;
	if (!includes(VITAL_NAMES, name)) return undefined;
	const value = raw.value;
	const rating = raw.rating;
	if (!includes(VITAL_RATINGS, rating)) return undefined;
	const navigationType = raw.navigationType;
	if (!includes(VITAL_NAVIGATION_TYPES, navigationType)) return undefined;
	const base = sanitizeVital({ name, value, rating, navigationType });
	if (!base) return undefined;
	const routeId = raw.routeId;
	if (!isAcceptedVitalsRouteId(routeId)) return undefined;
	const release = raw.release;
	if (!isVitalsRelease(release)) return undefined;
	return Object.freeze({
		name: base.name,
		value: base.value,
		rating: base.rating,
		navigationType: base.navigationType,
		routeId,
		release
	});
}

export function createVitalsSinkDispatcher(
	options: VitalsSinkDispatcherOptions
): VitalsSinkDispatcher {
	if (!isRecord(options)) throw new TypeError('Vitals sink options are required.');
	const sink = options.sink;
	if (
		!isRecord(sink) ||
		typeof sink.record !== 'function' ||
		typeof sink.kind !== 'string' ||
		sink.kind.length === 0
	)
		throw new TypeError('Vitals sink requires a kind and record function.');
	const timeoutMs =
		options.timeoutMs === undefined
			? DEFAULT_VITALS_SINK_TIMEOUT_MS
			: typeof options.timeoutMs === 'number' &&
				  Number.isFinite(options.timeoutMs) &&
				  options.timeoutMs > 0
				? Math.min(MAX_VITALS_SINK_TIMEOUT_MS, Math.max(1, Math.trunc(options.timeoutMs)))
				: (() => {
						throw new TypeError('Vitals sink timeout must be a positive finite number.');
					})();
	const maxInFlight =
		options.maxInFlight === undefined
			? DEFAULT_VITALS_MAX_IN_FLIGHT
			: typeof options.maxInFlight === 'number' &&
				  Number.isSafeInteger(options.maxInFlight) &&
				  options.maxInFlight >= 1 &&
				  options.maxInFlight <= MAX_VITALS_IN_FLIGHT_LIMIT
				? options.maxInFlight
				: (() => {
						throw new TypeError(
							`Vitals maxInFlight must be an integer between 1 and ${MAX_VITALS_IN_FLIGHT_LIMIT}.`
						);
					})();
	const onDrop = typeof options.onDrop === 'function' ? options.onDrop : undefined;

	let accepted = 0;
	let delivered = 0;
	let dropped = 0;
	let inFlight = 0;
	let flushWaiters: Array<() => void> = [];

	const notifyDrop = (reason: VitalsSinkDropReason) => {
		if (!onDrop) return;
		try {
			onDrop(reason);
		} catch {
			// Drop reporting is best-effort.
		}
	};
	const releaseWaiters = () => {
		if (inFlight !== 0 || flushWaiters.length === 0) return;
		const waiters = flushWaiters;
		flushWaiters = [];
		for (const resolve of waiters) resolve();
	};
	const startDelivery = (event: VitalsReportEvent) => {
		inFlight += 1;
		let settled = false;
		const finish = (outcome: 'delivered' | 'rejected' | 'timeout') => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			inFlight -= 1;
			if (outcome === 'delivered') delivered += 1;
			else {
				dropped += 1;
				notifyDrop(outcome);
			}
			releaseWaiters();
		};
		const timer = setTimeout(() => finish('timeout'), timeoutMs);
		let pending: void | Promise<void>;
		try {
			pending = sink.record(event);
		} catch {
			finish('rejected');
			return;
		}
		try {
			if (pending && typeof pending.then === 'function') {
				Promise.resolve(pending).then(
					() => finish('delivered'),
					() => finish('rejected')
				);
			} else {
				finish('delivered');
			}
		} catch {
			finish('rejected');
		}
	};
	const record = (input: unknown): boolean => {
		const event = sanitizeVitalsReport(input);
		if (!event) {
			dropped += 1;
			notifyDrop('invalid');
			return false;
		}
		if (inFlight >= maxInFlight) {
			dropped += 1;
			notifyDrop('overflow');
			return false;
		}
		accepted += 1;
		startDelivery(event);
		return true;
	};
	const flush = (): Promise<void> => {
		if (inFlight === 0) return Promise.resolve();
		return new Promise<void>((resolve) => {
			flushWaiters.push(resolve);
		});
	};
	const stats = (): VitalsSinkDispatcherStats => ({ accepted, delivered, dropped, inFlight });
	return { record, flush, stats };
}

export function createNoopVitalsSink(): VitalsSink {
	return { kind: 'noop', record(): void {} };
}

/** Bounded process-local ring for tests and single-process diagnostics only. */
export function createMemoryVitalsSink(options: MemoryVitalsSinkOptions = {}): MemoryVitalsSink {
	if (!isRecord(options)) throw new TypeError('Memory vitals sink options must be an object.');
	const maxEvents = options.maxEvents ?? DEFAULT_VITALS_MEMORY_SINK_CAPACITY;
	if (typeof maxEvents !== 'number' || !Number.isSafeInteger(maxEvents) || maxEvents < 1)
		throw new TypeError('Memory vitals sink capacity must be a positive safe integer.');
	const events: VitalsReportEvent[] = [];
	return {
		kind: 'memory',
		record(event: VitalsReportEvent): void {
			const clean = sanitizeVitalsReport(event);
			if (!clean) throw new TypeError('Vitals report event is invalid.');
			if (events.length >= maxEvents) events.shift();
			events.push(clean);
		},
		snapshot: (): readonly VitalsReportEvent[] => events.map((event) => ({ ...event })),
		clear(): void {
			events.length = 0;
		}
	};
}

/** Structured single-line JSON sink; serializes only the six allowlisted fields. */
export function createConsoleVitalsSink(options: ConsoleVitalsSinkOptions = {}): VitalsSink {
	if (!isRecord(options)) throw new TypeError('Console vitals sink options must be an object.');
	const write =
		typeof options.write === 'function'
			? options.write
			: (line: string): void => {
					console.info(line);
				};
	return {
		kind: 'console',
		record(event: VitalsReportEvent): void {
			const clean = sanitizeVitalsReport(event);
			if (!clean) return;
			write(JSON.stringify(clean));
		}
	};
}

let dispatcher: VitalsSinkDispatcher = createVitalsSinkDispatcher({
	sink: createConsoleVitalsSink(),
	timeoutMs: DEFAULT_VITALS_SINK_TIMEOUT_MS,
	maxInFlight: DEFAULT_VITALS_MAX_IN_FLIGHT
});

/**
 * Install a product-supplied sink (or `undefined` to restore the structured console
 * sink). Products should bind their shared sink at server startup, not per request.
 */
export function configureVitalsSink(sink: VitalsSink | undefined): void {
	if (sink === undefined) {
		dispatcher = createVitalsSinkDispatcher({
			sink: createConsoleVitalsSink(),
			timeoutMs: DEFAULT_VITALS_SINK_TIMEOUT_MS,
			maxInFlight: DEFAULT_VITALS_MAX_IN_FLIGHT
		});
		return;
	}
	dispatcher = createVitalsSinkDispatcher({
		sink,
		timeoutMs: DEFAULT_VITALS_SINK_TIMEOUT_MS,
		maxInFlight: DEFAULT_VITALS_MAX_IN_FLIGHT
	});
}

/** Restore the default console sink and drop pending test bindings. */
export function resetVitalsSink(): void {
	configureVitalsSink(undefined);
}

export function getVitalsSinkDispatcher(): VitalsSinkDispatcher {
	return dispatcher;
}

export function recordVitalsEvent(input: unknown): boolean {
	return dispatcher.record(input);
}

export function flushVitalsSink(): Promise<void> {
	return dispatcher.flush();
}

export function statsVitalsSink(): VitalsSinkDispatcherStats {
	return dispatcher.stats();
}
