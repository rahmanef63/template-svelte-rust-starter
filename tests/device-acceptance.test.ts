import { spawn } from 'node:child_process';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';

type ScriptResult = { code: number | null; signal: string | null; stdout: string; stderr: string };

interface Classification {
	classification: string;
	status: string;
	hardwareClaim: boolean;
	evidenceKind: string;
	reasons: string[];
}

interface DeviceWebDriverModule {
	PLATFORMS: Record<
		string,
		{ id: string; osName: string; browserName: string; automationName: string }
	>;
	normalizeLoopbackWebDriverEndpoint: (value: string) => string;
	normalizeStagingOrigin: (value: string) => string;
	parseAllowedStagingOrigins: (value: string | string[]) => string[];
	normalizeDeviceTag: (value: string) => string;
	classifySessionCapabilities: (
		capabilities: Record<string, unknown>,
		platform: string
	) => Classification;
	extractSessionMetadata: (
		capabilities: Record<string, unknown>,
		platform: string
	) => { os: { name: string; version: string }; browser: { name: string; version: string } };
	safeErrorSummary: (error: unknown) => string;
	verifyDedicatedTarget: (
		capabilities: Record<string, unknown>,
		options: { platform: string; deviceTag: string }
	) => {
		ok: boolean;
		platformMatches: boolean;
		browserMatches: boolean;
		driverMatches: boolean;
		tagMatches: boolean;
		reasons: string[];
	};
	createWebDriverClient: (options: {
		endpoint: string;
		timeoutMs?: number;
		fetchImpl?: typeof fetch;
	}) => {
		status: () => Promise<unknown>;
		newSession: (caps: Record<string, unknown>) => Promise<unknown>;
	};
	WebDriverError: new (...args: never[]) => Error & { status?: number; code?: string };
}

interface DeviceConfig {
	platform: string;
	endpoint: string;
	stagingUrl: string;
	allowedOrigins: string[];
	deviceTag: string;
	build: string;
	evidenceDir: string;
	timeoutMs: number;
}

interface ProbeAndroid {
	adbPresent: boolean;
	devicesDetected: number;
	authorized: number;
	unauthorized: number;
	offline: number;
	other: number;
}

interface ProbeResult {
	schema: string;
	hardware: {
		android: ProbeAndroid;
		ios: { toolsPresent: string[]; physicalDevicesDetected: number };
		appiumBinaryPresent: boolean;
		physicalDeviceCount: number;
		physicalClaim: boolean;
	};
	deviceFarm: { configuredEnvNames: string[]; configuredCount: number; contacted: boolean };
	localWebDriver: { configuredEnvNames: string[]; configuredCount: number; contacted: boolean };
	status: string;
	note: string;
}

interface DeviceAcceptanceModule {
	EXIT: Record<string, number>;
	ROUTE: string;
	CONTROL_SELECTOR: string;
	SYNTHETIC_TEXT: string;
	DEVICE_ENV: Record<string, string>;
	THRESHOLDS: Record<string, number>;
	MANUAL_CHECKLIST: Array<{ id: string; title: string; procedure: string }>;
	resolveDeviceAcceptanceConfig: (
		argv?: string[],
		env?: Record<string, string | undefined>
	) => DeviceConfig;
	probeHardware: (deps?: {
		env?: Record<string, string | undefined>;
		binaryExists?: (name: string) => boolean;
		exec?: (command: string, args: string[]) => { ok: boolean; lines: string[] };
	}) => ProbeResult;
	formatProbeSummary: (probe: ProbeResult) => string;
	evidenceFileName: (
		target: {
			platform: string;
			os: { name: string; version: string };
			browser: { name: string; version: string };
			build: string;
		},
		classification?: string
	) => string;
}

interface EvidenceCheck {
	id: string;
	pass: boolean;
	detail: string;
}

interface Evidence {
	schema: string;
	evidenceKind: string;
	classification: string;
	classificationReasons: string[];
	status: string;
	hardwareClaim: boolean;
	targetVerification: {
		ok: boolean;
		platformMatches: boolean;
		browserMatches: boolean;
		driverMatches: boolean;
		tagMatches: boolean;
		reasons: string[];
	} | null;
	automated: {
		status: string;
		checks: EvidenceCheck[];
		measurements: Record<string, unknown>;
	};
	manual: { status: string; items: Array<{ id: string; status: string }> };
	target: {
		platform: string;
		route: string;
		build: string;
		deviceTag: string;
		os: { name: string; version: string };
		browser: { name: string; version: string };
	};
	staging: { origin: string; allowlistMatch: string };
	session: { dedicated: boolean; deletedByRunner: boolean; cleanupError: string | null };
	limitations: string[];
}

interface MockState {
	capabilities: Record<string, unknown>;
	zeroControls: boolean;
	sessionRequests: Array<Record<string, unknown>>;
	sessionsCreated: number;
	sessionsDeleted: number;
	navigations: string[];
	orientation: 'PORTRAIT' | 'LANDSCAPE';
	active: boolean;
	value: string;
	keyboardOpen: boolean;
	page: string | null;
	currentUrl: string | null;
	bfcacheRegistered: boolean;
	bfcacheRestored: boolean;
	clicked: boolean;
	sentKeys: boolean;
	hideKeyboardCalls: number;
	isKeyboardShownCalls: number;
	backCalls: number;
	lastSessionId: string | null;
}

interface MockRedirects {
	settings?: string;
	guide?: string;
	back?: string;
}

const STAGING = 'https://staging.example.test';
const ALLOWED = 'https://staging.example.test,https://staging-b.example.test';
const TEST_TAG = 'test-iphone-01';
const ANDROID_TAG = 'test-pixel-02';
const EXPECTED_CHECK_IDS = [
	'route-url-exact-allowlist',
	'editable-controls-present',
	'computed-font-size',
	'visual-viewport-scale-before-typing',
	'focus-retained-during-typing',
	'native-keyboard-input-accepted',
	'keyboard-appeared-during-typing',
	'visual-viewport-scale-during-typing',
	'caret-and-control-not-obscured',
	'keyboard-closed-after-typing',
	'visual-viewport-scale-after-typing',
	'location-exact-allowlist-after-input',
	'rotation-landscape-layout',
	'rotation-portrait-restored',
	'location-exact-allowlist-after-rotation',
	'guide-url-exact-allowlist',
	'back-url-exact-allowlist',
	'private-navigation-back-usable'
];

const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'device-acceptance-test-'));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

async function loadScript<T>(name: string): Promise<T> {
	const url = new URL(`../scripts/${name}`, import.meta.url).href;
	return (await import(/* @vite-ignore */ url)) as T;
}

const acceptanceScriptFile = fileURLToPath(
	new URL('../scripts/device-acceptance.mjs', import.meta.url)
);

function runNode(
	args: string[],
	options: {
		env?: Record<string, string | undefined>;
		cwd?: string;
		timeoutMs?: number;
	} = {}
): Promise<ScriptResult> {
	const cwd = options.cwd ?? makeTempDir();
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? '',
		HOME: process.env.HOME ?? '',
		NODE_ENV: 'test',
		...(options.env ?? {})
	};
	for (const key of Object.keys(env)) {
		if (env[key] === undefined) delete env[key];
	}
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [acceptanceScriptFile, ...args], {
			stdio: ['ignore', 'pipe', 'pipe'],
			cwd,
			env
		});
		let stdout = '';
		let stderr = '';
		const timeoutMs = options.timeoutMs ?? 15_000;
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error(`device-acceptance child timed out after ${timeoutMs} ms`));
		}, timeoutMs);
		child.stdout.setEncoding('utf8');
		child.stderr.setEncoding('utf8');
		child.stdout.on('data', (chunk: string) => {
			stdout += chunk;
		});
		child.stderr.on('data', (chunk: string) => {
			stderr += chunk;
		});
		child.once('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once('close', (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal, stdout, stderr });
		});
	});
}

function baseRunArgs(endpoint: string, extra: string[] = []): string[] {
	return [
		'run',
		'--endpoint',
		endpoint,
		'--staging-url',
		STAGING,
		'--allowed-origins',
		ALLOWED,
		'--device-tag',
		TEST_TAG,
		'--platform',
		'ios-safari',
		'--build',
		'abc1234',
		'--evidence-dir',
		'evidence',
		'--timeout-ms',
		'1500',
		...extra
	];
}

