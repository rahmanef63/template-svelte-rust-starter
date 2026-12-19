// Server-side validation and HTTP handling for opt-in RUM vitals.
// Pure allowlist validation, bounded body reads, same-origin enforcement, quota
// and non-blocking sink delivery; no request headers, cookies or PII are logged.

import {
	VITAL_NAVIGATION_TYPES,
	VITAL_NAMES,
	VITAL_RATINGS,
	VITAL_VALUE_RANGES,
	isAcceptedVitalsRouteId,
	type VitalNavigationType,
	type VitalName,
	type VitalRating
} from '../performance/vitals.ts';
import { VITALS_PAYLOAD_VERSION } from '../performance/delivery.ts';
import { QuotaUnavailableError, hashQuotaKey, type QuotaDecision } from './limits/quota.ts';
import { resolveQuotaAdapter } from './limits/registry.ts';
import {
	isVitalsRelease,
	recordVitalsEvent,
	sanitizeVitalsReport,
	type VitalsReportEvent
} from './vitals-sink.ts';

export const MAX_VITALS_BODY_BYTES = 4_096;
export const MAX_VITALS_EVENTS = 10;
export const DEFAULT_VITALS_QUOTA_LIMIT = 120;
export const DEFAULT_VITALS_QUOTA_WINDOW_MS = 60_000;
export const DEFAULT_VITALS_READ_TIMEOUT_MS = 5_000;
export const VITALS_QUOTA_SCOPE = 'vitals';
const VITALS_QUOTA_PRINCIPAL = 'global';
const PAYLOAD_KEYS = ['events', 'version'] as const;
const EVENT_KEYS = ['name', 'navigationType', 'rating', 'routeId', 'value'] as const;

export interface ValidatedVitalsEvent {
	readonly name: VitalName;
	readonly value: number;
	readonly rating: VitalRating;
	readonly navigationType: VitalNavigationType;
	readonly routeId: string;
}

export interface VitalsPayload {
	readonly version: typeof VITALS_PAYLOAD_VERSION;
	readonly events: readonly ValidatedVitalsEvent[];
}

export type VitalsValidationResult =
	| { readonly ok: true; readonly payload: VitalsPayload }
	| { readonly ok: false; readonly reason: string };

export interface VitalsIngestOptions {
	readonly enabled: boolean;
	/** Trusted application origin (`PUBLIC_SITE_URL`), for example `https://app.example`. */
	readonly origin?: string;
	/** Server-controlled release/build identity, for example `templateVersion`. */
	readonly release: string;
	readonly quotaMode?: string;
	readonly quotaLimit?: number;
	readonly quotaWindowMs?: number;
	/** Injectable quota decision for isolated tests. */
	readonly consumeQuota?: () => Promise<QuotaDecision>;
	/** Injectable sink record for isolated tests; defaults to the process-wide registry. */
	readonly record?: (event: VitalsReportEvent) => boolean;
	readonly timeoutMs?: number;
	readonly maxBytes?: number;
}

export type BoundedBodyResult =
	| { readonly ok: true; readonly text: string }
	| { readonly ok: false; readonly status: 400 | 408 | 413 };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function includes<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === 'string' && values.includes(value as T);
}

function exactKeys(record: Record<string, unknown>, keys: readonly string[]): boolean {
	const actual = Object.keys(record);
	if (actual.length !== keys.length) return false;
	return keys.every((key) => Object.prototype.hasOwnProperty.call(record, key));
}

function normalizeOrigin(value: string | undefined): string | undefined {
	if (typeof value !== 'string' || value.length === 0 || value.length > 512) return undefined;
	try {
		const url = new URL(value);
		if (!['http:', 'https:'].includes(url.protocol)) return undefined;
		if (url.username || url.password || url.search || url.hash) return undefined;
		if (url.pathname !== '/') return undefined;
		return url.origin;
	} catch {
		return undefined;
	}
}

/**
 * Strictly validate an untrusted JSON payload. Unknown keys, missing fields,
 * allowlist violations, non-finite/out-of-range values and batch overflows reject
 * the whole payload instead of guessing.
 */
export function parseVitalsPayload(input: unknown): VitalsValidationResult {
	if (!isPlainRecord(input) || !exactKeys(input, PAYLOAD_KEYS))
		return { ok: false, reason: 'invalid_shape' };
	if (input.version !== VITALS_PAYLOAD_VERSION) return { ok: false, reason: 'invalid_version' };
	const rawEvents = input.events;
	if (!Array.isArray(rawEvents)) return { ok: false, reason: 'invalid_events' };
	if (rawEvents.length < 1 || rawEvents.length > MAX_VITALS_EVENTS)
		return { ok: false, reason: 'invalid_event_count' };
	const events: ValidatedVitalsEvent[] = [];
	for (const raw of rawEvents) {
		if (!isPlainRecord(raw) || !exactKeys(raw, EVENT_KEYS))
			return { ok: false, reason: 'invalid_event' };
		const name = raw.name;
		if (!includes(VITAL_NAMES, name)) return { ok: false, reason: 'invalid_name' };
		const value = raw.value;
		const [min, max] = VITAL_VALUE_RANGES[name];
		if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
			return { ok: false, reason: 'invalid_value' };
		const rating = raw.rating;
		if (!includes(VITAL_RATINGS, rating)) return { ok: false, reason: 'invalid_rating' };
		const navigationType = raw.navigationType;
		if (!includes(VITAL_NAVIGATION_TYPES, navigationType))
			return { ok: false, reason: 'invalid_navigation_type' };
		const routeId = raw.routeId;
		if (!isAcceptedVitalsRouteId(routeId)) return { ok: false, reason: 'invalid_route_id' };
		events.push(Object.freeze({ name, value, rating, navigationType, routeId }));
	}
	return {
		ok: true,
		payload: Object.freeze({
			version: VITALS_PAYLOAD_VERSION,
			events: Object.freeze(events)
		})
	};
}

