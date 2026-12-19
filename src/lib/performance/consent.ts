// Browser-safe consent, opt-out and sampling gates for opt-in RUM collection.
// No storage, cookies, network or server imports: consent is supplied by the
// host product (callback or DOM attributes) and opt-out signals fail closed.

export const DEFAULT_VITALS_SAMPLE_RATE = 0.1;
export const MAX_VITALS_SAMPLE_RATE = 1;
export const VITALS_CONSENT_DATASET_KEY = 'perfVitalsConsent';
export const VITALS_OPT_OUT_DATASET_KEY = 'perfVitalsOptOut';
export const VITALS_OPT_OUT_EVENT = 'starter:vitals:optout';

export type VitalsConsentSource = boolean | (() => boolean);

export interface VitalsDatasetLike {
	readonly dataset?: Readonly<Record<string, string | undefined>> | null;
}

export interface VitalsDocumentLike {
	readonly documentElement?: VitalsDatasetLike | null;
	readonly visibilityState?: string;
	readonly hidden?: boolean;
}

export interface VitalsNavigatorLike {
	readonly globalPrivacyControl?: unknown;
	readonly doNotTrack?: unknown;
	readonly msDoNotTrack?: unknown;
}

export interface VitalsWindowPrivacyLike {
	readonly doNotTrack?: unknown;
}

export interface VitalsPrivacyEnvironment {
	readonly navigator?: VitalsNavigatorLike | null;
	readonly window?: VitalsWindowPrivacyLike | null;
	readonly document?: VitalsDocumentLike | null;
}

export interface VitalsConsentOptions extends VitalsPrivacyEnvironment {
	/** Explicit host-product consent; when omitted, `data-perf-vitals-consent="granted"` is required. */
	readonly consent?: VitalsConsentSource;
	/** Optional product-specific opt-out check; a throw or true value denies consent. */
	readonly isOptedOut?: () => boolean;
}

function safeCall(check: (() => boolean) | undefined): boolean {
	if (!check) return false;
	try {
		return check() === true;
	} catch {
		return false;
	}
}

function datasetOf(
	document: VitalsDocumentLike | null | undefined
): Readonly<Record<string, string | undefined>> | undefined {
	try {
		return document?.documentElement?.dataset ?? undefined;
	} catch {
		return undefined;
	}
}

/** Standard privacy signals: Global Privacy Control and Do Not Track. */
export function isPrivacySignalOptedOut(environment: VitalsPrivacyEnvironment = {}): boolean {
	try {
		const navigator = environment.navigator;
		if (navigator) {
			const gpc = navigator.globalPrivacyControl;
			if (gpc === true || gpc === '1') return true;
			const dnt = navigator.doNotTrack;
			if (dnt === '1' || dnt === 'yes') return true;
			if (navigator.msDoNotTrack === '1') return true;
		}
		const windowDnt = environment.window?.doNotTrack;
		if (windowDnt === '1' || windowDnt === 'yes') return true;
	} catch {
		return true;
	}
	return false;
}

/** Document-level opt-out attribute (`data-perf-vitals-opt-out="true"`). */
export function isDocumentOptedOut(document: VitalsDocumentLike | null | undefined): boolean {
	const value = datasetOf(document)?.[VITALS_OPT_OUT_DATASET_KEY]?.trim().toLowerCase();
	return value === 'true' || value === '1' || value === 'yes';
}

function hasDocumentConsent(document: VitalsDocumentLike | null | undefined): boolean {
	return datasetOf(document)?.[VITALS_CONSENT_DATASET_KEY]?.trim().toLowerCase() === 'granted';
}

/**
 * True only when explicit consent is granted and no opt-out/GPC/DNT signal applies.
 * Missing signals, throws and ambiguous values all fail closed.
 */
export function isVitalsConsentGranted(options: VitalsConsentOptions = {}): boolean {
	if (isPrivacySignalOptedOut(options)) return false;
	if (isDocumentOptedOut(options.document)) return false;
	if (options.isOptedOut !== undefined) {
		try {
			if (options.isOptedOut() === true) return false;
		} catch {
			return false;
		}
	}
	if (options.consent !== undefined) {
		if (typeof options.consent === 'function') return safeCall(options.consent);
		return options.consent === true;
	}
	return hasDocumentConsent(options.document);
}

/**
 * Parse and cap a sampling rate to [0, 1]. Empty/unset uses the safe default (0.1);
 * non-numeric values fail closed to 0; values above 1 are capped at 1.
 */
export function parseVitalsSampleRate(
	value: unknown,
	fallback = DEFAULT_VITALS_SAMPLE_RATE
): number {
	if (value === undefined || value === null) return fallback;
	if (typeof value === 'string' && value.trim() === '') return fallback;
	const numeric =
		typeof value === 'number'
			? value
			: typeof value === 'string'
				? Number(value.trim())
				: Number.NaN;
	if (!Number.isFinite(numeric)) return 0;
	if (numeric <= 0) return 0;
	if (numeric >= MAX_VITALS_SAMPLE_RATE) return MAX_VITALS_SAMPLE_RATE;
	return numeric;
}

export interface VitalsSamplerOptions {
	readonly sampleRate?: unknown;
	readonly random?: () => number;
}

export interface VitalsSampler {
	readonly sampleRate: number;
	shouldSample: () => boolean;
}

export function createVitalsSampler(options: VitalsSamplerOptions = {}): VitalsSampler {
	const sampleRate = parseVitalsSampleRate(options.sampleRate);
	const random = options.random ?? Math.random;
	return {
		sampleRate,
		shouldSample(): boolean {
			if (sampleRate <= 0) return false;
			if (sampleRate >= MAX_VITALS_SAMPLE_RATE) return true;
			try {
				const draw = random();
				return typeof draw === 'number' && Number.isFinite(draw) && draw >= 0 && draw < sampleRate;
			} catch {
				return false;
			}
		}
	};
}
