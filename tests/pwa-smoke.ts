import assert from 'node:assert/strict';
import { chromium } from '@playwright/test';
import { APP_ID } from '../src/lib/config/app-id.ts';
import type { Browser, BrowserContext, Page } from '@playwright/test';

export interface PwaBuildInfo {
	label: string;
	version: string;
	serviceWorkerHash: string;
	versionPath: string;
}

export interface EnabledPwaSmokeOptions {
	origin: string;
	crossOriginOrigin: string;
	buildA: PwaBuildInfo;
	buildB: PwaBuildInfo;
	restartWithBuildB: () => Promise<void>;
	log?: (message: string) => void;
}

export interface DisabledPwaSmokeOptions {
	origin: string;
	log?: (message: string) => void;
}

type SmokeWindow = Window & {
	__pwaSmokeMarker?: string;
	__pwaSmokeTab2Marker?: string;
	__pwaSmokeSwEvents?: Array<{ type: string; at: number; data?: unknown }>;
	__pwaSmokeSwRecorder?: boolean;
};

interface CacheEntryReport {
	cache: string;
	url: string;
	method: string;
	authorization: string | null;
	cookie: string | null;
	range: string | null;
	status: number | null;
	type: string | null;
	redirected: boolean | null;
	contentType: string | null;
	cacheControl: string | null;
	setCookie: string | null;
	vary: string | null;
	sensitiveBody: boolean;
	offlineBody: boolean;
}

interface CacheReport {
	names: string[];
	entries: CacheEntryReport[];
}

const PWA_APP_ID = APP_ID;
const PWA_CACHE_PREFIX = `pwa:${PWA_APP_ID}:root:`;
const PWA_FLAG_STORAGE_KEY = `${PWA_APP_ID}:pwa:flag`;
const SERVICE_WORKER_PATH = '/service-worker.js';
const OFFLINE_PATH = '/offline.html';
const IMMUTABLE_PREFIX = '/_app/immutable/';
const UPDATE_TEXT = 'A new version is available. Reload to use it.';
const UNSAVED_TEXT = 'You have unsaved changes. Save or discard them before reloading.';
const RELOAD_READY_TEXT = 'Update ready. Reload to finish.';

async function launchBrowser(): Promise<Browser> {
	const executablePath = process.env.PLAYWRIGHT_CHROME_PATH?.trim();
	return chromium.launch({
		headless: true,
		...(executablePath ? { executablePath } : {})
	});
}

function watchPageErrors(page: Page, label: string): string[] {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(`${label} pageerror: ${error.message}`));
	page.on('console', (message) => {
		if (message.type() === 'error') errors.push(`${label} console.error: ${message.text()}`);
	});
	return errors;
}

async function step<T>(
	log: (message: string) => void,
	passed: string[],
	name: string,
	fn: () => Promise<T>
): Promise<T> {
	try {
		const result = await fn();
		passed.push(name);
		log(`PASS  ${name}`);
		return result;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`${name} failed: ${message}`, { cause: error });
	}
}

async function diagnostics(page: Page, errors: string[] = []): Promise<string> {
	let state: string;
	try {
		state = JSON.stringify(
			await page.evaluate(async () => {
				const registration = await navigator.serviceWorker.getRegistration('/');
				const toast = document.querySelector('[data-testid="pwa-update-toast"]');
				return {
					url: location.href,
					controller: navigator.serviceWorker.controller?.scriptURL ?? null,
					scope: registration?.scope ?? null,
					active: registration?.active?.state ?? null,
					waiting: registration?.waiting?.state ?? null,
					installing: registration?.installing?.state ?? null,
					toastState: toast?.getAttribute('data-state') ?? null,
					toastText: toast?.textContent?.replace(/\s+/g, ' ').trim() ?? null
				};
			})
		);
	} catch (error) {
		state = error instanceof Error ? error.message : String(error);
	}
	return `${state}${errors.length ? `\n  browser errors: ${errors.slice(-5).join(' | ')}` : ''}`;
}

async function ensureOwnServiceWorker(
	page: Page,
	origin: string,
	options: { allowReload?: boolean; timeoutMs?: number } = {}
): Promise<void> {
	const expectedScope = `${origin}/`;
	const expectedScript = `${origin}${SERVICE_WORKER_PATH}`;
	const timeoutMs = options.timeoutMs ?? 20000;
	const allowReload = options.allowReload !== false;
	const ready = await page.evaluate(async (timeout) => {
		const registration = await Promise.race([
			navigator.serviceWorker.ready,
			new Promise<never>((_, reject) =>
				setTimeout(() => reject(new Error('navigator.serviceWorker.ready timed out')), timeout)
			)
		]);
		const waitDeadline = Date.now() + timeout;
		while (
			registration.active &&
			registration.active.state !== 'activated' &&
			registration.active.state !== 'redundant' &&
			Date.now() < waitDeadline
		) {
			await new Promise((resolve) => setTimeout(resolve, 100));
		}
		const active = registration.active;
		return {
			scope: registration.scope,
			activeState: active?.state ?? null,
			activeScriptURL: active?.scriptURL ?? null,
			waitingScriptURL: registration.waiting?.scriptURL ?? null,
			installingScriptURL: registration.installing?.scriptURL ?? null,
			controllerScriptURL: navigator.serviceWorker.controller?.scriptURL ?? null
		};
	}, timeoutMs);
	assert.equal(
		ready.scope,
		expectedScope,
		`registration scope must be ${expectedScope}, got ${ready.scope}`
	);
	assert.equal(
		ready.activeScriptURL,
		expectedScript,
		`active worker must be ${expectedScript}, got ${ready.activeScriptURL}`
	);
	assert.equal(
		ready.activeState,
		'activated',
		`active worker must be activated, got ${ready.activeState}`
	);
	if (ready.waitingScriptURL !== null) {
		assert.equal(
			ready.waitingScriptURL,
			expectedScript,
			`waiting worker must be own worker, got ${ready.waitingScriptURL}`
		);
	}
	if (ready.installingScriptURL !== null) {
		assert.equal(
			ready.installingScriptURL,
			expectedScript,
			`installing worker must be own worker, got ${ready.installingScriptURL}`
		);
	}
	if (!ready.controllerScriptURL) {
		if (!allowReload) {
			throw new Error(`page is not controlled by ${expectedScript}`);
		}
		await page.reload({ waitUntil: 'load' });
		await page.waitForFunction(
			() =>
				navigator.serviceWorker.controller?.scriptURL ===
				`${location.origin}${'/service-worker.js'}`,
			undefined,
			{ timeout: timeoutMs }
		);
	} else {
		assert.equal(
			ready.controllerScriptURL,
			expectedScript,
			`controller must be own worker, got ${ready.controllerScriptURL}`
		);
	}
	const registrations = await page.evaluate(async () => {
		const list = await navigator.serviceWorker.getRegistrations();
		return {
			controllerScriptURL: navigator.serviceWorker.controller?.scriptURL ?? null,
			items: list.map((registration) => ({
				scope: registration.scope,
				active: registration.active?.scriptURL ?? null,
				waiting: registration.waiting?.scriptURL ?? null,
				installing: registration.installing?.scriptURL ?? null
			}))
		};
	});
	assert.equal(
		registrations.items.length,
		1,
		`expected exactly one service worker registration, got ${registrations.items.length}`
	);
	const registration = registrations.items[0];
	assert.equal(
		registration.scope,
		expectedScope,
		`unexpected registration scope ${registration.scope}`
	);
	for (const [kind, value] of [
		['active', registration.active],
		['waiting', registration.waiting],
		['installing', registration.installing]
	] as const) {
		if (value !== null) {
			assert.equal(value, expectedScript, `${kind} worker must be own worker, got ${value}`);
		}
	}
	assert.equal(
		registrations.controllerScriptURL,
		expectedScript,
		`controller must be own worker, got ${registrations.controllerScriptURL}`
	);
}

