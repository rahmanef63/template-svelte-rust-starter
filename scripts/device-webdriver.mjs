// Minimal W3C WebDriver/Appium HTTP client with no package dependencies.
// It refuses non-loopback endpoints, redirects, credentials and paths so the
// runner cannot leak traffic to the internet or reuse an arbitrary service.

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const REDIRECT_STATUSES = new Set([300, 301, 302, 303, 307, 308]);
const CAPABILITY_KEY = 'element-6066-11e4-a52e-4f735466cecf';

export const PLATFORMS = Object.freeze({
	'ios-safari': Object.freeze({
		id: 'ios-safari',
		osName: 'iOS',
		browserName: 'Safari',
		automationName: 'XCUITest',
		physicalFlag: 'issimulator',
		capabilities: Object.freeze({
			browserName: 'Safari',
			platformName: 'iOS',
			'appium:automationName': 'XCUITest',
			'appium:noReset': false,
			'appium:newCommandTimeout': 180
		})
	}),
	'android-chrome': Object.freeze({
		id: 'android-chrome',
		osName: 'Android',
		browserName: 'Chrome',
		automationName: 'UiAutomator2',
		physicalFlag: 'isemulator',
		capabilities: Object.freeze({
			browserName: 'Chrome',
			platformName: 'Android',
			'appium:automationName': 'UiAutomator2',
			'appium:noReset': false,
			'appium:newCommandTimeout': 180
		})
	})
});

export class WebDriverError extends Error {
	constructor(message, status = 0, code = 'webdriver-error') {
		super(message);
		this.name = 'WebDriverError';
		this.status = status;
		this.code = code;
	}
}

export class DeviceConfigError extends Error {
	constructor(message, code = 'invalid-config') {
		super(message);
		this.name = 'DeviceConfigError';
		this.code = code;
	}
}

export function normalizeLoopbackWebDriverEndpoint(value) {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text) throw new DeviceConfigError('WebDriver endpoint is required.');
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new DeviceConfigError('WebDriver endpoint is not a valid URL.');
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		throw new DeviceConfigError('WebDriver endpoint must use http or https.');
	if (url.username || url.password)
		throw new DeviceConfigError('WebDriver endpoint must not include credentials.');
	if (url.search || url.hash)
		throw new DeviceConfigError('WebDriver endpoint must not include a query string or fragment.');
	if (url.pathname !== '/' && url.pathname !== '')
		throw new DeviceConfigError('WebDriver endpoint must be an origin without a path.');
	if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase()))
		throw new DeviceConfigError(
			`WebDriver endpoint must be loopback (localhost, 127.0.0.1 or ::1); refused ${JSON.stringify(url.hostname)}.`
		);
	return url.origin;
}

export function normalizeStagingOrigin(value) {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text) throw new DeviceConfigError('Staging origin is required.');
	if (text.includes('*'))
		throw new DeviceConfigError(
			'Staging origins must be exact HTTPS origins; wildcards are refused.'
		);
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new DeviceConfigError('Staging origin is not a valid URL.');
	}
	if (url.protocol !== 'https:')
		throw new DeviceConfigError('Staging origin must use https (exact staging allowlist only).');
	if (url.username || url.password)
		throw new DeviceConfigError('Staging origin must not include credentials.');
	if (url.search || url.hash)
		throw new DeviceConfigError('Staging origin must not include a query string or fragment.');
	if (url.pathname !== '/' && url.pathname !== '')
		throw new DeviceConfigError('Staging origin must be an origin without a path.');
	if (url.hostname.includes('*'))
		throw new DeviceConfigError('Staging origin host may not contain a wildcard.');
	return url.origin;
}

export function parseAllowedStagingOrigins(value) {
	const list = Array.isArray(value)
		? value.map((item) => String(item).trim())
		: String(value ?? '')
				.split(',')
				.map((item) => item.trim())
				.filter(Boolean);
	if (!list.length)
		throw new DeviceConfigError('At least one exact staging origin is required in the allowlist.');
	const origins = list.map((item) => normalizeStagingOrigin(item));
	return [...new Set(origins)];
}

