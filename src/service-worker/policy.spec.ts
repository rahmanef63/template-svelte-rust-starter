import { APP_ID } from '../lib/config/app-id.ts';
import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import {
	ACTIVATE_UPDATE_MESSAGE,
	SW_APP_ID,
	UPDATE_ACTIVATED_REPLY,
	buildImmutableAssetIndex,
	cacheName,
	cachePrefix,
	classifyRequest,
	isActivateUpdateMessage,
	isCacheableAssetResponse,
	isCacheableOfflineFallbackResponse,
	offlineFallbackUrl,
	planCacheCleanup,
	scopeKey,
	shouldStoreAssetResponse,
	updateActivatedReply,
	type HeaderReader,
	type PolicyRequest,
	type PolicyResponse,
	type RequestClassification
} from './policy';

const ORIGIN = 'https://app.example.test';
const SCOPE = `${ORIGIN}/`;
const IMMUTABLE = [
	{ path: '_app/immutable/entry/start.abc123.js' },
	{ path: '_app/immutable/chunks/app.def456.js' },
	{ path: '_app/immutable/assets/app.789abc.css' }
];
const INDEX = buildImmutableAssetIndex(IMMUTABLE, SCOPE);
const POLICY = {
	origin: ORIGIN,
	immutablePaths: new Set(INDEX.pathnames),
	immutablePrefix: INDEX.prefix
};
const ASSET_PATH = '/_app/immutable/chunks/app.def456.js';
const ASSET_URL = `${ORIGIN}${ASSET_PATH}`;

function headers(entries: Record<string, string> = {}): HeaderReader {
	const map = new Map(Object.entries(entries).map(([key, value]) => [key.toLowerCase(), value]));
	return { get: (name) => map.get(name.toLowerCase()) ?? null };
}

function req(url: string, init: Partial<PolicyRequest> = {}): PolicyRequest {
	return { url, method: 'GET', mode: 'cors', headers: headers(), ...init };
}

function res(
	status: number,
	contentType: string | undefined,
	init: Partial<PolicyResponse> = {}
): PolicyResponse {
	const entries: Record<string, string> = {};
	if (contentType) entries['content-type'] = contentType;
	return {
		status,
		type: 'basic',
		url: ASSET_URL,
		redirected: false,
		headers: headers(entries),
		...init
	};
}

describe('cache namespace', () => {
	test('namespaces by app id, scope path and build version', () => {
		expect(cachePrefix(SW_APP_ID, SCOPE)).toBe(`pwa:${SW_APP_ID}:root:`);
		expect(cacheName(SW_APP_ID, SCOPE, '1750000000000')).toBe(
			`pwa:${SW_APP_ID}:root:1750000000000`
		);
		expect(cacheName(SW_APP_ID, `${ORIGIN}/app/`, 'build-2')).toBe(`pwa:${SW_APP_ID}:app:build-2`);
		expect(scopeKey(`${ORIGIN}/app/`)).toBe('app');
		expect(scopeKey('not a url')).toBe('root');
	});

	test('sanitizes unsafe version and scope characters and keeps fallbacks', () => {
		expect(cacheName(SW_APP_ID, SCOPE, ' build/1:2 ')).toBe(`pwa:${SW_APP_ID}:root:build_1_2`);
		expect(cacheName(SW_APP_ID, SCOPE, '')).toBe(`pwa:${SW_APP_ID}:root:unknown`);
		expect(cachePrefix('my app', `${ORIGIN}/sub path/`)).toBe('pwa:my_app:sub_path:');
	});

	test('resolves offline fallback against the registration scope', () => {
		expect(offlineFallbackUrl(SCOPE)).toBe(`${ORIGIN}/offline.html`);
		expect(offlineFallbackUrl(`${ORIGIN}/app/`)).toBe(`${ORIGIN}/app/offline.html`);
	});
});

