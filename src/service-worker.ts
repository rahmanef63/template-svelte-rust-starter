/// <reference lib="webworker" />
import { version } from '$app/env';
import { immutable } from '$app/manifest';
import { self } from '$app/service-worker';
import {
	SW_APP_ID,
	buildImmutableAssetIndex,
	cacheName,
	cachePrefix,
	classifyRequest,
	isActivateUpdateMessage,
	isCacheableAssetResponse,
	isCacheableOfflineFallbackResponse,
	offlineFallbackUrl,
	planCacheCleanup,
	shouldStoreAssetResponse,
	updateActivatedReply,
	type PolicyRequest,
	type PolicyResponse,
	type RequestClassification,
	type UpdateActivatedReply
} from './service-worker/policy';

const SCOPE = self.registration.scope;
const ORIGIN = new URL(SCOPE).origin;
const BUILD_VERSION = version || 'dev';
const APP_ID = SW_APP_ID;
const CURRENT_CACHE = cacheName(APP_ID, SCOPE, BUILD_VERSION);
const APP_CACHE_PREFIX = cachePrefix(APP_ID, SCOPE);
const OFFLINE_URL = offlineFallbackUrl(SCOPE);
const ASSET_INDEX = buildImmutableAssetIndex(immutable, SCOPE);
const POLICY_OPTIONS = {
	origin: ORIGIN,
	immutablePaths: new Set(ASSET_INDEX.pathnames),
	immutablePrefix: ASSET_INDEX.prefix
} as const;
// Keep the immediately previous build caches for tabs that still run old chunks;
// cleanup stays scoped to this app id + scope and bounded per activation.
const MAX_RETAINED_OLD_CACHES = 2;
const MAX_CACHE_DELETIONS = 8;

function toPolicyRequest(request: Request): PolicyRequest {
	return {
		url: request.url,
		method: request.method,
		mode: request.mode,
		destination: request.destination,
		headers: request.headers
	};
}

function toPolicyResponse(response: Response): PolicyResponse {
	return {
		status: response.status,
		type: response.type,
		url: response.url,
		redirected: response.redirected,
		headers: response.headers
	};
}

async function appScopedCacheNames(): Promise<string[]> {
	const names = await caches.keys();
	return names.filter((name) => name.startsWith(APP_CACHE_PREFIX));
}

async function matchInAppCaches(url: string): Promise<Response | undefined> {
	const current = await caches.open(CURRENT_CACHE);
	const hit = await current.match(url);
	if (hit) return hit;

	for (const name of await appScopedCacheNames()) {
		if (name === CURRENT_CACHE) continue;
		const cache = await caches.open(name);
		const match = await cache.match(url);
		if (match) return match;
	}
	return undefined;
}

async function precache(): Promise<void> {
	const cache = await caches.open(CURRENT_CACHE);
	const entries: Array<{ url: string; kind: 'asset' | 'offline' }> = [
		{ url: OFFLINE_URL, kind: 'offline' },
		...ASSET_INDEX.urls.map((url) => ({ url, kind: 'asset' as const }))
	];

	await Promise.all(
		entries.map(async ({ url, kind }) => {
			const response = await fetch(new Request(url, { credentials: 'omit', cache: 'reload' }));
			const policy = toPolicyResponse(response);
			const allowed =
				kind === 'offline'
					? isCacheableOfflineFallbackResponse(policy, { origin: ORIGIN })
					: isCacheableAssetResponse(policy, { origin: ORIGIN });
			if (!allowed) {
				throw new Error(`Refusing to precache ${url} (status ${response.status})`);
			}
			await cache.put(url, response);
		})
	);
}

async function activate(): Promise<void> {
	const names = await caches.keys();
	const plan = planCacheCleanup(names, {
		appId: APP_ID,
		scope: SCOPE,
		version: BUILD_VERSION,
		maxRetainedOld: MAX_RETAINED_OLD_CACHES,
		maxDelete: MAX_CACHE_DELETIONS
	});
	await Promise.all(plan.remove.map((name) => caches.delete(name)));
	await self.clients.claim();
}

async function handleNavigation(request: Request): Promise<Response> {
	try {
		return await fetch(request);
	} catch {
		const fallback = await matchInAppCaches(OFFLINE_URL);
		return fallback ?? Response.error();
	}
}

async function handleAsset(
	request: Request,
	classification: Extract<RequestClassification, { action: 'asset' }>
): Promise<Response> {
	const cached = await matchInAppCaches(classification.url);
	if (cached) return cached;

	const response = await fetch(request);
	if (shouldStoreAssetResponse(classification, toPolicyResponse(response), { origin: ORIGIN })) {
		const cache = await caches.open(CURRENT_CACHE);
		await cache.put(classification.url, response.clone());
	}
	return response;
}

async function replyToUpdate(
	event: ExtendableMessageEvent,
	reply: UpdateActivatedReply
): Promise<void> {
	const port = event.ports?.[0];
	if (port) {
		port.postMessage(reply);
		return;
	}

	const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
	if (clients.length > 0) {
		for (const client of clients) client.postMessage(reply);
		return;
	}

	const source = event.source;
	if (source && 'postMessage' in source && typeof source.postMessage === 'function') {
		source.postMessage(reply);
	}
}

async function activateUpdate(event: ExtendableMessageEvent): Promise<void> {
	await self.skipWaiting();
	await replyToUpdate(event, updateActivatedReply(BUILD_VERSION));
}

self.addEventListener('install', (event: ExtendableEvent) => {
	event.waitUntil(precache());
});

self.addEventListener('activate', (event: ExtendableEvent) => {
	event.waitUntil(activate());
});

self.addEventListener('fetch', (event: FetchEvent) => {
	const decision = classifyRequest(toPolicyRequest(event.request), POLICY_OPTIONS);
	if (decision.action === 'bypass') return;
	if (decision.action === 'navigation') {
		event.respondWith(handleNavigation(event.request));
		return;
	}
	if (decision.action === 'asset') {
		event.respondWith(handleAsset(event.request, decision));
	}
});

self.addEventListener('message', (event: ExtendableMessageEvent) => {
	if (!isActivateUpdateMessage(event.data)) return;
	event.waitUntil(activateUpdate(event));
});