function readCacheReport(page: Page): Promise<CacheReport> {
	return page.evaluate(async () => {
		const names = await caches.keys();
		const entries: CacheEntryReport[] = [];
		for (const name of names) {
			const cache = await caches.open(name);
			for (const request of await cache.keys()) {
				const response = await cache.match(request);
				const contentType = response?.headers.get('content-type') ?? null;
				let sensitiveBody = false;
				let offlineBody = false;
				if (
					response &&
					contentType &&
					/^(?:text\/|application\/(?:javascript|json|xml)|image\/svg)/i.test(contentType)
				) {
					try {
						const body = await response.clone().text();
						sensitiveBody = /synthetic-secret/i.test(body);
						offlineBody = body.includes('You are offline');
					} catch {
						sensitiveBody = false;
						offlineBody = false;
					}
				}
				entries.push({
					cache: name,
					url: request.url,
					method: request.method,
					authorization: request.headers.get('authorization'),
					cookie: request.headers.get('cookie'),
					range: request.headers.get('range'),
					status: response?.status ?? null,
					type: response?.type ?? null,
					redirected: response?.redirected ?? null,
					contentType,
					cacheControl: response?.headers.get('cache-control') ?? null,
					setCookie: response?.headers.get('set-cookie') ?? null,
					vary: response?.headers.get('vary') ?? null,
					sensitiveBody,
					offlineBody
				});
			}
		}
		return { names, entries };
	});
}

function assertCachePolicy(
	report: CacheReport,
	expectedCacheName: string,
	origin: string,
	phase: string
): void {
	assert.deepEqual(
		[...report.names].sort(),
		[expectedCacheName],
		`${phase}: expected only app-scoped cache ${expectedCacheName}, got ${JSON.stringify(report.names)}`
	);
	let offlineCount = 0;
	let assetCount = 0;
	for (const entry of report.entries) {
		const parsed = new URL(entry.url);
		assert.equal(
			entry.cache,
			expectedCacheName,
			`${phase}: entry ${entry.url} is in ${entry.cache}`
		);
		assert.equal(
			entry.method,
			'GET',
			`${phase}: cached request ${entry.url} method ${entry.method}`
		);
		assert.equal(
			entry.authorization,
			null,
			`${phase}: cached request carries authorization: ${entry.url}`
		);
		assert.equal(entry.cookie, null, `${phase}: cached request carries cookie: ${entry.url}`);
		assert.equal(entry.range, null, `${phase}: cached request carries range: ${entry.url}`);
		assert.equal(parsed.origin, origin, `${phase}: cached URL has wrong origin: ${entry.url}`);
		assert.equal(
			parsed.search,
			'',
			`${phase}: cached URL must not have a query string: ${entry.url}`
		);
		assert.equal(parsed.hash, '', `${phase}: cached URL must not have a hash: ${entry.url}`);
		const forbidden = [
			'/api/',
			'/auth/',
			'/apps/',
			'/mcp/',
			'/convex/',
			'/token',
			'.well-known',
			'__data.json',
			'__route.js'
		];
		assert.ok(
			!forbidden.some((fragment) => parsed.pathname.includes(fragment)),
			`${phase}: forbidden path cached: ${parsed.pathname}`
		);
		assert.equal(entry.status, 200, `${phase}: cached response status for ${entry.url}`);
		assert.equal(
			entry.type,
			'basic',
			`${phase}: cached response type for ${entry.url}: ${entry.type}`
		);
		assert.equal(
			entry.redirected,
			false,
			`${phase}: cached response must not be redirected: ${entry.url}`
		);
		assert.equal(
			entry.setCookie,
			null,
			`${phase}: cached response must not set cookies: ${entry.url}`
		);
		assert.ok(
			!/(?:^|[,\s])(?:no-store|private)(?:[,\s]|$)/.test(entry.cacheControl ?? ''),
			`${phase}: cached response has unsafe cache-control for ${entry.url}: ${entry.cacheControl}`
		);
		assert.notEqual(
			(entry.vary ?? '').trim(),
			'*',
			`${phase}: cached response must not vary on every header: ${entry.url}`
		);
		assert.equal(
			entry.sensitiveBody,
			false,
			`${phase}: cached response contains synthetic secret: ${entry.url}`
		);
		assert.ok(entry.contentType, `${phase}: cached response has no content-type: ${entry.url}`);
		if (parsed.pathname === OFFLINE_PATH) {
			offlineCount += 1;
			assert.match(
				entry.contentType ?? '',
				/^text\/html/i,
				`${phase}: offline fallback must be HTML, got ${entry.contentType}`
			);
			assert.equal(
				entry.offlineBody,
				true,
				`${phase}: cached offline fallback body is not the neutral offline page`
			);
		} else {
			assetCount += 1;
			assert.ok(
				parsed.pathname.startsWith(IMMUTABLE_PREFIX),
				`${phase}: only immutable build assets and ${OFFLINE_PATH} may be cached, found ${parsed.pathname}`
			);
			assert.ok(
				!/text\/html|application\/xhtml|application\/json/i.test(entry.contentType ?? ''),
				`${phase}: cached asset ${parsed.pathname} has forbidden content-type ${entry.contentType}`
			);
		}
	}
	assert.equal(
		offlineCount,
		1,
		`${phase}: expected exactly one cached ${OFFLINE_PATH}, got ${offlineCount}`
	);
	assert.ok(assetCount > 0, `${phase}: expected cached immutable build assets, got 0`);
}

