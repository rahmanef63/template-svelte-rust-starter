// Pure PWA capability, message, safe-storage and rollback helpers. This module reads no
// browser globals at import time so it can be tested in Node and imported during SSR.

export const PWA_SERVICE_WORKER_URL = '/service-worker.js';
export const PWA_SERVICE_WORKER_OPTIONS = { type: 'module' } as const;
export const PWA_SERVICE_WORKER_SCOPE_PATH = '/';
export const PWA_SERVICE_WORKER_SCRIPT_PATH = '/service-worker.js';
import { APP_ID } from '#lib/config/app-id.ts';

export const PWA_APP_ID = APP_ID;
export const PWA_CHANNEL_NAME = `${PWA_APP_ID}:pwa`;
export const PWA_FLAG_STORAGE_KEY = `${PWA_APP_ID}:pwa:flag`;
export const ACTIVATE_UPDATE_MESSAGE = 'ACTIVATE_UPDATE';
export const UPDATE_ACTIVATED_MESSAGE = 'UPDATE_ACTIVATED';

const MAX_TOKEN_LENGTH = 80;

export function sanitizePwaToken(
	value: unknown,
	fallback = 'unknown',
	maxLength = MAX_TOKEN_LENGTH
): string {
	if (typeof value !== 'string') return fallback;
	const cleaned = value
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, maxLength);
	return cleaned || fallback;
}

