// Pure service-worker policy helpers. Keep this module free of worker globals and
// SvelteKit aliases so it can be unit tested in Node and imported by the built worker.
import { APP_ID } from '../lib/config/app-id.ts';

export const SW_APP_ID = APP_ID;
export const OFFLINE_FALLBACK_PATH = 'offline.html';
export const DEFAULT_MAX_RETAINED_OLD_CACHES = 2;
export const DEFAULT_MAX_CACHE_DELETIONS = 8;
export const ACTIVATE_UPDATE_MESSAGE = 'ACTIVATE_UPDATE';
export const UPDATE_ACTIVATED_REPLY = 'UPDATE_ACTIVATED';

const EXCLUDED_FIRST_SEGMENTS = new Set([
	'api',
	'auth',
	'mcp',
	'convex',
	'.well-known',
	'token',
	'tokens'
]);

const SENSITIVE_REQUEST_HEADERS = ['authorization', 'range'];
const DATA_REQUEST_HEADERS = ['x-sveltekit-action', 'x-sveltekit-pathname', 'x-sveltekit-search'];

/** Minimal read-only header collection shared by Fetch `Request`/`Response`/`Headers`. */
export interface HeaderReader {
	get(name: string): string | null;
}

export interface PolicyRequest {
	url: string;
	method?: string;
	mode?: string;
	destination?: string;
	headers?: HeaderReader;
}

export interface PolicyResponse {
	status: number;
	type?: string;
	url?: string;
	redirected?: boolean;
	headers: HeaderReader;
}

export interface ImmutableAsset {
	path: string;
}

export interface ImmutableAssetIndex {
	urls: string[];
	pathnames: string[];
	prefix: string | null;
}

export type BypassReason =
	| 'invalid-url'
	| 'method'
	| 'cross-origin'
	| 'sensitive-request'
	| 'excluded-path'
	| 'data-request'
	| 'not-asset';

export type RequestClassification =
	| { action: 'asset'; pathname: string; url: string; store: boolean }
	| { action: 'navigation'; url: string }
	| { action: 'bypass'; reason: BypassReason };

export interface RequestPolicyOptions {
	origin: string;
	immutablePaths: ReadonlySet<string>;
	immutablePrefix?: string | null;
}

export interface CleanupOptions {
	appId: string;
	scope: string;
	version: string;
	maxRetainedOld?: number;
	maxDelete?: number;
}

export interface CleanupPlan {
	keep: string[];
	remove: string[];
	deferred: string[];
	foreign: string[];
}

export interface ActivateUpdateMessage {
	type: typeof ACTIVATE_UPDATE_MESSAGE;
}

export interface UpdateActivatedReply {
	type: typeof UPDATE_ACTIVATED_REPLY;
	version: string;
}

function headerValue(headers: HeaderReader | undefined, name: string): string {
	if (!headers || typeof headers.get !== 'function') return '';
	const value = headers.get(name);
	return typeof value === 'string' ? value.toLowerCase() : '';
}

function hasAnyHeader(headers: HeaderReader | undefined, names: readonly string[]): boolean {
	return names.some((name) => headerValue(headers, name) !== '');
}

export function sanitizeCacheSegment(value: string, fallback: string): string {
	const cleaned = String(value ?? '')
		.trim()
		.replace(/[^A-Za-z0-9._-]+/g, '_')
		.replace(/^_+|_+$/g, '')
		.slice(0, 80);
	return cleaned || fallback;
}

export function scopeKey(scope: string): string {
	let pathname: string;
	try {
		pathname = new URL(scope).pathname;
	} catch {
		pathname = '/';
	}
	try {
		pathname = decodeURIComponent(pathname);
	} catch {
		// Keep the raw pathname when it contains malformed escapes.
	}
	const trimmed = pathname.replace(/^\/+|\/+$/g, '');
	return sanitizeCacheSegment(trimmed, 'root');
}

export function cachePrefix(appId: string, scope: string): string {
	return `pwa:${sanitizeCacheSegment(appId, 'app')}:${scopeKey(scope)}:`;
}

