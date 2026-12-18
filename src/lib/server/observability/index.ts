// Pure, dependency-free request observability events and bounded sink dispatch.
// Events are rebuilt from an allowlist: query strings, bodies, headers, cookies,
// tokens, raw errors and arbitrary caller fields can never reach a sink.
// Zero imports so reduced profiles can copy this module without a server runtime.

export const UNMATCHED_ROUTE = '(unmatched)';
export const MAX_ROUTE_ID_LENGTH = 128;
export const MAX_BUILD_ID_LENGTH = 64;
export const MAX_REQUEST_ID_LENGTH = 64;
export const MAX_DURATION_MS = 86_400_000;
export const MIN_STATUS = 100;
export const MAX_STATUS = 599;
export const DEFAULT_SINK_TIMEOUT_MS = 250;
export const MAX_SINK_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_IN_FLIGHT = 16;
export const MAX_IN_FLIGHT_LIMIT = 1_024;
export const DEFAULT_MEMORY_SINK_CAPACITY = 256;

export const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;

export type HttpMethod = (typeof HTTP_METHODS)[number];

/**
 * Allowlisted request event. Field names are fixed; sinks never receive URL paths,
 * query strings, headers, cookies, request bodies, user data or raw error objects.
 */
export interface RequestObservabilityEvent {
	/** Matched SvelteKit route ID pattern (for example `/apps/[slug]`) or `(unmatched)`. */
	readonly routeId: string;
	/** Deterministic build identity, for example the package/version.json version. */
	readonly buildId: string;
	/** Whole milliseconds, clamped to [0, MAX_DURATION_MS]. */
	readonly durationMs: number;
	/** HTTP response status in [MIN_STATUS, MAX_STATUS]. */
	readonly status: number;
	/** Server-created correlation ID safe for logs. */
	readonly requestId: string;
	readonly method?: HttpMethod;
}

export type EventDropReason = 'invalid' | 'overflow' | 'rejected' | 'timeout';

export interface RequestEventSink {
	/** Diagnostic label only; never contains credentials or request data. */
	readonly kind: string;
	record(event: RequestObservabilityEvent): void | Promise<void>;
}

export interface ObservabilityDispatcher {
	/** Validate, sanitize and schedule delivery without waiting for the sink. */
	record(input: unknown): boolean;
	/** Wait until every scheduled delivery settles or reaches its timeout. */
	flush(): Promise<void>;
	stats(): ObservabilityStats;
}

export interface ObservabilityStats {
	readonly accepted: number;
	readonly delivered: number;
	readonly dropped: number;
	readonly inFlight: number;
}

export interface ObservabilityOptions {
	readonly sink: RequestEventSink;
	/** Upper bound before a slow or hanging sink delivery is abandoned. Default 250 ms. */
	readonly timeoutMs?: number;
	/** Maximum concurrent sink deliveries before new events are dropped. Default 16. */
	readonly maxInFlight?: number;
	/** Receives a bounded reason code only, never an error object or event payload. */
	readonly onDrop?: (reason: EventDropReason) => void;
}

export interface MemoryEventSink extends RequestEventSink {
	snapshot(): readonly RequestObservabilityEvent[];
	clear(): void;
}

export interface MemoryEventSinkOptions {
	/** Maximum retained events; the oldest event is dropped when full. Default 256. */
	readonly maxEvents?: number;
}

export interface ConsoleEventSinkOptions {
	/** Line writer for tests or custom loggers. Defaults to `console.info`. */
	readonly write?: (line: string) => void;
}

const ROUTE_ID_PATTERN = /^(?:\/[A-Za-z0-9._~()[\]-]+)*\/?$/;
const BUILD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const HTTP_METHOD_SET: ReadonlySet<string> = new Set(HTTP_METHODS);

function matchesFully(pattern: RegExp, value: string): boolean {
	const match = pattern.exec(value);
	return match !== null && match.index === 0 && match[0] === value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** True for a bounded SvelteKit route ID pattern without query, fragment or unsafe characters. */
export function isAllowlistedRouteId(value: unknown): value is string {
	if (
		typeof value !== 'string' ||
		value.length === 0 ||
		value.length > MAX_ROUTE_ID_LENGTH ||
		!matchesFully(ROUTE_ID_PATTERN, value)
	)
		return false;
	return !value.split('/').some((segment) => segment === '.' || segment === '..');
}

/**
 * Rebuild a request event from allowlisted fields only. Returns `null` when a required
 * field is invalid instead of guessing or logging untrusted input.
 */
export function sanitizeRequestEvent(value: unknown): RequestObservabilityEvent | null {
	if (!isRecord(value)) return null;

	const rawRouteId = value.routeId;
	let routeId: string;
	if (rawRouteId === null || rawRouteId === undefined) routeId = UNMATCHED_ROUTE;
	else if (isAllowlistedRouteId(rawRouteId)) routeId = rawRouteId;
	else return null;

	const rawBuildId = value.buildId;
	if (
		typeof rawBuildId !== 'string' ||
		rawBuildId.length > MAX_BUILD_ID_LENGTH ||
		!matchesFully(BUILD_ID_PATTERN, rawBuildId)
	)
		return null;

	const rawStatus = value.status;
	if (
		typeof rawStatus !== 'number' ||
		!Number.isInteger(rawStatus) ||
		rawStatus < MIN_STATUS ||
		rawStatus > MAX_STATUS
	)
		return null;

	const rawDuration = value.durationMs;
	if (typeof rawDuration !== 'number' || !Number.isFinite(rawDuration) || rawDuration < 0)
		return null;
	const durationMs = Math.min(MAX_DURATION_MS, Math.max(0, Math.round(rawDuration)));

	const rawRequestId = value.requestId;
	if (
		typeof rawRequestId !== 'string' ||
		rawRequestId.length > MAX_REQUEST_ID_LENGTH ||
		!matchesFully(REQUEST_ID_PATTERN, rawRequestId)
	)
		return null;

	const rawMethod = value.method;
	const method =
		typeof rawMethod === 'string' && HTTP_METHOD_SET.has(rawMethod)
			? (rawMethod as HttpMethod)
			: undefined;

	return method
		? {
				routeId,
				buildId: rawBuildId,
				durationMs,
				status: rawStatus,
				requestId: rawRequestId,
				method
			}
		: { routeId, buildId: rawBuildId, durationMs, status: rawStatus, requestId: rawRequestId };
}

function resolveTimeoutMs(value: number | undefined): number {
	if (value === undefined) return DEFAULT_SINK_TIMEOUT_MS;
	if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0)
		throw new TypeError('Observability sink timeout must be a positive finite number.');
	return Math.min(MAX_SINK_TIMEOUT_MS, Math.max(1, Math.trunc(value)));
}