function iosMockCapabilities(tag = TEST_TAG): Record<string, unknown> {
	return {
		browserName: 'Safari',
		platformName: 'iOS',
		platformVersion: '18.0',
		browserVersion: '18.0',
		'appium:automationName': 'XCUITest',
		'appium:deviceName': tag,
		'appium:isSimulator': false,
		mock: true
	};
}

function androidMockCapabilities(tag = ANDROID_TAG): Record<string, unknown> {
	return {
		browserName: 'Chrome',
		platformName: 'Android',
		platformVersion: '15',
		browserVersion: '131.0',
		'appium:automationName': 'UiAutomator2',
		'appium:deviceName': tag,
		'appium:isEmulator': false,
		mock: true
	};
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
	const text = Buffer.concat(chunks).toString('utf8');
	if (!text) return {};
	try {
		const parsed: unknown = JSON.parse(text);
		return isRecord(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
	response.writeHead(status, { 'content-type': 'application/json' });
	response.end(JSON.stringify(payload));
}

async function startMockWebDriver(
	options: {
		capabilities?: Record<string, unknown>;
		zeroControls?: boolean;
		hideKeyboardSupported?: boolean;
		keyboardAppears?: boolean;
		keyboardProbeSupported?: boolean;
		orientationStuck?: boolean;
		redirects?: MockRedirects;
	} = {}
): Promise<{
	server: Server;
	endpoint: string;
	state: MockState;
	requests: Array<{ method: string; path: string; body: Record<string, unknown> }>;
}> {
	const state: MockState = {
		capabilities: options.capabilities ?? iosMockCapabilities(),
		zeroControls: options.zeroControls ?? false,
		sessionRequests: [],
		sessionsCreated: 0,
		sessionsDeleted: 0,
		navigations: [],
		orientation: 'PORTRAIT',
		active: false,
		value: 'Starter workspace',
		keyboardOpen: false,
		page: null,
		currentUrl: null,
		bfcacheRegistered: false,
		bfcacheRestored: false,
		clicked: false,
		sentKeys: false,
		hideKeyboardCalls: 0,
		isKeyboardShownCalls: 0,
		backCalls: 0,
		lastSessionId: null
	};
	const requests: Array<{ method: string; path: string; body: Record<string, unknown> }> = [];
	const hideKeyboardSupported = options.hideKeyboardSupported ?? true;
	const keyboardAppears = options.keyboardAppears ?? true;
	const keyboardProbeSupported = options.keyboardProbeSupported ?? true;
	const orientationStuck = options.orientationStuck ?? false;
	const redirects = options.redirects ?? {};

	const server = createServer(async (request, response) => {
		const method = request.method ?? 'GET';
		const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
		const body = method === 'GET' ? {} : await readBody(request);
		requests.push({ method, path: pathname, body });

		if (method === 'GET' && pathname === '/status') {
			sendJson(response, 200, { value: { ready: true } });
			return;
		}
		if (method === 'POST' && pathname === '/session') {
			state.sessionsCreated += 1;
			state.sessionRequests.push(body);
			const sessionId = `mock-session-${state.sessionsCreated}`;
			state.lastSessionId = sessionId;
			state.page = null;
			state.currentUrl = null;
			state.backCalls = 0;
			state.isKeyboardShownCalls = 0;
			state.active = false;
			state.keyboardOpen = false;
			state.bfcacheRegistered = false;
			state.bfcacheRestored = false;
			sendJson(response, 200, {
				value: { sessionId, capabilities: state.capabilities }
			});
			return;
		}
		const sessionMatch = /^\/session\/([^/]+)(\/.*)?$/.exec(pathname);
		if (!sessionMatch) {
			sendJson(response, 404, { value: { error: 'unknown command', message: 'unknown path' } });
			return;
		}
		const sessionId = decodeURIComponent(sessionMatch[1]);
		const suffix = sessionMatch[2] ?? '';
		if (state.lastSessionId !== sessionId) {
			sendJson(response, 404, {
				value: { error: 'invalid session id', message: 'not found' }
			});
			return;
		}
		if (method === 'DELETE' && suffix === '') {
			state.sessionsDeleted += 1;
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'POST' && suffix === '/url') {
			const url = typeof body.url === 'string' ? body.url : '';
			state.navigations.push(url);
			state.currentUrl = url;
			if (url.endsWith('/apps/settings')) {
				state.page = '/apps/settings';
				state.currentUrl = redirects.settings ?? url;
				state.bfcacheRegistered = false;
				state.bfcacheRestored = false;
				state.active = false;
				state.keyboardOpen = false;
				state.value = 'Starter workspace';
			} else if (url.endsWith('/guide')) {
				state.page = '/guide';
				state.currentUrl = redirects.guide ?? url;
				state.active = false;
				state.keyboardOpen = false;
			}
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'GET' && suffix === '/url') {
			sendJson(response, 200, { value: state.currentUrl });
			return;
		}
		if (method === 'POST' && suffix === '/back') {
			state.backCalls += 1;
			if (state.page === '/guide') {
				state.page = '/apps/settings';
				state.currentUrl = redirects.back ?? `${STAGING}/apps/settings`;
				state.bfcacheRestored = state.bfcacheRegistered;
			}
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'POST' && suffix === '/execute/sync') {
			const script = typeof body.script === 'string' ? body.script : '';
			const args = Array.isArray(body.args) ? body.args : [];
			if (script.includes('device-acceptance:ready')) {
				const controls = state.zeroControls || state.page !== '/apps/settings' ? 0 : 1;
				sendJson(response, 200, {
					value: { marker: 'device-acceptance:ready', ready: true, controls }
				});
				return;
			}
			if (script.includes('device-acceptance:document-ready')) {
				sendJson(response, 200, {
					value: { marker: 'device-acceptance:document-ready', ready: true }
				});
				return;
			}
			if (script.includes('device-acceptance:snapshot')) {
				if (state.zeroControls || state.page !== '/apps/settings') {
					sendJson(response, 200, {
						value: {
							marker: 'device-acceptance:snapshot',
							controls: state.zeroControls ? 0 : 1,
							found: false,
							targetId: null,
							targetTag: null,
							fontSize: null,
							valueAccepted: null,
							valueLength: null,
							activeMatches: false,
							activeIsEditable: false,
							activeId: null,
							activeTag: null,
							rect: null,
							viewport: {
								scale: 1,
								width: 390,
								height: 844,
								offsetTop: 0,
								offsetLeft: 0,
								innerWidth: 390,
								innerHeight: 844
							},
							doc: { scrollWidth: 390, clientWidth: 390 },
							scroll: { x: 0, y: 0 },
							focusedVisible: false,
							hitTest: null,
							noHorizontalOverflow: true,
							horizontalInViewport: false,
							standalone: false,
							browserVersionHint: '18.0',
							orientation: {
								dimensionOrientation: 'portrait',
								mediaOrientation: 'portrait',
								screenAngle: 0
							}
						}
					});
					return;
				}
				const landscape = !orientationStuck && state.orientation === 'LANDSCAPE';
				const innerWidth = landscape ? 844 : 390;
				const innerHeight = landscape ? 390 : 844;
				const height = state.keyboardOpen ? innerHeight - 300 : innerHeight;
				const expected = typeof args[1] === 'string' ? args[1].toLowerCase() : null;
				const valueAccepted =
					expected === null ? null : state.value.toLowerCase().includes(expected);
				const rect = landscape
					? { top: 80, bottom: 120, left: 200, right: 700, width: 500, height: 40 }
					: { top: 120, bottom: 160, left: 16, right: 374, width: 358, height: 40 };
				sendJson(response, 200, {
					value: {
						marker: 'device-acceptance:snapshot',
						controls: 1,
						found: true,
						targetId: 'workspace-name',
						targetTag: 'input',
						fontSize: 16,
						valueAccepted,
						valueLength: state.value.length,
						activeMatches: state.active,
						activeIsEditable: state.active,
						activeId: state.active ? 'workspace-name' : null,
						activeTag: state.active ? 'input' : 'body',
						rect,
						viewport: {
							scale: 1,
							width: innerWidth,
							height,
							offsetTop: 0,
							offsetLeft: 0,
							innerWidth,
							innerHeight
						},
						doc: { scrollWidth: innerWidth, clientWidth: innerWidth },
						scroll: { x: 0, y: 0 },
						focusedVisible: true,
						hitTest: true,
						noHorizontalOverflow: true,
						horizontalInViewport: true,
						standalone: false,
						browserVersionHint: '18.0',
						orientation: {
							dimensionOrientation: landscape ? 'landscape' : 'portrait',
							mediaOrientation: landscape ? 'landscape' : 'portrait',
							screenAngle: landscape ? 90 : 0
						}
					}
				});
				return;
			}
			if (script.includes('device-acceptance:blur')) {
				state.active = false;
				state.keyboardOpen = false;
				sendJson(response, 200, { value: true });
				return;
			}
			if (script.includes('device-acceptance:bfcache-init')) {
				state.bfcacheRegistered = true;
				sendJson(response, 200, { value: true });
				return;
			}
			if (script.includes('device-acceptance:bfcache-read')) {
				sendJson(response, 200, {
					value: {
						marker: 'device-acceptance:bfcache-read',
						present: state.bfcacheRestored,
						seen: state.bfcacheRestored,
						persisted: state.bfcacheRestored,
						navigationType: 'back_forward',
						controls: state.page === '/apps/settings' && !state.zeroControls ? 1 : 0
					}
				});
				return;
			}
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'POST' && suffix === '/element') {
			sendJson(response, 200, {
				value: { 'element-6066-11e4-a52e-4f735466cecf': 'el-1' }
			});
			return;
		}
		if (method === 'POST' && suffix === '/element/el-1/click') {
			state.clicked = true;
			state.active = true;
			state.keyboardOpen = keyboardAppears;
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'POST' && suffix === '/element/el-1/clear') {
			state.value = '';
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'POST' && suffix === '/element/el-1/value') {
			const text = typeof body.text === 'string' ? body.text : '';
			state.sentKeys = true;
			state.active = true;
			state.keyboardOpen = keyboardAppears;
			state.value += text;
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'POST' && suffix === '/appium/device/hide_keyboard') {
			state.hideKeyboardCalls += 1;
			if (!hideKeyboardSupported) {
				sendJson(response, 501, {
					value: { error: 'unknown method', message: 'hide keyboard unsupported' }
				});
				return;
			}
			state.keyboardOpen = false;
			sendJson(response, 200, { value: null });
			return;
		}
		if (method === 'GET' && suffix === '/appium/device/is_keyboard_shown') {
			state.isKeyboardShownCalls += 1;
			if (!keyboardProbeSupported) {
				sendJson(response, 501, {
					value: { error: 'unknown method', message: 'keyboard state unsupported' }
				});
				return;
			}
			sendJson(response, 200, { value: state.keyboardOpen });
			return;
		}
		if (method === 'POST' && suffix === '/orientation') {
			state.orientation = body.orientation === 'LANDSCAPE' ? 'LANDSCAPE' : 'PORTRAIT';
			sendJson(response, 200, { value: state.orientation });
			return;
		}
		if (method === 'GET' && suffix === '/orientation') {
			sendJson(response, 200, { value: state.orientation });
			return;
		}
		sendJson(response, 404, { value: { error: 'unknown command', message: 'unhandled route' } });
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve());
	});
	const address = server.address();
	if (!address || typeof address === 'string') {
		server.close();
		throw new Error('Expected loopback TCP address.');
	}
	return {
		server,
		endpoint: `http://127.0.0.1:${address.port}`,
		state,
		requests
	};
}

async function stopServer(server: Server): Promise<void> {
	(server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
	});
}

