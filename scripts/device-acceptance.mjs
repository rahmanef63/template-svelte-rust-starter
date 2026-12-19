#!/usr/bin/env node
// Physical-device acceptance runner and hardware availability probe.
// Standard Node built-ins and fetch only; no new package dependencies.
import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { delimiter, join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
	DeviceConfigError,
	PLATFORMS,
	classifySessionCapabilities,
	createWebDriverClient,
	extractSessionMetadata,
	normalizeDeviceTag,
	normalizeLoopbackWebDriverEndpoint,
	normalizeStagingOrigin,
	parseAllowedStagingOrigins,
	safeErrorSummary,
	sanitizeFilePart,
	sanitizeLabel,
	verifyDedicatedTarget
} from './device-webdriver.mjs';

export const ROUTE = '/apps/settings';
export const CONTROL_SELECTOR = '#workspace-name';
export const SYNTHETIC_TEXT = 'acceptance probe 42';
export const DEVICE_ENV = Object.freeze({
	endpoint: 'DEVICE_ACCEPTANCE_ENDPOINT',
	stagingUrl: 'DEVICE_ACCEPTANCE_STAGING_URL',
	allowedOrigins: 'DEVICE_ACCEPTANCE_ALLOWED_ORIGINS',
	deviceTag: 'DEVICE_ACCEPTANCE_DEVICE_TAG',
	platform: 'DEVICE_ACCEPTANCE_PLATFORM',
	build: 'DEVICE_ACCEPTANCE_BUILD',
	evidenceDir: 'DEVICE_ACCEPTANCE_EVIDENCE_DIR',
	timeoutMs: 'DEVICE_ACCEPTANCE_TIMEOUT_MS'
});

export const EXIT = Object.freeze({
	PASS: 0,
	FAIL: 1,
	INVALID_CONFIG: 2,
	NO_TARGET: 3,
	REFUSED_EMULATOR: 4,
	NONPHYSICAL: 5,
	UNVERIFIED: 6,
	REFUSED_TARGET: 7
});

export const THRESHOLDS = Object.freeze({
	minFontPx: 16,
	maxScaleDeviation: 0.05,
	minKeyboardHeightTolerancePx: 48,
	keyboardHeightToleranceRatio: 0.1,
	minKeyboardShrinkPx: 80,
	keyboardShrinkRatio: 0.1,
	minTimeoutMs: 500,
	maxTimeoutMs: 120000
});

export const MANUAL_CHECKLIST = Object.freeze([
	{
		id: 'manual-pinch-zoom',
		title: 'Manual pinch zoom',
		procedure:
			'On /apps/settings pinch with two fingers to zoom and back; confirm viewport scale returns to 1 and layout stays usable before automated typing.'
	},
	{
		id: 'standalone-pwa-install',
		title: 'Standalone PWA install',
		procedure:
			'iOS Safari Share > Add to Home Screen or Android Chrome install prompt/WebAPK; launch from icon and confirm standalone display, icons and name.'
	},
	{
		id: 'standalone-pwa-update',
		title: 'Standalone PWA update',
		procedure:
			'Deploy build B while installed build A is open; verify update toast, Later keeps current page, Reload applies new build without stale chunks.'
	},
	{
		id: 'offline-cold-reopen',
		title: 'Offline and cold reopen',
		procedure:
			'Enable airplane mode and open an in-scope URL for the neutral offline fallback; kill and cold reopen the installed app; verify recovery online.'
	},
	{
		id: 'ime-composition',
		title: 'IME composition and keyboard controls',
		procedure:
			'Type in Workspace name using the device default IME; check candidates, autocorrect, Enter/Next/Done and keyboard close/dismiss behavior.'
	},
	{
		id: 'private-bfcache',
		title: 'Private browsing bfcache behavior',
		procedure:
			'In a private tab navigate /apps/settings -> /guide -> Back; record whether pageshow.persisted was true or false and confirm page usable.'
	}
]);

const FARM_ENV_NAMES = Object.freeze([
	'BROWSERSTACK_USERNAME',
	'BROWSERSTACK_ACCESS_KEY',
	'SAUCE_USERNAME',
	'SAUCE_ACCESS_KEY',
	'LAMBDA_USERNAME',
	'LAMBDA_ACCESS_KEY',
	'DEVICE_FARM_URL',
	'DEVICE_FARM_TOKEN'
]);

const USAGE = `Usage: node scripts/device-acceptance.mjs [run|probe] [options]

Physical-device acceptance for iOS Safari and Android Chrome through a local
(loopback) W3C WebDriver/Appium endpoint. Zero new dependencies. Mock drivers,
emulators and simulators are never reported as physical hardware evidence.

Commands:
  run                      Run automated checks against a dedicated test device (default).
  probe [--json]           Inventory adb, iOS tools, authorized device-farm env NAMES only
                           (no serials, UDIDs or env values) and physical device count.
  --help                   Show this help.

Run options (CLI overrides environment):
  --endpoint <origin>      Loopback W3C WebDriver/Appium endpoint (${DEVICE_ENV.endpoint}).
  --staging-url <origin>   Exact allowlisted HTTPS staging origin (${DEVICE_ENV.stagingUrl}).
  --allowed-origins <list> Comma-separated exact HTTPS staging origins (${DEVICE_ENV.allowedOrigins}).
  --device-tag <tag>       Dedicated test device tag, test-* or ci-* (${DEVICE_ENV.deviceTag}).
  --platform <id>          ios-safari or android-chrome (${DEVICE_ENV.platform}).
  --build <label>          Build label stored in evidence (${DEVICE_ENV.build}, default unknown).
  --evidence-dir <dir>     Sanitized evidence directory (${DEVICE_ENV.evidenceDir}, default .device-acceptance).
  --timeout-ms <n>         Per-request timeout, ${THRESHOLDS.minTimeoutMs}..${THRESHOLDS.maxTimeoutMs} (${DEVICE_ENV.timeoutMs}, default 15000).

Safety:
  - Endpoint must be loopback (localhost, 127.0.0.1 or ::1); redirects are refused.
  - Staging origin must exactly match an entry in the explicit HTTPS allowlist; every
    navigation must end at the exact allowlisted origin/path.
  - Session capabilities send appium:deviceName=<test tag>; returned capabilities must
    match platform/browser/driver and the dedicated test tag or the run fails closed.
  - A fresh dedicated WebDriver session is created and always deleted.
  - Missing target or invalid config prints UNTESTED and exits non-zero.
  - Manual checklist items stay MANUAL/UNTESTED; automated checks never replace them.

Exit codes: 0 PASS (physical verified), 1 FAIL, 2 invalid config (UNTESTED),
3 no target (UNTESTED), 4 emulator/simulator refused, 5 non-physical
runner-validation (mock/fixture), 6 physical device unverified, 7 dedicated target
capability/driver/tag refused.`;

function envValue(env, key) {
	const raw = env?.[key];
	if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
	return String(raw).trim();
}

function parseFlags(argv) {
	/** @type {Record<string, string | boolean>} */
	const flags = {};
	const positionals = [];
	const valueFlags = {
		endpoint: 'endpoint',
		'staging-url': 'stagingUrl',
		'allowed-origins': 'allowedOrigins',
		'device-tag': 'deviceTag',
		platform: 'platform',
		build: 'build',
		'evidence-dir': 'evidenceDir',
		'timeout-ms': 'timeoutMs'
	};
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--help' || arg === '-h') {
			flags.help = true;
			continue;
		}
		if (arg === '--json') {
			flags.json = true;
			continue;
		}
		if (arg.startsWith('--')) {
			const name = arg.slice(2);
			const key = valueFlags[name];
			if (!key) throw new DeviceConfigError(`Unknown option ${arg}.`);
			const value = argv[index + 1];
			if (value === undefined || value === '' || value.startsWith('--'))
				throw new DeviceConfigError(`Option --${name} requires a value.`);
			flags[key] = value;
			index += 1;
			continue;
		}
		positionals.push(arg);
	}
	return { flags, positionals };
}