describe('immutable asset index', () => {
	test('resolves manifest paths relative to scope and derives the immutable prefix', () => {
		expect(INDEX.urls).toEqual([
			`${ORIGIN}/_app/immutable/entry/start.abc123.js`,
			`${ORIGIN}/_app/immutable/chunks/app.def456.js`,
			`${ORIGIN}/_app/immutable/assets/app.789abc.css`
		]);
		expect(INDEX.pathnames).toEqual([
			'/_app/immutable/entry/start.abc123.js',
			'/_app/immutable/chunks/app.def456.js',
			'/_app/immutable/assets/app.789abc.css'
		]);
		expect(INDEX.prefix).toBe('/_app/immutable/');
	});

	test('handles base paths, duplicates, and empty manifests', () => {
		const baseIndex = buildImmutableAssetIndex(
			[
				{ path: '_app/immutable/a.js' },
				{ path: '_app/immutable/a.js' },
				{ path: '/_app/immutable/b.js' }
			],
			`${ORIGIN}/base/`
		);
		expect(baseIndex.urls).toEqual([
			`${ORIGIN}/base/_app/immutable/a.js`,
			`${ORIGIN}/base/_app/immutable/b.js`
		]);
		expect(baseIndex.prefix).toBe('/base/_app/immutable/');
		expect(buildImmutableAssetIndex([], SCOPE)).toEqual({
			urls: [],
			pathnames: [],
			prefix: null
		});
	});
});

describe('request classification', () => {
	test('accepts known same-origin GET immutable assets for caching', () => {
		expect(classifyRequest(req(ASSET_URL), POLICY)).toEqual({
			action: 'asset',
			pathname: ASSET_PATH,
			url: ASSET_URL,
			store: true
		});
	});

	test('serves retained old immutable assets without storing them in the current cache', () => {
		const oldUrl = `${ORIGIN}/_app/immutable/chunks/old.000111.js`;
		expect(classifyRequest(req(oldUrl), POLICY)).toEqual({
			action: 'asset',
			pathname: '/_app/immutable/chunks/old.000111.js',
			url: oldUrl,
			store: false
		});
	});

	test('classifies top-level navigations for offline fallback only', () => {
		const navigation = req(`${ORIGIN}/apps/dashboard`, {
			mode: 'navigate',
			destination: 'document',
			headers: headers({ accept: 'text/html,application/xhtml+xml' })
		});
		expect(classifyRequest(navigation, POLICY)).toEqual({
			action: 'navigation',
			url: `${ORIGIN}/apps/dashboard`
		});
	});

	test('rejects mutations including POST/PUT/PATCH/DELETE to asset paths', () => {
		for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD']) {
			expect(classifyRequest(req(ASSET_URL, { method }), POLICY)).toEqual({
				action: 'bypass',
				reason: 'method'
			});
		}
	});

	test('rejects cross-origin asset-shaped requests and navigations', () => {
		expect(classifyRequest(req('https://cdn.example.test/_app/immutable/a.js'), POLICY)).toEqual({
			action: 'bypass',
			reason: 'cross-origin'
		});
		expect(
			classifyRequest(
				req('https://other.example.test/page', { mode: 'navigate', destination: 'document' }),
				POLICY
			)
		).toEqual({ action: 'bypass', reason: 'cross-origin' });
	});

	test('rejects API, auth, MCP and token paths even when they look like GET requests', () => {
		for (const path of [
			'/api/backend/health',
			'/api/ai/chat',
			'/auth/login',
			'/auth/token',
			'/auth/callback/google',
			'/mcp/tools',
			'/mcp/server',
			'/convex/http',
			'/tokens',
			'/.well-known/openid-configuration'
		]) {
			expect(classifyRequest(req(`${ORIGIN}${path}`), POLICY)).toEqual({
				action: 'bypass',
				reason: 'excluded-path'
			});
			expect(
				classifyRequest(
					req(`${ORIGIN}${path}`, { mode: 'navigate', destination: 'document' }),
					POLICY
				)
			).toEqual({ action: 'bypass', reason: 'excluded-path' });
		}
	});

	test('rejects SvelteKit data and route-resolution requests', () => {
		for (const path of [
			'/__data.json',
			'/apps/dashboard/__data.json',
			'/apps/dashboard.html__data.json',
			'/_app/routes/apps/[slug]/__route.js'
		]) {
			expect(classifyRequest(req(`${ORIGIN}${path}`), POLICY)).toEqual({
				action: 'bypass',
				reason: 'data-request'
			});
		}
		expect(
			classifyRequest(
				req(ASSET_URL, { headers: headers({ 'x-sveltekit-action': 'default' }) }),
				POLICY
			)
		).toEqual({ action: 'bypass', reason: 'data-request' });
	});

	test('rejects requests with credentials or partial range headers', () => {
		expect(
			classifyRequest(
				req(ASSET_URL, { headers: headers({ authorization: 'Bearer secret' }) }),
				POLICY
			)
		).toEqual({ action: 'bypass', reason: 'sensitive-request' });
		expect(
			classifyRequest(req(ASSET_URL, { headers: headers({ range: 'bytes=0-10' }) }), POLICY)
		).toEqual({ action: 'bypass', reason: 'sensitive-request' });
	});

	test('does not cache static assets, non-immutable app files, or query variants', () => {
		expect(classifyRequest(req(`${ORIGIN}/brand/logo.svg`), POLICY)).toEqual({
			action: 'bypass',
			reason: 'not-asset'
		});
		expect(classifyRequest(req(`${ORIGIN}/robots.txt`), POLICY)).toEqual({
			action: 'bypass',
			reason: 'not-asset'
		});
		expect(classifyRequest(req(`${ORIGIN}/_app/env.js`), POLICY)).toEqual({
			action: 'bypass',
			reason: 'not-asset'
		});
		expect(classifyRequest(req(`${ASSET_URL}?v=1`), POLICY)).toEqual({
			action: 'bypass',
			reason: 'not-asset'
		});
	});
});