function readEvidenceDirectory(
	dir: string
): Array<{ name: string; raw: string; evidence: Evidence }> {
	const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.json')) : [];
	return files.map((name) => {
		const raw = readFileSync(join(dir, name), 'utf8');
		return { name, raw, evidence: JSON.parse(raw) as Evidence };
	});
}

describe('device WebDriver and configuration validation', () => {
	test('accepts only loopback WebDriver endpoints without credentials, paths, query strings or redirects', async () => {
		const webdriver = await loadScript<DeviceWebDriverModule>('device-webdriver.mjs');
		expect(webdriver.normalizeLoopbackWebDriverEndpoint('http://127.0.0.1:4723')).toBe(
			'http://127.0.0.1:4723'
		);
		expect(webdriver.normalizeLoopbackWebDriverEndpoint('http://localhost:4723/')).toBe(
			'http://localhost:4723'
		);
		expect(webdriver.normalizeLoopbackWebDriverEndpoint('https://[::1]:4723')).toBe(
			'https://[::1]:4723'
		);
		for (const unsafe of [
			'',
			'not a url',
			'ftp://127.0.0.1:4723',
			'http://10.0.0.5:4723',
			'https://appium.example.com',
			'http://0.0.0.0:4723',
			'http://127.0.0.2:4723',
			'http://localhost.evil.example:4723',
			'http://user:pass@127.0.0.1:4723',
			'http://127.0.0.1:4723/wd/hub',
			'http://127.0.0.1:4723/?session=1',
			'http://127.0.0.1:4723/#hash'
		]) {
			expect(
				() => webdriver.normalizeLoopbackWebDriverEndpoint(unsafe),
				`expected rejection of ${JSON.stringify(unsafe)}`
			).toThrow();
		}
	});

	test('requires exact HTTPS staging allowlist entries and dedicated test device tags', async () => {
		const webdriver = await loadScript<DeviceWebDriverModule>('device-webdriver.mjs');
		const acceptance = await loadScript<DeviceAcceptanceModule>('device-acceptance.mjs');
		expect(webdriver.normalizeStagingOrigin('https://staging.example.test/')).toBe(STAGING);
		expect(webdriver.parseAllowedStagingOrigins(ALLOWED)).toEqual([
			STAGING,
			'https://staging-b.example.test'
		]);
		for (const unsafe of [
			'',
			'http://staging.example.test',
			'https://*.staging.example.test',
			'https://staging.example.test/apps/settings',
			'https://staging.example.test/?a=1',
			'https://user:pass@staging.example.test'
		]) {
			expect(
				() => webdriver.normalizeStagingOrigin(unsafe),
				`expected staging rejection of ${JSON.stringify(unsafe)}`
			).toThrow();
		}
		expect(() => webdriver.parseAllowedStagingOrigins('')).toThrow();
		expect(webdriver.normalizeDeviceTag('test-iphone-01')).toBe('test-iphone-01');
		expect(webdriver.normalizeDeviceTag('ci_android')).toBe('ci_android');
		for (const unsafe of ['', 'Rahman-iPhone', 'personal-test', 'test-', 'test bad tag']) {
			expect(
				() => webdriver.normalizeDeviceTag(unsafe),
				`expected tag rejection of ${JSON.stringify(unsafe)}`
			).toThrow();
		}
		const env = {
			DEVICE_ACCEPTANCE_ENDPOINT: 'http://127.0.0.1:4723',
			DEVICE_ACCEPTANCE_STAGING_URL: STAGING,
			DEVICE_ACCEPTANCE_ALLOWED_ORIGINS: ALLOWED,
			DEVICE_ACCEPTANCE_DEVICE_TAG: TEST_TAG,
			DEVICE_ACCEPTANCE_PLATFORM: 'ios-safari',
			DEVICE_ACCEPTANCE_BUILD: 'from-env',
			DEVICE_ACCEPTANCE_EVIDENCE_DIR: 'env-evidence',
			DEVICE_ACCEPTANCE_TIMEOUT_MS: '2500'
		};
		const resolved = acceptance.resolveDeviceAcceptanceConfig(
			['--build', 'from-cli', '--platform', 'android-chrome'],
			env
		);
		expect(resolved.build).toBe('from-cli');
		expect(resolved.platform).toBe('android-chrome');
		expect(resolved.allowedOrigins).toEqual([STAGING, 'https://staging-b.example.test']);
		expect(resolved.timeoutMs).toBe(2500);
		expect(resolved.evidenceDir.endsWith('env-evidence')).toBe(true);
		expect(() =>
			acceptance.resolveDeviceAcceptanceConfig([], {
				...env,
				DEVICE_ACCEPTANCE_STAGING_URL: 'https://staging.example.test.evil.example'
			})
		).toThrow(/allowlist/);
		expect(() =>
			acceptance.resolveDeviceAcceptanceConfig([], { ...env, DEVICE_ACCEPTANCE_PLATFORM: 'ios' })
		).toThrow(/Unsupported platform/);
		expect(() =>
			acceptance.resolveDeviceAcceptanceConfig([], { ...env, DEVICE_ACCEPTANCE_TIMEOUT_MS: '100' })
		).toThrow(/Timeout/);
		expect(() =>
			acceptance.resolveDeviceAcceptanceConfig([], {
				...env,
				DEVICE_ACCEPTANCE_BUILD: 'bad build!'
			})
		).toThrow(/Build label/);
	});

	test('classifies physical, unverified, mock and emulator capabilities without letting mocks claim hardware', async () => {
		const webdriver = await loadScript<DeviceWebDriverModule>('device-webdriver.mjs');
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Safari', platformName: 'iOS', 'appium:isSimulator': false },
				'ios-safari'
			)
		).toMatchObject({ classification: 'physical-verified', hardwareClaim: true });
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Chrome', platformName: 'Android', 'appium:isEmulator': false },
				'android-chrome'
			)
		).toMatchObject({ classification: 'physical-verified', hardwareClaim: true });
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Safari', platformName: 'iOS', 'appium:isSimulator': true },
				'ios-safari'
			)
		).toMatchObject({ classification: 'emulator-refused', hardwareClaim: false });
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Chrome', platformName: 'Android', 'appium:isEmulator': true },
				'android-chrome'
			)
		).toMatchObject({ classification: 'emulator-refused', hardwareClaim: false });
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Chrome', platformName: 'Android', 'appium:deviceName': 'sdk_gphone64' },
				'android-chrome'
			)
		).toMatchObject({ classification: 'emulator-refused', hardwareClaim: false });
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Safari', platformName: 'iOS', 'appium:isSimulator': false },
				'ios-safari'
			).classification
		).toBe('physical-verified');
		expect(
			webdriver.classifySessionCapabilities(
				{
					browserName: 'Safari',
					platformName: 'iOS',
					'appium:isSimulator': false,
					mock: true
				},
				'ios-safari'
			)
		).toMatchObject({ classification: 'runner-validation', hardwareClaim: false });
		expect(
			webdriver.classifySessionCapabilities(
				{
					browserName: 'Safari',
					platformName: 'iOS',
					'appium:deviceName': 'iPhone 16 Simulator'
				},
				'ios-safari'
			)
		).toMatchObject({ classification: 'emulator-refused', hardwareClaim: false });
		expect(
			webdriver.classifySessionCapabilities(
				{ browserName: 'Safari', platformName: 'iOS' },
				'ios-safari'
			)
		).toMatchObject({ classification: 'physical-unverified', hardwareClaim: false });
		expect(
			webdriver.extractSessionMetadata(
				{
					platformName: 'iOS',
					platformVersion: '18.1',
					browserName: 'Safari',
					browserVersion: '18.1'
				},
				'ios-safari'
			)
		).toEqual({
			os: { name: 'iOS', version: '18.1' },
			browser: { name: 'Safari', version: '18.1' }
		});
		const validIosCaps = {
			browserName: 'Safari',
			platformName: 'iOS',
			'appium:automationName': 'XCUITest',
			'appium:deviceName': TEST_TAG
		};
		expect(
			webdriver.verifyDedicatedTarget(validIosCaps, {
				platform: 'ios-safari',
				deviceTag: TEST_TAG
			})
		).toMatchObject({
			ok: true,
			platformMatches: true,
			browserMatches: true,
			driverMatches: true,
			tagMatches: true,
			reasons: []
		});
		expect(
			webdriver.verifyDedicatedTarget(
				{
					browserName: 'Chrome',
					platformName: 'Android',
					'appium:automationName': 'UiAutomator2',
					'appium:deviceName': ANDROID_TAG
				},
				{ platform: 'android-chrome', deviceTag: ANDROID_TAG }
			)
		).toMatchObject({ ok: true });
		expect(
			webdriver.verifyDedicatedTarget(
				{ browserName: 'Safari', platformName: 'iOS', 'appium:automationName': 'XCUITest' },
				{ platform: 'ios-safari', deviceTag: TEST_TAG }
			)
		).toMatchObject({ ok: false, tagMatches: false, reasons: ['tag-missing'] });
		expect(
			webdriver.verifyDedicatedTarget(
				{ ...validIosCaps, 'appium:deviceName': 'personal-iphone' },
				{ platform: 'ios-safari', deviceTag: TEST_TAG }
			)
		).toMatchObject({ ok: false, tagMatches: false, reasons: ['tag-mismatch'] });
		expect(
			webdriver.verifyDedicatedTarget(
				{ ...validIosCaps, 'appium:automationName': 'UiAutomator2' },
				{ platform: 'ios-safari', deviceTag: TEST_TAG }
			)
		).toMatchObject({ ok: false, driverMatches: false, reasons: ['driver-mismatch'] });
		expect(
			webdriver.verifyDedicatedTarget(
				{ ...validIosCaps, browserName: 'Chrome' },
				{ platform: 'ios-safari', deviceTag: TEST_TAG }
			)
		).toMatchObject({ ok: false, browserMatches: false, reasons: ['browser-mismatch'] });
		expect(
			webdriver.verifyDedicatedTarget(
				{ ...validIosCaps, platformName: 'Android' },
				{ platform: 'ios-safari', deviceTag: TEST_TAG }
			)
		).toMatchObject({ ok: false, platformMatches: false, reasons: ['platform-mismatch'] });
		expect(
			webdriver.verifyDedicatedTarget(validIosCaps, {
				platform: 'ios-safari',
				deviceTag: 'personal-iphone'
			})
		).toMatchObject({ ok: false, reasons: ['device-tag-invalid'] });
	});

	test('refuses endpoint redirects and keeps raw WebDriver error messages out of summaries', async () => {
		const webdriver = await loadScript<DeviceWebDriverModule>('device-webdriver.mjs');
		const redirectServer = createServer((request, response) => {
			if (request.url === '/status') {
				response.writeHead(302, { location: 'http://127.0.0.1:1/elsewhere' });
				response.end();
				return;
			}
			response.writeHead(500, { 'content-type': 'application/json' });
			response.end(
				JSON.stringify({
					value: {
						error: 'invalid argument',
						message: 'secret serial SERIAL123456 and udid 00001234-FFFFFFFF'
					}
				})
			);
		});
		await new Promise<void>((resolve, reject) => {
			redirectServer.once('error', reject);
			redirectServer.listen(0, '127.0.0.1', () => resolve());
		});
		const address = redirectServer.address();
		if (!address || typeof address === 'string') {
			redirectServer.close();
			throw new Error('Expected loopback address.');
		}
		try {
			const client = webdriver.createWebDriverClient({
				endpoint: `http://127.0.0.1:${address.port}`,
				timeoutMs: 1000
			});
			let redirectError: unknown = null;
			try {
				await client.status();
			} catch (error) {
				redirectError = error;
			}
			expect(redirectError).toBeInstanceOf(Error);
			expect(webdriver.safeErrorSummary(redirectError)).toBe(
				'webdriver HTTP 302 (redirect-refused)'
			);
			let serverError: unknown = null;
			try {
				await client.newSession({ browserName: 'Safari' });
			} catch (error) {
				serverError = error;
			}
			const summary = webdriver.safeErrorSummary(serverError);
			expect(summary).toBe('webdriver HTTP 500 (invalid argument)');
			expect(summary).not.toContain('SERIAL123456');
			expect(summary).not.toContain('00001234');
			expect(String(serverError instanceof Error ? serverError.message : '')).not.toContain(
				'SERIAL123456'
			);
		} finally {
			await stopServer(redirectServer);
		}
	});

	test('builds sanitized evidence filenames per OS, browser and build', async () => {
		const acceptance = await loadScript<DeviceAcceptanceModule>('device-acceptance.mjs');
		const fileName = acceptance.evidenceFileName(
			{
				platform: 'ios-safari',
				os: { name: 'iOS', version: '18.0' },
				browser: { name: 'Safari', version: '18.0' },
				build: 'abc1234'
			},
			'physical-verified'
		);
		expect(fileName).toBe(
			'device-acceptance__physical-verified__ios-safari__ios-18.0__safari-18.0__build-abc1234.json'
		);
		expect(fileName).not.toMatch(/[/\\]/);
		expect(
			acceptance.evidenceFileName(
				{
					platform: 'android-chrome',
					os: { name: 'Android', version: '15' },
					browser: { name: 'Chrome', version: '131.0' },
					build: 'bad/../../build'
				},
				'runner-validation'
			)
		).not.toMatch(/[/\\]/);
	});
});