export function normalizeDeviceTag(value) {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text)
		throw new DeviceConfigError(
			'A dedicated test device tag is required (test-* or ci-*); personal untagged devices are refused.'
		);
	if (!/^(test|ci)[-_][A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(text))
		throw new DeviceConfigError(
			'Dedicated test device tag must start with test- or ci- and use only letters, digits, dot, underscore or hyphen (max 56 chars).'
		);
	return text;
}

function stripControlCharacters(input) {
	let output = '';
	for (const character of input) {
		const code = character.codePointAt(0) ?? 0;
		output += code <= 0x1f || code === 0x7f ? ' ' : character;
	}
	return output;
}

export function sanitizeLabel(value, maxLength = 48) {
	if (value === undefined || value === null) return 'unknown';
	const cleaned = stripControlCharacters(String(value))
		.replace(/\s+/g, ' ')
		.trim()
		.replace(/[^A-Za-z0-9 ._+\-/]/g, '');
	const shortened = cleaned.slice(0, maxLength).trim();
	return shortened || 'unknown';
}

export function sanitizeFilePart(value, maxLength = 28) {
	const cleaned = sanitizeLabel(value, 120)
		.toLowerCase()
		.replace(/[^a-z0-9._+-]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return (cleaned || 'unknown').slice(0, maxLength).replace(/^-+|-+$/g, '') || 'unknown';
}

export function safeErrorSummary(error) {
	if (error && typeof error === 'object') {
		const status = Number.isInteger(error.status) ? error.status : 0;
		const code =
			typeof error.code === 'string' && /^[a-z0-9 _-]{1,48}$/i.test(error.code)
				? error.code
				: 'error';
		if (status > 0) return `webdriver HTTP ${status} (${code})`;
		if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'request timed out';
		return code;
	}
	return 'request failed';
}

function assertTransportPath(path) {
	if (
		typeof path !== 'string' ||
		!path.startsWith('/') ||
		path.startsWith('//') ||
		/[\r\n]/.test(path)
	)
		throw new WebDriverError('Refused invalid WebDriver transport path.');
}

function extractErrorCode(payload) {
	const value = payload && typeof payload === 'object' ? payload.value : undefined;
	const nested = value && typeof value === 'object' ? value.error : undefined;
	return typeof nested === 'string' && /^[a-z0-9 _-]{1,48}$/i.test(nested)
		? nested
		: 'webdriver-error';
}

export function createWebDriverClient({ endpoint, timeoutMs = 15_000, fetchImpl = fetch } = {}) {
	const base = normalizeLoopbackWebDriverEndpoint(endpoint);

	async function request(method, path, body) {
		assertTransportPath(path);
		const url = new URL(path, base).toString();
		/** @type {RequestInit} */
		const init = {
			method,
			headers:
				body === undefined
					? { accept: 'application/json' }
					: { accept: 'application/json', 'content-type': 'application/json' },
			redirect: 'manual',
			signal: AbortSignal.timeout(timeoutMs)
		};
		if (body !== undefined) init.body = JSON.stringify(body);
		let response;
		try {
			response = await fetchImpl(url, init);
		} catch (error) {
			const name = error && typeof error === 'object' ? error.name : '';
			if (name === 'TimeoutError' || name === 'AbortError') {
				throw new WebDriverError('WebDriver request timed out.', 0, 'timeout');
			}
			throw new WebDriverError('WebDriver request failed.', 0, 'network-error');
		}
		let payload = null;
		const text = await response.text();
		if (text) {
			try {
				payload = JSON.parse(text);
			} catch {
				payload = null;
			}
		}
		if (REDIRECT_STATUSES.has(response.status)) {
			throw new WebDriverError(
				'WebDriver endpoint redirect refused.',
				response.status,
				'redirect-refused'
			);
		}
		if (!response.ok) {
			throw new WebDriverError(
				`WebDriver request failed with HTTP ${response.status}.`,
				response.status,
				extractErrorCode(payload)
			);
		}
		if (payload === null) {
			throw new WebDriverError(
				'WebDriver endpoint returned non-JSON.',
				response.status,
				'invalid-json'
			);
		}
		return payload && typeof payload === 'object' && 'value' in payload ? payload.value : payload;
	}

	function sessionPath(sessionId, suffix) {
		if (typeof sessionId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(sessionId))
			throw new WebDriverError('Refused invalid WebDriver session identifier.');
		return `/session/${encodeURIComponent(sessionId)}${suffix}`;
	}

	return {
		endpoint: base,
		async status() {
			return await request('GET', '/status');
		},
		async newSession(alwaysMatch) {
			const payload = await request('POST', '/session', {
				capabilities: { alwaysMatch, firstMatch: [{}] }
			});
			const sessionId =
				payload && typeof payload === 'object'
					? (payload.sessionId ?? payload['sessionId'])
					: undefined;
			const capabilities =
				payload &&
				typeof payload === 'object' &&
				payload.capabilities &&
				typeof payload.capabilities === 'object'
					? payload.capabilities
					: {};
			if (typeof sessionId !== 'string' || !sessionId)
				throw new WebDriverError('WebDriver did not return a session identifier.', 0, 'no-session');
			return { sessionId, capabilities };
		},
		async deleteSession(sessionId) {
			return await request('DELETE', sessionPath(sessionId, ''));
		},
		async navigate(sessionId, url) {
			return await request('POST', sessionPath(sessionId, '/url'), { url });
		},
		async getUrl(sessionId) {
			const value = await request('GET', sessionPath(sessionId, '/url'));
			if (typeof value !== 'string')
				throw new WebDriverError('WebDriver returned an invalid URL value.', 0, 'invalid-url');
			return value;
		},
		async back(sessionId) {
			return await request('POST', sessionPath(sessionId, '/back'), {});
		},
		async execute(sessionId, script, args = []) {
			return await request('POST', sessionPath(sessionId, '/execute/sync'), { script, args });
		},
		async findElement(sessionId, selector) {
			const value = await request('POST', sessionPath(sessionId, '/element'), {
				using: 'css selector',
				value: selector
			});
			const elementId =
				value && typeof value === 'object'
					? (value[CAPABILITY_KEY] ?? value.ELEMENT ?? value['element-6066-11e4-a52e-4f735466cecf'])
					: undefined;
			if (typeof elementId !== 'string' || !elementId)
				throw new WebDriverError('WebDriver did not return an element reference.', 0, 'no-element');
			return elementId;
		},
		async clickElement(sessionId, elementId) {
			if (typeof elementId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(elementId))
				throw new WebDriverError('Refused invalid WebDriver element identifier.');
			return await request(
				'POST',
				sessionPath(sessionId, `/element/${encodeURIComponent(elementId)}/click`),
				{}
			);
		},
		async clearElement(sessionId, elementId) {
			if (typeof elementId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(elementId))
				throw new WebDriverError('Refused invalid WebDriver element identifier.');
			return await request(
				'POST',
				sessionPath(sessionId, `/element/${encodeURIComponent(elementId)}/clear`),
				{}
			);
		},
		async sendKeys(sessionId, elementId, text) {
			if (typeof elementId !== 'string' || !/^[A-Za-z0-9._-]{1,128}$/.test(elementId))
				throw new WebDriverError('Refused invalid WebDriver element identifier.');
			const value = Array.from(String(text));
			return await request(
				'POST',
				sessionPath(sessionId, `/element/${encodeURIComponent(elementId)}/value`),
				{ text: String(text), value }
			);
		},
		async hideKeyboard(sessionId) {
			return await request('POST', sessionPath(sessionId, '/appium/device/hide_keyboard'), {});
		},
		async isKeyboardShown(sessionId) {
			const value = await request(
				'GET',
				sessionPath(sessionId, '/appium/device/is_keyboard_shown')
			);
			if (typeof value !== 'boolean')
				throw new WebDriverError(
					'WebDriver returned an invalid keyboard state.',
					0,
					'invalid-keyboard'
				);
			return value;
		},
		async getOrientation(sessionId) {
			return await request('GET', sessionPath(sessionId, '/orientation'));
		},
		async setOrientation(sessionId, orientation) {
			return await request('POST', sessionPath(sessionId, '/orientation'), { orientation });
		}
	};
}

function normalizeCapabilityKey(key) {
	const tail = String(key).split(':').pop() ?? '';
	return tail.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function flattenCapabilities(input, prefix = '', out = [], depth = 0) {
	if (!input || typeof input !== 'object' || depth > 4) return out;
	for (const [key, value] of Object.entries(input)) {
		const normalized = normalizeCapabilityKey(key);
		const path = prefix ? `${prefix}.${normalized}` : normalized;
		if (value && typeof value === 'object' && !Array.isArray(value)) {
			flattenCapabilities(value, path, out, depth + 1);
			continue;
		}
		if (Array.isArray(value)) {
			for (const item of value) {
				if (typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean')
					out.push([path, item]);
			}
			continue;
		}
		out.push([path, value]);
	}
	return out;
}

export function classifySessionCapabilities(capabilities, platform) {
	const spec = PLATFORMS[platform];
	if (!spec) throw new DeviceConfigError(`Unsupported platform: ${JSON.stringify(platform)}.`);
	const entries = flattenCapabilities(capabilities);
	const reasons = [];
	let emulator = false;
	let mock = false;
	let physicalFlagValue;
	const emulatorPattern =
		/(emulator|simulator|sdk_gphone|android sdk built for|qemu|genymotion|virtualbox)/i;
	const mockPattern = /(mock|fake|fixture|stub|headless)/i;
	const deviceKeys = new Set([
		'devicename',
		'udid',
		'automationname',
		'browsername',
		'platformname',
		'device'
	]);
	for (const [key, value] of entries) {
		const leaf = key.split('.').pop() ?? key;
		if (
			leaf === 'isemulator' ||
			leaf === 'issimulator' ||
			leaf === 'emulator' ||
			leaf === 'simulator'
		) {
			if (value === true) {
				emulator = true;
				reasons.push(`${leaf}-true`);
			}
			if (leaf === spec.physicalFlag && value === false) physicalFlagValue = false;
			if (leaf === spec.physicalFlag && value === true) physicalFlagValue = true;
			continue;
		}
		if (leaf === 'ismock' || leaf === 'mock' || leaf === 'fake' || leaf === 'fixture') {
			if (value === true || value === 'true') {
				mock = true;
				reasons.push(`${leaf}-true`);
			}
			continue;
		}
		if (typeof value === 'string') {
			if (deviceKeys.has(leaf) || leaf === 'args' || leaf === 'options') {
				if (emulatorPattern.test(value)) {
					emulator = true;
					reasons.push(`${leaf}-emulator-pattern`);
				}
				if (mockPattern.test(value)) {
					mock = true;
					reasons.push(`${leaf}-mock-pattern`);
				}
			}
		}
	}
	if (emulator) {
		return {
			classification: 'emulator-refused',
			status: 'REFUSED_EMULATOR',
			hardwareClaim: false,
			evidenceKind: 'refused-emulator',
			reasons: [...new Set(reasons)]
		};
	}
	if (mock) {
		return {
			classification: 'runner-validation',
			status: 'NONPHYSICAL',
			hardwareClaim: false,
			evidenceKind: 'runner-validation-not-hardware',
			reasons: [...new Set(reasons)]
		};
	}
	if (physicalFlagValue === false) {
		return {
			classification: 'physical-verified',
			status: 'PHYSICAL_VERIFIED',
			hardwareClaim: true,
			evidenceKind: 'automated-webdriver-device',
			reasons: [`${spec.physicalFlag}-false`]
		};
	}
	return {
		classification: 'physical-unverified',
		status: 'UNVERIFIED',
		hardwareClaim: false,
		evidenceKind: 'webdriver-unverified',
		reasons: ['physical-device-flag-absent']
	};
}

function findCapabilityScalar(entries, names) {
	for (const name of names) {
		for (const [key, value] of entries) {
			const leaf = key.split('.').pop() ?? key;
			if (leaf === name && (typeof value === 'string' || typeof value === 'number')) {
				const text = String(value).trim();
				if (text) return text;
			}
		}
	}
	return '';
}

export function verifyDedicatedTarget(capabilities, { platform, deviceTag } = {}) {
	const spec = PLATFORMS[platform];
	if (!spec) throw new DeviceConfigError(`Unsupported platform: ${JSON.stringify(platform)}.`);
	let expectedTag;
	try {
		expectedTag = normalizeDeviceTag(deviceTag);
	} catch {
		return {
			ok: false,
			platformMatches: false,
			browserMatches: false,
			driverMatches: false,
			tagMatches: false,
			reasons: ['device-tag-invalid']
		};
	}
	const entries = flattenCapabilities(capabilities);
	const platformName = findCapabilityScalar(entries, ['platformname']);
	const browserName = findCapabilityScalar(entries, ['browsername']);
	const automationName = findCapabilityScalar(entries, ['automationname']);
	const platformMatches = platformName.toLowerCase() === spec.osName.toLowerCase();
	const browserMatches = browserName.toLowerCase() === spec.browserName.toLowerCase();
	const driverMatches = automationName.toLowerCase().includes(spec.automationName.toLowerCase());
	const tagValues = [];
	for (const [key, value] of entries) {
		const leaf = key.split('.').pop() ?? key;
		if (
			leaf === 'devicetag' ||
			leaf === 'testdevicetag' ||
			leaf === 'starterdevicetag' ||
			leaf === 'devicename'
		) {
			if (typeof value === 'string' || typeof value === 'number') {
				const text = String(value).trim();
				if (text) tagValues.push(text);
			}
		}
	}
	const tagMatches = tagValues.includes(expectedTag);
	const reasons = [];
	if (!platformMatches) reasons.push('platform-mismatch');
	if (!browserMatches) reasons.push('browser-mismatch');
	if (!driverMatches) reasons.push('driver-mismatch');
	if (!tagMatches) reasons.push(tagValues.length > 0 ? 'tag-mismatch' : 'tag-missing');
	return {
		ok: reasons.length === 0,
		platformMatches,
		browserMatches,
		driverMatches,
		tagMatches,
		reasons
	};
}

export function extractSessionMetadata(capabilities, platform) {
	const spec = PLATFORMS[platform];
	if (!spec) throw new DeviceConfigError(`Unsupported platform: ${JSON.stringify(platform)}.`);
	const entries = flattenCapabilities(capabilities);
	const osVersion =
		findCapabilityScalar(entries, [
			'platformversion',
			'osversion',
			'releaseversion',
			'operatingsystemversion'
		]) || 'unknown';
	const browserVersion = findCapabilityScalar(entries, ['browserversion', 'version']) || 'unknown';
	const browserName = findCapabilityScalar(entries, ['browsername']) || spec.browserName;
	return {
		os: { name: sanitizeLabel(spec.osName, 24), version: sanitizeLabel(osVersion, 24) },
		browser: { name: sanitizeLabel(browserName, 24), version: sanitizeLabel(browserVersion, 24) }
	};
}