/** Read UTF-8 body text with hard byte and time bounds; cancels and unlocks on failure. */
export async function readBoundedVitalsText(
	request: Request,
	maxBytes = MAX_VITALS_BODY_BYTES,
	timeoutMs = DEFAULT_VITALS_READ_TIMEOUT_MS
): Promise<BoundedBodyResult> {
	if (!request.body) return { ok: false, status: 400 };
	const reader = request.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let size = 0;
	let text = '';
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		void reader.cancel().catch(() => undefined);
	}, timeoutMs);
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (timedOut) return { ok: false, status: 408 };
			if (done) break;
			if (value) {
				size += value.byteLength;
				if (size > maxBytes) {
					await reader.cancel().catch(() => undefined);
					return { ok: false, status: 413 };
				}
				text += decoder.decode(value, { stream: true });
			}
		}
		text += decoder.decode();
		return { ok: true, text };
	} catch {
		if (timedOut) return { ok: false, status: 408 };
		return { ok: false, status: 400 };
	} finally {
		clearTimeout(timer);
		try {
			reader.releaseLock();
		} catch {
			// Lock may already be released after cancel.
		}
	}
}

function positiveInteger(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value < 1) return fallback;
	return value;
}

/** Consume one unit from the shared/local quota adapter using a hashed global key. */
export async function consumeVitalsQuota(
	options: {
		readonly quotaMode?: string;
		readonly limit?: number;
		readonly windowMs?: number;
	} = {}
): Promise<QuotaDecision> {
	const key = hashQuotaKey(VITALS_QUOTA_SCOPE, VITALS_QUOTA_PRINCIPAL);
	const limit = positiveInteger(options.limit, DEFAULT_VITALS_QUOTA_LIMIT);
	const windowMs = positiveInteger(options.windowMs, DEFAULT_VITALS_QUOTA_WINDOW_MS);
	try {
		const adapter = await resolveQuotaAdapter(options.quotaMode);
		return await adapter.consume({ key, limit, windowMs });
	} catch (cause) {
		if (cause instanceof QuotaUnavailableError) throw cause;
		throw new QuotaUnavailableError();
	}
}

function emptyResponse(status: number, extraHeaders?: Record<string, string>): Response {
	const headers = new Headers({ 'Cache-Control': 'no-store' });
	if (extraHeaders) {
		for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
	}
	return new Response(null, { status, headers });
}

/**
 * Handle one POST /api/vitals request. Returns a bounded bodyless Response with
 * `Cache-Control: no-store` on every path; untrusted request data never enters logs.
 */
export async function handleVitalsRequest(
	request: Request,
	options: VitalsIngestOptions
): Promise<Response> {
	if (options.enabled !== true) return emptyResponse(404);
	if (request.method !== 'POST') return emptyResponse(405, { Allow: 'POST' });
	const expectedOrigin = normalizeOrigin(options.origin);
	if (!expectedOrigin) return emptyResponse(503);
	if (request.headers.get('origin') !== expectedOrigin) return emptyResponse(403);
	const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	if (contentType !== 'application/json') return emptyResponse(415);
	const maxBytes = positiveInteger(options.maxBytes, MAX_VITALS_BODY_BYTES);
	const contentLength = request.headers.get('content-length');
	if (contentLength !== null) {
		if (!/^\d+$/.test(contentLength) || Number(contentLength) > maxBytes) return emptyResponse(413);
	}
	let decision: QuotaDecision;
	try {
		decision = options.consumeQuota
			? await options.consumeQuota()
			: await consumeVitalsQuota({
					quotaMode: options.quotaMode,
					limit: options.quotaLimit,
					windowMs: options.quotaWindowMs
				});
	} catch {
		return emptyResponse(503);
	}
	if (!decision) return emptyResponse(503);
	if (decision.allowed !== true) {
		const retryAfter =
			typeof decision.retryAfterSeconds === 'number' && Number.isFinite(decision.retryAfterSeconds)
				? String(Math.max(1, Math.ceil(decision.retryAfterSeconds)))
				: undefined;
		return emptyResponse(429, retryAfter ? { 'Retry-After': retryAfter } : undefined);
	}
	const body = await readBoundedVitalsText(
		request,
		maxBytes,
		positiveInteger(options.timeoutMs, DEFAULT_VITALS_READ_TIMEOUT_MS)
	);
	if (!body.ok) return emptyResponse(body.status);
	let parsed: unknown;
	try {
		parsed = JSON.parse(body.text) as unknown;
	} catch {
		return emptyResponse(400);
	}
	const result = parseVitalsPayload(parsed);
	if (!result.ok) return emptyResponse(400);
	if (!isVitalsRelease(options.release)) return emptyResponse(500);
	const record = options.record ?? recordVitalsEvent;
	for (const event of result.payload.events) {
		const report = sanitizeVitalsReport({
			name: event.name,
			value: event.value,
			rating: event.rating,
			navigationType: event.navigationType,
			routeId: event.routeId,
			release: options.release
		});
		if (!report) return emptyResponse(500);
		try {
			record(report);
		} catch {
			// Sink failures are isolated from request handling and never logged with payload data.
		}
	}
	return emptyResponse(204);
}