async function assertStoragePolicy(
	page: Page,
	context: BrowserContext,
	label: string
): Promise<void> {
	const storage = await page.evaluate(async () => {
		const local = Object.fromEntries(Object.entries(localStorage));
		const session = Object.fromEntries(Object.entries(sessionStorage));
		let databases: Array<{ name?: string }> = [];
		try {
			const factory = indexedDB as unknown as {
				databases?: () => Promise<Array<{ name?: string }>>;
			};
			if (typeof factory.databases === 'function') databases = await factory.databases();
		} catch {
			databases = [];
		}
		return { local, session, databases, cookie: document.cookie };
	});
	// SvelteKit owns its own sveltekit:* scroll/history keys in sessionStorage.
	const nonFrameworkSession = Object.keys(storage.session).filter(
		(key) => !key.startsWith('sveltekit:')
	);
	assert.equal(
		nonFrameworkSession.length,
		0,
		`${label}: sessionStorage must contain only SvelteKit framework keys, got ${JSON.stringify(
			Object.fromEntries(nonFrameworkSession.map((key) => [key, storage.session[key]]))
		)}`
	);
	assert.equal(
		storage.databases.length,
		0,
		`${label}: IndexedDB must stay unused, got ${JSON.stringify(storage.databases)}`
	);
	assert.equal(
		storage.cookie,
		'',
		`${label}: document.cookie must stay empty, got ${storage.cookie}`
	);
	for (const [key, value] of Object.entries(storage.local)) {
		assert.equal(key, PWA_FLAG_STORAGE_KEY, `${label}: unexpected localStorage key ${key}`);
		const text = typeof value === 'string' ? value : JSON.stringify(value);
		assert.ok(
			!/synthetic-secret|bearer|refresh.?token/i.test(text),
			`${label}: sensitive value persisted under ${key}`
		);
		const parsed = JSON.parse(text) as Record<string, unknown>;
		const unknownKeys = Object.keys(parsed).filter(
			(name) => !['status', 'at', 'version'].includes(name)
		);
		assert.equal(
			unknownKeys.length,
			0,
			`${label}: unsafe PWA flag keys: ${unknownKeys.join(', ')}`
		);
		assert.ok(
			parsed.status === 'update-available' || parsed.status === 'update-activated',
			`${label}: unexpected PWA flag status ${String(parsed.status)}`
		);
		assert.equal(typeof parsed.at, 'number', `${label}: PWA flag at must be numeric`);
		if ('version' in parsed) {
			assert.match(
				String(parsed.version),
				/^[A-Za-z0-9._-]+$/,
				`${label}: PWA flag version must be a safe token`
			);
		}
	}
	const cookies = await context.cookies();
	for (const cookie of cookies) {
		assert.ok(
			!/synthetic-secret/i.test(cookie.value),
			`${label}: synthetic secret persisted in cookie ${cookie.name}`
		);
		assert.ok(
			!/session|token|auth/i.test(cookie.name),
			`${label}: sensitive-looking cookie persisted: ${cookie.name}`
		);
	}
}

async function installSwEventRecorder(page: Page): Promise<void> {
	await page.evaluate(() => {
		const win = window as unknown as SmokeWindow;
		win.__pwaSmokeSwEvents = [];
		if (win.__pwaSmokeSwRecorder) return;
		win.__pwaSmokeSwRecorder = true;
		navigator.serviceWorker.addEventListener('controllerchange', () => {
			(win.__pwaSmokeSwEvents ??= []).push({ type: 'controllerchange', at: Date.now() });
		});
		navigator.serviceWorker.addEventListener('message', (event) => {
			(win.__pwaSmokeSwEvents ??= []).push({
				type: 'sw-message',
				at: Date.now(),
				data: event.data
			});
		});
	});
}

function readSwEvents(page: Page): Promise<Array<{ type: string; at: number; data?: unknown }>> {
	return page.evaluate(() => {
		const win = window as unknown as SmokeWindow;
		return win.__pwaSmokeSwEvents ?? [];
	});
}

async function setWindowMarker(
	page: Page,
	property: '__pwaSmokeMarker' | '__pwaSmokeTab2Marker',
	value: string
): Promise<void> {
	await page.evaluate(
		(input: { property: '__pwaSmokeMarker' | '__pwaSmokeTab2Marker'; value: string }) => {
			const win = window as unknown as SmokeWindow;
			win[input.property] = input.value;
		},
		{ property, value }
	);
}

function readWindowMarker(
	page: Page,
	property: '__pwaSmokeMarker' | '__pwaSmokeTab2Marker'
): Promise<string | undefined> {
	return page.evaluate(
		(input: { property: '__pwaSmokeMarker' | '__pwaSmokeTab2Marker' }) => {
			const win = window as unknown as SmokeWindow;
			return win[input.property];
		},
		{ property }
	);
}

function readRegistrationState(page: Page): Promise<{
	scope: string | null;
	active: string | null;
	waiting: string | null;
	installing: string | null;
	controller: string | null;
}> {
	return page.evaluate(async () => {
		const registration = await navigator.serviceWorker.getRegistration('/');
		return {
			scope: registration?.scope ?? null,
			active: registration?.active?.state ?? null,
			waiting: registration?.waiting?.state ?? null,
			installing: registration?.installing?.state ?? null,
			controller: navigator.serviceWorker.controller?.scriptURL ?? null
		};
	});
}