describe('device hardware probe', () => {
	test('counts physical devices and configured env names without emitting serials, UDIDs or env values', async () => {
		const acceptance = await loadScript<DeviceAcceptanceModule>('device-acceptance.mjs');
		const output = acceptance.probeHardware({
			env: {
				BROWSERSTACK_USERNAME: 'secret-user-value',
				BROWSERSTACK_ACCESS_KEY: 'secret-access-value',
				APPIUM_URL: 'ignored-value'
			},
			binaryExists: (name) => ['adb', 'idevice_id', 'xcrun', 'appium'].includes(name),
			exec: (command) => {
				if (command === 'adb') {
					return {
						ok: true,
						lines: [
							'List of devices attached',
							'SERIAL-ANDROID-ONE\tdevice',
							'SERIAL-ANDROID-TWO\tunauthorized',
							'SERIAL-ANDROID-THREE\toffline',
							'SERIAL-ANDROID-FOUR\tno permissions (user in plugdev group)'
						]
					};
				}
				if (command === 'idevice_id') {
					return { ok: true, lines: ['00008110-001A2B3C4D5E6F70', '00008110-0099887766554433'] };
				}
				return { ok: false, lines: [] };
			}
		});
		expect(output.status).toBe('HARDWARE_DETECTED');
		expect(output.hardware.physicalDeviceCount).toBe(3);
		expect(output.hardware.android).toMatchObject({
			adbPresent: true,
			devicesDetected: 4,
			authorized: 1,
			unauthorized: 1,
			offline: 1,
			other: 1
		});
		expect(output.hardware.ios).toMatchObject({
			toolsPresent: ['xcrun', 'idevice_id'],
			physicalDevicesDetected: 2
		});
		expect(output.hardware.physicalClaim).toBe(false);
		expect(output.deviceFarm.configuredEnvNames).toEqual([
			'BROWSERSTACK_USERNAME',
			'BROWSERSTACK_ACCESS_KEY'
		]);
		expect(output.deviceFarm.configuredCount).toBe(2);
		expect(output.deviceFarm.contacted).toBe(false);
		const rendered = JSON.stringify(output);
		const summary = acceptance.formatProbeSummary(output);
		for (const secret of [
			'SERIAL-ANDROID-ONE',
			'00008110-001A2B3C4D5E6F70',
			'secret-user-value',
			'secret-access-value',
			'ignored-value'
		]) {
			expect(rendered).not.toContain(secret);
			expect(summary).not.toContain(secret);
		}
		expect(summary).toContain(
			'Hardware status: HARDWARE_DETECTED (3 physical test devices detected)'
		);
	});

	test('reports UNTESTED with zero hardware and never prints configured env values', async () => {
		const acceptance = await loadScript<DeviceAcceptanceModule>('device-acceptance.mjs');
		const empty = acceptance.probeHardware({
			env: {},
			binaryExists: () => false,
			exec: () => ({ ok: false, lines: [] })
		});
		expect(empty.status).toBe('UNTESTED');
		expect(empty.hardware.physicalDeviceCount).toBe(0);
		expect(empty.hardware.physicalClaim).toBe(false);
		expect(empty.note).toContain('UNTESTED');
		expect(acceptance.formatProbeSummary(empty)).toContain(
			'Hardware status: UNTESTED (0 physical test devices detected)'
		);
		const secret = 'dummy-farm-secret-value-123';
		const probe = await runNode(['probe', '--json'], {
			env: {
				BROWSERSTACK_ACCESS_KEY: secret,
				DEVICE_ACCEPTANCE_ENDPOINT: 'http://127.0.0.1:4723'
			}
		});
		expect(probe.code).toBe(0);
		expect(probe.stdout).not.toContain(secret);
		expect(probe.stderr).not.toContain(secret);
		const parsed = JSON.parse(probe.stdout) as ProbeResult;
		expect(parsed.schema).toBe('device-acceptance-probe/v1');
		expect(parsed.hardware.physicalClaim).toBe(false);
		expect(parsed.deviceFarm.configuredEnvNames).toContain('BROWSERSTACK_ACCESS_KEY');
		expect(parsed.deviceFarm.configuredCount).toBeGreaterThanOrEqual(1);
		expect(parsed.deviceFarm.contacted).toBe(false);
		expect(parsed.localWebDriver.configuredEnvNames).toContain('DEVICE_ACCEPTANCE_ENDPOINT');
		const human = await runNode(['probe'], { env: { BROWSERSTACK_ACCESS_KEY: secret } });
		expect(human.code).toBe(0);
		expect(human.stdout).toContain('Hardware status:');
		expect(human.stdout).not.toContain(secret);
		const invalidProbe = await runNode(['probe', '--unknown']);
		expect(invalidProbe.code).toBe(2);
		expect(invalidProbe.stderr).toContain('UNTESTED');
	});
});