function resolveMaxInFlight(value: number | undefined): number {
	if (value === undefined) return DEFAULT_MAX_IN_FLIGHT;
	if (
		typeof value !== 'number' ||
		!Number.isSafeInteger(value) ||
		value < 1 ||
		value > MAX_IN_FLIGHT_LIMIT
	)
		throw new TypeError(
			`Observability maxInFlight must be an integer between 1 and ${MAX_IN_FLIGHT_LIMIT}.`
		);
	return value;
}

/**
 * Create a non-blocking, bounded dispatcher around an injected sink. Sink throws,
 * rejections, hangs and overflow are isolated from the caller and never rethrown.
 */
export function createObservabilityDispatcher(
	options: ObservabilityOptions
): ObservabilityDispatcher {
	if (!isRecord(options)) throw new TypeError('Observability options are required.');
	const sink = options.sink;
	if (
		!isRecord(sink) ||
		typeof sink.record !== 'function' ||
		typeof sink.kind !== 'string' ||
		sink.kind.length === 0
	)
		throw new TypeError('Observability requires a sink with a kind and record function.');
	const timeoutMs = resolveTimeoutMs(options.timeoutMs);
	const maxInFlight = resolveMaxInFlight(options.maxInFlight);
	const onDrop = typeof options.onDrop === 'function' ? options.onDrop : undefined;

	let accepted = 0;
	let delivered = 0;
	let dropped = 0;
	let inFlight = 0;
	let flushWaiters: Array<() => void> = [];

	function notifyDrop(reason: EventDropReason): void {
		if (!onDrop) return;
		try {
			onDrop(reason);
		} catch {
			// Drop reporting is best-effort and must not affect request handling.
		}
	}

	function releaseWaiters(): void {
		if (inFlight !== 0 || flushWaiters.length === 0) return;
		const waiters = flushWaiters;
		flushWaiters = [];
		for (const resolve of waiters) resolve();
	}

	function startDelivery(event: RequestObservabilityEvent): void {
		inFlight += 1;
		let settled = false;

		function finish(outcome: 'delivered' | 'rejected' | 'timeout'): void {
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
		}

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
	}

	function record(input: unknown): boolean {
		const event = sanitizeRequestEvent(input);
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
	}

	function flush(): Promise<void> {
		if (inFlight === 0) return Promise.resolve();
		return new Promise<void>((resolve) => {
			flushWaiters.push(resolve);
		});
	}

	function stats(): ObservabilityStats {
		return { accepted, delivered, dropped, inFlight };
	}

	return { record, flush, stats };
}

/** Sink that discards every event. Useful as a quiet default or in tests. */
export function createNoopEventSink(): RequestEventSink {
	return {
		kind: 'noop',
		record(): void {}
	};
}

/**
 * Process-local bounded sink for tests and single-process diagnostics. Not durable:
 * events are lost on restart and capacity is capped by `maxEvents`.
 */
export function createMemoryEventSink(options: MemoryEventSinkOptions = {}): MemoryEventSink {
	if (typeof options !== 'object' || options === null || Array.isArray(options))
		throw new TypeError('Memory sink options must be an object.');
	const maxEvents: unknown = options.maxEvents ?? DEFAULT_MEMORY_SINK_CAPACITY;
	if (typeof maxEvents !== 'number' || !Number.isSafeInteger(maxEvents) || maxEvents < 1)
		throw new TypeError('Memory sink capacity must be a positive safe integer.');
	const capacity = maxEvents;
	const events: RequestObservabilityEvent[] = [];
	return {
		kind: 'memory',
		record(event: RequestObservabilityEvent): void {
			const clean = sanitizeRequestEvent(event);
			if (!clean) throw new TypeError('Request observability event is invalid.');
			if (events.length >= capacity) events.shift();
			events.push(clean);
		},
		snapshot: (): readonly RequestObservabilityEvent[] => events.map((event) => ({ ...event })),
		clear(): void {
			events.length = 0;
		}
	};
}

/**
 * Structured single-line JSON sink. It serializes only the sanitized allowlisted event
 * and never logs raw request data or errors. Injected writers keep tests silent.
 */
export function createConsoleEventSink(options: ConsoleEventSinkOptions = {}): RequestEventSink {
	if (typeof options !== 'object' || options === null || Array.isArray(options))
		throw new TypeError('Console sink options must be an object.');
	const write =
		typeof options.write === 'function'
			? options.write
			: (line: string): void => {
					console.info(line);
				};
	return {
		kind: 'console',
		record(event: RequestObservabilityEvent): void {
			const clean = sanitizeRequestEvent(event);
			if (!clean) return;
			write(JSON.stringify(clean));
		}
	};
}