describe('response cacheability', () => {
	test('allows valid same-origin immutable JS/CSS asset responses', () => {
		expect(
			isCacheableAssetResponse(res(200, 'text/javascript; charset=utf-8'), { origin: ORIGIN })
		).toBe(true);
		expect(isCacheableAssetResponse(res(200, 'text/css'), { origin: ORIGIN })).toBe(true);
	});

	test('rejects HTML and JSON responses, including app pages', () => {
		expect(
			isCacheableAssetResponse(
				res(200, 'text/html; charset=utf-8', {
					url: `${ORIGIN}/apps/dashboard`
				}),
				{ origin: ORIGIN }
			)
		).toBe(false);
		expect(isCacheableAssetResponse(res(200, 'application/xhtml+xml'), { origin: ORIGIN })).toBe(
			false
		);
		expect(isCacheableAssetResponse(res(200, 'application/json'), { origin: ORIGIN })).toBe(false);
		expect(isCacheableAssetResponse(res(200, undefined), { origin: ORIGIN })).toBe(false);
	});

	test('rejects non-200, redirected, opaque, cross-origin and sensitive-header responses', () => {
		expect(isCacheableAssetResponse(res(204, 'text/javascript'), { origin: ORIGIN })).toBe(false);
		expect(isCacheableAssetResponse(res(404, 'text/javascript'), { origin: ORIGIN })).toBe(false);
		expect(isCacheableAssetResponse(res(500, 'text/javascript'), { origin: ORIGIN })).toBe(false);
		expect(
			isCacheableAssetResponse(res(200, 'text/javascript', { redirected: true }), {
				origin: ORIGIN
			})
		).toBe(false);
		for (const type of ['opaque', 'cors', 'opaqueredirect', 'error']) {
			expect(
				isCacheableAssetResponse(res(200, 'text/javascript', { type }), { origin: ORIGIN })
			).toBe(false);
		}
		expect(
			isCacheableAssetResponse(
				res(200, 'text/javascript', { url: 'https://cdn.example.test/a.js' }),
				{ origin: ORIGIN }
			)
		).toBe(false);
		for (const [name, value] of [
			['cache-control', 'no-store'],
			['cache-control', 'private, max-age=60'],
			['cache-control', 'private="Set-Cookie"'],
			['set-cookie', 'session=abc'],
			['vary', '*']
		] as const) {
			expect(
				isCacheableAssetResponse(
					res(200, 'text/javascript', {
						headers: headers({ 'content-type': 'text/javascript', [name]: value })
					}),
					{ origin: ORIGIN }
				)
			).toBe(false);
		}
	});

	test.each(['Cookie', 'accept-encoding, AUTHORIZATION', 'Accept-Language, *', 'CoOkIe, Accept'])(
		'never stores user-dependent assets or fallback with Vary: %s',
		(vary) => {
			for (const [mime, cacheable] of [
				['text/css', isCacheableAssetResponse],
				['text/html', isCacheableOfflineFallbackResponse]
			] as const) {
				const response = (value: string) =>
					res(200, mime, { headers: headers({ 'content-type': mime, vary: value }) });
				expect(cacheable(response(vary))).toBe(false);
				expect(cacheable(response('Accept-Encoding'))).toBe(true);
			}
		}
	);

	test('structured JSON error documents cannot stand in for immutable assets', () => {
		expect(isCacheableAssetResponse(res(200, 'application/problem+json; charset=utf-8'))).toBe(
			false
		);
	});

	test('allows only a same-origin HTML offline fallback response', () => {
		expect(
			isCacheableOfflineFallbackResponse(
				res(200, 'text/html; charset=utf-8', { url: `${ORIGIN}/offline.html` }),
				{ origin: ORIGIN }
			)
		).toBe(true);
		expect(
			isCacheableOfflineFallbackResponse(
				res(200, 'text/html', {
					url: `${ORIGIN}/offline.html`,
					headers: headers({ 'content-type': 'text/html', 'set-cookie': 'a=1' })
				}),
				{ origin: ORIGIN }
			)
		).toBe(false);
		expect(
			isCacheableOfflineFallbackResponse(res(200, 'application/json'), { origin: ORIGIN })
		).toBe(false);
		expect(isCacheableOfflineFallbackResponse(res(500, 'text/html'), { origin: ORIGIN })).toBe(
			false
		);
	});

	test('stores responses only for known asset classifications with safe asset responses', () => {
		const knownAsset: RequestClassification = {
			action: 'asset',
			pathname: ASSET_PATH,
			url: ASSET_URL,
			store: true
		};
		const oldAsset: RequestClassification = { ...knownAsset, store: false };
		const navigation: RequestClassification = {
			action: 'navigation',
			url: `${ORIGIN}/apps/dashboard`
		};
		const assetResponse = res(200, 'text/javascript');
		const htmlResponse = res(200, 'text/html');
		expect(shouldStoreAssetResponse(knownAsset, assetResponse, { origin: ORIGIN })).toBe(true);
		expect(shouldStoreAssetResponse(knownAsset, htmlResponse, { origin: ORIGIN })).toBe(false);
		expect(shouldStoreAssetResponse(oldAsset, assetResponse, { origin: ORIGIN })).toBe(false);
		expect(shouldStoreAssetResponse(navigation, htmlResponse, { origin: ORIGIN })).toBe(false);
	});
});