describe('device acceptance CLI config and target failures', () => {
	test('prints explicit UNTESTED and exits non-zero when no target or config is invalid', async () => {
		const help = await runNode(['--help']);
		expect(help.code).toBe(0);
		expect(help.stdout).toContain('Usage: node scripts/device-acceptance.mjs');
		expect(help.stdout).toContain('probe');
		expect(help.stdout).toContain('DEVICE_ACCEPTANCE_ENDPOINT');

		const cwd = makeTempDir();
		const noTarget = await runNode(['run'], { cwd });
		expect(noTarget.code).toBe(3);
		expect(`${noTarget.stdout}${noTarget.stderr}`).toContain('UNTESTED');
		expect(existsSync(join(cwd, '.device-acceptance'))).toBe(false);

		const mock = await startMockWebDriver();
		try {
			const invalidStaging = await runNode(
				baseRunArgs(mock.endpoint, ['--allowed-origins', 'https://other-staging.example.test']),
				{ cwd }
			);
			expect(invalidStaging.code).toBe(2);
			expect(invalidStaging.stderr).toContain('UNTESTED');
			expect(invalidStaging.stderr).toContain('allowlist');
			expect(mock.requests).toHaveLength(0);

			const externalEndpoint = await runNode(
				baseRunArgs('https://appium.example.com', ['--allowed-origins', ALLOWED]),
				{ cwd }
			);
			expect(externalEndpoint.code).toBe(2);
			expect(externalEndpoint.stderr).toContain('UNTESTED');
			expect(externalEndpoint.stderr).toContain('loopback');
			expect(mock.requests).toHaveLength(0);

			const personalTag = await runNode(
				baseRunArgs(mock.endpoint, ['--device-tag', 'Rahman-iPhone']),
				{ cwd }
			);
			expect(personalTag.code).toBe(2);
			expect(personalTag.stderr).toContain('UNTESTED');
			expect(mock.requests).toHaveLength(0);

			const unknownFlag = await runNode(['run', '--bogus', '1'], { cwd });
			expect(unknownFlag.code).toBe(2);
			expect(unknownFlag.stderr).toContain('UNTESTED');
			expect(existsSync(join(cwd, 'evidence'))).toBe(false);
		} finally {
			await stopServer(mock.server);
		}

		const closedPort = await new Promise<number>((resolve, reject) => {
			const probeServer = createServer();
			probeServer.once('error', reject);
			probeServer.listen(0, '127.0.0.1', () => {
				const address = probeServer.address();
				if (!address || typeof address === 'string') {
					probeServer.close();
					reject(new Error('Expected loopback port.'));
					return;
				}
				const port = address.port;
				probeServer.close(() => resolve(port));
			});
		});
		const unavailable = await runNode(baseRunArgs(`http://127.0.0.1:${closedPort}`), {
			cwd,
			timeoutMs: 15_000
		});
		expect(unavailable.code).toBe(3);
		expect(`${unavailable.stdout}${unavailable.stderr}`).toContain('UNTESTED');
		expect(existsSync(join(cwd, 'evidence'))).toBe(false);
	});
});