async function checkOfflineRecovery(page: Page, origin: string, input: 'keyboard' | 'touch') {
	const target = origin + '/apps/settings';
	const context = page.context();
	await page.goto(origin, { waitUntil: 'load', timeout: 20000 });
	await page.locator('#starter-title').waitFor({ state: 'visible', timeout: 15000 });
	await ensureOwnServiceWorker(page, origin, { allowReload: input === 'touch' });

	async function checkFallback() {
		await page
			.getByRole('heading', { level: 1, name: 'You are offline', exact: true })
			.waitFor({ state: 'visible', timeout: 10000 });
		assert.equal(page.url(), target, 'offline navigation must keep the requested URL');
		assert.equal(await page.locator('meta[name="robots"]').getAttribute('content'), 'noindex');
		assert.equal(await page.locator('#starter-title, #workspace-name').count(), 0);
		assert.equal(
			await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
			false,
			'offline fallback should fit the viewport'
		);
	}

	await context.setOffline(true);
	try {
		const response = await page.goto(target, { waitUntil: 'load', timeout: 15000 });
		assert.ok(response?.fromServiceWorker(), 'offline navigation must come from the worker');
		await checkFallback();

		const retry = page.getByRole('button', { name: 'Try again', exact: true });
		if (input === 'keyboard') {
			await page.keyboard.press('Tab');
			assert.ok(
				await retry.evaluate((button) => button === document.activeElement),
				'Tab must reach Try again'
			);
		}
		// Wait for the new document to commit before checking the heading or restoring connectivity.
		const [reloaded] = await Promise.all([
			page.waitForResponse(
				(response) =>
					response.url() === target &&
					response.request().isNavigationRequest() &&
					response.fromServiceWorker(),
				{ timeout: 10000 }
			),
			page.waitForEvent('framenavigated', {
				predicate: (frame) => frame === page.mainFrame() && frame.url() === target,
				timeout: 10000
			}),
			input === 'touch' ? retry.tap({ timeout: 10000 }) : page.keyboard.press('Enter')
		]);
		assert.equal(reloaded.status(), 200);
		await page.waitForLoadState('load');
		await checkFallback();
	} finally {
		await context.setOffline(false);
	}
	// Only the online listener may navigate here. A test-driven goto would hide a broken recovery.
	await page.locator('#workspace-name').waitFor({ state: 'visible', timeout: 15000 });
	assert.equal(page.url(), target);
}