export function resolveDeviceAcceptanceConfig(argv = [], env = process.env) {
	const { flags, positionals } = parseFlags(argv);
	if (positionals.length)
		throw new DeviceConfigError(`Unexpected argument ${JSON.stringify(positionals[0])}.`);
	if (flags.json) throw new DeviceConfigError('--json is only supported by the probe command.');
	const platformRaw =
		typeof flags.platform === 'string' ? flags.platform : envValue(env, DEVICE_ENV.platform);
	if (!platformRaw)
		throw new DeviceConfigError(
			`No target configured: set ${DEVICE_ENV.platform} to ios-safari or android-chrome.`,
			'no-target'
		);
	if (!PLATFORMS[platformRaw])
		throw new DeviceConfigError(
			`Unsupported platform ${JSON.stringify(platformRaw)}; expected ios-safari or android-chrome.`
		);
	const endpointRaw =
		typeof flags.endpoint === 'string' ? flags.endpoint : envValue(env, DEVICE_ENV.endpoint);
	if (!endpointRaw)
		throw new DeviceConfigError(
			`No target configured: set ${DEVICE_ENV.endpoint} to a loopback W3C WebDriver/Appium endpoint.`,
			'no-target'
		);
	const stagingRaw =
		typeof flags.stagingUrl === 'string' ? flags.stagingUrl : envValue(env, DEVICE_ENV.stagingUrl);
	if (!stagingRaw)
		throw new DeviceConfigError(
			`No target configured: set ${DEVICE_ENV.stagingUrl} to the exact allowlisted HTTPS staging origin.`,
			'no-target'
		);
	const allowedRaw =
		typeof flags.allowedOrigins === 'string'
			? flags.allowedOrigins
			: envValue(env, DEVICE_ENV.allowedOrigins);
	if (!allowedRaw)
		throw new DeviceConfigError(
			`${DEVICE_ENV.allowedOrigins} (or --allowed-origins) must list exact HTTPS staging origins.`
		);
	const tagRaw =
		typeof flags.deviceTag === 'string' ? flags.deviceTag : envValue(env, DEVICE_ENV.deviceTag);
	const endpoint = normalizeLoopbackWebDriverEndpoint(endpointRaw);
	const stagingUrl = normalizeStagingOrigin(stagingRaw);
	const allowedOrigins = parseAllowedStagingOrigins(allowedRaw);
	if (!allowedOrigins.includes(stagingUrl))
		throw new DeviceConfigError(
			`Staging origin ${stagingUrl} is not in the exact staging allowlist (${allowedOrigins.join(', ')}).`
		);
	const deviceTag = normalizeDeviceTag(tagRaw);
	const buildRaw =
		typeof flags.build === 'string' ? flags.build : (envValue(env, DEVICE_ENV.build) ?? 'unknown');
	if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(buildRaw))
		throw new DeviceConfigError(
			'Build label must start with a letter or digit and use only letters, digits, dot, underscore, plus or hyphen (max 64 chars).'
		);
	const evidenceDirRaw =
		typeof flags.evidenceDir === 'string'
			? flags.evidenceDir
			: (envValue(env, DEVICE_ENV.evidenceDir) ?? '.device-acceptance');
	if (!evidenceDirRaw || evidenceDirRaw.includes('\0') || evidenceDirRaw.length > 300)
		throw new DeviceConfigError(
			'Evidence directory must be a non-empty safe path (max 300 chars).'
		);
	const timeoutRaw =
		typeof flags.timeoutMs === 'string'
			? flags.timeoutMs
			: (envValue(env, DEVICE_ENV.timeoutMs) ?? '15000');
	if (!/^\d+$/.test(timeoutRaw))
		throw new DeviceConfigError(
			`Timeout must be an integer between ${THRESHOLDS.minTimeoutMs} and ${THRESHOLDS.maxTimeoutMs} ms.`
		);
	const timeoutMs = Number(timeoutRaw);
	if (timeoutMs < THRESHOLDS.minTimeoutMs || timeoutMs > THRESHOLDS.maxTimeoutMs)
		throw new DeviceConfigError(
			`Timeout must be between ${THRESHOLDS.minTimeoutMs} and ${THRESHOLDS.maxTimeoutMs} ms.`
		);
	return {
		platform: platformRaw,
		endpoint,
		stagingUrl,
		allowedOrigins,
		deviceTag,
		build: buildRaw,
		evidenceDir: resolve(evidenceDirRaw),
		timeoutMs
	};
}

function defaultBinaryExists(name, env = process.env) {
	const dirs = String(env.PATH ?? '')
		.split(delimiter)
		.filter(Boolean);
	const suffixes =
		process.platform === 'win32'
			? [
					'',
					...String(env.PATHEXT ?? '.EXE;.CMD;.BAT')
						.split(';')
						.filter(Boolean)
				]
			: [''];
	for (const dir of dirs) {
		for (const suffix of suffixes) {
			const candidate = join(dir, `${name}${suffix}`);
			try {
				const stats = statSync(candidate);
				if (!stats.isFile()) continue;
				accessSync(candidate, fsConstants.X_OK);
				return true;
			} catch {
				// continue searching PATH
			}
		}
	}
	return false;
}

