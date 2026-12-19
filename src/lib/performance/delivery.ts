// Browser-safe payload builder and same-origin delivery helper for RUM vitals.
// Only allowlisted metric fields leave the page; fetch omits credentials and
// referrers and never follows redirects.

import {
	VITAL_NAMES,
	VITAL_NAVIGATION_TYPES,
	VITAL_RATINGS,
	VITAL_VALUE_RANGES,
	isAcceptedVitalsRouteId,
	type VitalNavigationType,
	type VitalName,
	type VitalRating
} from './vitals.ts';

export const VITALS_ENDPOINT = '/api/vitals';
export const VITALS_PAYLOAD_VERSION = 1;
export const MAX_VITALS_BATCH_EVENTS = 10;
export const MAX_VITALS_ENDPOINT_LENGTH = 256;

export interface VitalsDeliveryEvent {
	readonly name: VitalName;
	readonly value: number;
	readonly rating: VitalRating;
	readonly navigationType: VitalNavigationType;
	readonly routeId: string;
}

export interface VitalsBatchPayload {
	readonly version: typeof VITALS_PAYLOAD_VERSION;
	readonly events: readonly VitalsDeliveryEvent[];
}

export type VitalsDeliveryReason =
	| 'no_events'
	| 'invalid_endpoint'
	| 'invalid_events'
	| 'fetch_unavailable'
	| 'response_error'
	| 'failed';

export interface DeliverVitalsOptions {
	readonly events: readonly unknown[];
	readonly fetchImpl?: typeof fetch;
	readonly endpoint?: string;
	/** Expected page origin when available; used to prove the endpoint stays same-origin. */
	readonly origin?: string | null;
	readonly keepalive?: boolean;
}

export interface VitalsDeliveryOutcome {
	readonly delivered: boolean;
	readonly eventCount: number;
	readonly reason?: VitalsDeliveryReason;
	readonly status?: number;
}

function includes<T extends string>(values: readonly T[], value: unknown): value is T {
	return typeof value === 'string' && values.includes(value as T);
}

function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x20 || code === 0x7f) return true;
	}
	return false;
}

/** Only a bounded absolute-path endpoint is accepted; absolute URLs, queries and fragments are rejected. */
export function isSafeVitalsEndpoint(endpoint: unknown): endpoint is string {
	if (typeof endpoint !== 'string') return false;
	if (endpoint.length === 0 || endpoint.length > MAX_VITALS_ENDPOINT_LENGTH) return false;
	if (!endpoint.startsWith('/') || endpoint.startsWith('//')) return false;
	if (endpoint.includes('\\') || endpoint.includes('?') || endpoint.includes('#')) return false;
	return !hasControlCharacter(endpoint);
}

/**
 * Resolve an endpoint against the page origin and verify it cannot leave that origin.
 * Passing `undefined` origin still requires a safe relative path (browser fetch is same-origin).
 */
export function resolveVitalsEndpoint(
	endpoint: string = VITALS_ENDPOINT,
	origin?: string | null
): string | undefined {
	if (!isSafeVitalsEndpoint(endpoint)) return undefined;
	if (origin === undefined || origin === null) return endpoint;
	let expected: URL;
	try {
		expected = new URL(origin);
	} catch {
		return undefined;
	}
	if (!['http:', 'https:'].includes(expected.protocol) || expected.username || expected.password)
		return undefined;
	try {
		const resolved = new URL(endpoint, expected.origin);
		if (resolved.origin !== expected.origin) return undefined;
		if (resolved.pathname !== endpoint || resolved.search || resolved.hash) return undefined;
		return endpoint;
	} catch {
		return undefined;
	}
}

/** Rebuild one delivery event from allowlisted fields only; anything invalid is dropped. */
export function sanitizeVitalsDeliveryEvent(raw: unknown): VitalsDeliveryEvent | undefined {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
	const record = raw as Record<string, unknown>;
	const name = record.name;
	if (!includes(VITAL_NAMES, name)) return undefined;
	const value = record.value;
	const [min, max] = VITAL_VALUE_RANGES[name];
	if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max)
		return undefined;
	const rating = record.rating;
	if (!includes(VITAL_RATINGS, rating)) return undefined;
	const navigationType = record.navigationType;
	if (!includes(VITAL_NAVIGATION_TYPES, navigationType)) return undefined;
	const routeId = record.routeId;
	if (!isAcceptedVitalsRouteId(routeId)) return undefined;
	return Object.freeze({ name, value, rating, navigationType, routeId });
}

export function buildVitalsBatchPayload(
	events: readonly unknown[]
): VitalsBatchPayload | undefined {
	const sanitized: VitalsDeliveryEvent[] = [];
	for (const event of events) {
		const clean = sanitizeVitalsDeliveryEvent(event);
		if (!clean) continue;
		sanitized.push(clean);
		if (sanitized.length >= MAX_VITALS_BATCH_EVENTS) break;
	}
	if (sanitized.length === 0) return undefined;
	return Object.freeze({
		version: VITALS_PAYLOAD_VERSION,
		events: Object.freeze(sanitized)
	});
}

/**
 * Deliver one bounded batch. Never throws and never retries; failures are reported
 * as an outcome so telemetry can never disturb the host UI.
 */
export async function deliverVitalsBatch(
	options: DeliverVitalsOptions
): Promise<VitalsDeliveryOutcome> {
	const events = Array.isArray(options.events) ? options.events : [];
	if (events.length === 0) return { delivered: false, eventCount: 0, reason: 'no_events' };
	const endpoint = resolveVitalsEndpoint(options.endpoint ?? VITALS_ENDPOINT, options.origin);
	if (!endpoint) return { delivered: false, eventCount: 0, reason: 'invalid_endpoint' };
	const payload = buildVitalsBatchPayload(events);
	if (!payload) return { delivered: false, eventCount: 0, reason: 'invalid_events' };
	const fetchImpl =
		options.fetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : undefined);
	if (!fetchImpl) return { delivered: false, eventCount: 0, reason: 'fetch_unavailable' };
	try {
		const response = await fetchImpl(endpoint, {
			method: 'POST',
			headers: { 'Content-Type': 'application/json' },
			body: JSON.stringify(payload),
			credentials: 'omit',
			referrerPolicy: 'no-referrer',
			cache: 'no-store',
			mode: 'same-origin',
			redirect: 'error',
			keepalive: options.keepalive === true
		});
		const status = typeof response?.status === 'number' ? response.status : undefined;
		const ok = response?.ok === true || status === 204;
		if (!ok) {
			return {
				delivered: false,
				eventCount: payload.events.length,
				reason: 'response_error',
				...(status !== undefined ? { status } : {})
			};
		}
		return {
			delivered: true,
			eventCount: payload.events.length,
			...(status !== undefined ? { status } : {})
		};
	} catch {
		return { delivered: false, eventCount: payload.events.length, reason: 'failed' };
	}
}