describe('device acceptance runner with local mock WebDriver (runner validation only)', () => {
	test('iOS Safari mock run validates all measurements but labels evidence non-physical', async () => {
		const mock = await startMockWebDriver({ capabilities: iosMockCapabilities() });
		const cwd = makeTempDir();
		try {
			const result = await runNode(
				baseRunArgs(mock.endpoint, ['--device-tag', TEST_TAG, '--build', 'abc1234']),
				{ cwd }
			);
			expect(result.code).toBe(5);
			expect(result.stdout).toContain('classification runner-validation (hardwareClaim=no)');
			expect(result.stdout).toContain('automated      PASS');
			expect(result.stdout).toContain('manual         MANUAL_UNTESTED');
			expect(result.stdout).toContain('result         NONPHYSICAL');
			expect(result.stderr).toContain('NONPHYSICAL');
			expect(result.stderr).toContain('NOT hardware evidence');
			expect(mock.state.sessionsCreated).toBe(1);
			expect(mock.state.sessionsDeleted).toBe(1);
			expect(mock.state.clicked).toBe(true);
			expect(mock.state.sentKeys).toBe(true);
			expect(mock.state.hideKeyboardCalls).toBe(1);
			expect(mock.state.orientation).toBe('PORTRAIT');
			expect(mock.state.navigations).toEqual([`${STAGING}/apps/settings`, `${STAGING}/guide`]);
			const sessionBody = mock.state.sessionRequests[0];
			const capabilities = isRecord(sessionBody.capabilities) ? sessionBody.capabilities : {};
			const alwaysMatch = isRecord(capabilities.alwaysMatch) ? capabilities.alwaysMatch : {};
			expect(alwaysMatch).toMatchObject({
				browserName: 'Safari',
				platformName: 'iOS',
				'appium:automationName': 'XCUITest',
				'appium:noReset': false,
				'appium:deviceName': TEST_TAG
			});
			expect(mock.state.isKeyboardShownCalls).toBeGreaterThanOrEqual(1);

			const files = readEvidenceDirectory(join(cwd, 'evidence'));
			expect(files).toHaveLength(1);
			const { name, raw, evidence } = files[0];
			expect(name).toBe(
				'device-acceptance__runner-validation__ios-safari__ios-18.0__safari-18.0__build-abc1234.json'
			);
			expect(evidence.schema).toBe('device-acceptance/v1');
			expect(evidence.evidenceKind).toBe('runner-validation-not-hardware');
			expect(evidence.classification).toBe('runner-validation');
			expect(evidence.status).toBe('NONPHYSICAL');
			expect(evidence.hardwareClaim).toBe(false);
			expect(evidence.targetVerification).toMatchObject({
				ok: true,
				platformMatches: true,
				browserMatches: true,
				driverMatches: true,
				tagMatches: true
			});
			expect(evidence.target).toEqual({
				platform: 'ios-safari',
				route: '/apps/settings',
				build: 'abc1234',
				deviceTag: TEST_TAG,
				os: { name: 'iOS', version: '18.0' },
				browser: { name: 'Safari', version: '18.0' }
			});
			expect(evidence.staging).toEqual({ origin: STAGING, allowlistMatch: 'exact' });
			expect(evidence.session).toMatchObject({ dedicated: true, deletedByRunner: true });
			expect(evidence.automated.status).toBe('PASS');
			expect(evidence.automated.checks.map((check) => check.id)).toEqual(EXPECTED_CHECK_IDS);
			expect(evidence.automated.checks.every((check) => check.pass)).toBe(true);
			const measurements = evidence.automated.measurements;
			const before = isRecord(measurements.beforeTyping) ? measurements.beforeTyping : {};
			const during = isRecord(measurements.duringTyping) ? measurements.duringTyping : {};
			const after = isRecord(measurements.afterTyping) ? measurements.afterTyping : {};
			expect(isRecord(before.viewport) ? before.viewport.scale : null).toBe(1);
			expect(isRecord(during.viewport) ? during.viewport.scale : null).toBe(1);
			expect(isRecord(after.viewport) ? after.viewport.scale : null).toBe(1);
			expect(before.fontSize).toBe(16);
			expect(measurements.keyboardHideMethod).toBe('appium-hide-keyboard');
			expect(measurements.keyboardAppearance).toMatchObject({
				appiumIsKeyboardShown: true,
				appiumProof: true,
				viewportShrinkProof: true,
				appeared: true,
				source: 'appium-is-keyboard-shown'
			});
			expect(measurements.rotation).toMatchObject({
				orientationChanged: true,
				error: null
			});
			expect(
				isRecord(measurements.rotation) && isRecord(measurements.rotation.landscape)
					? isRecord(measurements.rotation.landscape.orientation)
						? measurements.rotation.landscape.orientation.dimensionOrientation
						: null
					: null
			).toBe('landscape');
			expect(measurements.routeUrl).toMatchObject({
				ok: true,
				originMatches: true,
				pathMatches: true
			});
			expect(measurements.guideUrl).toMatchObject({ ok: true });
			expect(measurements.backUrl).toMatchObject({ ok: true });
			expect(measurements.privateBfcache).toMatchObject({
				persisted: true,
				manualVerificationRequired: true
			});
			expect(measurements.pwa).toMatchObject({
				standaloneAtMeasure: false,
				installUpdateStatus: 'MANUAL_UNTESTED'
			});
			expect(evidence.manual.status).toBe('MANUAL_UNTESTED');
			expect(evidence.manual.items.map((item) => item.id)).toEqual([
				'manual-pinch-zoom',
				'standalone-pwa-install',
				'standalone-pwa-update',
				'offline-cold-reopen',
				'ime-composition',
				'private-bfcache'
			]);
			expect(evidence.manual.items.every((item) => item.status === 'MANUAL_UNTESTED')).toBe(true);
			for (const forbidden of [
				'mock-session-1',
				'Mock Driver Device',
				'acceptance probe 42',
				'element-6066-11e4-a52e-4f735466cecf',
				'SERIAL',
				'udid'
			]) {
				expect(raw).not.toContain(forbidden);
			}
			expect(raw).not.toContain('"capabilities"');
			expect(evidence.limitations.join(' ')).toContain('not physical hardware evidence');
		} finally {
			await stopServer(mock.server);
		}
	});

	test('Android Chrome mock run uses UiAutomator2 capabilities and writes per-platform evidence', async () => {
		const mock = await startMockWebDriver({ capabilities: androidMockCapabilities() });
		const cwd = makeTempDir();
		try {
			const result = await runNode(
				baseRunArgs(mock.endpoint, [
					'--platform',
					'android-chrome',
					'--device-tag',
					'test-pixel-02',
					'--build',
					'def5678'
				]),
				{ cwd }
			);
			expect(result.code).toBe(5);
			expect(result.stdout).toContain('result         NONPHYSICAL');
			expect(mock.state.sessionsCreated).toBe(1);
			expect(mock.state.sessionsDeleted).toBe(1);
			const sessionBody = mock.state.sessionRequests[0];
			const capabilities = isRecord(sessionBody.capabilities) ? sessionBody.capabilities : {};
			const alwaysMatch = isRecord(capabilities.alwaysMatch) ? capabilities.alwaysMatch : {};
			expect(alwaysMatch).toMatchObject({
				browserName: 'Chrome',
				platformName: 'Android',
				'appium:automationName': 'UiAutomator2',
				'appium:noReset': false,
				'appium:deviceName': ANDROID_TAG
			});
			const files = readEvidenceDirectory(join(cwd, 'evidence'));
			expect(files).toHaveLength(1);
			const { name, evidence } = files[0];
			expect(name).toBe(
				'device-acceptance__runner-validation__android-chrome__android-15__chrome-131.0__build-def5678.json'
			);
			expect(evidence.classification).toBe('runner-validation');
			expect(evidence.hardwareClaim).toBe(false);
			expect(evidence.targetVerification).toMatchObject({
				ok: true,
				platformMatches: true,
				browserMatches: true,
				driverMatches: true,
				tagMatches: true
			});
			expect(evidence.target.os).toEqual({ name: 'Android', version: '15' });
			expect(evidence.target.browser).toEqual({ name: 'Chrome', version: '131.0' });
			expect(evidence.target.deviceTag).toBe('test-pixel-02');
			expect(evidence.automated.checks.map((check) => check.id)).toEqual(EXPECTED_CHECK_IDS);
			expect(evidence.automated.checks.every((check) => check.pass)).toBe(true);
		} finally {
			await stopServer(mock.server);
		}
	});

	test('fails explicitly when the real route exposes zero editable controls', async () => {
		const mock = await startMockWebDriver({
			capabilities: iosMockCapabilities(),
			zeroControls: true
		});
		const cwd = makeTempDir();
		try {
			const result = await runNode(baseRunArgs(mock.endpoint), { cwd });
			expect(result.code).toBe(1);
			expect(result.stdout).toContain('result         FAIL');
			expect(result.stdout).toContain('automated      FAIL');
			expect(result.stderr).toContain('FAILED CHECK editable-controls-present');
			expect(result.stderr).toContain('zero editable controls');
			expect(mock.state.sessionsCreated).toBe(1);
			expect(mock.state.sessionsDeleted).toBe(1);
			expect(mock.state.sentKeys).toBe(false);
			const files = readEvidenceDirectory(join(cwd, 'evidence'));
			expect(files).toHaveLength(1);
			const { evidence } = files[0];
			expect(evidence.status).toBe('FAIL');
			expect(evidence.hardwareClaim).toBe(false);
			expect(evidence.automated.status).toBe('FAIL');
			expect(evidence.automated.checks.map((check) => check.id)).toEqual([
				'route-url-exact-allowlist',
				'editable-controls-present'
			]);
			expect(evidence.automated.checks[0].pass).toBe(true);
			expect(evidence.automated.checks[1]).toMatchObject({
				id: 'editable-controls-present',
				pass: false
			});
			expect(evidence.automated.measurements.skippedAfterZeroControls).toBeDefined();
		} finally {
			await stopServer(mock.server);
		}
	});

	test('refuses emulator and simulator sessions as physical evidence before navigation', async () => {
		const cases: Array<{ platform: string; caps: Record<string, unknown>; tag: string }> = [
			{
				platform: 'ios-safari',
				tag: 'test-ios-sim',
				caps: {
					browserName: 'Safari',
					platformName: 'iOS',
					platformVersion: '18.0',
					browserVersion: '18.0',
					'appium:automationName': 'XCUITest',
					'appium:deviceName': 'iPhone 16 Simulator',
					'appium:isSimulator': true
				}
			},
			{
				platform: 'android-chrome',
				tag: 'test-android-emu',
				caps: {
					browserName: 'Chrome',
					platformName: 'Android',
					platformVersion: '15',
					browserVersion: '131.0',
					'appium:automationName': 'UiAutomator2',
					'appium:deviceName': 'sdk_gphone64_x86_64',
					'appium:isEmulator': true
				}
			}
		];
		for (const testCase of cases) {
			const mock = await startMockWebDriver({ capabilities: testCase.caps });
			const cwd = makeTempDir();
			try {
				const result = await runNode(
					baseRunArgs(mock.endpoint, [
						'--platform',
						testCase.platform,
						'--device-tag',
						testCase.tag
					]),
					{ cwd }
				);
				expect(result.code).toBe(4);
				expect(result.stdout).toContain('classification emulator-refused (hardwareClaim=no)');
				expect(result.stdout).toContain('result         REFUSED_EMULATOR');
				expect(result.stderr).toContain('REFUSED');
				expect(result.stderr).toContain('emulator/simulator');
				expect(mock.state.sessionsCreated).toBe(1);
				expect(mock.state.sessionsDeleted).toBe(1);
				expect(mock.state.navigations).toHaveLength(0);
				expect(mock.state.sentKeys).toBe(false);
				const files = readEvidenceDirectory(join(cwd, 'evidence'));
				expect(files).toHaveLength(1);
				expect(files[0].name).toContain('__emulator-refused__');
				const { evidence } = files[0];
				expect(evidence.classification).toBe('emulator-refused');
				expect(evidence.evidenceKind).toBe('refused-emulator');
				expect(evidence.status).toBe('REFUSED_EMULATOR');
				expect(evidence.hardwareClaim).toBe(false);
				expect(evidence.automated.status).toBe('NOT_RUN');
				expect(evidence.automated.checks).toEqual([]);
				expect(evidence.manual.status).toBe('MANUAL_UNTESTED');
				expect(evidence.limitations.join(' ')).toContain('refused as physical hardware evidence');
			} finally {
				await stopServer(mock.server);
			}
		}
	});

	test('fails closed when dedicated target capability, driver or tag does not match config', async () => {
		const base = iosMockCapabilities();
		const missingTag: Record<string, unknown> = { ...base };
		delete missingTag['appium:deviceName'];
		const cases: Array<{
			name: string;
			caps: Record<string, unknown>;
			tag: string;
			reason: string;
		}> = [
			{ name: 'missing tag', caps: missingTag, tag: TEST_TAG, reason: 'tag-missing' },
			{
				name: 'personal tag mismatch',
				caps: { ...base, 'appium:deviceName': 'personal-iphone' },
				tag: TEST_TAG,
				reason: 'tag-mismatch'
			},
			{
				name: 'driver mismatch',
				caps: { ...base, 'appium:automationName': 'UiAutomator2' },
				tag: TEST_TAG,
				reason: 'driver-mismatch'
			}
		];
		for (const testCase of cases) {
			const mock = await startMockWebDriver({ capabilities: testCase.caps });
			const cwd = makeTempDir();
			try {
				const result = await runNode(baseRunArgs(mock.endpoint, ['--device-tag', testCase.tag]), {
					cwd
				});
				expect(result.code, testCase.name).toBe(7);
				expect(result.stdout).toContain('classification target-refused (hardwareClaim=no)');
				expect(result.stdout).toContain('result         REFUSED_TARGET');
				expect(result.stderr).toContain('REFUSED');
				expect(result.stderr).toContain('dedicated target');
				expect(mock.state.sessionsCreated).toBe(1);
				expect(mock.state.sessionsDeleted).toBe(1);
				expect(mock.state.navigations).toHaveLength(0);
				expect(mock.state.sentKeys).toBe(false);
				const files = readEvidenceDirectory(join(cwd, 'evidence'));
				expect(files).toHaveLength(1);
				expect(files[0].name).toContain('__target-refused__');
				const { raw, evidence } = files[0];
				expect(evidence.classification).toBe('target-refused');
				expect(evidence.evidenceKind).toBe('refused-target');
				expect(evidence.status).toBe('REFUSED_TARGET');
				expect(evidence.hardwareClaim).toBe(false);
				expect(evidence.automated.status).toBe('NOT_RUN');
				expect(evidence.automated.checks).toEqual([]);
				expect(evidence.targetVerification).toMatchObject({ ok: false });
				expect(evidence.targetVerification?.reasons).toContain(testCase.reason);
				expect(evidence.limitations.join(' ')).toContain('Dedicated target verification failed');
				expect(raw).not.toContain('personal-iphone');
				expect(raw).not.toContain('"capabilities"');
			} finally {
				await stopServer(mock.server);
			}
		}
	});

	test('fails keyboard checks as BLOCKED when keyboard appearance is not proven', async () => {
		const mock = await startMockWebDriver({
			capabilities: iosMockCapabilities(),
			keyboardAppears: false
		});
		const cwd = makeTempDir();
		try {
			const result = await runNode(baseRunArgs(mock.endpoint), { cwd });
			expect(result.code).toBe(1);
			expect(result.stdout).toContain('result         FAIL');
			expect(result.stdout).toContain('automated      FAIL');
			expect(result.stderr).toContain('FAILED CHECK keyboard-appeared-during-typing');
			expect(result.stderr).toContain('FAILED CHECK keyboard-closed-after-typing');
			expect(result.stderr).toContain('BLOCKED');
			expect(mock.state.isKeyboardShownCalls).toBeGreaterThanOrEqual(1);
			const files = readEvidenceDirectory(join(cwd, 'evidence'));
			expect(files).toHaveLength(1);
			const { evidence } = files[0];
			expect(evidence.status).toBe('FAIL');
			expect(evidence.hardwareClaim).toBe(false);
			expect(evidence.automated.status).toBe('FAIL');
			const appearedCheck = evidence.automated.checks.find(
				(check) => check.id === 'keyboard-appeared-during-typing'
			);
			expect(appearedCheck).toBeDefined();
			expect(appearedCheck?.pass).toBe(false);
			expect(appearedCheck?.detail).toContain('BLOCKED');
			const closedCheck = evidence.automated.checks.find(
				(check) => check.id === 'keyboard-closed-after-typing'
			);
			expect(closedCheck).toBeDefined();
			expect(closedCheck?.pass).toBe(false);
			expect(closedCheck?.detail).toContain('BLOCKED');
			expect(evidence.automated.measurements.keyboardAppearance).toMatchObject({
				appiumIsKeyboardShown: false,
				viewportShrinkProof: false,
				appeared: false,
				source: 'none'
			});
		} finally {
			await stopServer(mock.server);
		}
	});

	test('accepts real viewport shrink as positive keyboard proof when Appium keyboard state is unsupported', async () => {
		const mock = await startMockWebDriver({
			capabilities: iosMockCapabilities(),
			keyboardProbeSupported: false
		});
		const cwd = makeTempDir();
		try {
			const result = await runNode(baseRunArgs(mock.endpoint), { cwd });
			expect(result.code).toBe(5);
			expect(result.stdout).toContain('automated      PASS');
			expect(result.stdout).toContain('result         NONPHYSICAL');
			const files = readEvidenceDirectory(join(cwd, 'evidence'));
			expect(files).toHaveLength(1);
			const { evidence } = files[0];
			const appearedCheck = evidence.automated.checks.find(
				(check) => check.id === 'keyboard-appeared-during-typing'
			);
			expect(appearedCheck?.pass).toBe(true);
			expect(evidence.automated.measurements.keyboardAppearance).toMatchObject({
				appiumIsKeyboardShown: null,
				viewportShrinkProof: true,
				appeared: true,
				source: 'viewport-shrink'
			});
			const appearance = evidence.automated.measurements.keyboardAppearance;
			expect(isRecord(appearance) ? appearance.keyboardProbeError : null).toContain('501');
		} finally {
			await stopServer(mock.server);
		}
	});

	test('fails rotation checks when orientation metrics do not actually change', async () => {
		const mock = await startMockWebDriver({
			capabilities: iosMockCapabilities(),
			orientationStuck: true
		});
		const cwd = makeTempDir();
		try {
			const result = await runNode(baseRunArgs(mock.endpoint), { cwd });
			expect(result.code).toBe(1);
			expect(result.stdout).toContain('result         FAIL');
			expect(result.stderr).toContain('FAILED CHECK rotation-landscape-layout');
			expect(result.stderr).toContain('orientation did not change');
			expect(result.stderr).toContain('FAILED CHECK rotation-portrait-restored');
			const files = readEvidenceDirectory(join(cwd, 'evidence'));
			expect(files).toHaveLength(1);
			const { evidence } = files[0];
			expect(evidence.status).toBe('FAIL');
			expect(evidence.hardwareClaim).toBe(false);
			const landscapeCheck = evidence.automated.checks.find(
				(check) => check.id === 'rotation-landscape-layout'
			);
			expect(landscapeCheck?.pass).toBe(false);
			expect(landscapeCheck?.detail).toContain('orientation did not change');
			const portraitCheck = evidence.automated.checks.find(
				(check) => check.id === 'rotation-portrait-restored'
			);
			expect(portraitCheck?.pass).toBe(false);
			const rotation = evidence.automated.measurements.rotation;
			expect(isRecord(rotation) ? rotation.orientationChanged : null).toBe(false);
			const landscapeSnapshot =
				isRecord(rotation) && isRecord(rotation.landscape) ? rotation.landscape : {};
			expect(
				isRecord(landscapeSnapshot) && isRecord(landscapeSnapshot.orientation)
					? landscapeSnapshot.orientation.dimensionOrientation
					: null
			).toBe('portrait');
		} finally {
			await stopServer(mock.server);
		}
	});

	test('fails closed when any navigation ends outside the exact allowlisted staging origin or path', async () => {
		const cases: Array<{
			name: string;
			redirects: MockRedirects;
			expectedFailedChecks: string[];
			abortAfterInitial: boolean;
			forbid: string;
		}> = [
			{
				name: 'initial external origin',
				redirects: { settings: 'https://evil.example/apps/settings' },
				expectedFailedChecks: ['route-url-exact-allowlist'],
				abortAfterInitial: true,
				forbid: 'evil.example'
			},
			{
				name: 'initial foreign path',
				redirects: { settings: `${STAGING}/foreign-path-xyz` },
				expectedFailedChecks: ['route-url-exact-allowlist'],
				abortAfterInitial: true,
				forbid: 'foreign-path-xyz'
			},
			{
				name: 'initial extra query string',
				redirects: { settings: `${STAGING}/apps/settings?next=foreign-query-value` },
				expectedFailedChecks: ['route-url-exact-allowlist'],
				abortAfterInitial: true,
				forbid: 'foreign-query-value'
			},
			{
				name: 'guide external redirect',
				redirects: { guide: 'https://evil.example/guide' },
				expectedFailedChecks: ['guide-url-exact-allowlist', 'private-navigation-back-usable'],
				abortAfterInitial: false,
				forbid: 'evil.example'
			},
			{
				name: 'back foreign path redirect',
				redirects: { back: `${STAGING}/foreign-back-page` },
				expectedFailedChecks: ['back-url-exact-allowlist', 'private-navigation-back-usable'],
				abortAfterInitial: false,
				forbid: 'foreign-back-page'
			}
		];
		for (const testCase of cases) {
			const mock = await startMockWebDriver({
				capabilities: iosMockCapabilities(),
				redirects: testCase.redirects
			});
			const cwd = makeTempDir();
			try {
				const result = await runNode(baseRunArgs(mock.endpoint), { cwd });
				expect(result.code, testCase.name).toBe(1);
				expect(result.stdout).toContain('result         FAIL');
				for (const checkId of testCase.expectedFailedChecks) {
					expect(result.stderr, testCase.name).toContain(`FAILED CHECK ${checkId}`);
				}
				expect(mock.state.sessionsCreated).toBe(1);
				expect(mock.state.sessionsDeleted).toBe(1);
				if (testCase.abortAfterInitial) {
					expect(mock.state.navigations).toEqual([`${STAGING}/apps/settings`]);
					expect(mock.state.sentKeys).toBe(false);
					expect(mock.state.clicked).toBe(false);
				} else if (testCase.redirects.guide) {
					expect(mock.state.navigations).toEqual([`${STAGING}/apps/settings`, `${STAGING}/guide`]);
					expect(mock.state.backCalls).toBe(0);
				} else {
					expect(mock.state.navigations).toEqual([`${STAGING}/apps/settings`, `${STAGING}/guide`]);
					expect(mock.state.backCalls).toBe(1);
				}
				const files = readEvidenceDirectory(join(cwd, 'evidence'));
				expect(files).toHaveLength(1);
				const { raw, evidence } = files[0];
				expect(evidence.status).toBe('FAIL');
				expect(evidence.hardwareClaim).toBe(false);
				expect(evidence.automated.status).toBe('FAIL');
				expect(raw).not.toContain(testCase.forbid);
				if (testCase.abortAfterInitial) {
					expect(evidence.automated.checks.map((check) => check.id)).toEqual([
						'route-url-exact-allowlist'
					]);
					expect(evidence.automated.checks[0].pass).toBe(false);
					expect(evidence.automated.measurements.routeUrl).toMatchObject({ ok: false });
					expect(evidence.automated.measurements.abortedAfterRouteUrl).toBeDefined();
				} else if (testCase.redirects.guide) {
					const guideCheck = evidence.automated.checks.find(
						(check) => check.id === 'guide-url-exact-allowlist'
					);
					expect(guideCheck?.pass).toBe(false);
					const privateCheck = evidence.automated.checks.find(
						(check) => check.id === 'private-navigation-back-usable'
					);
					expect(privateCheck?.pass).toBe(false);
					const privateBfcache = evidence.automated.measurements.privateBfcache;
					expect(
						isRecord(privateBfcache) && isRecord(privateBfcache.urlChecks)
							? isRecord(privateBfcache.urlChecks.guide)
								? privateBfcache.urlChecks.guide.ok
								: null
							: null
					).toBe(false);
				} else {
					const backCheck = evidence.automated.checks.find(
						(check) => check.id === 'back-url-exact-allowlist'
					);
					expect(backCheck?.pass).toBe(false);
					const privateCheck = evidence.automated.checks.find(
						(check) => check.id === 'private-navigation-back-usable'
					);
					expect(privateCheck?.pass).toBe(false);
					const privateBfcache = evidence.automated.measurements.privateBfcache;
					expect(
						isRecord(privateBfcache) && isRecord(privateBfcache.urlChecks)
							? isRecord(privateBfcache.urlChecks.back)
								? privateBfcache.urlChecks.back.ok
								: null
							: null
					).toBe(false);
				}
			} finally {
				await stopServer(mock.server);
			}
		}
	}, 30_000);
});