export interface ServiceWorkerLike {
	state?: string;
	scriptURL?: string;
	postMessage(message: unknown): void;
	addEventListener?(type: string, listener: (event: unknown) => void): void;
	removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export interface ServiceWorkerRegistrationLike {
	scope?: string;
	scriptURL?: string;
	waiting?: ServiceWorkerLike | null;
	installing?: ServiceWorkerLike | null;
	active?: ServiceWorkerLike | null;
	addEventListener?(type: string, listener: (event: unknown) => void): void;
	removeEventListener?(type: string, listener: (event: unknown) => void): void;
	unregister?(): Promise<boolean>;
	update?(): Promise<void>;
}

export interface ServiceWorkerContainerLike {
	controller?: ServiceWorkerLike | null;
	register(
		url: string,
		options?: { type?: 'module' | 'classic'; scope?: string }
	): Promise<ServiceWorkerRegistrationLike>;
	getRegistrations?(): Promise<readonly ServiceWorkerRegistrationLike[]>;
	addEventListener?(type: string, listener: (event: unknown) => void): void;
	removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export interface NavigatorLike {
	userAgent?: string;
	platform?: string;
	maxTouchPoints?: number;
	standalone?: boolean;
	onLine?: boolean;
	serviceWorker?: ServiceWorkerContainerLike;
}

export interface MediaQueryLike {
	matches: boolean;
	addEventListener?(type: string, listener: (event: unknown) => void): void;
	removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export type MediaQueryReader = (query: string) => MediaQueryLike | null;

export interface StorageLike {
	getItem(key: string): string | null;
	setItem(key: string, value: string): void;
	removeItem(key: string): void;
}

export interface ChannelLike {
	postMessage(message: unknown): void;
	close?(): void;
	addEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
	removeEventListener?(type: 'message', listener: (event: { data: unknown }) => void): void;
	onmessage?: ((event: { data: unknown }) => void) | null;
}

export function detectOnline(navigator?: NavigatorLike | null): boolean {
	return navigator?.onLine !== false;
}

export function detectStandalone(
	navigator?: NavigatorLike | null,
	medias?: MediaQueryReader | null
): boolean {
	if (navigator?.standalone === true) return true;
	const standaloneQuery = medias?.('(display-mode: standalone)');
	return standaloneQuery?.matches === true;
}

export function detectIos(navigator?: NavigatorLike | null): boolean {
	const userAgent = navigator?.userAgent ?? '';
	const platform = navigator?.platform ?? '';
	if (/iphone|ipad|ipod/i.test(userAgent)) return true;
	if (/iphone|ipad|ipod/i.test(platform)) return true;
	// iPadOS 13+ can report a desktop MacIntel user agent with touch support.
	return /macintosh|macintel/i.test(userAgent) && (navigator?.maxTouchPoints ?? 0) > 1;
}

export function isSecurePwaOrigin(origin?: string): boolean {
	if (!origin) return false;
	try {
		const url = new URL(origin);
		if (url.protocol === 'https:') return true;
		const host = url.hostname.toLowerCase();
		return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
	} catch {
		return false;
	}
}

export type RegistrationBlockReason =
	'disabled' | 'not-browser' | 'not-production' | 'no-service-worker' | 'insecure-context';

export interface RegistrationPlanInput {
	enabled: boolean;
	browser: boolean;
	prod: boolean;
	secureContext?: boolean;
	origin?: string;
	serviceWorker?: ServiceWorkerContainerLike | null;
	navigator?: NavigatorLike | null;
}

export interface RegistrationPlan {
	shouldRegister: boolean;
	reason: RegistrationBlockReason | null;
	url: string;
	options: { type: 'module' };
}

export function resolveRegistrationPlan(input: RegistrationPlanInput): RegistrationPlan {
	const base = {
		url: PWA_SERVICE_WORKER_URL,
		options: { type: 'module' as const }
	};
	if (!input.enabled) return { shouldRegister: false, reason: 'disabled', ...base };
	if (!input.browser) return { shouldRegister: false, reason: 'not-browser', ...base };
	if (!input.prod) return { shouldRegister: false, reason: 'not-production', ...base };
	const serviceWorker = input.serviceWorker ?? input.navigator?.serviceWorker ?? null;
	if (!serviceWorker || typeof serviceWorker.register !== 'function') {
		return { shouldRegister: false, reason: 'no-service-worker', ...base };
	}
	const secureContext = input.secureContext ?? isSecurePwaOrigin(input.origin);
	if (!secureContext) return { shouldRegister: false, reason: 'insecure-context', ...base };
	return { shouldRegister: true, reason: null, ...base };
}

export interface CapabilityInput extends RegistrationPlanInput {
	medias?: MediaQueryReader | null;
}

export interface PwaCapabilities {
	serviceWorkerSupported: boolean;
	secureContext: boolean;
	canRegister: boolean;
	online: boolean;
	standalone: boolean;
	ios: boolean;
}

export function detectPwaCapabilities(input: CapabilityInput): PwaCapabilities {
	const serviceWorker = input.serviceWorker ?? input.navigator?.serviceWorker ?? null;
	const serviceWorkerSupported = Boolean(
		serviceWorker && typeof serviceWorker.register === 'function'
	);
	const secureContext = input.secureContext ?? isSecurePwaOrigin(input.origin);
	const plan = resolveRegistrationPlan({ ...input, serviceWorker });
	return {
		serviceWorkerSupported,
		secureContext,
		canRegister: plan.shouldRegister,
		online: detectOnline(input.navigator),
		standalone: detectStandalone(input.navigator, input.medias),
		ios: detectIos(input.navigator)
	};
}

export interface ActivateUpdateMessage {
	type: typeof ACTIVATE_UPDATE_MESSAGE;
}

export interface UpdateActivatedReply {
	type: typeof UPDATE_ACTIVATED_MESSAGE;
	version: string;
}

export function createActivateUpdateMessage(): ActivateUpdateMessage {
	return { type: ACTIVATE_UPDATE_MESSAGE };
}

export function parseUpdateActivatedMessage(value: unknown): UpdateActivatedReply | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
	const record = value as { type?: unknown; version?: unknown };
	if (record.type !== UPDATE_ACTIVATED_MESSAGE) return null;
	return {
		type: UPDATE_ACTIVATED_MESSAGE,
		version: sanitizePwaToken(record.version, 'unknown')
	};
}

export type PwaChannelMessage =
	| { type: 'update-available'; tabId: string; at: number }
	| { type: 'activate-request'; tabId: string; at: number }
	| { type: 'update-activating'; tabId: string; at: number }
	| { type: 'update-activated'; tabId: string; at: number; version: string }
	| { type: 'activation-blocked'; tabId: string; at: number }
	| { type: 'update-dismissed'; tabId: string; at: number }
	| { type: 'dirty-state'; tabId: string; at: number; dirty: boolean }
	| { type: 'dirty-query'; tabId: string; at: number };

export type PwaChannelDraft =
	| { type: 'update-available' }
	| { type: 'activate-request' }
	| { type: 'update-activating' }
	| { type: 'activation-blocked' }
	| { type: 'update-dismissed' }
	| { type: 'dirty-query' }
	| { type: 'dirty-state'; dirty: boolean }
	| { type: 'update-activated'; version: string };

const CHANNEL_MESSAGE_TYPES = new Set<string>([
	'update-available',
	'activate-request',
	'update-activating',
	'update-activated',
	'activation-blocked',
	'update-dismissed',
	'dirty-state',
	'dirty-query'
]);

export function parsePwaChannelMessage(value: unknown): PwaChannelMessage | null {
	if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
	const record = value as Record<string, unknown>;
	const type = record.type;
	if (typeof type !== 'string' || !CHANNEL_MESSAGE_TYPES.has(type)) return null;
	const tabId = typeof record.tabId === 'string' ? record.tabId.trim().slice(0, 64) : '';
	if (!tabId || !/^[A-Za-z0-9._:-]+$/.test(tabId)) return null;
	const at =
		typeof record.at === 'number' && Number.isFinite(record.at)
			? Math.max(0, Math.trunc(record.at))
			: 0;
	switch (type) {
		case 'update-available':
			return { type, tabId, at };
		case 'activate-request':
			return { type, tabId, at };
		case 'update-activating':
			return { type, tabId, at };
		case 'activation-blocked':
			return { type, tabId, at };
		case 'update-dismissed':
			return { type, tabId, at };
		case 'update-activated':
			return { type, tabId, at, version: sanitizePwaToken(record.version) };
		case 'dirty-state':
			if (typeof record.dirty !== 'boolean') return null;
			return { type, tabId, at, dirty: record.dirty };
		case 'dirty-query':
			return { type, tabId, at };
		default:
			return null;
	}
}

export interface PwaStoredFlag {
	status: 'update-available' | 'update-activated';
	at: number;
	version?: string;
}

export function encodeSafeFlag(flag: PwaStoredFlag): string {
	const payload: PwaStoredFlag = {
		status: flag.status === 'update-activated' ? 'update-activated' : 'update-available',
		at: Number.isFinite(flag.at) ? Math.max(0, Math.trunc(flag.at)) : 0
	};
	if (typeof flag.version === 'string' && flag.version.trim() !== '') {
		payload.version = sanitizePwaToken(flag.version);
	}
	return JSON.stringify(payload);
}

export function parseSafeFlag(raw: string | null | undefined): PwaStoredFlag | null {
	if (typeof raw !== 'string' || raw.trim() === '') return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
	const record = parsed as Record<string, unknown>;
	const status = record.status;
	if (status !== 'update-available' && status !== 'update-activated') return null;
	const at =
		typeof record.at === 'number' && Number.isFinite(record.at)
			? Math.max(0, Math.trunc(record.at))
			: 0;
	const flag: PwaStoredFlag = { status, at };
	if (typeof record.version === 'string' && record.version.trim() !== '') {
		flag.version = sanitizePwaToken(record.version);
	}
	return flag;
}

export function writeSafeFlag(storage: StorageLike | null | undefined, flag: PwaStoredFlag): void {
	if (!storage) return;
	try {
		storage.setItem(PWA_FLAG_STORAGE_KEY, encodeSafeFlag(flag));
	} catch {
		// Storage can be full or blocked in private windows; coordination is best effort.
	}
}

export function readSafeFlag(storage: StorageLike | null | undefined): PwaStoredFlag | null {
	if (!storage) return null;
	try {
		return parseSafeFlag(storage.getItem(PWA_FLAG_STORAGE_KEY));
	} catch {
		return null;
	}
}

export interface OwnRegistrationMatch {
	origin: string;
	scopePath?: string;
	scriptPath?: string;
}

function normalizePath(
	value: string | undefined,
	fallback: string,
	trailingSlash: boolean
): string {
	const raw = (value ?? fallback).trim() || fallback;
	const prefixed = raw.startsWith('/') ? raw : `/${raw}`;
	const trimmed = prefixed.replace(/\/+$/, '');
	if (!trimmed) return '/';
	return trailingSlash ? `${trimmed}/` : trimmed;
}

function collectRegistrationScriptUrls(registration: ServiceWorkerRegistrationLike): string[] {
	const urls: string[] = [];
	if (typeof registration.scriptURL === 'string' && registration.scriptURL !== '') {
		urls.push(registration.scriptURL);
	}
	for (const worker of [registration.active, registration.waiting, registration.installing]) {
		if (worker && typeof worker.scriptURL === 'string' && worker.scriptURL !== '') {
			urls.push(worker.scriptURL);
		}
	}
	return urls;
}

export function isOwnPwaRegistration(
	registration: ServiceWorkerRegistrationLike,
	match: OwnRegistrationMatch
): boolean {
	let expectedOrigin: string;
	try {
		expectedOrigin = new URL(match.origin).origin;
	} catch {
		return false;
	}
	const expectedScopePath = normalizePath(match.scopePath, PWA_SERVICE_WORKER_SCOPE_PATH, true);
	const expectedScriptPath = normalizePath(match.scriptPath, PWA_SERVICE_WORKER_SCRIPT_PATH, false);

	if (typeof registration.scope !== 'string' || registration.scope === '') return false;
	try {
		const scopeUrl = new URL(registration.scope, expectedOrigin);
		if (scopeUrl.origin !== expectedOrigin) return false;
		if (scopeUrl.search || scopeUrl.hash) return false;
		const scopePath = scopeUrl.pathname.endsWith('/') ? scopeUrl.pathname : `${scopeUrl.pathname}/`;
		if (scopePath !== expectedScopePath) return false;
	} catch {
		return false;
	}

	const scriptUrls = collectRegistrationScriptUrls(registration);
	if (scriptUrls.length === 0) return false;
	return scriptUrls.every((scriptUrl) => {
		try {
			const url = new URL(scriptUrl, expectedOrigin);
			return (
				url.origin === expectedOrigin &&
				url.pathname === expectedScriptPath &&
				!url.search &&
				!url.hash
			);
		} catch {
			return false;
		}
	});
}

export function selectOwnPwaRegistrations(
	registrations: readonly ServiceWorkerRegistrationLike[],
	match: OwnRegistrationMatch
): ServiceWorkerRegistrationLike[] {
	return registrations.filter((registration) => isOwnPwaRegistration(registration, match));
}