export function cacheName(appId: string, scope: string, version: string): string {
	return `${cachePrefix(appId, scope)}${sanitizeCacheSegment(version, 'unknown')}`;
}

export function resolveScopeUrl(scope: string, relativePath: string): string {
	const base = scope.endsWith('/') ? scope : `${scope}/`;
	return new URL(relativePath.replace(/^\/+/, ''), base).href;
}

export function offlineFallbackUrl(scope: string): string {
	return resolveScopeUrl(scope, OFFLINE_FALLBACK_PATH);
}

export function buildImmutableAssetIndex(
	immutable: readonly ImmutableAsset[],
	scope: string
): ImmutableAssetIndex {
	let scopeUrl: URL;
	try {
		scopeUrl = new URL(scope.endsWith('/') ? scope : `${scope}/`);
	} catch {
		return { urls: [], pathnames: [], prefix: null };
	}
	const urls = new Set<string>();
	const pathnames = new Set<string>();
	let prefix: string | null = null;

	for (const asset of immutable) {
		const relative = String(asset?.path ?? '').replace(/^\/+/, '');
		if (!relative || relative.includes('://')) continue;
		let url: URL;
		try {
			url = new URL(relative, scopeUrl);
		} catch {
			continue;
		}
		if (url.origin !== scopeUrl.origin) continue;
		if (!url.pathname.startsWith(scopeUrl.pathname)) continue;
		if (url.search) continue;
		urls.add(url.href);
		pathnames.add(url.pathname);
		if (prefix === null) {
			const match = /^(.*\/immutable\/)/.exec(url.pathname);
			if (match) prefix = match[1];
		}
	}

	return { urls: [...urls], pathnames: [...pathnames], prefix };
}

export function isExcludedPath(pathname: string): boolean {
	const segments = pathname.toLowerCase().split('/').filter(Boolean);
	if (segments.length === 0) return false;
	return EXCLUDED_FIRST_SEGMENTS.has(segments[0]);
}

export function isDataRequestPath(pathname: string): boolean {
	const lower = pathname.toLowerCase();
	return (
		lower === '/__data.json' ||
		lower.endsWith('/__data.json') ||
		lower.endsWith('.html__data.json') ||
		lower === '/__route.js' ||
		lower.endsWith('/__route.js') ||
		lower.endsWith('.html__route.js')
	);
}

export function classifyRequest(
	request: PolicyRequest,
	options: RequestPolicyOptions
): RequestClassification {
	const method = (request.method ?? 'GET').toUpperCase();
	if (method !== 'GET') return { action: 'bypass', reason: 'method' };

	let url: URL;
	try {
		url = new URL(request.url);
	} catch {
		return { action: 'bypass', reason: 'invalid-url' };
	}
	if (url.origin !== options.origin) return { action: 'bypass', reason: 'cross-origin' };

	if (hasAnyHeader(request.headers, SENSITIVE_REQUEST_HEADERS)) {
		return { action: 'bypass', reason: 'sensitive-request' };
	}
	if (hasAnyHeader(request.headers, DATA_REQUEST_HEADERS)) {
		return { action: 'bypass', reason: 'data-request' };
	}

	const { pathname } = url;
	if (isDataRequestPath(pathname)) return { action: 'bypass', reason: 'data-request' };
	if (isExcludedPath(pathname)) return { action: 'bypass', reason: 'excluded-path' };
	if (request.mode === 'navigate') return { action: 'navigation', url: url.href };

	// Asset URLs are content-hashed paths without query strings. Everything else stays
	// on the browser's native network path and is never intercepted or stored.
	if (url.search) return { action: 'bypass', reason: 'not-asset' };
	if (options.immutablePaths.has(pathname)) {
		return { action: 'asset', pathname, url: url.href, store: true };
	}
	if (options.immutablePrefix && pathname.startsWith(options.immutablePrefix)) {
		return { action: 'asset', pathname, url: url.href, store: false };
	}
	return { action: 'bypass', reason: 'not-asset' };
}