export async function runEnabledPwaSmoke(options: EnabledPwaSmokeOptions): Promise<string[]> {
	const log = options.log ?? ((message: string) => console.log(message));
	const passed: string[] = [];
	const failures: string[] = [];
	const origin = options.origin;
	const expectedCacheA = `${PWA_CACHE_PREFIX}${options.buildA.version}`;
	const expectedCacheB = `${PWA_CACHE_PREFIX}${options.buildB.version}`;
	const browser = await launchBrowser();
	const context = await browser.newContext({ serviceWorkers: 'allow' });
	const page = await context.newPage();
	const pageErrors = watchPageErrors(page, 'tab1');
	let baselineEntries: string[] = [];

	try {
		await step(
			log,
			passed,
			'enabled build A loads and registers only its own service worker',
			async () => {
				const response = await page.goto(`${origin}/`, { waitUntil: 'load', timeout: 20000 });
				assert.equal(
					response?.status() ?? 0,
					200,
					`GET / expected 200, got ${response?.status() ?? 0}`
				);
				await page.locator('#starter-title').waitFor({ state: 'visible', timeout: 15000 });
				await ensureOwnServiceWorker(page, origin);
			}
		);

		await step(
			log,
			passed,
			'service worker precaches only /offline.html and immutable build assets',
			async () => {
				const report = await readCacheReport(page);
				assertCachePolicy(report, expectedCacheA, origin, 'initial precache');
				baselineEntries = report.entries.map((entry) => entry.url).sort();
			}
		);

		await step(
			log,
			passed,
			'private routes, data, tokens, mutations and cross-origin responses stay out of Cache Storage',
			async () => {
				const before = await readCacheReport(page);
				const assetUrl = before.entries
					.map((entry) => entry.url)
					.find((url) => {
						const pathname = new URL(url).pathname;
						return pathname.startsWith(IMMUTABLE_PREFIX) && pathname.endsWith('.js');
					});
				assert.ok(assetUrl, 'expected at least one cached immutable JS asset');
				const outcomes = await page.evaluate(
					async (input: { origin: string; crossOriginOrigin: string; assetUrl: string }) => {
						const results: Array<{
							label: string;
							status: number | null;
							error: string | null;
						}> = [];
						async function attempt(label: string, url: string, init?: RequestInit) {
							try {
								const response = await fetch(url, { cache: 'no-store', ...init });
								await response.arrayBuffer().catch(() => undefined);
								results.push({ label, status: response.status, error: null });
							} catch (error) {
								results.push({
									label,
									status: null,
									error: error instanceof Error ? error.message : String(error)
								});
							}
						}
						const app = input.origin;
						await attempt('api config', `${app}/api/ai/config`);
						await attempt('api health', `${app}/api/backend/health`);
						await attempt('api mcp tools GET', `${app}/api/mcp/tools`);
						await attempt('api mcp server GET', `${app}/api/mcp/server`);
						await attempt('auth login redirect', `${app}/auth/login`, { redirect: 'manual' });
						await attempt('auth token POST', `${app}/auth/token`, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ forceRefreshToken: true, synthetic: 'synthetic-secret' })
						});
						await attempt('mcp tools POST', `${app}/api/mcp/tools`, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ synthetic: 'synthetic-secret' })
						});
						await attempt('ai chat POST', `${app}/api/ai/chat`, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ synthetic: 'synthetic-secret' })
						});
						await attempt('apps data', `${app}/apps/settings/__data.json`);
						await attempt('apps route js', `${app}/apps/settings/__route.js`);
						await attempt('html home response', `${app}/`);
						await attempt('html apps response', `${app}/apps/settings`);
						await attempt('query home token', `${app}/?token=synthetic-secret`);
						await attempt('query offline token', `${app}/offline.html?token=synthetic-secret`);
						await attempt('query asset token', `${input.assetUrl}?token=synthetic-secret`);
						await attempt('auth header asset', input.assetUrl, {
							headers: { authorization: 'Bearer synthetic-secret-token' }
						});
						await attempt('range asset', input.assetUrl, {
							headers: { range: 'bytes=0-10' }
						});
						await attempt('brand asset', `${app}/brand/favicon.svg`);
						await attempt(
							'cross origin fixture',
							`${input.crossOriginOrigin}/cross-origin-fixture.json`
						);
						return results;
					},
					{
						origin,
						crossOriginOrigin: options.crossOriginOrigin,
						assetUrl
					}
				);
				const crossOrigin = outcomes.find((item) => item.label === 'cross origin fixture');
				assert.equal(
					crossOrigin?.status,
					200,
					`cross-origin fixture should answer 200: ${JSON.stringify(crossOrigin)}`
				);
				await page.waitForTimeout(300);
				const after = await readCacheReport(page);
				assertCachePolicy(after, expectedCacheA, origin, 'after private requests');
				assert.deepEqual(
					after.entries.map((entry) => entry.url).sort(),
					baselineEntries,
					'cache contents changed after private/cross-origin requests'
				);
				await assertStoragePolicy(page, context, 'after private requests');
			}
		);

		await step(log, passed, 'offline keyboard retry and automatic online recovery', () =>
			checkOfflineRecovery(page, origin, 'keyboard')
		);
		await step(
			log,
			passed,
			'mobile offline touch retry and automatic online recovery',
			async () => {
				const mobile = await browser.newContext({
					serviceWorkers: 'allow',
					viewport: { width: 390, height: 844 },
					isMobile: true,
					hasTouch: true
				});
				try {
					const phone = await mobile.newPage();
					await checkOfflineRecovery(phone, origin, 'touch');
					assertCachePolicy(
						await readCacheReport(phone),
						expectedCacheA,
						origin,
						'mobile recovery'
					);
					await assertStoragePolicy(phone, mobile, 'mobile recovery');
				} finally {
					await mobile.close();
				}
			}
		);

		const tab1Marker = `tab1-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		await setWindowMarker(page, '__pwaSmokeMarker', tab1Marker);
		await installSwEventRecorder(page);
		let tab1Navigations = 0;
		page.on('framenavigated', (frame) => {
			if (frame === page.mainFrame()) tab1Navigations += 1;
		});

		await options.restartWithBuildB();

		await step(
			log,
			passed,
			'build B is detected as a waiting worker on the open tab with the update toast',
			async () => {
				const updateState = await page.evaluate(async () => {
					const registration = await navigator.serviceWorker.getRegistration('/');
					if (!registration) throw new Error('no service worker registration available for update');
					await registration.update();
					return {
						waiting: registration.waiting?.state ?? null,
						installing: registration.installing?.state ?? null,
						active: registration.active?.state ?? null
					};
				});
				assert.equal(
					updateState.active,
					'activated',
					`old worker should stay active while update waits: ${JSON.stringify(updateState)}`
				);
				try {
					await page
						.locator('[data-testid="pwa-update-toast"]')
						.waitFor({ state: 'visible', timeout: 20000 });
				} catch (error) {
					throw new Error(
						`update toast did not appear after registration.update(): ${error instanceof Error ? error.message : String(error)}\n  diagnostics: ${await diagnostics(page, pageErrors)}`,
						{ cause: error }
					);
				}
				const toast = page.locator('[data-testid="pwa-update-toast"]');
				assert.equal(await toast.getAttribute('data-state'), 'available');
				assert.ok(
					(await toast.innerText()).replace(/\s+/g, ' ').includes(UPDATE_TEXT),
					`toast copy mismatch: ${await toast.innerText()}`
				);
				assert.equal((await page.getByTestId('pwa-reload-button').innerText()).trim(), 'Reload');
				assert.equal((await page.getByTestId('pwa-later-button').innerText()).trim(), 'Later');
				assert.equal(await page.getByTestId('pwa-reload-button').isEnabled(), true);
				assert.equal(await page.getByTestId('pwa-later-button').isEnabled(), true);
				const worker = await readRegistrationState(page);
				assert.equal(
					worker.waiting,
					'installed',
					`expected waiting worker installed, got ${JSON.stringify(worker)}`
				);
			}
		);

		await step(
			log,
			passed,
			'Later keeps the current page and waiting worker without reloading',
			async () => {
				const navBefore = tab1Navigations;
				await page.getByTestId('pwa-later-button').click();
				await page
					.locator('[data-testid="pwa-update-toast"]')
					.waitFor({ state: 'hidden', timeout: 5000 });
				await page.waitForTimeout(600);
				assert.equal(
					await readWindowMarker(page, '__pwaSmokeMarker'),
					tab1Marker,
					'Later must not reload the page'
				);
				assert.equal(tab1Navigations, navBefore, 'Later must not trigger navigation');
				const worker = await readRegistrationState(page);
				assert.equal(worker.waiting, 'installed');
				assert.equal(worker.active, 'activated');
				assert.equal(worker.controller, `${origin}${SERVICE_WORKER_PATH}`);
				const events = await readSwEvents(page);
				assert.equal(
					events.some((event) => event.type === 'controllerchange'),
					false,
					'Later must not activate the waiting worker'
				);
			}
		);

		const tab2 = await context.newPage();
		const tab2Errors = watchPageErrors(tab2, 'tab2');
		let tab2Navigations = 0;
		tab2.on('framenavigated', (frame) => {
			if (frame === tab2.mainFrame()) tab2Navigations += 1;
		});
		const tab2Marker = `tab2-${Date.now()}-${Math.random().toString(36).slice(2)}`;
		const tab2Toast = tab2.locator('[data-testid="pwa-update-toast"]');
		const tab2Reload = tab2.getByTestId('pwa-reload-button');

		await step(log, passed, 'second tab sees waiting update and does not auto-reload', async () => {
			await tab2.goto(`${origin}/apps/settings`, { waitUntil: 'load', timeout: 20000 });
			await tab2.locator('#workspace-name').waitFor({ state: 'visible', timeout: 15000 });
			await ensureOwnServiceWorker(tab2, origin, { allowReload: false });
			await setWindowMarker(tab2, '__pwaSmokeTab2Marker', tab2Marker);
			await installSwEventRecorder(tab2);
			tab2Navigations = 0;
			try {
				await tab2Toast.waitFor({ state: 'visible', timeout: 15000 });
			} catch (error) {
				throw new Error(
					`second tab did not show update toast: ${error instanceof Error ? error.message : String(error)}\n  diagnostics: ${await diagnostics(tab2, tab2Errors)}`,
					{ cause: error }
				);
			}
			assert.equal(await tab2Toast.getAttribute('data-state'), 'available');
			assert.ok(
				(await tab2Toast.innerText()).replace(/\s+/g, ' ').includes(UPDATE_TEXT),
				'second tab toast copy mismatch'
			);
			await tab2.waitForTimeout(1200);
			assert.equal(
				await readWindowMarker(tab2, '__pwaSmokeTab2Marker'),
				tab2Marker,
				'second tab must not auto-reload while update is waiting'
			);
			assert.equal(tab2Navigations, 0, 'second tab must not navigate while update is waiting');
			assert.equal(
				await readWindowMarker(page, '__pwaSmokeMarker'),
				tab1Marker,
				'first tab must stay loaded after Later'
			);
			assert.equal(tab1Navigations, 0, 'first tab must not auto-reload');
			assert.equal(
				await page.locator('[data-testid="pwa-update-toast"]').count(),
				0,
				'first tab Later dismissal should keep toast hidden'
			);
			const worker = await readRegistrationState(tab2);
			assert.equal(worker.waiting, 'installed');
			assert.equal(worker.active, 'activated');
			const tab1Events = await readSwEvents(page);
			assert.equal(
				tab1Events.some((event) => event.type === 'controllerchange'),
				false,
				'no controllerchange before explicit Reload'
			);
		});

		await step(
			log,
			passed,
			'a clean second tab cannot force a pending update while another tab is dirty',
			async () => {
				const firstInput = page.getByLabel('Workspace name');
				await firstInput.waitFor({ state: 'visible', timeout: 5000 });
				await tab2.evaluate((channelName) => {
					const win = window as unknown as {
						__pwaDirtySeen?: boolean;
						__pwaDirtyChannel?: BroadcastChannel;
					};
					win.__pwaDirtySeen = false;
					const channel = new BroadcastChannel(channelName);
					channel.addEventListener('message', (event) => {
						const data = event.data as { type?: unknown; dirty?: unknown } | null;
						if (data && data.type === 'dirty-state' && data.dirty === true) {
							win.__pwaDirtySeen = true;
						}
					});
					win.__pwaDirtyChannel = channel;
				}, `${PWA_APP_ID}:pwa`);
				await firstInput.fill('Draft in the first tab');
				await tab2.waitForFunction(
					() => (window as unknown as { __pwaDirtySeen?: boolean }).__pwaDirtySeen === true,
					undefined,
					{ timeout: 5000 }
				);
				await tab2.evaluate(() => {
					const win = window as unknown as { __pwaDirtyChannel?: BroadcastChannel };
					win.__pwaDirtyChannel?.close();
				});
				const navBefore = tab2Navigations;
				await tab2Reload.click();
				try {
					await tab2
						.locator('[data-testid="pwa-update-toast"][data-state="unsaved"]')
						.waitFor({ state: 'visible', timeout: 5000 });
				} catch (error) {
					throw new Error(
						`dirty peer tab did not block clean tab activation: ${error instanceof Error ? error.message : String(error)}\n  diagnostics: ${await diagnostics(tab2, tab2Errors)}`,
						{ cause: error }
					);
				}
				assert.ok(
					(await tab2Toast.innerText()).replace(/\s+/g, ' ').includes(UNSAVED_TEXT),
					`peer dirty message missing: ${await tab2Toast.innerText()}`
				);
				assert.equal(await tab2Reload.isDisabled(), true);
				assert.equal(
					await readWindowMarker(tab2, '__pwaSmokeTab2Marker'),
					tab2Marker,
					'clean tab must not reload while peer tab is dirty'
				);
				assert.equal(tab2Navigations, navBefore);
				const worker = await readRegistrationState(tab2);
				assert.equal(worker.waiting, 'installed', 'waiting worker must remain while peer is dirty');
				assert.equal(
					(await readSwEvents(tab2)).some((event) => event.type === 'controllerchange'),
					false,
					'no controllerchange while peer tab is dirty'
				);
				await firstInput.fill('');
				await tab2
					.locator('[data-testid="pwa-update-toast"][data-state="available"]')
					.waitFor({ state: 'visible', timeout: 5000 });
				assert.equal(
					await tab2Reload.isEnabled(),
					true,
					'clearing the peer dirty tab must allow activation again'
				);
			}
		);

		await step(
			log,
			passed,
			'unsaved form input guards Reload with unsaved message and disabled action',
			async () => {
				const input = tab2.getByLabel('Workspace name');
				await input.waitFor({ state: 'visible', timeout: 5000 });
				await input.fill('Unsaved workspace draft');
				assert.equal(
					await tab2Toast.getAttribute('data-state'),
					'available',
					'typing should not dismiss update toast'
				);
				const navBefore = tab2Navigations;
				await tab2Reload.click();
				try {
					await tab2
						.locator('[data-testid="pwa-update-toast"][data-state="unsaved"]')
						.waitFor({ state: 'visible', timeout: 5000 });
				} catch (error) {
					throw new Error(
						`unsaved input did not guard reload: ${error instanceof Error ? error.message : String(error)}\n  diagnostics: ${await diagnostics(tab2, tab2Errors)}`,
						{ cause: error }
					);
				}
				assert.ok(
					(await tab2Toast.innerText()).replace(/\s+/g, ' ').includes(UNSAVED_TEXT),
					`unsaved message missing: ${await tab2Toast.innerText()}`
				);
				assert.equal(await tab2Reload.isDisabled(), true, 'Reload must be disabled while unsaved');
				assert.equal(await input.inputValue(), 'Unsaved workspace draft');
				assert.equal(
					await readWindowMarker(tab2, '__pwaSmokeTab2Marker'),
					tab2Marker,
					'blocked reload must not navigate'
				);
				assert.equal(tab2Navigations, navBefore);
				const worker = await readRegistrationState(tab2);
				assert.equal(worker.waiting, 'installed', 'waiting worker must remain while unsaved');
				const events = await readSwEvents(tab2);
				assert.equal(
					events.some((event) => event.type === 'controllerchange'),
					false,
					'no controllerchange before explicit confirmation'
				);
			}
		);

		const input = tab2.getByLabel('Workspace name');
		let clearedInput = false;
		try {
			await input.fill('');
			await tab2
				.locator('[data-testid="pwa-update-toast"][data-state="available"]')
				.waitFor({ state: 'visible', timeout: 3000 });
			assert.equal(
				await tab2Reload.isEnabled(),
				true,
				'Reload must be enabled after clearing the input'
			);
			clearedInput = true;
		} catch (error) {
			const diag = await diagnostics(tab2, tab2Errors);
			failures.push(
				`clearing the editable input to an empty value did not unlock Reload: ${error instanceof Error ? error.message : String(error)}\n  diagnostics: ${diag}\n  expected behavior: PWA controller clears dirty state when an editable input becomes empty (or on form reset); fix src/lib/pwa/controller.ts and its unit tests`
			);
			log('FAIL  clearing input allows reload (continuing via synthetic form reset recovery)');
			await tab2.evaluate(() => {
				document.dispatchEvent(new Event('reset', { bubbles: true }));
			});
			await tab2
				.locator('[data-testid="pwa-update-toast"][data-state="available"]')
				.waitFor({ state: 'visible', timeout: 5000 });
			assert.equal(
				await tab2Reload.isEnabled(),
				true,
				'Reload should be enabled after reset recovery'
			);
		}
		if (clearedInput) {
			passed.push('clearing input allows reload');
			log('PASS  clearing input allows reload');
		}

		await step(
			log,
			passed,
			'explicit Reload sends ACTIVATE_UPDATE, activates build B via controllerchange and waits for user reload',
			async () => {
				await tab2Reload.click();
				try {
					await tab2
						.locator('[data-testid="pwa-update-toast"][data-state="reload-ready"]')
						.waitFor({ state: 'visible', timeout: 15000 });
				} catch (error) {
					throw new Error(
						`update did not reach reload-ready: ${error instanceof Error ? error.message : String(error)}\n  tab2: ${await diagnostics(tab2, tab2Errors)}\n  tab1: ${await diagnostics(page, pageErrors)}`,
						{ cause: error }
					);
				}
				await tab2.waitForFunction(
					() => {
						const win = window as unknown as SmokeWindow;
						const events = win.__pwaSmokeSwEvents ?? [];
						return (
							events.some((event) => event.type === 'controllerchange') &&
							events.some(
								(event) =>
									event.type === 'sw-message' &&
									typeof event.data === 'object' &&
									event.data !== null &&
									(event.data as { type?: unknown }).type === 'UPDATE_ACTIVATED'
							)
						);
					},
					undefined,
					{ timeout: 10000 }
				);
				const events = await readSwEvents(tab2);
				const activated = events.find(
					(event) =>
						event.type === 'sw-message' &&
						typeof event.data === 'object' &&
						event.data !== null &&
						(event.data as { type?: unknown }).type === 'UPDATE_ACTIVATED'
				) as { data?: { version?: string } } | undefined;
				assert.equal(
					activated?.data?.version,
					options.buildB.version,
					`expected UPDATE_ACTIVATED version ${options.buildB.version}, got ${JSON.stringify(activated?.data)}`
				);
				const toastText = (await tab2Toast.innerText()).replace(/\s+/g, ' ').trim();
				assert.ok(
					toastText.includes(RELOAD_READY_TEXT),
					`expected reload-ready message, got: ${toastText}`
				);
				assert.equal(
					await tab2Reload.isEnabled(),
					true,
					'Reload must be enabled after update activation'
				);
				await tab2.waitForFunction(
					async () => {
						const registration = await navigator.serviceWorker.getRegistration('/');
						return registration?.active?.state === 'activated' && !registration.waiting;
					},
					undefined,
					{ timeout: 10000 }
				);
				const worker = await readRegistrationState(tab2);
				assert.equal(
					worker.waiting,
					null,
					`waiting worker should be promoted: ${JSON.stringify(worker)}`
				);
				assert.equal(worker.active, 'activated');
				assert.equal(
					await readWindowMarker(tab2, '__pwaSmokeTab2Marker'),
					tab2Marker,
					'activation must not auto-reload before explicit Reload'
				);
				assert.equal(tab2Navigations, 0, 'activation must not navigate');
				const cacheNames = await tab2.evaluate(() => caches.keys());
				assert.ok(
					cacheNames.includes(expectedCacheB),
					`new build cache ${expectedCacheB} missing: ${JSON.stringify(cacheNames)}`
				);
				assert.ok(
					cacheNames.every((name) => name.startsWith(PWA_CACHE_PREFIX)),
					`foreign caches present: ${JSON.stringify(cacheNames)}`
				);
				assert.ok(
					cacheNames.length <= 3,
					`unexpected cache count after activation: ${JSON.stringify(cacheNames)}`
				);
				assert.equal(
					await readWindowMarker(page, '__pwaSmokeMarker'),
					tab1Marker,
					'first tab must not auto-reload on controllerchange'
				);
				assert.equal(tab1Navigations, 0, 'first tab must not navigate on controllerchange');
				await page
					.locator('[data-testid="pwa-update-toast"][data-state="reload-ready"]')
					.waitFor({ state: 'visible', timeout: 8000 });
				const tab1Events = await readSwEvents(page);
				assert.ok(
					tab1Events.some((event) => event.type === 'controllerchange'),
					'first tab should observe controllerchange without reloading'
				);
			}
		);

		await step(
			log,
			passed,
			'explicit Reload loads build B and the active worker/version match',
			async () => {
				const navigation = tab2.waitForEvent('framenavigated', {
					predicate: (frame) => frame === tab2.mainFrame(),
					timeout: 15000
				});
				await tab2Reload.click();
				await navigation;
				await tab2.waitForLoadState('load');
				await tab2.locator('#workspace-name').waitFor({ state: 'visible', timeout: 15000 });
				await ensureOwnServiceWorker(tab2, origin, { allowReload: false });
				assert.notEqual(
					await readWindowMarker(tab2, '__pwaSmokeTab2Marker'),
					tab2Marker,
					'page should reload on explicit Reload'
				);
				const version = await tab2.evaluate(async (versionPath: string) => {
					const response = await fetch(versionPath, { cache: 'no-store' });
					return response.ok ? await response.json() : null;
				}, options.buildB.versionPath);
				assert.equal(
					version?.version,
					options.buildB.version,
					`active build version mismatch: ${JSON.stringify(version)}`
				);
				assert.equal(await tab2Toast.count(), 0, 'update toast should be clear after reload');
				const worker = await readRegistrationState(tab2);
				assert.equal(worker.waiting, null);
				assert.equal(worker.active, 'activated');
				await assertStoragePolicy(tab2, context, 'after update reload');
				const names = await tab2.evaluate(() => caches.keys());
				assert.ok(
					names.every((name) => name.startsWith(PWA_CACHE_PREFIX)),
					`foreign caches present after reload: ${JSON.stringify(names)}`
				);
				assert.ok(
					names.includes(expectedCacheB),
					`build B cache missing after reload: ${JSON.stringify(names)}`
				);
				assert.equal(
					await readWindowMarker(page, '__pwaSmokeMarker'),
					tab1Marker,
					'first tab must remain on its old document until explicitly reloaded'
				);
			}
		);

		await step(
			log,
			passed,
			'rollback unregisters only the own worker, clears app-scoped caches and loads without a controller',
			async () => {
				const rollbackContext = await browser.newContext({ serviceWorkers: 'allow' });
				try {
					const rollbackPage = await rollbackContext.newPage();
					await rollbackPage.goto(`${origin}/`, { waitUntil: 'load', timeout: 20000 });
					await rollbackPage
						.locator('#starter-title')
						.waitFor({ state: 'visible', timeout: 15000 });
					await ensureOwnServiceWorker(rollbackPage, origin);
					const rollback = await rollbackPage.evaluate(
						async ({ cachePrefix, flagKey }) => {
							const registrations = await navigator.serviceWorker.getRegistrations();
							const own = registrations.filter((registration) => {
								if (registration.scope !== `${location.origin}/`) return false;
								const workers = [
									registration.active,
									registration.waiting,
									registration.installing
								].filter((worker) => worker !== null);
								return (
									workers.length > 0 &&
									workers.every(
										(worker) => new URL(worker.scriptURL).pathname === '/service-worker.js'
									)
								);
							});
							let unregistered = 0;
							for (const registration of own) {
								if (await registration.unregister()) unregistered += 1;
							}
							const keys = await caches.keys();
							const appScoped = keys.filter((key) => key.startsWith(cachePrefix));
							for (const key of appScoped) await caches.delete(key);
							localStorage.removeItem(flagKey);
							return {
								before: registrations.length,
								own: own.length,
								unregistered,
								deletedCaches: appScoped.length,
								remainingCaches: await caches.keys()
							};
						},
						{ cachePrefix: PWA_CACHE_PREFIX, flagKey: PWA_FLAG_STORAGE_KEY }
					);
					assert.equal(rollback.before, 1, 'rollback setup should have one registration');
					assert.equal(rollback.own, 1, 'own registration matcher should find our worker');
					assert.equal(rollback.unregistered, 1, 'own worker should unregister');
					assert.ok(rollback.deletedCaches >= 1, 'app-scoped caches should be cleared');
					assert.deepEqual(rollback.remainingCaches, [], 'app-scoped caches should be gone');
					await rollbackContext.addInitScript(() => {
						try {
							const container = navigator.serviceWorker;
							if (container) {
								Object.defineProperty(container, 'register', {
									configurable: true,
									value: () => Promise.reject(new Error('rollback-smoke: registration disabled'))
								});
							}
						} catch {
							// Ignore init override failure; the test below reports the resulting state.
						}
					});
					await rollbackPage.reload({ waitUntil: 'load', timeout: 20000 });
					await rollbackPage
						.locator('#starter-title')
						.waitFor({ state: 'visible', timeout: 15000 });
					const after = await rollbackPage.evaluate(
						async ({ flagKey }) => ({
							registrations: (await navigator.serviceWorker.getRegistrations()).length,
							controller: navigator.serviceWorker.controller?.scriptURL ?? null,
							caches: await caches.keys(),
							flag: localStorage.getItem(flagKey)
						}),
						{ flagKey: PWA_FLAG_STORAGE_KEY }
					);
					assert.equal(after.registrations, 0, 'rollback must leave no registrations');
					assert.equal(after.controller, null, 'rollback must leave no controller');
					assert.deepEqual(after.caches, [], 'rollback must leave no Cache Storage entries');
					assert.equal(after.flag, null, 'rollback clears the PWA coordination flag');
				} finally {
					await rollbackContext.close().catch(() => undefined);
				}
			}
		);
	} finally {
		await context.close().catch(() => undefined);
		await browser.close().catch(() => undefined);
	}
	if (failures.length > 0) {
		throw new Error(`PWA smoke failed ${failures.length} check(s):\n- ${failures.join('\n- ')}`);
	}
	return passed;
}

export async function runDisabledPwaSmoke(options: DisabledPwaSmokeOptions): Promise<string[]> {
	const log = options.log ?? ((message: string) => console.log(message));
	const passed: string[] = [];
	const origin = options.origin;
	const browser = await launchBrowser();
	const context = await browser.newContext({ serviceWorkers: 'allow' });
	const page = await context.newPage();
	const requests: string[] = [];
	page.on('request', (request) => requests.push(request.url()));
	const pageErrors = watchPageErrors(page, 'disabled');
	const expectedScript = `${origin}${SERVICE_WORKER_PATH}`;
	try {
		await step(
			log,
			passed,
			'disabled build (PUBLIC_PWA_ENABLED=false) registers no worker, caches nothing and renders no PWA controls',
			async () => {
				const response = await page.goto(`${origin}/`, { waitUntil: 'load', timeout: 20000 });
				assert.equal(
					response?.status() ?? 0,
					200,
					`GET / expected 200, got ${response?.status() ?? 0}`
				);
				await page.locator('#starter-title').waitFor({ state: 'visible', timeout: 15000 });
				await page.waitForTimeout(800);
				const state = await page.evaluate(
					async ({ flagKey }) => ({
						registrations: (await navigator.serviceWorker.getRegistrations()).length,
						registration: Boolean(await navigator.serviceWorker.getRegistration('/')),
						controller: navigator.serviceWorker.controller?.scriptURL ?? null,
						caches: await caches.keys(),
						controls: document.querySelectorAll(
							'[data-testid="pwa-controls"], [data-testid="pwa-update-toast"], [data-testid="pwa-connectivity-notice"], [data-testid="pwa-install-cta"], [data-testid="pwa-ios-install"]'
						).length,
						flag: localStorage.getItem(flagKey)
					}),
					{ flagKey: PWA_FLAG_STORAGE_KEY }
				);
				assert.equal(
					state.registrations,
					0,
					`expected no service worker registrations, got ${state.registrations}`
				);
				assert.equal(state.registration, false, 'expected no registration for /');
				assert.equal(state.controller, null, 'expected no controlling service worker');
				assert.deepEqual(state.caches, [], 'disabled build must not create caches');
				assert.equal(state.controls, 0, 'PWA controls must not render when disabled');
				assert.equal(state.flag, null, 'PWA flag must not be written when disabled');
				const swRequests = requests.filter((url) => new URL(url).pathname === SERVICE_WORKER_PATH);
				assert.deepEqual(
					swRequests,
					[],
					`disabled build must not request ${expectedScript}: ${JSON.stringify(swRequests)}`
				);
				await page.goto(`${origin}/apps/settings`, { waitUntil: 'load', timeout: 20000 });
				await page.locator('#workspace-name').waitFor({ state: 'visible', timeout: 15000 });
				await page.waitForTimeout(800);
				const after = await page.evaluate(async () => ({
					registrations: (await navigator.serviceWorker.getRegistrations()).length,
					controller: navigator.serviceWorker.controller?.scriptURL ?? null,
					caches: await caches.keys(),
					controls: document.querySelectorAll('[data-testid="pwa-controls"]').length
				}));
				assert.equal(after.registrations, 0, 'settings page must not register a worker');
				assert.equal(after.controller, null, 'settings page must not be controlled');
				assert.deepEqual(after.caches, [], 'settings page must not create caches');
				assert.equal(after.controls, 0, 'settings page must not render PWA controls');
				const swRequestsAfter = requests.filter(
					(url) => new URL(url).pathname === SERVICE_WORKER_PATH
				);
				assert.deepEqual(
					swRequestsAfter,
					[],
					`disabled build must not request ${expectedScript} after navigation: ${JSON.stringify(swRequestsAfter)}`
				);
				assert.equal(
					pageErrors.filter((message) => message.includes('service-worker')).length,
					0,
					`disabled build logged service worker errors: ${pageErrors.join(' | ')}`
				);
			}
		);
	} finally {
		await context.close().catch(() => undefined);
		await browser.close().catch(() => undefined);
	}
	return passed;
}