describe('bounded scope-only cache cleanup', () => {
	const prefix = cachePrefix(SW_APP_ID, SCOPE);
	const names = [
		`${prefix}1750000000001`,
		`${prefix}1750000000002`,
		`${prefix}1750000000003`,
		`${prefix}1750000000004`,
		`${prefix}1750000000005`,
		`pwa:other-app:root:1750000000005`,
		`pwa:${SW_APP_ID}:other-scope:1750000000004`,
		'workbox-precache-v2-https://app.example.test/',
		'random-cache'
	];

	test('keeps current plus bounded previous versions and removes only stale matching caches', () => {
		const plan = planCacheCleanup(names, {
			appId: SW_APP_ID,
			scope: SCOPE,
			version: '1750000000005',
			maxRetainedOld: 2,
			maxDelete: 8
		});
		expect(plan.keep).toEqual([
			`${prefix}1750000000005`,
			`${prefix}1750000000004`,
			`${prefix}1750000000003`
		]);
		expect(plan.remove).toEqual([`${prefix}1750000000002`, `${prefix}1750000000001`]);
		expect(plan.deferred).toEqual([]);
		expect(plan.foreign).toEqual([
			'pwa:other-app:root:1750000000005',
			`pwa:${SW_APP_ID}:other-scope:1750000000004`,
			'workbox-precache-v2-https://app.example.test/',
			'random-cache'
		]);
	});

	test('bounds deletions per activation and defers the rest', () => {
		const plan = planCacheCleanup(names, {
			appId: SW_APP_ID,
			scope: SCOPE,
			version: '1750000000005',
			maxRetainedOld: 1,
			maxDelete: 1
		});
		expect(plan.keep).toEqual([`${prefix}1750000000005`, `${prefix}1750000000004`]);
		expect(plan.remove).toEqual([`${prefix}1750000000003`]);
		expect(plan.deferred).toEqual([`${prefix}1750000000002`, `${prefix}1750000000001`]);
	});

	test('never removes caches from another app, scope, or unrelated cache API users', () => {
		const plan = planCacheCleanup(names, {
			appId: SW_APP_ID,
			scope: SCOPE,
			version: '1750000000005',
			maxRetainedOld: 0,
			maxDelete: 100
		});
		expect(plan.keep).toEqual([`${prefix}1750000000005`]);
		expect(plan.remove.every((name) => name.startsWith(prefix))).toBe(true);
		expect(plan.remove).toEqual([
			`${prefix}1750000000004`,
			`${prefix}1750000000003`,
			`${prefix}1750000000002`,
			`${prefix}1750000000001`
		]);
	});

	test('retains old caches for open tabs and handles scope subpaths independently', () => {
		const appScope = `${ORIGIN}/app/`;
		const appPrefix = cachePrefix(SW_APP_ID, appScope);
		const plan = planCacheCleanup([`${appPrefix}10`, `${appPrefix}9`, `${prefix}1750000000005`], {
			appId: SW_APP_ID,
			scope: appScope,
			version: '10',
			maxRetainedOld: 1
		});
		expect(plan.keep).toEqual([`${appPrefix}10`, `${appPrefix}9`]);
		expect(plan.remove).toEqual([]);
		expect(plan.foreign).toEqual([`${prefix}1750000000005`]);
	});
});