function hasUnsafeResponseHeaders(response: PolicyResponse): boolean {
	const cacheControl = headerValue(response.headers, 'cache-control');
	if (/(?:^|[,\s])(?:no-store|private)(?:[,\s=]|$)/.test(cacheControl)) return true;
	if (headerValue(response.headers, 'set-cookie') !== '') return true;
	const vary = headerValue(response.headers, 'vary').split(',');
	if (vary.some((field) => ['*', 'cookie', 'authorization'].includes(field.trim()))) return true;
	return false;
}

function isBasicOkResponse(response: PolicyResponse, origin?: string): boolean {
	if (response.status !== 200) return false;
	if (response.redirected) return false;
	if (response.type !== undefined && response.type !== 'basic') return false;
	if (origin && response.url) {
		try {
			if (new URL(response.url).origin !== origin) return false;
		} catch {
			return false;
		}
	}
	if (hasUnsafeResponseHeaders(response)) return false;
	return true;
}

export function isCacheableAssetResponse(
	response: PolicyResponse,
	options?: { origin?: string }
): boolean {
	if (!isBasicOkResponse(response, options?.origin)) return false;
	const contentType = headerValue(response.headers, 'content-type');
	if (!contentType) return false;
	if (
		contentType.includes('text/html') ||
		contentType.includes('application/xhtml') ||
		contentType.includes('application/json') ||
		/\+json(?:\s*;|$)/.test(contentType)
	) {
		return false;
	}
	return true;
}

export function isCacheableOfflineFallbackResponse(
	response: PolicyResponse,
	options?: { origin?: string }
): boolean {
	if (!isBasicOkResponse(response, options?.origin)) return false;
	const contentType = headerValue(response.headers, 'content-type');
	return contentType.startsWith('text/html');
}

export function shouldStoreAssetResponse(
	classification: RequestClassification,
	response: PolicyResponse,
	options?: { origin?: string }
): boolean {
	return (
		classification.action === 'asset' &&
		classification.store &&
		isCacheableAssetResponse(response, options)
	);
}

function compareVersionsDescending(a: string, b: string): number {
	const compared = b.localeCompare(a, 'en', { numeric: true, sensitivity: 'base' });
	return compared !== 0 ? compared : b.localeCompare(a);
}

export function planCacheCleanup(
	cacheNames: readonly string[],
	options: CleanupOptions
): CleanupPlan {
	const prefix = cachePrefix(options.appId, options.scope);
	const current = cacheName(options.appId, options.scope, options.version);
	const maxRetainedOld = Math.max(0, options.maxRetainedOld ?? DEFAULT_MAX_RETAINED_OLD_CACHES);
	const maxDelete = Math.max(0, options.maxDelete ?? DEFAULT_MAX_CACHE_DELETIONS);

	const foreign: string[] = [];
	const ours = new Set<string>();
	for (const name of cacheNames) {
		if (name === current || name.startsWith(prefix)) ours.add(name);
		else foreign.push(name);
	}

	const old = [...ours]
		.filter((name) => name !== current)
		.map((name) => ({ name, version: name.slice(prefix.length) }))
		.sort((a, b) => compareVersionsDescending(a.version, b.version));

	const keep = [
		...(ours.has(current) ? [current] : []),
		...old.slice(0, maxRetainedOld).map((entry) => entry.name)
	];
	const candidates = old.slice(maxRetainedOld);
	const remove = candidates.slice(0, maxDelete).map((entry) => entry.name);
	const deferred = candidates.slice(maxDelete).map((entry) => entry.name);

	return { keep, remove, deferred, foreign };
}

export function isActivateUpdateMessage(value: unknown): value is ActivateUpdateMessage {
	return (
		typeof value === 'object' &&
		value !== null &&
		(value as { type?: unknown }).type === ACTIVATE_UPDATE_MESSAGE
	);
}

export function updateActivatedReply(version: string): UpdateActivatedReply {
	return {
		type: UPDATE_ACTIVATED_REPLY,
		version: sanitizeCacheSegment(version, 'unknown')
	};
}