function defaultExec(command, args, { timeoutMs = 4000, env = process.env } = {}) {
	const result = spawnSync(command, args, {
		encoding: 'utf8',
		timeout: timeoutMs,
		killSignal: 'SIGKILL',
		windowsHide: true,
		env,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	if (result.error || typeof result.stdout !== 'string')
		return { ok: false, lines: /** @type {string[]} */ ([]) };
	return {
		ok: result.status === 0,
		lines: result.stdout
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean)
	};
}

export function probeHardware({
	env = process.env,
	binaryExists = (name) => defaultBinaryExists(name, env),
	exec = (command, args) => defaultExec(command, args, { env })
} = {}) {
	const adbPresent = Boolean(binaryExists('adb'));
	const android = {
		adbPresent,
		devicesDetected: 0,
		authorized: 0,
		unauthorized: 0,
		offline: 0,
		other: 0
	};
	if (adbPresent) {
		const result = exec('adb', ['devices']);
		if (result && result.ok && Array.isArray(result.lines)) {
			for (const line of result.lines) {
				if (/^List of devices/i.test(line)) continue;
				const parts = String(line).split(/\s+/);
				if (parts.length < 2) continue;
				const state = parts[1].toLowerCase();
				android.devicesDetected += 1;
				if (state === 'device') android.authorized += 1;
				else if (state === 'unauthorized') android.unauthorized += 1;
				else if (state === 'offline') android.offline += 1;
				else android.other += 1;
			}
		}
	}
	const iosToolNames = ['xcrun', 'idevice_id', 'idevicedebug', 'tidevice', 'pymobiledevice3'];
	const iosToolsPresent = iosToolNames.filter((name) => Boolean(binaryExists(name)));
	let iosPhysicalDevices = 0;
	if (iosToolsPresent.includes('idevice_id')) {
		const result = exec('idevice_id', ['-l']);
		if (result && result.ok && Array.isArray(result.lines)) {
			for (const line of result.lines) if (String(line).trim()) iosPhysicalDevices += 1;
		}
	}
	const configuredFarmEnvNames = FARM_ENV_NAMES.filter((name) => Boolean(envValue(env, name)));
	const configuredAcceptanceEnvNames = Object.values(DEVICE_ENV).filter((name) =>
		Boolean(envValue(env, name))
	);
	const physicalDeviceCount = android.authorized + iosPhysicalDevices;
	const status = physicalDeviceCount > 0 ? 'HARDWARE_DETECTED' : 'UNTESTED';
	return {
		schema: 'device-acceptance-probe/v1',
		hardware: {
			android,
			ios: { toolsPresent: iosToolsPresent, physicalDevicesDetected: iosPhysicalDevices },
			appiumBinaryPresent: Boolean(binaryExists('appium')),
			physicalDeviceCount,
			physicalClaim: false
		},
		deviceFarm: {
			configuredEnvNames: configuredFarmEnvNames,
			configuredCount: configuredFarmEnvNames.length,
			contacted: false,
			note: 'Environment names only; no values read into output and no hosted farm is contacted.'
		},
		localWebDriver: {
			configuredEnvNames: configuredAcceptanceEnvNames,
			configuredCount: configuredAcceptanceEnvNames.length,
			contacted: false
		},
		status,
		note:
			status === 'UNTESTED'
				? 'UNTESTED: no authorized physical test devices detected; emulators, simulators and mock drivers never count as physical evidence.'
				: 'Physical devices detected; run acceptance against a dedicated test-tagged device and loopback WebDriver endpoint.'
	};
}

export function formatProbeSummary(probe) {
	const lines = [
		'Device acceptance probe (counts and env names only; no serials, UDIDs, device names or env values)',
		`  adb present: ${probe.hardware.android.adbPresent ? 'yes' : 'no'}`,
		`  Android physical authorized: ${probe.hardware.android.authorized} (detected ${probe.hardware.android.devicesDetected}, unauthorized ${probe.hardware.android.unauthorized}, offline ${probe.hardware.android.offline}, other ${probe.hardware.android.other})`,
		`  iOS tools present: ${probe.hardware.ios.toolsPresent.length ? probe.hardware.ios.toolsPresent.join(', ') : 'none'}`,
		`  iOS physical devices: ${probe.hardware.ios.physicalDevicesDetected}`,
		`  Appium binary present: ${probe.hardware.appiumBinaryPresent ? 'yes' : 'no'}`,
		`  Authorized device farm env names: ${probe.deviceFarm.configuredEnvNames.length ? probe.deviceFarm.configuredEnvNames.join(', ') : 'none'} (count ${probe.deviceFarm.configuredCount}; not contacted)`,
		`  Local WebDriver env names configured: ${probe.localWebDriver.configuredEnvNames.length ? probe.localWebDriver.configuredEnvNames.join(', ') : 'none'} (count ${probe.localWebDriver.configuredCount})`,
		`  Hardware status: ${probe.status} (${probe.hardware.physicalDeviceCount} physical test devices detected)`,
		`  Note: ${probe.note}`
	];
	return lines.join('\n');
}

const READY_SCRIPT = String.raw`/* device-acceptance:ready */
var editableSelector = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]), textarea, select, [contenteditable="true"], [contenteditable=""]';
function isVisible(node) {
  if (!node || !node.getBoundingClientRect) return false;
  var rect = node.getBoundingClientRect();
  var style = window.getComputedStyle(node);
  return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
}
var nodes = Array.prototype.slice.call(document.querySelectorAll(editableSelector)).filter(isVisible);
return {
  marker: 'device-acceptance:ready',
  ready: document.readyState === 'complete' || document.readyState === 'interactive',
  controls: nodes.length
};`;

const DOCUMENT_READY_SCRIPT = String.raw`/* device-acceptance:document-ready */
return {
  marker: 'device-acceptance:document-ready',
  ready: document.readyState === 'complete' || document.readyState === 'interactive'
};`;

const SNAPSHOT_SCRIPT = String.raw`/* device-acceptance:snapshot */
var selector = arguments[0];
var expected = arguments[1];
var editableSelector = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]), textarea, select, [contenteditable="true"], [contenteditable=""]';
function isVisible(node) {
  if (!node || !node.getBoundingClientRect) return false;
  var rect = node.getBoundingClientRect();
  var style = window.getComputedStyle(node);
  return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
}
function round(value) { return Math.round(Number(value) * 100) / 100; }
var nodes = Array.prototype.slice.call(document.querySelectorAll(editableSelector)).filter(isVisible);
var target = selector ? document.querySelector(selector) : null;
if (target && !isVisible(target)) target = null;
if (!target) target = nodes[0] || null;
var vv = window.visualViewport;
var viewport = {
  scale: vv ? Number(vv.scale) : 1,
  width: vv ? Number(vv.width) : Number(window.innerWidth),
  height: vv ? Number(vv.height) : Number(window.innerHeight),
  offsetTop: vv ? Number(vv.offsetTop) : 0,
  offsetLeft: vv ? Number(vv.offsetLeft) : 0,
  innerWidth: Number(window.innerWidth),
  innerHeight: Number(window.innerHeight)
};
var docEl = document.documentElement;
var result = {
  marker: 'device-acceptance:snapshot',
  controls: nodes.length,
  found: !!target,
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
    scale: round(viewport.scale),
    width: round(viewport.width),
    height: round(viewport.height),
    offsetTop: round(viewport.offsetTop),
    offsetLeft: round(viewport.offsetLeft),
    innerWidth: round(viewport.innerWidth),
    innerHeight: round(viewport.innerHeight)
  },
  doc: { scrollWidth: docEl ? docEl.scrollWidth : 0, clientWidth: docEl ? docEl.clientWidth : 0 },
  scroll: { x: round(window.scrollX || 0), y: round(window.scrollY || 0) },
  focusedVisible: false,
  hitTest: null,
  noHorizontalOverflow: false,
  horizontalInViewport: false,
  standalone: false,
  browserVersionHint: null,
  orientation: { dimensionOrientation: 'unknown', mediaOrientation: null, screenAngle: null }
};
result.noHorizontalOverflow = result.doc.scrollWidth <= result.doc.clientWidth + 1;
try {
  var dimensionOrientation = viewport.innerWidth > viewport.innerHeight ? 'landscape' : viewport.innerWidth < viewport.innerHeight ? 'portrait' : 'square';
  var mediaOrientation = null;
  if (window.matchMedia) {
    if (window.matchMedia('(orientation: landscape)').matches) mediaOrientation = 'landscape';
    else if (window.matchMedia('(orientation: portrait)').matches) mediaOrientation = 'portrait';
  }
  var screenAngle = null;
  if (window.screen && window.screen.orientation && typeof window.screen.orientation.angle === 'number') screenAngle = Number(window.screen.orientation.angle);
  else if (typeof window.orientation === 'number') screenAngle = Number(window.orientation);
  result.orientation = { dimensionOrientation: dimensionOrientation, mediaOrientation: mediaOrientation, screenAngle: screenAngle };
} catch (error) {
  result.orientation = { dimensionOrientation: 'unknown', mediaOrientation: null, screenAngle: null };
}
try {
  result.standalone = Boolean((window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true);
} catch (error) {
  result.standalone = false;
}
try {
  var ua = String(window.navigator.userAgent || '');
  var match = /Version\/([\d.]+).*Safari/.exec(ua) || /Chrome\/([\d.]+)/.exec(ua) || /CriOS\/([\d.]+)/.exec(ua);
  result.browserVersionHint = match ? match[1] : null;
} catch (error) {
  result.browserVersionHint = null;
}
var active = document.activeElement;
result.activeTag = active && active.tagName ? active.tagName.toLowerCase() : null;
result.activeId = active && active.id ? active.id : null;
result.activeIsEditable = Boolean(active && active.matches && active.matches(editableSelector));
if (!target) return result;
var rect = target.getBoundingClientRect();
var style = window.getComputedStyle(target);
var computedFont = parseFloat(style.fontSize);
result.targetId = target.id || null;
result.targetTag = target.tagName ? target.tagName.toLowerCase() : null;
result.fontSize = isFinite(computedFont) ? round(computedFont) : null;
result.rect = {
  top: round(rect.top),
  bottom: round(rect.bottom),
  left: round(rect.left),
  right: round(rect.right),
  width: round(rect.width),
  height: round(rect.height)
};
result.activeMatches = active === target;
if (typeof expected === 'string') {
  var content = typeof target.value === 'string' ? target.value : typeof target.textContent === 'string' ? target.textContent : '';
  result.valueAccepted = content.toLowerCase().indexOf(expected.toLowerCase()) !== -1;
  result.valueLength = content.length;
}
result.focusedVisible = rect.top >= viewport.offsetTop - 1 && rect.bottom <= viewport.offsetTop + viewport.height + 1 && rect.left >= viewport.offsetLeft - 1 && rect.right <= viewport.offsetLeft + viewport.width + 1;
result.horizontalInViewport = rect.left >= -1 && rect.right <= viewport.innerWidth + 1;
try {
  if (rect.width > 0 && rect.height > 0) {
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    var hit = document.elementFromPoint(x, y);
    result.hitTest = hit === target || Boolean(hit && target.contains && target.contains(hit)) || Boolean(hit && hit.closest && hit.closest('label') && target.id && hit.closest('label').htmlFor === target.id);
  }
} catch (error) {
  result.hitTest = null;
}
return result;`;

const BLUR_SCRIPT = String.raw`/* device-acceptance:blur */
try {
  if (document.activeElement && typeof document.activeElement.blur === 'function') document.activeElement.blur();
} catch (error) {}
return true;`;

const BFCACHE_INIT_SCRIPT = String.raw`/* device-acceptance:bfcache-init */
window.__deviceAcceptancePageshow = { seen: false, persisted: null };
window.addEventListener('pageshow', function (event) {
  window.__deviceAcceptancePageshow.seen = true;
  window.__deviceAcceptancePageshow.persisted = Boolean(event.persisted);
});
return true;`;

const BFCACHE_READ_SCRIPT = String.raw`/* device-acceptance:bfcache-read */
var state = window.__deviceAcceptancePageshow;
var editableSelector = 'input:not([type="hidden"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="file"]), textarea, select, [contenteditable="true"], [contenteditable=""]';
function isVisible(node) {
  if (!node || !node.getBoundingClientRect) return false;
  var rect = node.getBoundingClientRect();
  var style = window.getComputedStyle(node);
  return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden';
}
var controls = Array.prototype.slice.call(document.querySelectorAll(editableSelector)).filter(isVisible).length;
var navEntries = [];
try { navEntries = performance.getEntriesByType ? performance.getEntriesByType('navigation') : []; } catch (error) { navEntries = []; }
var navigationType = navEntries && navEntries[0] && typeof navEntries[0].type === 'string' ? navEntries[0].type : null;
return {
  marker: 'device-acceptance:bfcache-read',
  present: typeof state !== 'undefined',
  seen: Boolean(state && state.seen === true),
  persisted: Boolean(state && state.persisted === true),
  navigationType: navigationType,
  controls: controls
};`;

function delay(ms) {
	return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function numberOrNull(value) {
	const number = typeof value === 'number' ? value : Number.NaN;
	return Number.isFinite(number) ? Math.round(number * 100) / 100 : null;
}

function boolOrNull(value) {
	return typeof value === 'boolean' ? value : null;
}

function safeIdOrNull(value) {
	return typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(value) ? value : null;
}

function normalizeSnapshot(raw) {
	const source = raw && typeof raw === 'object' ? raw : {};
	const viewport = source.viewport && typeof source.viewport === 'object' ? source.viewport : {};
	const rect = source.rect && typeof source.rect === 'object' ? source.rect : {};
	const doc = source.doc && typeof source.doc === 'object' ? source.doc : {};
	const scroll = source.scroll && typeof source.scroll === 'object' ? source.scroll : {};
	const orientation =
		source.orientation && typeof source.orientation === 'object' ? source.orientation : {};
	const controls = Number.isInteger(source.controls) && source.controls >= 0 ? source.controls : 0;
	const versionHint =
		typeof source.browserVersionHint === 'string' &&
		/^[0-9A-Za-z._-]{1,24}$/.test(source.browserVersionHint)
			? source.browserVersionHint
			: null;
	const dimensionOrientation = ['landscape', 'portrait', 'square'].includes(
		orientation.dimensionOrientation
	)
		? orientation.dimensionOrientation
		: 'unknown';
	const mediaOrientation = ['landscape', 'portrait'].includes(orientation.mediaOrientation)
		? orientation.mediaOrientation
		: null;
	return {
		controls,
		found: source.found === true,
		targetId: safeIdOrNull(source.targetId),
		targetTag: sanitizeLabel(source.targetTag, 16).toLowerCase(),
		fontSize: numberOrNull(source.fontSize),
		valueAccepted: boolOrNull(source.valueAccepted),
		valueLength:
			Number.isInteger(source.valueLength) && source.valueLength >= 0 ? source.valueLength : null,
		activeMatches: source.activeMatches === true,
		activeIsEditable: source.activeIsEditable === true,
		activeId: safeIdOrNull(source.activeId),
		activeTag: sanitizeLabel(source.activeTag, 16).toLowerCase(),
		rect: {
			top: numberOrNull(rect.top),
			bottom: numberOrNull(rect.bottom),
			left: numberOrNull(rect.left),
			right: numberOrNull(rect.right),
			width: numberOrNull(rect.width),
			height: numberOrNull(rect.height)
		},
		viewport: {
			scale: numberOrNull(viewport.scale),
			width: numberOrNull(viewport.width),
			height: numberOrNull(viewport.height),
			offsetTop: numberOrNull(viewport.offsetTop),
			offsetLeft: numberOrNull(viewport.offsetLeft),
			innerWidth: numberOrNull(viewport.innerWidth),
			innerHeight: numberOrNull(viewport.innerHeight)
		},
		doc: {
			scrollWidth: numberOrNull(doc.scrollWidth),
			clientWidth: numberOrNull(doc.clientWidth)
		},
		scroll: { x: numberOrNull(scroll.x), y: numberOrNull(scroll.y) },
		focusedVisible: source.focusedVisible === true,
		hitTest: boolOrNull(source.hitTest),
		noHorizontalOverflow: source.noHorizontalOverflow === true,
		horizontalInViewport: source.horizontalInViewport === true,
		standalone: source.standalone === true,
		browserVersionHint: versionHint,
		orientation: {
			dimensionOrientation,
			mediaOrientation,
			screenAngle: numberOrNull(orientation.screenAngle)
		}
	};
}

function scaleAcceptable(scale) {
	return (
		typeof scale === 'number' &&
		Number.isFinite(scale) &&
		Math.abs(scale - 1) <= THRESHOLDS.maxScaleDeviation
	);
}

function scaleDetail(label, scale) {
	return `${label} visualViewport.scale=${scale ?? 'null'} (allowed 1 +/- ${THRESHOLDS.maxScaleDeviation})`;
}

function makeCheck(id, pass, detail, measured = null) {
	return { id, pass: pass === true, detail, measured };
}

async function waitForRouteReady(client, sessionId, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let last;
	while (true) {
		try {
			last = await client.execute(sessionId, READY_SCRIPT);
		} catch (error) {
			last = { ready: false, controls: 0, error: safeErrorSummary(error) };
		}
		if (last && last.ready === true && Number(last.controls) > 0) return last;
		if (Date.now() >= deadline) return last;
		await delay(120);
	}
}

async function waitForDocumentReady(client, sessionId, timeoutMs) {
	const deadline = Date.now() + timeoutMs;
	let last;
	while (true) {
		try {
			last = await client.execute(sessionId, DOCUMENT_READY_SCRIPT);
		} catch (error) {
			last = { ready: false, error: safeErrorSummary(error) };
		}
		if (last && last.ready === true) return last;
		if (Date.now() >= deadline) return last;
		await delay(120);
	}
}

async function takeSnapshot(client, sessionId, expected = null) {
	const raw = await client.execute(sessionId, SNAPSHOT_SCRIPT, [CONTROL_SELECTOR, expected]);
	return normalizeSnapshot(raw);
}

async function verifyExactLocation(client, sessionId, options, expectedPath) {
	let raw;
	try {
		raw = await client.getUrl(sessionId);
	} catch (error) {
		const summary = safeErrorSummary(error);
		return {
			ok: false,
			detail: `current URL unavailable (${summary})`,
			measurement: {
				expectedPath,
				originMatches: false,
				pathMatches: false,
				cleanQueryOrFragment: false,
				ok: false,
				error: summary
			}
		};
	}
	try {
		const url = new URL(raw);
		const base = new URL(options.stagingUrl);
		const originMatches = url.protocol === 'https:' && url.origin === base.origin;
		const pathMatches = url.pathname === expectedPath;
		const cleanQueryOrFragment = !url.username && !url.password && !url.search && !url.hash;
		const ok = originMatches && pathMatches && cleanQueryOrFragment;
		return {
			ok,
			detail: ok
				? `final URL is exact allowlisted staging origin and path ${expectedPath}`
				: `final URL is not the exact allowlisted staging origin/path ${expectedPath} (originMatches=${originMatches}, pathMatches=${pathMatches}, cleanQueryOrFragment=${cleanQueryOrFragment})`,
			measurement: {
				expectedPath,
				originMatches,
				pathMatches,
				cleanQueryOrFragment,
				ok
			}
		};
	} catch {
		return {
			ok: false,
			detail: `final URL is invalid and not the exact allowlisted staging origin/path ${expectedPath}`,
			measurement: {
				expectedPath,
				originMatches: false,
				pathMatches: false,
				cleanQueryOrFragment: false,
				ok: false,
				invalidUrl: true
			}
		};
	}
}

export function evidenceFileName(target, classification = 'physical-verified') {
	const parts = [
		sanitizeFilePart(classification, 24),
		sanitizeFilePart(target.platform, 20),
		`${sanitizeFilePart(target.os?.name ?? 'os', 16)}-${sanitizeFilePart(target.os?.version ?? 'unknown', 16)}`,
		`${sanitizeFilePart(target.browser?.name ?? 'browser', 16)}-${sanitizeFilePart(target.browser?.version ?? 'unknown', 16)}`,
		`build-${sanitizeFilePart(target.build ?? 'unknown', 24)}`
	];
	return `device-acceptance__${parts.join('__')}.json`;
}

function manualEvidence() {
	return {
		status: 'MANUAL_UNTESTED',
		items: MANUAL_CHECKLIST.map((item) => ({
			id: item.id,
			title: item.title,
			status: 'MANUAL_UNTESTED',
			procedure: item.procedure
		}))
	};
}

const LIMITATIONS = Object.freeze([
	'Automated checks run only through a loopback W3C WebDriver/Appium endpoint against the exact allowlisted HTTPS staging origin and fixed routes /apps/settings and /guide.',
	'Manual checklist items remain MANUAL_UNTESTED until a human records evidence on the physical device; automated PASS does not imply manual completion.',
	'Service-worker install/update, offline cold reopen, true two-finger pinch and full IME composition behavior require manual confirmation.',
	'Keyboard appearance requires positive proof (Appium keyboard state true or real visualViewport shrinkage); without proof keyboard-related checks fail as BLOCKED.',
	'Rotation checks require dimension/media orientation metrics to actually change between portrait and landscape snapshots.',
	'Every navigation must finish at the exact allowlisted staging origin/path without foreign origin, extra path, query, fragment or credentials; foreign final URLs fail closed without running page scripts.',
	'No session identifiers, capabilities, device serials/UDIDs, cookies, user agents or typed values are stored in evidence.'
]);

function classificationLimitations(classification) {
	const extra = [];
	if (classification.classification === 'runner-validation')
		extra.push(
			'Runner-validation evidence from a mock/fixture driver is not physical hardware evidence.'
		);
	if (classification.classification === 'physical-unverified')
		extra.push(
			'Physical device proof flag was absent; this run is not physical hardware acceptance evidence.'
		);
	if (classification.classification === 'emulator-refused')
		extra.push('Emulator/simulator capabilities were refused as physical hardware evidence.');
	if (classification.classification === 'target-refused')
		extra.push(
			'Dedicated target verification failed (capability/driver/platform/browser/tag mismatch or tag missing); refused before navigation as non-physical evidence.'
		);
	if (classification.classification === 'physical-verified')
		extra.push(
			'Physical classification relies on the driver reporting isSimulator/isEmulator=false and matching the dedicated test tag; confirm the tagged test device and trusted local Appium setup.'
		);
	return extra;
}

async function writeEvidenceFile(options, evidence, deps = {}) {
	const directory = options.evidenceDir;
	const filePath = join(directory, evidenceFileName(evidence.target, evidence.classification));
	const mkdirImpl = deps.mkdir ?? mkdir;
	const writeFileImpl = deps.writeFile ?? writeFile;
	await mkdirImpl(directory, { recursive: true });
	await writeFileImpl(filePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
	return filePath;
}

function baseTarget(options, metadata) {
	return {
		platform: options.platform,
		route: ROUTE,
		build: options.build,
		deviceTag: options.deviceTag,
		os: metadata?.os ?? { name: PLATFORMS[options.platform].osName, version: 'unknown' },
		browser: metadata?.browser ?? {
			name: PLATFORMS[options.platform].browserName,
			version: 'unknown'
		}
	};
}

function buildEvidence({
	options,
	classification,
	metadata,
	targetVerification,
	status,
	hardwareClaim,
	checks,
	measurements,
	cleanup,
	now,
	createdAt
}) {
	const automatedNotRun =
		classification.classification === 'emulator-refused' ||
		classification.classification === 'target-refused';
	const evidence = {
		schema: 'device-acceptance/v1',
		createdAt: createdAt ?? now().toISOString(),
		evidenceKind: classification.evidenceKind,
		classification: classification.classification,
		classificationReasons: classification.reasons,
		status,
		hardwareClaim,
		targetVerification: targetVerification ?? null,
		automated: {
			status: automatedNotRun
				? 'NOT_RUN'
				: checks.length > 0 && checks.every((check) => check.pass)
					? 'PASS'
					: 'FAIL',
			thresholds: {
				minFontPx: THRESHOLDS.minFontPx,
				maxScaleDeviation: THRESHOLDS.maxScaleDeviation,
				minKeyboardHeightTolerancePx: THRESHOLDS.minKeyboardHeightTolerancePx,
				keyboardHeightToleranceRatio: THRESHOLDS.keyboardHeightToleranceRatio,
				minKeyboardShrinkPx: THRESHOLDS.minKeyboardShrinkPx,
				keyboardShrinkRatio: THRESHOLDS.keyboardShrinkRatio
			},
			checks,
			measurements
		},
		manual: manualEvidence(),
		target: baseTarget(options, metadata),
		staging: { origin: options.stagingUrl, allowlistMatch: 'exact' },
		endpoint: { kind: 'loopback-webdriver' },
		session: { dedicated: true, deletedByRunner: cleanup.deleted, cleanupError: cleanup.error },
		limitations: [...LIMITATIONS, ...classificationLimitations(classification)]
	};
	return evidence;
}

export function formatRunSummary(result) {
	const target = result.target;
	const checks = result.checks ?? [];
	const passed = checks.filter((check) => check.pass).length;
	const lines = [
		'Device acceptance runner (W3C WebDriver/Appium loopback endpoint only)',
		`  platform       ${target.platform}`,
		`  target         ${target.os.name} ${target.os.version} / ${target.browser.name} ${target.browser.version} / build ${target.build} (tag ${target.deviceTag})`,
		`  staging        ${result.staging.origin} (exact allowlist)`,
		`  route          ${target.route}`
	];
	if (result.classification) {
		lines.push(
			`  classification ${result.classification} (hardwareClaim=${result.hardwareClaim ? 'yes' : 'no'})`
		);
	}
	if (result.targetVerification) {
		const tv = result.targetVerification;
		lines.push(
			`  target check   platform=${tv.platformMatches ? 'ok' : 'fail'} browser=${tv.browserMatches ? 'ok' : 'fail'} driver=${tv.driverMatches ? 'ok' : 'fail'} tag=${tv.tagMatches ? 'ok' : 'fail'}`
		);
	}
	if (result.automatedStatus) {
		lines.push(
			`  automated      ${result.automatedStatus} (${passed}/${checks.length} checks passed)`
		);
	}
	lines.push(
		`  manual         MANUAL_UNTESTED (${MANUAL_CHECKLIST.length} checklist items; not counted as automated pass)`
	);
	if (result.evidencePath) lines.push(`  evidence       ${result.evidencePath}`);
	lines.push(`  result         ${result.status}`);
	return lines.join('\n');
}

export async function runDeviceAcceptance(options, deps = {}) {
	const spec = PLATFORMS[options.platform];
	if (!spec)
		throw new DeviceConfigError(`Unsupported platform: ${JSON.stringify(options.platform)}.`);
	const fetchImpl = deps.fetchImpl ?? fetch;
	const now = deps.now ?? (() => new Date());
	const client = createWebDriverClient({
		endpoint: options.endpoint,
		timeoutMs: options.timeoutMs,
		fetchImpl
	});
	const createdAt = now().toISOString();
	let session = null;
	let classification = null;
	let metadata = null;
	let targetVerification = null;
	let checks = [];
	let measurements = {};
	const cleanup = { attempted: false, deleted: false, error: null };
	let sessionCreationError = null;
	try {
		try {
			session = await client.newSession({
				...spec.capabilities,
				'appium:deviceName': options.deviceTag
			});
		} catch (error) {
			sessionCreationError = safeErrorSummary(error);
		}
		if (session) {
			classification = classifySessionCapabilities(session.capabilities ?? {}, options.platform);
			metadata = extractSessionMetadata(session.capabilities ?? {}, options.platform);
			targetVerification = verifyDedicatedTarget(session.capabilities ?? {}, {
				platform: options.platform,
				deviceTag: options.deviceTag
			});
			if (classification.classification !== 'emulator-refused' && targetVerification.ok !== true) {
				classification = {
					classification: 'target-refused',
					status: 'REFUSED_TARGET',
					hardwareClaim: false,
					evidenceKind: 'refused-target',
					reasons: targetVerification.reasons
				};
			}
			if (
				classification.classification !== 'emulator-refused' &&
				classification.classification !== 'target-refused'
			) {
				try {
					await measureDevice({
						client,
						sessionId: session.sessionId,
						options,
						measurements,
						checks,
						metadata
					});
				} catch (error) {
					measurements.flowError = safeErrorSummary(error);
					checks.push(
						makeCheck(
							'runner-flow-completed',
							false,
							`WebDriver measurement step failed: ${measurements.flowError}`,
							{ error: measurements.flowError }
						)
					);
				}
			}
		}
	} finally {
		if (session) {
			cleanup.attempted = true;
			try {
				await client.deleteSession(session.sessionId);
				cleanup.deleted = true;
			} catch (error) {
				cleanup.error = safeErrorSummary(error);
			}
		}
	}
	if (sessionCreationError !== null || !session || !classification) {
		return {
			status: 'UNTESTED',
			exitCode: EXIT.NO_TARGET,
			target: baseTarget(options, null),
			staging: { origin: options.stagingUrl, allowlistMatch: 'exact' },
			classification: null,
			hardwareClaim: false,
			automatedStatus: null,
			checks: [],
			manualStatus: 'MANUAL_UNTESTED',
			evidencePath: null,
			notice: `UNTESTED: no device target available: could not create a dedicated WebDriver session on the configured loopback endpoint (${sessionCreationError ?? 'unknown error'}).`
		};
	}
	const automatedPass =
		classification.classification !== 'emulator-refused' &&
		classification.classification !== 'target-refused' &&
		checks.length > 0 &&
		checks.every((check) => check.pass);
	let status;
	let exitCode;
	if (classification.classification === 'emulator-refused') {
		status = 'REFUSED_EMULATOR';
		exitCode = EXIT.REFUSED_EMULATOR;
	} else if (classification.classification === 'target-refused') {
		status = 'REFUSED_TARGET';
		exitCode = EXIT.REFUSED_TARGET;
	} else if (!automatedPass) {
		status = 'FAIL';
		exitCode = EXIT.FAIL;
	} else if (classification.classification === 'physical-verified') {
		status = 'PASS';
		exitCode = EXIT.PASS;
	} else if (classification.classification === 'runner-validation') {
		status = 'NONPHYSICAL';
		exitCode = EXIT.NONPHYSICAL;
	} else {
		status = 'UNVERIFIED';
		exitCode = EXIT.UNVERIFIED;
	}
	const hardwareClaim =
		classification.hardwareClaim === true &&
		status !== 'REFUSED_EMULATOR' &&
		status !== 'REFUSED_TARGET';
	const evidence = buildEvidence({
		options,
		classification,
		metadata,
		targetVerification,
		status,
		hardwareClaim,
		checks,
		measurements,
		cleanup,
		now,
		createdAt
	});
	let evidencePath;
	try {
		evidencePath = await writeEvidenceFile(options, evidence, deps);
	} catch (error) {
		return {
			status: 'FAIL',
			exitCode: EXIT.FAIL,
			target: evidence.target,
			staging: evidence.staging,
			classification: classification.classification,
			hardwareClaim,
			automatedStatus: evidence.automated.status,
			checks,
			manualStatus: 'MANUAL_UNTESTED',
			evidencePath: null,
			notice: `FAIL: could not write sanitized evidence (${safeErrorSummary(error)}).`
		};
	}
	let notice = null;
	if (status === 'REFUSED_EMULATOR')
		notice =
			'REFUSED: emulator/simulator capabilities detected; refused as physical acceptance evidence.';
	else if (status === 'REFUSED_TARGET')
		notice =
			'REFUSED: dedicated target capability/driver/platform/browser/tag check failed; no navigation performed and not physical evidence.';
	else if (status === 'NONPHYSICAL')
		notice =
			'NONPHYSICAL: runner-validation against a mock/fixture driver; this is NOT hardware evidence.';
	else if (status === 'UNVERIFIED')
		notice =
			'UNVERIFIED: physical device proof flag absent; this is NOT physical acceptance evidence.';
	else if (status === 'PASS')
		notice =
			'PASS applies to automated physical-device checks only; manual checklist items remain MANUAL_UNTESTED.';
	return {
		status,
		exitCode,
		target: evidence.target,
		staging: evidence.staging,
		classification: classification.classification,
		targetVerification,
		hardwareClaim,
		automatedStatus: evidence.automated.status,
		checks,
		manualStatus: 'MANUAL_UNTESTED',
		evidencePath,
		notice
	};
}

async function measureDevice({ client, sessionId, options, measurements, checks, metadata }) {
	const routeUrl = `${options.stagingUrl}${ROUTE}`;
	await client.navigate(sessionId, routeUrl);
	const routeLocation = await verifyExactLocation(client, sessionId, options, ROUTE);
	measurements.routeUrl = routeLocation.measurement;
	checks.push(
		makeCheck(
			'route-url-exact-allowlist',
			routeLocation.ok,
			routeLocation.detail,
			routeLocation.measurement
		)
	);
	if (!routeLocation.ok) {
		measurements.abortedAfterRouteUrl =
			'navigation ended outside exact allowlisted staging origin/path';
		return;
	}
	const ready = await waitForRouteReady(client, sessionId, options.timeoutMs);
	measurements.routeReady = {
		route: ROUTE,
		ready: ready?.ready === true,
		controls: Number.isInteger(ready?.controls) ? ready.controls : 0
	};
	const before = await takeSnapshot(client, sessionId, null);
	measurements.beforeTyping = before;
	if (
		metadata.browser.version === 'unknown' &&
		typeof before.browserVersionHint === 'string' &&
		before.browserVersionHint
	) {
		metadata.browser.version = sanitizeLabel(before.browserVersionHint, 24);
	}
	const controlsPresent = before.controls > 0 && before.found === true;
	checks.push(
		makeCheck(
			'editable-controls-present',
			controlsPresent,
			controlsPresent
				? `real route ${ROUTE} exposed ${before.controls} visible editable control(s)`
				: `zero editable controls on ${ROUTE}; a real route with input is required and zero controls must fail`,
			{ controls: before.controls, found: before.found }
		)
	);
	if (!controlsPresent) {
		measurements.skippedAfterZeroControls = [
			'computed-font-size',
			'typing',
			'rotation',
			'private-bfcache'
		];
		return;
	}
	checks.push(
		makeCheck(
			'computed-font-size',
			before.fontSize !== null && before.fontSize >= THRESHOLDS.minFontPx,
			`computed font-size=${before.fontSize ?? 'null'}px (minimum ${THRESHOLDS.minFontPx}px avoids iOS focus zoom)`,
			{ fontSize: before.fontSize }
		)
	);
	checks.push(
		makeCheck(
			'visual-viewport-scale-before-typing',
			scaleAcceptable(before.viewport.scale),
			scaleDetail('before typing', before.viewport.scale),
			{ scale: before.viewport.scale }
		)
	);
	const selector =
		before.targetId === 'workspace-name' ? CONTROL_SELECTOR : 'input, textarea, select';
	const elementId = await client.findElement(sessionId, selector);
	await client.clickElement(sessionId, elementId);
	await delay(300);
	measurements.focus = await takeSnapshot(client, sessionId, null);
	try {
		await client.clearElement(sessionId, elementId);
	} catch {
		// Clearing is best-effort; the typed synthetic value check below still verifies native input.
	}
	await client.sendKeys(sessionId, elementId, SYNTHETIC_TEXT);
	await delay(450);
	const during = await takeSnapshot(client, sessionId, SYNTHETIC_TEXT);
	measurements.duringTyping = during;
	let appiumKeyboardShown = null;
	let keyboardProbeError = null;
	try {
		const shown = await client.isKeyboardShown(sessionId);
		appiumKeyboardShown = typeof shown === 'boolean' ? shown : null;
	} catch (error) {
		keyboardProbeError = safeErrorSummary(error);
	}
	const baselineHeightBefore = before.viewport.height;
	const duringHeight = during.viewport.height;
	const shrinkThreshold = Math.max(
		THRESHOLDS.minKeyboardShrinkPx,
		typeof baselineHeightBefore === 'number' && baselineHeightBefore > 0
			? Math.round(baselineHeightBefore * THRESHOLDS.keyboardShrinkRatio)
			: THRESHOLDS.minKeyboardShrinkPx
	);
	const viewportShrinkPx =
		typeof baselineHeightBefore === 'number' && typeof duringHeight === 'number'
			? Math.max(0, Math.round((baselineHeightBefore - duringHeight) * 100) / 100)
			: null;
	const appiumProof = appiumKeyboardShown === true;
	const viewportShrinkProof =
		typeof viewportShrinkPx === 'number' && viewportShrinkPx >= shrinkThreshold;
	const keyboardAppeared = appiumProof || viewportShrinkProof;
	const keyboardAppearance = {
		appiumIsKeyboardShown: appiumKeyboardShown,
		appiumProof,
		keyboardProbeError,
		viewportShrinkPx,
		viewportShrinkThresholdPx: shrinkThreshold,
		viewportShrinkProof,
		appeared: keyboardAppeared,
		source: appiumProof
			? 'appium-is-keyboard-shown'
			: viewportShrinkProof
				? 'viewport-shrink'
				: 'none'
	};
	measurements.keyboardAppearance = keyboardAppearance;
	checks.push(
		makeCheck(
			'focus-retained-during-typing',
			during.activeMatches === true && during.activeIsEditable === true,
			`active control retains focus while keyboard input is sent (activeMatches=${during.activeMatches})`,
			{ activeMatches: during.activeMatches, activeIsEditable: during.activeIsEditable }
		)
	);
	checks.push(
		makeCheck(
			'native-keyboard-input-accepted',
			during.valueAccepted === true,
			`W3C element send-keys used the device keyboard/IME path and synthetic text was accepted (valueAccepted=${during.valueAccepted})`,
			{ valueAccepted: during.valueAccepted, valueLength: during.valueLength }
		)
	);
	checks.push(
		makeCheck(
			'keyboard-appeared-during-typing',
			keyboardAppeared,
			keyboardAppeared
				? `positive keyboard appearance proof via ${keyboardAppearance.source} (appium isKeyboardShown=${appiumKeyboardShown}, viewport shrink ${viewportShrinkPx ?? 'null'}px >= ${shrinkThreshold}px)`
				: `BLOCKED: keyboard appearance not proven (appium isKeyboardShown=${appiumKeyboardShown}, viewport shrink ${viewportShrinkPx ?? 'null'}px < ${shrinkThreshold}px); typing/keyboard checks cannot pass`,
			keyboardAppearance
		)
	);
	checks.push(
		makeCheck(
			'visual-viewport-scale-during-typing',
			scaleAcceptable(during.viewport.scale),
			scaleDetail('during typing', during.viewport.scale),
			{ scale: during.viewport.scale }
		)
	);
	checks.push(
		makeCheck(
			'caret-and-control-not-obscured',
			during.focusedVisible === true &&
				during.hitTest === true &&
				during.horizontalInViewport === true,
			`control/caret rect within visualViewport=${during.focusedVisible}, hit-test unobscured=${during.hitTest}, horizontal-in-viewport=${during.horizontalInViewport}, scroll=(${during.scroll.x}, ${during.scroll.y})`,
			{
				focusedVisible: during.focusedVisible,
				hitTest: during.hitTest,
				horizontalInViewport: during.horizontalInViewport,
				rect: during.rect,
				viewport: during.viewport,
				scroll: during.scroll
			}
		)
	);
	let hideMethod;
	try {
		await client.hideKeyboard(sessionId);
		hideMethod = 'appium-hide-keyboard';
	} catch {
		hideMethod = 'blur-fallback';
	}
	try {
		await client.execute(sessionId, BLUR_SCRIPT);
	} catch {
		// Blur is best-effort after Appium hide_keyboard; snapshot below records the outcome.
	}
	await delay(500);
	const after = await takeSnapshot(client, sessionId, null);
	measurements.afterTyping = after;
	measurements.keyboardHideMethod = hideMethod;
	const baselineHeight = before.viewport.height;
	const afterHeight = after.viewport.height;
	const tolerance =
		typeof baselineHeight === 'number' && baselineHeight > 0
			? Math.max(
					THRESHOLDS.minKeyboardHeightTolerancePx,
					Math.round(baselineHeight * THRESHOLDS.keyboardHeightToleranceRatio)
				)
			: THRESHOLDS.minKeyboardHeightTolerancePx;
	const keyboardRestored =
		typeof baselineHeight === 'number' &&
		typeof afterHeight === 'number' &&
		afterHeight >= baselineHeight - tolerance;
	measurements.keyboardClosed = {
		hideMethod,
		baselineHeight,
		afterHeight,
		tolerance
	};
	const keyboardClosedOk =
		keyboardAppeared &&
		after.activeMatches === false &&
		after.activeIsEditable === false &&
		keyboardRestored;
	checks.push(
		makeCheck(
			'keyboard-closed-after-typing',
			keyboardClosedOk,
			keyboardAppeared
				? `focus cleared=${after.activeMatches === false && after.activeIsEditable === false}, viewport height restored ${afterHeight ?? 'null'} vs baseline ${baselineHeight ?? 'null'} (tolerance ${tolerance}px), hide=${hideMethod}`
				: `BLOCKED: keyboard appearance was not proven, so keyboard close cannot pass (focus cleared=${after.activeMatches === false && after.activeIsEditable === false}, viewport height ${afterHeight ?? 'null'} vs baseline ${baselineHeight ?? 'null'}, hide=${hideMethod})`,
			{
				keyboardAppeared,
				activeMatches: after.activeMatches,
				activeIsEditable: after.activeIsEditable,
				baselineHeight,
				afterHeight,
				tolerance,
				hideMethod
			}
		)
	);
	checks.push(
		makeCheck(
			'visual-viewport-scale-after-typing',
			scaleAcceptable(after.viewport.scale),
			scaleDetail('after typing/keyboard closed', after.viewport.scale),
			{ scale: after.viewport.scale }
		)
	);
	const afterInputLocation = await verifyExactLocation(client, sessionId, options, ROUTE);
	measurements.locationAfterInput = afterInputLocation.measurement;
	checks.push(
		makeCheck(
			'location-exact-allowlist-after-input',
			afterInputLocation.ok,
			afterInputLocation.detail,
			afterInputLocation.measurement
		)
	);
	if (!afterInputLocation.ok) {
		measurements.abortedAfterInputUrl =
			'URL left exact allowlisted staging origin/path after input';
		return;
	}
	measurements.pwa = {
		standaloneAtMeasure: before.standalone === true,
		installUpdateStatus: 'MANUAL_UNTESTED'
	};
	let preRotation = null;
	let rotated = null;
	let restored;
	let rotationError = null;
	let rotationChanged = false;
	try {
		await client.setOrientation(sessionId, 'PORTRAIT');
		await delay(350);
		preRotation = await takeSnapshot(client, sessionId, null);
		await client.setOrientation(sessionId, 'LANDSCAPE');
		await delay(500);
		rotated = await takeSnapshot(client, sessionId, null);
		const orientationChanged =
			preRotation.orientation.dimensionOrientation === 'portrait' &&
			rotated.orientation.dimensionOrientation === 'landscape' &&
			typeof preRotation.viewport.innerWidth === 'number' &&
			typeof rotated.viewport.innerWidth === 'number' &&
			typeof preRotation.viewport.innerHeight === 'number' &&
			typeof rotated.viewport.innerHeight === 'number' &&
			rotated.viewport.innerWidth > preRotation.viewport.innerWidth + 1 &&
			rotated.viewport.innerHeight < preRotation.viewport.innerHeight - 1;
		const landscapeOk =
			orientationChanged &&
			rotated.found === true &&
			rotated.controls > 0 &&
			rotated.noHorizontalOverflow === true &&
			rotated.horizontalInViewport === true &&
			rotated.fontSize !== null &&
			rotated.fontSize >= THRESHOLDS.minFontPx &&
			scaleAcceptable(rotated.viewport.scale);
		rotationChanged = orientationChanged;
		checks.push(
			makeCheck(
				'rotation-landscape-layout',
				landscapeOk,
				orientationChanged
					? `orientation changed portrait ${preRotation.viewport.innerWidth}x${preRotation.viewport.innerHeight} -> landscape ${rotated.viewport.innerWidth}x${rotated.viewport.innerHeight}; controls=${rotated.controls}, noHorizontalOverflow=${rotated.noHorizontalOverflow}, controlInViewport=${rotated.horizontalInViewport}, font=${rotated.fontSize ?? 'null'}px, scale=${rotated.viewport.scale ?? 'null'}`
					: `orientation did not change to landscape (before=${preRotation.orientation.dimensionOrientation} ${preRotation.viewport.innerWidth}x${preRotation.viewport.innerHeight}, after=${rotated.orientation.dimensionOrientation} ${rotated.viewport.innerWidth}x${rotated.viewport.innerHeight}); rotation cannot pass on an unchanged snapshot`,
				{
					orientationChanged,
					preRotation: {
						orientation: preRotation.orientation,
						innerWidth: preRotation.viewport.innerWidth,
						innerHeight: preRotation.viewport.innerHeight
					},
					landscape: {
						orientation: rotated.orientation,
						innerWidth: rotated.viewport.innerWidth,
						innerHeight: rotated.viewport.innerHeight
					},
					controls: rotated.controls,
					noHorizontalOverflow: rotated.noHorizontalOverflow,
					horizontalInViewport: rotated.horizontalInViewport,
					fontSize: rotated.fontSize,
					scale: rotated.viewport.scale,
					rect: rotated.rect,
					viewport: rotated.viewport
				}
			)
		);
	} catch (error) {
		rotationError = safeErrorSummary(error);
		checks.push(
			makeCheck(
				'rotation-landscape-layout',
				false,
				`could not rotate device to LANDSCAPE (${rotationError})`,
				{ error: rotationError }
			)
		);
	} finally {
		try {
			await client.setOrientation(sessionId, 'PORTRAIT');
			await delay(400);
			restored = await takeSnapshot(client, sessionId, null);
		} catch (error) {
			rotationError = rotationError ?? safeErrorSummary(error);
			restored = null;
		}
	}
	measurements.rotation = {
		method: 'webdriver-orientation',
		preRotation,
		landscape: rotated,
		portraitRestored: restored,
		orientationChanged: rotationChanged,
		error: rotationError
	};
	const restoredChanged =
		preRotation !== null &&
		rotated !== null &&
		restored !== null &&
		rotated.orientation.dimensionOrientation === 'landscape' &&
		restored.orientation.dimensionOrientation === 'portrait' &&
		typeof rotated.viewport.innerWidth === 'number' &&
		typeof restored.viewport.innerWidth === 'number' &&
		typeof rotated.viewport.innerHeight === 'number' &&
		typeof restored.viewport.innerHeight === 'number' &&
		restored.viewport.innerWidth < rotated.viewport.innerWidth - 1 &&
		restored.viewport.innerHeight > rotated.viewport.innerHeight + 1;
	checks.push(
		makeCheck(
			'rotation-portrait-restored',
			restored !== null &&
				restoredChanged &&
				restored.found === true &&
				restored.controls > 0 &&
				restored.noHorizontalOverflow === true &&
				scaleAcceptable(restored.viewport.scale),
			restored !== null && restoredChanged
				? `portrait restored ${restored.viewport.innerWidth}x${restored.viewport.innerHeight}, controls=${restored.controls}, noHorizontalOverflow=${restored.noHorizontalOverflow}, scale=${restored.viewport.scale ?? 'null'}`
				: `portrait orientation was not restored to changed portrait metrics (${rotationError ?? 'orientation unchanged or unavailable'})`,
			restored !== null
				? {
						orientationChangedBack: restoredChanged,
						orientation: restored.orientation,
						innerWidth: restored.viewport.innerWidth,
						innerHeight: restored.viewport.innerHeight,
						controls: restored.controls,
						noHorizontalOverflow: restored.noHorizontalOverflow,
						scale: restored.viewport.scale
					}
				: { error: rotationError }
		)
	);
	const afterRotationLocation = await verifyExactLocation(client, sessionId, options, ROUTE);
	measurements.locationAfterRotation = afterRotationLocation.measurement;
	checks.push(
		makeCheck(
			'location-exact-allowlist-after-rotation',
			afterRotationLocation.ok,
			afterRotationLocation.detail,
			afterRotationLocation.measurement
		)
	);
	if (!afterRotationLocation.ok) {
		measurements.abortedAfterRotationUrl =
			'URL left exact allowlisted staging origin/path after rotation';
		return;
	}
	let bfcacheProbe = null;
	let bfcacheError = null;
	let guideLocation = null;
	let backLocation = null;
	try {
		await client.execute(sessionId, BFCACHE_INIT_SCRIPT);
		await client.navigate(sessionId, `${options.stagingUrl}/guide`);
		guideLocation = await verifyExactLocation(client, sessionId, options, '/guide');
		measurements.guideUrl = guideLocation.measurement;
		checks.push(
			makeCheck(
				'guide-url-exact-allowlist',
				guideLocation.ok,
				guideLocation.detail,
				guideLocation.measurement
			)
		);
		if (!guideLocation.ok) {
			bfcacheError = 'guide navigation ended outside exact allowlisted staging origin/path';
		} else {
			await waitForDocumentReady(client, sessionId, options.timeoutMs);
			await client.back(sessionId);
			backLocation = await verifyExactLocation(client, sessionId, options, ROUTE);
			measurements.backUrl = backLocation.measurement;
			checks.push(
				makeCheck(
					'back-url-exact-allowlist',
					backLocation.ok,
					backLocation.detail,
					backLocation.measurement
				)
			);
			if (!backLocation.ok) {
				bfcacheError = 'back navigation ended outside exact allowlisted staging origin/path';
			} else {
				await waitForDocumentReady(client, sessionId, options.timeoutMs);
				const raw = await client.execute(sessionId, BFCACHE_READ_SCRIPT);
				const source = raw && typeof raw === 'object' ? raw : {};
				bfcacheProbe = {
					probe: 'pageshow.persisted via full navigation /apps/settings -> /guide -> Back',
					persisted: source.persisted === true,
					pageshowSeen: source.seen === true,
					pageStatePresent: source.present === true,
					navigationType:
						typeof source.navigationType === 'string' &&
						/^[a-z_]{1,24}$/i.test(source.navigationType)
							? source.navigationType
							: null,
					controlsAfterBack: Number.isInteger(source.controls) ? source.controls : 0
				};
			}
		}
		if (bfcacheProbe) {
			checks.push(
				makeCheck(
					'private-navigation-back-usable',
					bfcacheProbe.controlsAfterBack > 0,
					`back navigation returned a usable /apps/settings (controls=${bfcacheProbe.controlsAfterBack}); bfcache persisted=${bfcacheProbe.persisted} (reported, verify private mode manually)`,
					{
						controlsAfterBack: bfcacheProbe.controlsAfterBack,
						persisted: bfcacheProbe.persisted
					}
				)
			);
		} else {
			checks.push(
				makeCheck(
					'private-navigation-back-usable',
					false,
					`private bfcache navigation probe did not complete: ${bfcacheError}`,
					{ error: bfcacheError }
				)
			);
		}
	} catch (error) {
		bfcacheError = safeErrorSummary(error);
		checks.push(
			makeCheck(
				'private-navigation-back-usable',
				false,
				`private bfcache navigation probe failed (${bfcacheError})`,
				{ error: bfcacheError }
			)
		);
	}
	measurements.privateBfcache = {
		...(bfcacheProbe ?? { persisted: null, pageshowSeen: false, pageStatePresent: false }),
		urlChecks: {
			guide: guideLocation?.measurement ?? null,
			back: backLocation?.measurement ?? null
		},
		manualVerificationRequired: true,
		error: bfcacheError
	};
}

function parseProbeArgs(argv) {
	const parsed = parseFlags(argv);
	if (parsed.positionals.length)
		throw new DeviceConfigError(`Unexpected argument ${JSON.stringify(parsed.positionals[0])}.`);
	for (const key of Object.keys(parsed.flags)) {
		if (key !== 'help' && key !== 'json')
			throw new DeviceConfigError(`Option --${key} is not supported by probe.`);
	}
	return parsed.flags;
}

async function main(argv = process.argv.slice(2), env = process.env) {
	let command = 'run';
	let args = argv;
	if (argv[0] === 'run' || argv[0] === 'probe') {
		command = argv[0];
		args = argv.slice(1);
	} else if (argv[0] && !argv[0].startsWith('-')) {
		console.error(`UNTESTED: invalid config: unknown command ${JSON.stringify(argv[0])}.`);
		console.error(USAGE);
		return EXIT.INVALID_CONFIG;
	}
	if (args.includes('--help') || args.includes('-h')) {
		process.stdout.write(`${USAGE}\n`);
		return EXIT.PASS;
	}
	if (command === 'probe') {
		try {
			const flags = parseProbeArgs(args);
			const probe = probeHardware({ env });
			process.stdout.write(
				flags.json ? `${JSON.stringify(probe, null, 2)}\n` : `${formatProbeSummary(probe)}\n`
			);
			return EXIT.PASS;
		} catch (error) {
			const message = error instanceof Error ? error.message : 'invalid probe configuration';
			console.error(`UNTESTED: invalid config: ${message}`);
			return EXIT.INVALID_CONFIG;
		}
	}
	let options;
	try {
		options = resolveDeviceAcceptanceConfig(args, env);
	} catch (error) {
		const message = error instanceof Error ? error.message : 'invalid configuration';
		const code = error instanceof DeviceConfigError ? error.code : 'invalid-config';
		console.error(`UNTESTED: ${code === 'no-target' ? 'no target' : 'invalid config'}: ${message}`);
		return code === 'no-target' ? EXIT.NO_TARGET : EXIT.INVALID_CONFIG;
	}
	const result = await runDeviceAcceptance(options, {});
	console.log(formatRunSummary(result));
	if (result.notice) console.error(result.notice);
	for (const failed of (result.checks ?? []).filter((check) => !check.pass)) {
		console.error(`FAILED CHECK ${failed.id}: ${failed.detail}`);
	}
	return result.exitCode;
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	try {
		process.exitCode = await main();
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		console.error(`FAIL: ${message}`);
		process.exitCode = EXIT.FAIL;
	}
}