describe('update activation message contract', () => {
	test('accepts only the opt-in ACTIVATE_UPDATE message shape', () => {
		expect(isActivateUpdateMessage({ type: ACTIVATE_UPDATE_MESSAGE })).toBe(true);
		expect(isActivateUpdateMessage({ type: ACTIVATE_UPDATE_MESSAGE, extra: true })).toBe(true);
		for (const invalid of [
			null,
			undefined,
			'ACTIVATE_UPDATE',
			{},
			{ type: 'SKIP_WAITING' },
			{ type: 'activate_update' }
		]) {
			expect(isActivateUpdateMessage(invalid)).toBe(false);
		}
	});

	test('builds the deterministic activation reply', () => {
		expect(updateActivatedReply('1750000000000')).toEqual({
			type: UPDATE_ACTIVATED_REPLY,
			version: '1750000000000'
		});
		expect(updateActivatedReply('build/1')).toEqual({
			type: UPDATE_ACTIVATED_REPLY,
			version: 'build_1'
		});
	});
});

describe('offline fallback document', () => {
	const html = readFileSync(new URL('../../static/offline.html', import.meta.url), 'utf8');

	test('is a neutral, self-contained document with online recovery', () => {
		expect(html).toContain('<!doctype html>');
		expect(html).toContain('<html lang="en">');
		expect(html).toContain('name="viewport"');
		expect(html).toContain('name="robots" content="noindex"');
		expect(html).toContain('id="retry"');
		expect(html).toContain("addEventListener('click'");
		expect(html).toContain("addEventListener('online'");
		expect(html).toContain('window.location.reload()');
	});

	test('has no external resources, scripts, or sensitive content', () => {
		expect(html).not.toMatch(/https?:\/\//i);
		expect(html).not.toMatch(/\bsrc\s*=/i);
		expect(html).not.toMatch(/<link\b/i);
		expect(html).not.toMatch(/@import/i);
		expect(html).not.toMatch(/fetch\s*\(/i);
		expect(html).not.toMatch(/localStorage|sessionStorage|indexedDB|document\.cookie/i);
		expect(html).not.toMatch(/token|secret|password/i);
	});
});

test('service worker app id is the single shared internal namespace constant', () => {
	expect(SW_APP_ID).toBe(APP_ID);
	expect(APP_ID).toBe('svelte-rust-starter');
	expect(cachePrefix(SW_APP_ID, SCOPE)).toBe(`pwa:${APP_ID}:root:`);
});

test('service worker never queues writes, uses background sync or force-caches non-GET content', () => {
	const workerSource = readFileSync(new URL('../service-worker.ts', import.meta.url), 'utf8');
	const policySource = readFileSync(new URL('./policy.ts', import.meta.url), 'utf8');
	const combined = `${workerSource}\n${policySource}`;
	expect(combined).not.toMatch(/backgroundSync|periodicSync|sync['"]/i);
	expect(combined).not.toMatch(/indexedDB|localStorage|sessionStorage/);
	expect(combined).not.toMatch(/new Request\([^)]*method\s*:\s*['"](?:POST|PUT|PATCH|DELETE)/i);
	for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
		expect(classifyRequest(req(ASSET_URL, { method }), POLICY)).toEqual({
			action: 'bypass',
			reason: 'method'
		});
	}
});

test('cleanup keeps previous app versions in order and never deletes foreign caches', () => {
	const prefix = cachePrefix(SW_APP_ID, SCOPE);
	const plan = planCacheCleanup(
		[
			`${prefix}20260101`,
			`${prefix}20260102`,
			`${prefix}20260103`,
			'pwa:other-app:root:20260103',
			`pwa:${SW_APP_ID}:other:20260103`
		],
		{
			appId: SW_APP_ID,
			scope: SCOPE,
			version: '20260103',
			maxRetainedOld: 2,
			maxDelete: 8
		}
	);
	expect(plan.keep).toEqual([`${prefix}20260103`, `${prefix}20260102`, `${prefix}20260101`]);
	expect(plan.remove).toEqual([]);
	expect(plan.foreign).toEqual(['pwa:other-app:root:20260103', `pwa:${SW_APP_ID}:other:20260103`]);
});
