#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';

export const STAGING_ENV = Object.freeze({
	baseUrl: 'STAGING_BASE_URL',
	allowedOrigins: 'STAGING_ALLOWED_ORIGINS',
	convexUrl: 'STAGING_CONVEX_URL',
	authProfile: 'STAGING_AUTH_PROFILE',
	authCookieA: 'STAGING_AUTH_COOKIE_A',
	authCookieB: 'STAGING_AUTH_COOKIE_B',
	notesMarkerA: 'STAGING_NOTES_MARKER_A',
	notesMarkerB: 'STAGING_NOTES_MARKER_B',
	enableLiveAi: 'STAGING_ENABLE_LIVE_AI',
	aiApiKey: 'STAGING_AI_API_KEY',
	enableLiveMcpRead: 'STAGING_ENABLE_LIVE_MCP_READ',
	mcpAlias: 'STAGING_MCP_ALIAS',
	mcpRemoteToken: 'STAGING_MCP_REMOTE_TOKEN',
	mcpSafeTool: 'STAGING_MCP_SAFE_TOOL',
	timeoutMs: 'STAGING_TIMEOUT_MS',
	maxResponseBytes: 'STAGING_MAX_RESPONSE_BYTES',
	build: 'STAGING_BUILD'
});

export const EXISTING_SECRET_ENV = Object.freeze({
	capabilityAccessToken: 'CAPABILITY_ACCESS_TOKEN',
	mcpServerToken: 'MCP_SERVER_TOKEN'
});

export const REPORTED_ENV_NAMES = Object.freeze([
	...Object.values(STAGING_ENV),
	...Object.values(EXISTING_SECRET_ENV)
]);

export const EXIT = Object.freeze({
	PASS: 0,
	FAIL: 1,
	INVALID_CONFIG: 2,
	NO_TARGET: 3,
	BLOCKED: 4,
	UNTESTED: 5
});

export const STATUSES = Object.freeze(['PASS', 'FAIL', 'BLOCKED', 'UNTESTED']);

export const DEFAULTS = Object.freeze({
	timeoutMs: 10_000,
	maxResponseBytes: 524_288,
	authProfile: 'google-oidc',
	build: 'unknown'
});

export const LIMITS = Object.freeze({
	timeoutMs: Object.freeze({ min: 500, max: 60_000 }),
	maxResponseBytes: Object.freeze({ min: 4_096, max: 4_194_304 })
});

export const AUTH_PROFILES = Object.freeze({
	'google-oidc': Object.freeze({
		redirectHost: 'accounts.google.com',
		callbackPath: '/auth/callback'
	}),
	'better-auth': Object.freeze({
		redirectHost: 'accounts.google.com',
		callbackPath: '/api/auth/callback/google'
	}),
	workos: Object.freeze({
		redirectHost: 'api.workos.com',
		callbackPath: '/auth/callback'
	})
});

export const DEEPSEEK_MODEL = 'deepseek-v4.1-flash:1214';
export const MCP_STATUS_TOOL = 'starter_status';
export const MCP_PRESET_SAFE_TOOL = 'fixture_read_status';
export const MCP_PRESET_ALIAS = 'fixture-safe';

export const REDIRECT_STATUSES = new Set([300, 301, 302, 303, 304, 305, 306, 307, 308]);
const MUTATION_WORDS =
	/write|create|update|delete|remove|send|post|put|patch|insert|upsert|exec|mutate|modify|drop|replace|move|upload|publish|approve|pay|charge|transfer|revoke|reset|trigger|apply|probe/i;
const READ_WORDS = /read|get|list|status|describe|inspect|search|lookup|fetch|query|health/i;

const USAGE = `Usage: node scripts/staging-run.mjs [options]

Opt-in staging acceptance for OAuth A/B, public Convex status, DeepSeek 1214
streaming/stop, and read-only MCP discovery. No writes, no fallback model and
no credential values are printed. Without STAGING_BASE_URL live staging stays
UNTESTED; --fixture runs only explicit localhost fixtures.

Options:
  --base-url <origin>             Exact HTTPS staging origin (${STAGING_ENV.baseUrl}).
  --allowed-origins <list>        Comma-separated exact HTTPS staging allowlist
                                  (${STAGING_ENV.allowedOrigins}); base and Convex must match.
  --convex-url <origin>           Optional exact staging Convex HTTPS origin
                                  (${STAGING_ENV.convexUrl}), also allowlisted.
  --auth-profile <profile>        google-oidc, better-auth or workos
                                  (${STAGING_ENV.authProfile}, default ${DEFAULTS.authProfile}).
  --timeout-ms <n>                Per-request deadline ${LIMITS.timeoutMs.min}..${LIMITS.timeoutMs.max}
                                  (${STAGING_ENV.timeoutMs}, default ${DEFAULTS.timeoutMs}).
  --max-response-bytes <n>        Response bound ${LIMITS.maxResponseBytes.min}..${LIMITS.maxResponseBytes.max}
                                  (${STAGING_ENV.maxResponseBytes}, default ${DEFAULTS.maxResponseBytes}).
  --build <label>                 Safe build label stored in the report (${STAGING_ENV.build}).
  --fixture                       Run isolated localhost fixtures only (fixture evidence, not live).
  --json                          Print the machine-readable report JSON.
  --help                          Show this help.

Secrets are read only from environment variable names; never pass them as flags:
  ${STAGING_ENV.authCookieA}, ${STAGING_ENV.authCookieB},
  ${STAGING_ENV.notesMarkerA}, ${STAGING_ENV.notesMarkerB},
  ${STAGING_ENV.aiApiKey}, ${STAGING_ENV.mcpRemoteToken},
  ${STAGING_ENV.enableLiveAi}, ${STAGING_ENV.enableLiveMcpRead},
  ${STAGING_ENV.mcpAlias}, ${STAGING_ENV.mcpSafeTool},
  ${EXISTING_SECRET_ENV.capabilityAccessToken}, ${EXISTING_SECRET_ENV.mcpServerToken}.

Exit codes: 0 PASS, 1 FAIL, 2 invalid config (UNTESTED), 3 no target (UNTESTED),
4 BLOCKED prerequisite, 5 UNTESTED. BLOCKED/UNTESTED are never reported as PASS.`;

export class StagingConfigError extends Error {
	constructor(message, code = 'invalid-config') {
		super(message);
		this.name = 'StagingConfigError';
		this.code = code;
	}
}

export class StagingHttpError extends Error {
	constructor(code, status = 0) {
		super(code);
		this.name = 'StagingHttpError';
		this.code = code;
		this.status = status;
	}
}

export function envValue(env, key) {
	const raw = env?.[key];
	if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
	return String(raw).trim();
}

export function normalizeStagingOrigin(value, label = 'origin') {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text) throw new StagingConfigError(`${label} is required.`);
	if (text.includes('*') || /\s/.test(text))
		throw new StagingConfigError(`${label} must be an exact HTTPS origin without wildcards.`);
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new StagingConfigError(`${label} is not a valid URL.`);
	}
	if (url.protocol !== 'https:')
		throw new StagingConfigError(`${label} must use https (exact staging allowlist only).`);
	if (url.username || url.password)
		throw new StagingConfigError(`${label} must not include credentials.`);
	if (url.search || url.hash)
		throw new StagingConfigError(`${label} must not include a query string or fragment.`);
	if (url.pathname !== '/' && url.pathname !== '')
		throw new StagingConfigError(`${label} must be an origin without a path.`);
	if (!url.hostname || url.hostname.includes('*'))
		throw new StagingConfigError(`${label} host is invalid.`);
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
		throw new StagingConfigError(
			'At least one exact staging HTTPS origin is required in the allowlist.'
		);
	const origins = list.map((item) => normalizeStagingOrigin(item, 'Allowed staging origin'));
	return [...new Set(origins)];
}

export function parseBoundedInteger(raw, { label, min, max }) {
	const text = typeof raw === 'number' ? String(raw) : raw;
	if (typeof text !== 'string' || !/^\d+$/.test(text.trim()))
		throw new StagingConfigError(`${label} must be an integer between ${min} and ${max}.`);
	const value = Number(text.trim());
	if (!Number.isInteger(value) || value < min || value > max)
		throw new StagingConfigError(`${label} must be an integer between ${min} and ${max}.`);
	return value;
}

export function safeToolLabel(value, maxLength = 128) {
	return typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value)
		? value.slice(0, maxLength)
		: 'invalid-tool-name';
}

export function safeAliasLabel(value) {
	return typeof value === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(value)
		? value
		: 'invalid-alias';
}

function parseFlags(argv) {
	const flags = {};
	const positionals = [];
	const valueFlags = {
		'base-url': 'baseUrl',
		'allowed-origins': 'allowedOrigins',
		'convex-url': 'convexUrl',
		'timeout-ms': 'timeoutMs',
		'max-response-bytes': 'maxResponseBytes',
		'auth-profile': 'authProfile',
		build: 'build'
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
		if (arg === '--fixture') {
			flags.fixture = true;
			continue;
		}
		if (arg.startsWith('--')) {
			const equals = arg.indexOf('=');
			const name = equals === -1 ? arg.slice(2) : arg.slice(2, equals);
			const key = valueFlags[name];
			if (!key) throw new StagingConfigError('Unknown option. Run with --help for usage.');
			let value;
			if (equals !== -1) value = arg.slice(equals + 1);
			else value = argv[index + 1];
			if (value === undefined || value === '' || value.startsWith('--'))
				throw new StagingConfigError(`Option --${name} requires a value.`);
			if (equals === -1) index += 1;
			flags[key] = value;
			continue;
		}
		positionals.push(arg);
	}
	if (positionals.length) throw new StagingConfigError('Unexpected positional argument.');
	return flags;
}

export function resolveRunConfig(argv = [], env = process.env) {
	const flags = parseFlags(argv);
	if (flags.help) return { help: true, json: flags.json === true };

	const timeoutMs = parseBoundedInteger(
		flags.timeoutMs ?? envValue(env, STAGING_ENV.timeoutMs) ?? DEFAULTS.timeoutMs,
		{ label: 'timeout', ...LIMITS.timeoutMs }
	);
	const maxResponseBytes = parseBoundedInteger(
		flags.maxResponseBytes ??
			envValue(env, STAGING_ENV.maxResponseBytes) ??
			DEFAULTS.maxResponseBytes,
		{ label: 'max response bytes', ...LIMITS.maxResponseBytes }
	);
	const buildRaw = flags.build ?? envValue(env, STAGING_ENV.build) ?? DEFAULTS.build;
	if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(buildRaw))
		throw new StagingConfigError(
			'Build label must start with a letter or digit and use only letters, digits, dot, underscore, plus or hyphen (max 64 chars).'
		);
	const authProfile =
		flags.authProfile ?? envValue(env, STAGING_ENV.authProfile) ?? DEFAULTS.authProfile;
	if (!AUTH_PROFILES[authProfile])
		throw new StagingConfigError(
			'AUTH profile must be google-oidc, better-auth or workos (STAGING_AUTH_PROFILE).'
		);

	if (flags.fixture) {
		return {
			help: false,
			json: flags.json === true,
			mode: 'fixture-local',
			authProfile,
			timeoutMs,
			maxResponseBytes,
			build: buildRaw,
			configuredEnvNames: []
		};
	}

	const baseRaw = flags.baseUrl ?? envValue(env, STAGING_ENV.baseUrl);
	if (!baseRaw)
		throw new StagingConfigError(
			`No staging target configured: set ${STAGING_ENV.baseUrl} (or --base-url); production fallback is refused.`,
			'no-target'
		);
	const baseUrl = normalizeStagingOrigin(baseRaw, STAGING_ENV.baseUrl);
	const allowedRaw = flags.allowedOrigins ?? envValue(env, STAGING_ENV.allowedOrigins);
	if (!allowedRaw)
		throw new StagingConfigError(
			`${STAGING_ENV.allowedOrigins} (or --allowed-origins) must list exact HTTPS staging origins.`
		);
	const allowedOrigins = parseAllowedStagingOrigins(allowedRaw);
	if (!allowedOrigins.includes(baseUrl))
		throw new StagingConfigError(
			`${STAGING_ENV.baseUrl} is not in the explicit staging allowlist; refusing non-allowlisted origin.`
		);
	const convexRaw = flags.convexUrl ?? envValue(env, STAGING_ENV.convexUrl);
	let convexUrl = null;
	if (convexRaw) {
		convexUrl = normalizeStagingOrigin(convexRaw, STAGING_ENV.convexUrl);
		if (!allowedOrigins.includes(convexUrl))
			throw new StagingConfigError(
				`${STAGING_ENV.convexUrl} is not in the explicit staging allowlist; refusing non-allowlisted origin.`
			);
	}
	const configuredEnvNames = REPORTED_ENV_NAMES.filter((name) =>
		Boolean(envValue(env, name))
	).sort();
	return {
		help: false,
		json: flags.json === true,
		mode: 'live-staging',
		baseUrl,
		allowedOrigins,
		convexUrl,
		authProfile,
		timeoutMs,
		maxResponseBytes,
		build: buildRaw,
		configuredEnvNames
	};
}

export function createFixtureStagingConfig(fixtures, options = {}) {
	return {
		help: false,
		json: options.json === true,
		mode: 'fixture-local',
		baseUrl: fixtures.baseUrl,
		allowedOrigins: [fixtures.baseUrl],
		convexUrl: fixtures.baseUrl,
		authProfile: options.authProfile ?? DEFAULTS.authProfile,
		timeoutMs: options.timeoutMs ?? DEFAULTS.timeoutMs,
		maxResponseBytes: options.maxResponseBytes ?? DEFAULTS.maxResponseBytes,
		build: options.build ?? 'fixture',
		configuredEnvNames: [],
		fixture: {
			userAToken: fixtures.secrets.userAToken,
			userBToken: fixtures.secrets.userBToken,
			providerUrl: fixtures.providerUrl,
			mcpUrl: fixtures.mcpUrl
		}
	};
}

export function redactSecrets(text, secrets = []) {
	let output = typeof text === 'string' ? text : String(text ?? '');
	const values = [
		...new Set(secrets.filter((secret) => typeof secret === 'string' && secret.length))
	];
	values.sort((a, b) => b.length - a.length);
	for (const secret of values) {
		if (!output.includes(secret)) continue;
		output = output.split(secret).join('[redacted]');
	}
	return output;
}

export function secretValuesFromEnv(env = {}) {
	const values = [];
	const add = (raw) => {
		if (!raw) return;
		values.push(raw);
		const value = String(raw);
		if (value.includes('=') && !value.includes(';')) {
			const after = value.slice(value.indexOf('=') + 1);
			if (after) values.push(after);
		}
		if (value.includes(';')) {
			for (const part of value.split(';')) {
				const trimmed = part.trim();
				const eq = trimmed.indexOf('=');
				if (eq !== -1 && trimmed.slice(eq + 1)) values.push(trimmed.slice(eq + 1));
			}
		}
	};
	for (const name of [
		STAGING_ENV.authCookieA,
		STAGING_ENV.authCookieB,
		STAGING_ENV.notesMarkerA,
		STAGING_ENV.notesMarkerB,
		STAGING_ENV.aiApiKey,
		STAGING_ENV.mcpRemoteToken,
		EXISTING_SECRET_ENV.capabilityAccessToken,
		EXISTING_SECRET_ENV.mcpServerToken
	]) {
		add(envValue(env, name));
	}
	return [...new Set(values)].filter((value) => value && value.length >= 4);
}

export function safeErrorSummary(error) {
	if (error instanceof StagingHttpError) {
		return error.status > 0 ? `${error.code} (HTTP ${error.status})` : error.code;
	}
	if (error instanceof StagingConfigError) return error.code;
	if (error && typeof error === 'object') {
		const status = Number.isInteger(error.status) ? error.status : 0;
		const statusCode = Number.isInteger(error.code) ? error.code : 0;
		const numeric = status || statusCode;
		const code =
			typeof error.code === 'string' && /^[a-z0-9-]{1,48}$/i.test(error.code) ? error.code : null;
		if (numeric > 0 && code) return `${code} (HTTP ${numeric})`;
		if (numeric > 0) return `HTTP ${numeric}`;
		if (code) return code;
		if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout';
		if (error.name === 'TypeError') return 'network-error';
	}
	return 'request-failed';
}

export function parseCookieHeader(header) {
	const jar = new Map();
	if (typeof header !== 'string') return jar;
	for (const part of header.split(';')) {
		const trimmed = part.trim();
		const eq = trimmed.indexOf('=');
		if (eq <= 0) continue;
		const name = trimmed.slice(0, eq).trim();
		const value = trimmed.slice(eq + 1).trim();
		if (name && value) jar.set(name, value);
	}
	return jar;
}

export function formatCookieHeader(jar) {
	return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
}

export function applySetCookies(jar, setCookies = []) {
	const cleared = [];
	for (const header of setCookies) {
		if (typeof header !== 'string') continue;
		const parts = header.split(';').map((part) => part.trim());
		const first = parts[0] ?? '';
		const eq = first.indexOf('=');
		if (eq <= 0) continue;
		const name = first.slice(0, eq).trim();
		const value = first.slice(eq + 1).trim();
		const lower = parts.slice(1).map((part) => part.toLowerCase());
		const expired =
			value === '' ||
			lower.some((part) => part === 'max-age=0' || /^max-age=-\d+/.test(part)) ||
			lower.some((part) => {
				if (!part.startsWith('expires=')) return false;
				const at = Date.parse(part.slice('expires='.length));
				return !Number.isNaN(at) && at <= Date.now();
			});
		if (expired) {
			jar.delete(name);
			cleared.push(name);
		} else {
			jar.set(name, value);
		}
	}
	return cleared;
}

function setCookieValues(headers) {
	if (typeof headers?.getSetCookie === 'function') return headers.getSetCookie();
	const raw = headers?.get?.('set-cookie');
	return raw ? [raw] : [];
}

export function isSafeReadToolName(name) {
	if (typeof name !== 'string' || !/^[A-Za-z0-9_.:-]{1,128}$/.test(name)) return false;
	return !MUTATION_WORDS.test(name) && READ_WORDS.test(name);
}

function assertTransportPath(path) {
	if (
		typeof path !== 'string' ||
		!path.startsWith('/') ||
		path.startsWith('//') ||
		path.includes('\\') ||
		path.includes('..') ||
		/[\r\n]/.test(path) ||
		path.includes('?') ||
		path.includes('#')
	)
		throw new StagingHttpError('invalid-path');
}

async function readBoundedBody(response, maxBytes) {
	if (!response.body) return '';
	const reader = response.body.getReader();
	const decoder = new TextDecoder();
	let total = 0;
	let text = '';
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				throw new StagingHttpError('response-too-large', response.status);
			}
			text += decoder.decode(value, { stream: true });
		}
		text += decoder.decode();
		return text;
	} catch (cause) {
		if (cause instanceof StagingHttpError) throw cause;
		if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
			throw new StagingHttpError('timeout', response.status);
		throw new StagingHttpError('network-error', response.status);
	} finally {
		try {
			reader.releaseLock();
		} catch {
			// Reader already released.
		}
	}
}

export function createStagingHttpClient({
	baseUrl,
	timeoutMs = DEFAULTS.timeoutMs,
	maxResponseBytes = DEFAULTS.maxResponseBytes,
	fetchImpl = globalThis.fetch
}) {
	const origin = new URL(baseUrl).origin;
	const base = new URL(origin);
	const basePath = base.pathname === '/' ? '' : base.pathname;

	async function open(path, options = {}) {
		assertTransportPath(path);
		if (typeof fetchImpl !== 'function') throw new StagingHttpError('fetch-unavailable');
		const target = new URL(path, baseUrl);
		if (target.origin !== origin || !target.pathname.startsWith(`${basePath}/`))
			throw new StagingHttpError('origin-escaped');
		const headers = {};
		if (options.headers && typeof options.headers === 'object') {
			for (const [key, value] of Object.entries(options.headers)) {
				if (value !== undefined && value !== null) headers[key.toLowerCase()] = String(value);
			}
		}
		if (options.cookie && !headers.cookie) headers.cookie = options.cookie;
		if (options.bearer && !headers.authorization)
			headers.authorization = `Bearer ${options.bearer}`;
		let body = options.body;
		if (body !== undefined && body !== null && typeof body !== 'string') {
			body = JSON.stringify(body);
			if (!headers['content-type']) headers['content-type'] = 'application/json';
		}
		const timeoutSignal = AbortSignal.timeout(timeoutMs);
		const signal = options.signal
			? AbortSignal.any([timeoutSignal, options.signal])
			: timeoutSignal;
		let response;
		try {
			response = await fetchImpl(target.href, {
				method: options.method ?? 'GET',
				headers,
				...(body !== undefined && body !== null ? { body } : {}),
				redirect: 'manual',
				signal
			});
		} catch (cause) {
			if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
				throw new StagingHttpError('timeout');
			throw new StagingHttpError('network-error');
		}
		if (REDIRECT_STATUSES.has(response.status)) {
			if (!(options.allowRedirectStatuses ?? []).includes(response.status)) {
				await response.body?.cancel().catch(() => undefined);
				throw new StagingHttpError('redirect-refused', response.status);
			}
			const text = await readBoundedBody(response, maxResponseBytes);
			return { response, status: response.status, text, headers: response.headers };
		}
		return { response, status: response.status, headers: response.headers, raw: true };
	}

	async function request(path, options = {}) {
		const opened = await open(path, options);
		if (opened.text !== undefined) {
			return { ...opened, json: null, setCookies: setCookieValues(opened.headers) };
		}
		const { response } = opened;
		const text = await readBoundedBody(response, maxResponseBytes);
		const json = safeJsonParse(text);
		return {
			status: response.status,
			headers: response.headers,
			text,
			json,
			setCookies: setCookieValues(response.headers)
		};
	}

	return { baseUrl, origin, timeoutMs, maxResponseBytes, open, request };
}

export function safeJsonParse(text) {
	if (typeof text !== 'string' || !text) return null;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

export async function withStagingMcpClient(
	{
		baseUrl,
		path,
		headers = {},
		timeoutMs = DEFAULTS.timeoutMs,
		maxResponseBytes = DEFAULTS.maxResponseBytes,
		fetchImpl = globalThis.fetch
	},
	run
) {
	assertTransportPath(path);
	const expected = new URL(path, baseUrl);
	const expectedHref = expected.href;
	const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
	const { StreamableHTTPClientTransport } =
		await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
	const guardedFetch = async (input, init = {}) => {
		const raw = input instanceof Request ? input.url : String(input);
		let target;
		try {
			target = new URL(raw);
		} catch {
			throw new StagingHttpError('mcp-endpoint-escaped');
		}
		if (target.origin !== expected.origin || target.pathname !== expected.pathname || target.search)
			throw new StagingHttpError('mcp-endpoint-escaped');
		const signals = [AbortSignal.timeout(timeoutMs)];
		if (init.signal) signals.push(init.signal);
		let response;
		try {
			response = await fetchImpl(expectedHref, {
				...init,
				redirect: 'manual',
				signal: AbortSignal.any(signals)
			});
		} catch (cause) {
			if (cause?.name === 'TimeoutError' || cause?.name === 'AbortError')
				throw new StagingHttpError('timeout');
			throw new StagingHttpError('network-error');
		}
		if (REDIRECT_STATUSES.has(response.status)) {
			await response.body?.cancel().catch(() => undefined);
			throw new StagingHttpError('redirect-refused', response.status);
		}
		if (!response.body) return response;
		let bytes = 0;
		const limited = response.body.pipeThrough(
			new TransformStream({
				transform(chunk, controller) {
					bytes += chunk.byteLength;
					if (bytes > maxResponseBytes)
						throw new StagingHttpError('response-too-large', response.status);
					controller.enqueue(chunk);
				}
			})
		);
		return new Response(limited, {
			status: response.status,
			statusText: response.statusText,
			headers: response.headers
		});
	};
	const client = new Client({ name: 'staging-acceptance-runner', version: '1.0.0' });
	const transport = new StreamableHTTPClientTransport(expected, {
		requestInit: { headers },
		fetch: guardedFetch
	});
	client.onerror = () => {};
	try {
		await client.connect(transport, { timeout: Math.min(timeoutMs, 15_000) });
		return await run(client);
	} finally {
		try {
			if (transport.sessionId) await transport.terminateSession();
		} catch {
			// Remote cleanup is best-effort; the local client is still closed below.
		}
		try {
			await client.close();
		} catch {
			// Client may already be closed after a failed connect.
		}
	}
}

function makeCheck(id, pass, detail) {
	return { id, pass: pass === true, detail: typeof detail === 'string' ? detail : '' };
}

function makeCase(id, title, status, reason = null, checks = [], detail = '') {
	return {
		id,
		title,
		status,
		...(reason ? { reason } : {}),
		...(detail ? { detail } : {}),
		checks
	};
}

function blockedCase(id, title, reason, detail = '') {
	return makeCase(id, title, 'BLOCKED', reason, [], detail);
}

function caseFromChecks(
	id,
	title,
	checks,
	{ blocked = null, failReason = null, detail = '' } = {}
) {
	if (blocked) return blockedCase(id, title, blocked.reason, blocked.detail ?? detail);
	const failed = checks.filter((check) => !check.pass);
	if (failed.length)
		return makeCase(
			id,
			title,
			'FAIL',
			failReason ?? failed[0].id,
			checks,
			detail || `Failed checks: ${failed.map((check) => check.id).join(', ')}.`
		);
	return makeCase(id, title, 'PASS', null, checks, detail);
}

function parseTokenPayload(result) {
	const { json, status } = result;
	if (status !== 200 || !json || typeof json !== 'object' || Array.isArray(json)) return null;
	const idToken = json.idToken;
	const tokenIdentifier = json.tokenIdentifier;
	if (typeof idToken !== 'string' || !idToken) return null;
	if (typeof tokenIdentifier !== 'string' || !tokenIdentifier) return null;
	return { idToken, tokenIdentifier };
}

function tokenNullResponse(result) {
	return (
		result.status === 200 &&
		result.json &&
		typeof result.json === 'object' &&
		!Array.isArray(result.json) &&
		result.json.idToken === null &&
		result.json.tokenIdentifier === null
	);
}

function noStoreHeader(result) {
	const cache = result.headers?.get?.('cache-control') ?? '';
	return /\bno-store\b/i.test(cache);
}

async function tokenRequest(http, baseUrl, jar, body) {
	return http.request('/auth/token', {
		method: 'POST',
		headers: {
			origin: baseUrl,
			'content-type': 'application/json',
			accept: 'application/json',
			...(jar && jar.size ? { cookie: formatCookieHeader(jar) } : {})
		},
		body: body ?? {}
	});
}

async function checkOAuthLogin(ctx) {
	const id = 'oauth-login-redirect';
	const title = 'OAuth login redirect (selected explicit profile)';
	try {
		const result = await ctx.http.request('/auth/login', {
			method: 'GET',
			headers: { accept: 'text/html,application/json' },
			allowRedirectStatuses: [301, 302, 303, 307, 308]
		});
		if (result.status === 404)
			return blockedCase(
				id,
				title,
				'auth-disabled',
				'Staging /auth/login returned 404; auth prerequisite is not enabled.'
			);
		const checks = [
			makeCheck(
				'login-redirect-status',
				[302, 303, 307, 308].includes(result.status),
				`expected redirect status from /auth/login, observed HTTP ${result.status}`
			)
		];
		const location = result.headers.get('location') ?? '';
		let target = null;
		try {
			target = location ? new URL(location, ctx.config.baseUrl) : null;
		} catch {
			target = null;
		}
		const profile = AUTH_PROFILES[ctx.config.authProfile];
		const expectedHost = profile?.redirectHost;
		checks.push(
			makeCheck(
				'provider-redirect-match',
				Boolean(
					target &&
					target.protocol === 'https:' &&
					!target.username &&
					!target.password &&
					target.hostname === expectedHost
				),
				`expected fixed provider host for profile ${ctx.config.authProfile}; redirect matched=${Boolean(target && target.hostname === expectedHost)}`
			)
		);
		return caseFromChecks(id, title, checks, {
			detail: 'Redirect was not followed; no provider authorization code or token was requested.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkOAuthAbSessions(ctx) {
	const id = 'oauth-ab-sessions';
	const title = 'OAuth A/B distinct subjects and expected-identity rejection';
	const cookieA = envValue(ctx.env, STAGING_ENV.authCookieA);
	const cookieB = envValue(ctx.env, STAGING_ENV.authCookieB);
	if (!cookieA || !cookieB)
		return blockedCase(
			id,
			title,
			'auth-cookie-not-provided',
			`Set ${STAGING_ENV.authCookieA} and ${STAGING_ENV.authCookieB} from two dedicated staging test identities.`
		);
	try {
		const jarA = parseCookieHeader(cookieA);
		const jarB = parseCookieHeader(cookieB);
		const resultA = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {});
		if (resultA.status === 404)
			return blockedCase(
				id,
				title,
				'auth-disabled',
				'Staging /auth/token returned 404; auth is not enabled.'
			);
		const resultB = await tokenRequest(ctx.http, ctx.config.baseUrl, jarB, {});
		const a = parseTokenPayload(resultA);
		const b = parseTokenPayload(resultB);
		const checks = [
			makeCheck(
				'session-a-token-returned',
				Boolean(a),
				`identity A token response usable=${Boolean(a)} (HTTP ${resultA.status})`
			),
			makeCheck(
				'session-b-token-returned',
				Boolean(b),
				`identity B token response usable=${Boolean(b)} (HTTP ${resultB.status})`
			),
			makeCheck(
				'session-a-no-store',
				noStoreHeader(resultA),
				'identity A token response has cache-control no-store'
			),
			makeCheck(
				'session-b-no-store',
				noStoreHeader(resultB),
				'identity B token response has cache-control no-store'
			)
		];
		if (a && b) {
			checks.push(
				makeCheck(
					'distinct-signed-in-subjects',
					a.tokenIdentifier !== b.tokenIdentifier,
					'two staging identities resolve to different signed-in tokenIdentifier issuer|subject values (values not recorded)'
				)
			);
			const mismatch = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {
				expectedTokenIdentifier: b.tokenIdentifier
			});
			checks.push(
				makeCheck(
					'expected-identity-mismatch-rejected',
					mismatch.status === 409 && mismatch.json?.error === 'session-mismatch',
					`cross-identity expectedTokenIdentifier rejected=${mismatch.status === 409 && mismatch.json?.error === 'session-mismatch'} (HTTP ${mismatch.status})`
				)
			);
			const stale = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {
				expectedTokenIdentifier: 'staging-stale-identifier-not-matching'
			});
			checks.push(
				makeCheck(
					'stale-identifier-rejected',
					stale.status === 409 && stale.json?.error === 'session-mismatch',
					`unmatched stale expectedTokenIdentifier rejected=${stale.status === 409 && stale.json?.error === 'session-mismatch'} (HTTP ${stale.status})`
				)
			);
		}
		return caseFromChecks(id, title, checks, {
			detail:
				'Subject, tokenIdentifier and token values are compared in memory only and never printed.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkOAuthRefresh(ctx) {
	const id = 'oauth-refresh';
	const title = 'OAuth forced token refresh keeps identity';
	const cookieA = envValue(ctx.env, STAGING_ENV.authCookieA);
	if (!cookieA)
		return blockedCase(
			id,
			title,
			'auth-cookie-not-provided',
			`Set ${STAGING_ENV.authCookieA} from a dedicated staging test identity.`
		);
	try {
		const jarA = parseCookieHeader(cookieA);
		const baseline = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {});
		if (baseline.status === 404)
			return blockedCase(
				id,
				title,
				'auth-disabled',
				'Staging /auth/token returned 404; auth is not enabled.'
			);
		const parsed = parseTokenPayload(baseline);
		if (!parsed)
			return caseFromChecks(id, title, [
				makeCheck(
					'baseline-session',
					false,
					`baseline token response usable=false (HTTP ${baseline.status})`
				)
			]);
		const refreshed = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {
			forceRefreshToken: true,
			expectedTokenIdentifier: parsed.tokenIdentifier
		});
		const next = parseTokenPayload(refreshed);
		const checks = [
			makeCheck(
				'forced-refresh-returns-token',
				Boolean(next),
				`forced refresh returned usable tokens=${Boolean(next)} (HTTP ${refreshed.status})`
			),
			makeCheck(
				'forced-refresh-no-store',
				noStoreHeader(refreshed),
				'refresh response has cache-control no-store'
			)
		];
		if (next) {
			checks.push(
				makeCheck(
					'refresh-identity-stable',
					next.tokenIdentifier === parsed.tokenIdentifier,
					'forced refresh kept the same tokenIdentifier (value not recorded)'
				)
			);
		}
		return caseFromChecks(id, title, checks, {
			detail:
				'Refresh token values and returned ID tokens are never recorded. Refresh token availability is provider-dependent.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkOAuthLogout(ctx) {
	const id = 'oauth-logout';
	const title = 'OAuth logout clears session and rejects cross-origin';
	const cookieA = envValue(ctx.env, STAGING_ENV.authCookieA);
	if (!cookieA)
		return blockedCase(
			id,
			title,
			'auth-cookie-not-provided',
			`Set ${STAGING_ENV.authCookieA} from a dedicated staging test identity.`
		);
	try {
		const jarA = parseCookieHeader(cookieA);
		const baseline = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {});
		if (baseline.status === 404)
			return blockedCase(
				id,
				title,
				'auth-disabled',
				'Staging /auth/token returned 404; auth is not enabled.'
			);
		const parsed = parseTokenPayload(baseline);
		const checks = [
			makeCheck(
				'baseline-session',
				Boolean(parsed),
				`baseline token response usable=${Boolean(parsed)} (HTTP ${baseline.status})`
			)
		];
		if (!parsed) return caseFromChecks(id, title, checks);

		const foreign = await ctx.http.request('/auth/logout', {
			method: 'POST',
			headers: { origin: 'https://attacker.invalid', accept: '*/*' },
			cookie: formatCookieHeader(jarA),
			allowRedirectStatuses: [301, 302, 303, 307, 308]
		});
		checks.push(
			makeCheck(
				'cross-origin-logout-rejected',
				foreign.status === 403,
				`foreign-origin logout rejected=${foreign.status === 403} (HTTP ${foreign.status})`
			)
		);
		const afterForeign = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {});
		checks.push(
			makeCheck(
				'session-survives-rejected-logout',
				Boolean(parseTokenPayload(afterForeign)),
				'session remained usable after rejected cross-origin logout'
			)
		);

		const logout = await ctx.http.request('/auth/logout', {
			method: 'POST',
			headers: { origin: ctx.config.baseUrl, accept: '*/*' },
			cookie: formatCookieHeader(jarA),
			allowRedirectStatuses: [301, 302, 303, 307, 308]
		});
		checks.push(
			makeCheck(
				'logout-redirect-status',
				logout.status === 303,
				`logout returned 303=${logout.status === 303} (HTTP ${logout.status})`
			)
		);
		let locationOk = false;
		const location = logout.headers.get('location');
		try {
			const parsedLocation = location ? new URL(location, ctx.config.baseUrl) : null;
			locationOk = Boolean(
				parsedLocation &&
				parsedLocation.origin === ctx.config.baseUrl &&
				parsedLocation.pathname === '/'
			);
		} catch {
			locationOk = false;
		}
		checks.push(
			makeCheck(
				'logout-redirect-home',
				locationOk,
				'logout redirected back to the application root'
			)
		);
		applySetCookies(jarA, logout.setCookies);
		checks.push(
			makeCheck(
				'logout-cleared-cookies',
				jarA.size === 0,
				`logout cleared provided session cookies=${jarA.size === 0}`
			)
		);
		const signedOut = await tokenRequest(ctx.http, ctx.config.baseUrl, jarA, {});
		checks.push(
			makeCheck(
				'signed-out-token-null',
				tokenNullResponse(signedOut),
				`token response after logout is signed out=${tokenNullResponse(signedOut)} (HTTP ${signedOut.status})`
			)
		);
		return caseFromChecks(id, title, checks, {
			detail:
				'Only this test browser session cookie jar is cleared; provider-side consent and other devices are out of scope.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkConvexPublicStatus(ctx) {
	const id = 'convex-public-status';
	const title = 'Convex public read-only status';
	if (!ctx.config.convexUrl)
		return blockedCase(
			id,
			title,
			'convex-url-not-configured',
			`Set ${STAGING_ENV.convexUrl} to the staging Convex HTTPS origin (must be allowlisted).`
		);
	try {
		const result = await ctx.convexHttp.request('/api/query', {
			method: 'POST',
			headers: { 'content-type': 'application/json', accept: 'application/json' },
			body: {
				path: 'starter:status',
				format: 'convex_encoded_json',
				args: [{}]
			}
		});
		const value = result.json?.value;
		const checks = [
			makeCheck(
				'convex-status-http',
				result.status === 200,
				`public status query returned HTTP ${result.status}`
			),
			makeCheck(
				'convex-status-success',
				result.json?.status === 'success',
				'Convex query reported success'
			),
			makeCheck(
				'convex-status-shape',
				Boolean(
					value &&
					value.ok === true &&
					typeof value.stack === 'string' &&
					value.stack.trim() &&
					typeof value.version === 'string' &&
					value.version.trim()
				),
				'public status contains ok=true, non-empty stack and version'
			)
		];
		return caseFromChecks(id, title, checks, {
			detail:
				'Only the public read-only starter:status query was sent; no Convex mutations were attempted.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function fixtureNotesRequest(ctx, action, token, body) {
	return ctx.http.request(`/fixture/notes/${action}`, {
		method: 'POST',
		headers: {
			origin: ctx.config.baseUrl,
			authorization: `Bearer ${token}`,
			'content-type': 'application/json',
			accept: 'application/json'
		},
		body
	});
}

async function checkLiveConvexNotesIsolation(ctx) {
	const id = 'convex-isolation';
	const title = 'Private data isolation behavior (read-only notes:list)';
	if (!ctx.config.convexUrl)
		return blockedCase(
			id,
			title,
			'convex-url-not-configured',
			`Set ${STAGING_ENV.convexUrl} to the staging Convex HTTPS origin (must be allowlisted) before live notes isolation.`
		);
	const cookieA = envValue(ctx.env, STAGING_ENV.authCookieA);
	const cookieB = envValue(ctx.env, STAGING_ENV.authCookieB);
	if (!cookieA || !cookieB)
		return blockedCase(
			id,
			title,
			'auth-cookie-not-provided',
			`Set ${STAGING_ENV.authCookieA} and ${STAGING_ENV.authCookieB} from two dedicated staging test identities for live notes isolation.`
		);
	const markerA = envValue(ctx.env, STAGING_ENV.notesMarkerA);
	const markerB = envValue(ctx.env, STAGING_ENV.notesMarkerB);
	if (!markerA || !markerB)
		return blockedCase(
			id,
			title,
			'notes-marker-not-provided',
			`Set ${STAGING_ENV.notesMarkerA} and ${STAGING_ENV.notesMarkerB} to distinct pre-seeded staging note markers (values are never printed).`
		);
	if (
		markerA === markerB ||
		markerA.includes(markerB) ||
		markerB.includes(markerA) ||
		markerA.length > 2000 ||
		markerB.length > 2000
	)
		return blockedCase(
			id,
			title,
			'notes-markers-not-distinct',
			'Configured note markers must be distinct, non-substring values within the 2,000-character note limit; no query was sent.'
		);

	const obtainToken = async (cookie, label) => {
		const jar = parseCookieHeader(cookie);
		try {
			const result = await tokenRequest(ctx.http, ctx.config.baseUrl, jar, {});
			if (result.status === 404)
				return {
					blockedReason: 'auth-disabled',
					detail: 'Staging /auth/token returned 404; auth is not enabled.'
				};
			const parsed = parseTokenPayload(result);
			if (!parsed)
				return {
					blockedReason: 'session-token-unavailable',
					detail: `/auth/token did not return a usable session for account ${label} (HTTP ${result.status}).`
				};
			return { idToken: parsed.idToken };
		} catch (error) {
			return {
				blockedReason: 'notes-query-unavailable',
				detail: `Session token request failed before notes query (${safeErrorSummary(error)}).`
			};
		}
	};
	const tokenA = await obtainToken(cookieA, 'A');
	if (tokenA.blockedReason) return blockedCase(id, title, tokenA.blockedReason, tokenA.detail);
	const tokenB = await obtainToken(cookieB, 'B');
	if (tokenB.blockedReason) return blockedCase(id, title, tokenB.blockedReason, tokenB.detail);

	const queryNotes = async (idToken, label) => {
		try {
			const result = await ctx.convexHttp.request('/api/query', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					accept: 'application/json',
					authorization: `Bearer ${idToken}`
				},
				body: {
					path: 'notes:list',
					format: 'convex_encoded_json',
					args: [{}]
				}
			});
			if (
				result.status !== 200 ||
				result.json?.status !== 'success' ||
				!Array.isArray(result.json?.value) ||
				result.json.value.some(
					(note) => !note || typeof note !== 'object' || typeof note.body !== 'string'
				)
			)
				return {
					unavailable: true,
					detail: `notes:list read-only query unavailable for account ${label} (HTTP ${result.status}).`
				};
			return { bodies: result.json.value.map((note) => note.body) };
		} catch (error) {
			return {
				unavailable: true,
				detail: `notes:list read-only query failed for account ${label} (${safeErrorSummary(error)}).`
			};
		}
	};
	const listA = await queryNotes(tokenA.idToken, 'A');
	if (listA.unavailable) return blockedCase(id, title, 'notes-query-unavailable', listA.detail);
	const listB = await queryNotes(tokenB.idToken, 'B');
	if (listB.unavailable) return blockedCase(id, title, 'notes-query-unavailable', listB.detail);

	const hasMarker = (bodies, marker) => bodies.some((body) => body.includes(marker));
	const aHasA = hasMarker(listA.bodies, markerA);
	const aHasB = hasMarker(listA.bodies, markerB);
	const bHasA = hasMarker(listB.bodies, markerA);
	const bHasB = hasMarker(listB.bodies, markerB);
	const crossVisible = aHasB || bHasA;
	const seedMissing = !aHasA || !bHasB;
	const checks = [
		makeCheck('notes-query-a-http', true, 'account A read-only notes:list query returned success'),
		makeCheck('notes-query-b-http', true, 'account B read-only notes:list query returned success'),
		makeCheck(
			'notes-query-a-shape',
			true,
			`account A notes:list returned ${listA.bodies.length} note bodies`
		),
		makeCheck(
			'notes-query-b-shape',
			true,
			`account B notes:list returned ${listB.bodies.length} note bodies`
		),
		makeCheck(
			'marker-a-visible-only-to-a',
			aHasA && !aHasB,
			'account A list contains its own seeded marker and not account B marker (values not recorded)'
		),
		makeCheck(
			'marker-b-visible-only-to-b',
			bHasB && !bHasA,
			'account B list contains its own seeded marker and not account A marker (values not recorded)'
		),
		makeCheck(
			'no-cross-visible-markers',
			!crossVisible,
			'neither account notes:list response exposed the other account seeded marker'
		),
		makeCheck(
			'seed-marker-a-present',
			aHasA,
			'account A notes:list contains its pre-seeded marker'
		),
		makeCheck('seed-marker-b-present', bHasB, 'account B notes:list contains its pre-seeded marker')
	];
	if (crossVisible)
		return makeCase(
			id,
			title,
			'FAIL',
			'marker-cross-visible',
			checks,
			'Account A and/or B notes:list exposed the other account seeded marker; no mutation was sent.'
		);
	if (seedMissing)
		return makeCase(
			id,
			title,
			'BLOCKED',
			'seed-marker-missing',
			checks,
			'Pre-seeded staging note marker was not present in the matching account notes:list result; seed the test notes for both accounts before running. No mutation was sent.'
		);
	return makeCase(
		id,
		title,
		'PASS',
		null,
		checks,
		'Both accounts saw only their own pre-seeded note marker through separate read-only notes:list queries; no mutation was sent.'
	);
}

async function checkFixtureConvexIsolation(ctx) {
	const id = 'convex-isolation';
	const title = 'Private data isolation behavior';
	const tokens = ctx.config.fixture;
	if (!tokens?.userAToken || !tokens?.userBToken)
		return blockedCase(id, title, 'fixture-users-missing', 'Fixture identities are unavailable.');
	try {
		const marker = `fixture-isolation-${Date.now()}`;
		const created = await fixtureNotesRequest(ctx, 'create', tokens.userAToken, { body: marker });
		const noteId = created.json?._id;
		const checks = [
			makeCheck(
				'fixture-create',
				created.status === 200 && typeof noteId === 'string' && noteId.length > 0,
				`fixture user A created synthetic note=${created.status === 200 && typeof noteId === 'string'}`
			)
		];
		if (typeof noteId !== 'string') return caseFromChecks(id, title, checks);
		const listA = await fixtureNotesRequest(ctx, 'list', tokens.userAToken, {});
		const listB = await fixtureNotesRequest(ctx, 'list', tokens.userBToken, {});
		const aHas = Array.isArray(listA.json) && listA.json.some((note) => note._id === noteId);
		const bHas = Array.isArray(listB.json) && listB.json.some((note) => note._id === noteId);
		checks.push(
			makeCheck('fixture-owner-can-list', aHas, 'fixture user A can list the synthetic note')
		);
		checks.push(
			makeCheck(
				'fixture-other-user-cannot-list',
				!bHas,
				'fixture user B cannot list fixture user A note'
			)
		);
		const otherUpdate = await fixtureNotesRequest(ctx, 'update', tokens.userBToken, {
			id: noteId,
			body: 'tampered'
		});
		const missingUpdate = await fixtureNotesRequest(ctx, 'update', tokens.userBToken, {
			id: 'fixture-missing-note',
			body: 'tampered'
		});
		const sameNotFoundShape =
			otherUpdate.status === 404 &&
			missingUpdate.status === 404 &&
			otherUpdate.json?.error === missingUpdate.json?.error &&
			otherUpdate.json?.error === 'not-found';
		checks.push(
			makeCheck(
				'fixture-other-user-update-denied',
				otherUpdate.status === 404 && sameNotFoundShape,
				'fixture user B update of A note is denied with the same not-found shape as a missing note'
			)
		);
		const otherRemove = await fixtureNotesRequest(ctx, 'remove', tokens.userBToken, { id: noteId });
		checks.push(
			makeCheck(
				'fixture-other-user-remove-denied',
				otherRemove.status === 404 && otherRemove.json?.error === 'not-found',
				'fixture user B delete of A note is denied'
			)
		);
		const after = await fixtureNotesRequest(ctx, 'list', tokens.userAToken, {});
		const preserved =
			Array.isArray(after.json) &&
			after.json.some((note) => note._id === noteId && note.body === marker);
		checks.push(
			makeCheck(
				'fixture-note-preserved',
				preserved,
				'fixture user A note survived B update/remove attempts'
			)
		);
		const cleanup = await fixtureNotesRequest(ctx, 'remove', tokens.userAToken, { id: noteId });
		checks.push(
			makeCheck(
				'fixture-cleanup',
				cleanup.status === 200,
				'fixture user A removed its synthetic note'
			)
		);
		return caseFromChecks(id, title, checks, {
			detail:
				'Fixture-local synthetic notes behavior mirrors ownership checks; it is not evidence from a real Convex deployment.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkConvexIsolation(ctx) {
	return ctx.config.mode === 'fixture-local'
		? checkFixtureConvexIsolation(ctx)
		: checkLiveConvexNotesIsolation(ctx);
}

async function getCapabilityConfig(ctx) {
	if (ctx.capabilityConfigPromise) return ctx.capabilityConfigPromise;
	ctx.capabilityConfigPromise = (async () => {
		const token = envValue(ctx.env, EXISTING_SECRET_ENV.capabilityAccessToken);
		if (!token || token.length < 32)
			return {
				kind: 'blocked',
				reason: 'capability-token-missing',
				detail: `Set ${EXISTING_SECRET_ENV.capabilityAccessToken} to the staging operator credential (at least 32 chars).`
			};
		try {
			const result = await ctx.http.request('/api/ai/config', {
				method: 'GET',
				headers: { authorization: `Bearer ${token}`, accept: 'application/json' }
			});
			if (result.status === 200 && result.json && typeof result.json === 'object')
				return { kind: 'ok', data: result.json, token };
			return {
				kind: 'fail',
				reason: 'capability-config-http',
				detail: `GET /api/ai/config returned HTTP ${result.status}.`
			};
		} catch (error) {
			return {
				kind: 'fail',
				reason: 'request-failed',
				detail: `Request failed: ${safeErrorSummary(error)}.`
			};
		}
	})();
	return ctx.capabilityConfigPromise;
}

function findDeepSeekProvider(ai) {
	if (!ai || ai.enabled !== true || !Array.isArray(ai.providers)) return null;
	for (const provider of ai.providers) {
		// A model name is not a credential boundary. Never forward a DeepSeek key
		// to another provider, even when a staging allowlist repeats the model ID.
		if (provider?.id !== 'deepseek' || !Array.isArray(provider.models)) continue;
		if (provider.models.includes(DEEPSEEK_MODEL)) return provider.id;
	}
	return null;
}

async function resolveAiEligibility(ctx) {
	const config = await getCapabilityConfig(ctx);
	if (config.kind === 'blocked')
		return { blocked: { reason: config.reason, detail: config.detail } };
	if (config.kind === 'fail') return { fail: { reason: config.reason, detail: config.detail } };
	const providerId = findDeepSeekProvider(config.data.ai);
	if (!providerId)
		return {
			blocked: {
				reason: 'deepseek-1214-not-configured',
				detail: `Staging must advertise ${DEEPSEEK_MODEL} under provider deepseek. No fallback was attempted.`
			}
		};
	const apiKey = envValue(ctx.env, STAGING_ENV.aiApiKey);
	if (!apiKey || apiKey.length < 8)
		return {
			blocked: {
				reason: 'ai-key-not-provided',
				detail: `Set ${STAGING_ENV.aiApiKey} to the staging DeepSeek BYOK key (value is never printed).`
			}
		};
	if (envValue(ctx.env, STAGING_ENV.enableLiveAi) !== 'true')
		return {
			blocked: {
				reason: 'live-ai-not-opted-in',
				detail: `Set ${STAGING_ENV.enableLiveAi}=true to allow explicitly opted-in staging AI requests; no paid call was made.`
			}
		};
	return { providerId, apiKey, capabilityToken: config.token };
}

function chatPayload(providerId, apiKey) {
	return {
		provider: providerId,
		model: DEEPSEEK_MODEL,
		apiKey,
		messages: [{ role: 'user', content: 'Reply with the single word PONG.' }]
	};
}

function ndjsonEventFromLine(line) {
	if (!line.trim()) return null;
	const parsed = safeJsonParse(line);
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { type: 'invalid' };
	if (parsed.type === 'text')
		return { type: 'text', text: typeof parsed.text === 'string' ? parsed.text : '' };
	if (parsed.type === 'done') return { type: 'done' };
	if (parsed.type === 'error') return { type: 'error' };
	return { type: 'invalid' };
}

async function checkAiStream(ctx) {
	const id = 'ai-deepseek-1214-stream';
	const title = `AI streaming valid response (${DEEPSEEK_MODEL})`;
	const eligible = await resolveAiEligibility(ctx);
	if (eligible.blocked)
		return blockedCase(id, title, eligible.blocked.reason, eligible.blocked.detail);
	if (eligible.fail)
		return makeCase(id, title, 'FAIL', eligible.fail.reason, [], eligible.fail.detail);
	try {
		const opened = await ctx.http.open('/api/ai/chat', {
			method: 'POST',
			headers: {
				origin: ctx.config.baseUrl,
				authorization: `Bearer ${eligible.capabilityToken}`,
				'content-type': 'application/json',
				accept: 'application/x-ndjson'
			},
			body: chatPayload(eligible.providerId, eligible.apiKey)
		});
		if (opened.status === 404) {
			await opened.response.body?.cancel().catch(() => undefined);
			return blockedCase(
				id,
				title,
				'ai-disabled',
				'Staging /api/ai/chat returned 404; AI is not enabled.'
			);
		}
		const checks = [
			makeCheck('chat-http-200', opened.status === 200, `chat returned HTTP ${opened.status}`),
			makeCheck(
				'chat-ndjson-content-type',
				(opened.headers.get('content-type') ?? '').toLowerCase().startsWith('application/x-ndjson'),
				'chat response content type is application/x-ndjson'
			)
		];
		if (opened.status !== 200) {
			await opened.response.body?.cancel().catch(() => undefined);
			return caseFromChecks(id, title, checks);
		}
		const reader = opened.response.body?.getReader();
		if (!reader)
			return caseFromChecks(id, title, [
				...checks,
				makeCheck('chat-readable-stream', false, 'response body is not readable')
			]);
		const decoder = new TextDecoder();
		let buffer = '';
		let bytes = 0;
		let text = '';
		let textEvents = 0;
		let done = false;
		let errorEvent = false;
		let invalidEvent = false;
		let tooLarge = false;
		try {
			while (true) {
				const { done: finished, value } = await reader.read();
				if (finished) break;
				bytes += value.byteLength;
				if (bytes > 256_000) {
					tooLarge = true;
					await reader.cancel().catch(() => undefined);
					break;
				}
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';
				for (const line of lines) {
					const event = ndjsonEventFromLine(line);
					if (!event) continue;
					if (event.type === 'text') {
						textEvents += 1;
						text += event.text;
					} else if (event.type === 'done') done = true;
					else if (event.type === 'error') errorEvent = true;
					else invalidEvent = true;
				}
			}
			buffer += decoder.decode();
			if (buffer.trim()) {
				const event = ndjsonEventFromLine(buffer);
				if (event?.type === 'text') {
					textEvents += 1;
					text += event.text;
				} else if (event?.type === 'done') done = true;
				else if (event?.type === 'error') errorEvent = true;
				else if (event) invalidEvent = true;
			}
		} finally {
			try {
				reader.releaseLock();
			} catch {
				// Reader already released.
			}
		}
		checks.push(
			makeCheck(
				'chat-text-received',
				textEvents > 0 && text.length > 0,
				`received text events=${textEvents > 0} chars=${text.length}`
			)
		);
		checks.push(makeCheck('chat-done-received', done, `done event received=${done}`));
		checks.push(
			makeCheck('chat-no-error-event', !errorEvent, `generic error event received=${errorEvent}`)
		);
		checks.push(
			makeCheck('chat-no-invalid-event', !invalidEvent, 'all NDJSON events had valid shape')
		);
		checks.push(
			makeCheck(
				'chat-response-bounded',
				!tooLarge,
				'stream stayed within the bounded response limit'
			)
		);
		checks.push(
			makeCheck(
				'chat-no-key-echo',
				!text.includes(eligible.apiKey),
				'response text did not echo the supplied key'
			)
		);
		return caseFromChecks(id, title, checks, {
			detail:
				'Generated text is inspected in memory only and never printed; only the approved DeepSeek 1214 model was requested.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkAiStop(ctx) {
	const id = 'ai-deepseek-1214-stop';
	const title = `AI streaming stop/cancel (${DEEPSEEK_MODEL})`;
	const eligible = await resolveAiEligibility(ctx);
	if (eligible.blocked)
		return blockedCase(id, title, eligible.blocked.reason, eligible.blocked.detail);
	if (eligible.fail)
		return makeCase(id, title, 'FAIL', eligible.fail.reason, [], eligible.fail.detail);
	try {
		const controller = new AbortController();
		const opened = await ctx.http.open('/api/ai/chat', {
			method: 'POST',
			headers: {
				origin: ctx.config.baseUrl,
				authorization: `Bearer ${eligible.capabilityToken}`,
				'content-type': 'application/json',
				accept: 'application/x-ndjson'
			},
			body: chatPayload(eligible.providerId, eligible.apiKey),
			signal: controller.signal
		});
		if (opened.status === 404) {
			await opened.response.body?.cancel().catch(() => undefined);
			return blockedCase(
				id,
				title,
				'ai-disabled',
				'Staging /api/ai/chat returned 404; AI is not enabled.'
			);
		}
		const checks = [
			makeCheck(
				'stop-http-200',
				opened.status === 200,
				`stop probe chat returned HTTP ${opened.status}`
			)
		];
		if (opened.status !== 200) {
			await opened.response.body?.cancel().catch(() => undefined);
			return caseFromChecks(id, title, checks);
		}
		const reader = opened.response.body?.getReader();
		if (!reader)
			return caseFromChecks(id, title, [
				...checks,
				makeCheck('stop-readable-stream', false, 'response body is not readable')
			]);
		const decoder = new TextDecoder();
		let buffer = '';
		let text = '';
		let textChars = 0;
		let bytes = 0;
		let tooLarge = false;
		let firstText = false;
		let aborted = false;
		let stopStarted = 0;
		let stopDuration = 0;
		const started = Date.now();
		try {
			while (Date.now() - started < ctx.config.timeoutMs) {
				const { done, value } = await reader.read();
				if (done) break;
				bytes += value.byteLength;
				if (bytes > 256_000) {
					tooLarge = true;
					stopStarted = Date.now();
					controller.abort();
					aborted = controller.signal.aborted;
					await reader.cancel().catch(() => undefined);
					stopDuration = Date.now() - stopStarted;
					break;
				}
				buffer += decoder.decode(value, { stream: true });
				const lines = buffer.split('\n');
				buffer = lines.pop() ?? '';
				let stopNow = false;
				for (const line of lines) {
					const event = ndjsonEventFromLine(line);
					if (event?.type === 'text' && event.text) {
						text += event.text.slice(0, 256);
						textChars += event.text.length;
						if (!firstText) {
							firstText = true;
							stopNow = true;
							break;
						}
					}
				}
				if (stopNow) {
					stopStarted = Date.now();
					controller.abort();
					aborted = controller.signal.aborted;
					await reader.cancel().catch(() => undefined);
					stopDuration = Date.now() - stopStarted;
					break;
				}
			}
		} catch (cause) {
			if (controller.signal.aborted || cause?.name === 'AbortError') {
				aborted = controller.signal.aborted;
				stopDuration = stopStarted ? Date.now() - stopStarted : 0;
			} else {
				throw cause;
			}
		} finally {
			try {
				reader.releaseLock();
			} catch {
				// Reader already released.
			}
		}
		checks.push(
			makeCheck(
				'stop-after-first-text',
				firstText && textChars > 0,
				`stopped after first streamed text=${firstText} (received chars=${textChars})`
			)
		);
		checks.push(
			makeCheck(
				'stop-aborted-cleanly',
				aborted && stopDuration <= Math.max(1000, Math.min(ctx.config.timeoutMs, 5000)),
				`client abort issued=${aborted}, cancel settled in ${stopDuration} ms`
			)
		);
		checks.push(
			makeCheck(
				'stop-response-bounded',
				!tooLarge,
				'stop probe stream stayed within the bounded response limit'
			)
		);
		checks.push(
			makeCheck(
				'stop-no-key-echo',
				!text.includes(eligible.apiKey),
				'stop probe did not expose the supplied key'
			)
		);
		return caseFromChecks(id, title, checks, {
			detail:
				'Provider text is never printed; abort is issued after the first text event without retrying.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkMcpServerStatus(ctx) {
	const id = 'mcp-server-discovery-status';
	const title = 'MCP server discovery and read-only status';
	const token = envValue(ctx.env, EXISTING_SECRET_ENV.mcpServerToken);
	if (!token || token.length < 32)
		return blockedCase(
			id,
			title,
			'mcp-server-token-missing',
			`Set ${EXISTING_SECRET_ENV.mcpServerToken} to the staging MCP server bearer token (at least 32 chars).`
		);
	try {
		const result = await withStagingMcpClient(
			{
				baseUrl: ctx.config.baseUrl,
				path: '/api/mcp/server',
				headers: { Authorization: `Bearer ${token}` },
				timeoutMs: ctx.config.timeoutMs,
				maxResponseBytes: ctx.config.maxResponseBytes,
				fetchImpl: ctx.fetchImpl
			},
			async (client) => {
				const listed = await client.listTools(
					{},
					{ timeout: Math.min(ctx.config.timeoutMs, 15_000) }
				);
				const tools = Array.isArray(listed?.tools) ? listed.tools : [];
				const statusTool = tools.find((tool) => tool?.name === MCP_STATUS_TOOL);
				const call = await client.callTool(
					{ name: MCP_STATUS_TOOL, arguments: {} },
					CallToolResultSchema,
					{ timeout: Math.min(ctx.config.timeoutMs, 15_000) }
				);
				return { tools, statusTool, call };
			}
		);
		const checks = [
			makeCheck(
				'mcp-server-tools-count',
				result.tools.length === 1,
				`advertised tool count=${result.tools.length}`
			),
			makeCheck(
				'mcp-server-only-starter-status',
				Boolean(result.statusTool) && result.tools.length === 1,
				`starter_status advertised=${Boolean(result.statusTool)}`
			),
			makeCheck(
				'mcp-server-read-only-annotation',
				result.statusTool?.annotations?.readOnlyHint === true,
				`starter_status readOnlyHint=${result.statusTool?.annotations?.readOnlyHint === true}`
			)
		];
		const content = Array.isArray(result.call?.content) ? result.call.content : [];
		const textItem = content.find((item) => item?.type === 'text' && typeof item.text === 'string');
		const parsed = safeJsonParse(textItem?.text ?? '');
		checks.push(
			makeCheck(
				'mcp-server-status-result',
				result.call?.isError !== true &&
					parsed &&
					typeof parsed === 'object' &&
					typeof parsed.name === 'string' &&
					typeof parsed.version === 'string' &&
					parsed.backend === 'convex',
				'starter_status returned name, version and backend=convex without tool error'
			)
		);
		checks.push(
			makeCheck(
				'mcp-server-no-token-echo',
				!(textItem?.text ?? '').includes(token),
				'status payload did not echo the MCP server token'
			)
		);
		const unauthorized = await ctx.http.request('/api/mcp/server', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				'mcp-protocol-version': '2025-11-25'
			},
			body: {}
		});
		checks.push(
			makeCheck(
				'mcp-server-unauthorized-rejected',
				unauthorized.status === 401,
				`unauthenticated MCP status request rejected=${unauthorized.status === 401} (HTTP ${unauthorized.status})`
			)
		);
		return caseFromChecks(id, title, checks, {
			detail:
				'Official MCP SDK client discovered only starter_status and called the read-only tool; no other tool was executed.'
		});
	} catch (error) {
		const summary = safeErrorSummary(error);
		if (/404/.test(summary))
			return blockedCase(
				id,
				title,
				'mcp-server-disabled',
				`Staging /api/mcp/server is unavailable (${summary}); enable the MCP server prerequisite.`
			);
		return makeCase(id, title, 'FAIL', 'request-failed', [], `Request failed: ${summary}.`);
	}
}

async function resolveMcpToolsEligibility(ctx) {
	const config = await getCapabilityConfig(ctx);
	if (config.kind === 'blocked')
		return { blocked: { reason: config.reason, detail: config.detail } };
	if (config.kind === 'fail') return { fail: { reason: config.reason, detail: config.detail } };
	const mcp = config.data.mcp;
	if (!mcp || mcp.enabled !== true || !Array.isArray(mcp.servers) || mcp.servers.length === 0)
		return {
			blocked: {
				reason: 'mcp-client-not-configured',
				detail: 'Staging MCP client is disabled or exposes no configured server aliases.'
			}
		};
	const aliases = mcp.servers
		.map((server) => server?.alias)
		.filter((alias) => typeof alias === 'string');
	const requestedAlias = envValue(ctx.env, STAGING_ENV.mcpAlias);
	let alias;
	if (requestedAlias) {
		alias = requestedAlias;
		if (!aliases.includes(alias))
			return {
				blocked: {
					reason: 'mcp-alias-not-configured',
					detail: `Configured ${STAGING_ENV.mcpAlias} is not among staging MCP server aliases.`
				}
			};
	} else if (aliases.length === 1) {
		alias = aliases[0];
	} else {
		return {
			blocked: {
				reason: 'mcp-alias-not-selected',
				detail: `Set ${STAGING_ENV.mcpAlias} to one of the staged MCP aliases.`
			}
		};
	}
	const remoteToken = envValue(ctx.env, STAGING_ENV.mcpRemoteToken);
	if (!remoteToken || remoteToken.length < 8)
		return {
			blocked: {
				reason: 'mcp-remote-token-missing',
				detail: `Set ${STAGING_ENV.mcpRemoteToken} to the staging remote MCP credential (value is never printed).`
			}
		};
	return { alias, remoteToken, capabilityToken: config.token };
}

async function checkMcpToolsList(ctx) {
	const id = 'mcp-tools-list';
	const title = 'MCP discovery list (allowlisted tools only)';
	const eligible = await resolveMcpToolsEligibility(ctx);
	if (eligible.blocked)
		return blockedCase(id, title, eligible.blocked.reason, eligible.blocked.detail);
	if (eligible.fail)
		return makeCase(id, title, 'FAIL', eligible.fail.reason, [], eligible.fail.detail);
	try {
		const result = await ctx.http.request('/api/mcp/tools', {
			method: 'POST',
			headers: {
				origin: ctx.config.baseUrl,
				authorization: `Bearer ${eligible.capabilityToken}`,
				'content-type': 'application/json',
				accept: 'application/json'
			},
			body: { action: 'list', alias: eligible.alias, token: eligible.remoteToken }
		});
		if (result.status === 404)
			return blockedCase(
				id,
				title,
				'mcp-client-disabled',
				'Staging /api/mcp/tools returned 404; MCP client is not enabled.'
			);
		const tools = Array.isArray(result.json) ? result.json : null;
		const names = tools?.map((tool) => safeToolLabel(tool?.name)).filter(Boolean) ?? [];
		const checks = [
			makeCheck('mcp-list-http', result.status === 200, `MCP list returned HTTP ${result.status}`),
			makeCheck(
				'mcp-list-shape',
				Boolean(tools) && tools.length <= 128,
				`MCP list returned array=${Boolean(tools)} count=${tools?.length ?? 0}`
			),
			makeCheck(
				'mcp-list-no-secret-echo',
				!result.text.includes(eligible.remoteToken) &&
					!result.text.includes(eligible.capabilityToken),
				'MCP list response did not echo supplied credentials'
			)
		];
		if (tools && tools.length) {
			ctx.mcpDiscovery = {
				alias: eligible.alias,
				remoteToken: eligible.remoteToken,
				capabilityToken: eligible.capabilityToken,
				names
			};
		}
		return caseFromChecks(id, title, checks, {
			detail: tools
				? `Alias ${safeAliasLabel(eligible.alias)} advertised ${tools.length} allowlisted tool(s): ${names.join(', ') || 'none'}. Descriptions and schemas were not recorded.`
				: 'No tool list was recorded.'
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

async function checkMcpToolsSafeRead(ctx) {
	const id = 'mcp-tools-safe-read';
	const title = 'MCP allowlisted read-only safe tool call';
	const discovery = ctx.mcpDiscovery;
	if (!discovery)
		return blockedCase(
			id,
			title,
			'mcp-discovery-unavailable',
			'Requires a successful mcp-tools-list discovery in this run; no execute request was sent.'
		);
	const safeToolRaw = envValue(ctx.env, STAGING_ENV.mcpSafeTool);
	if (!safeToolRaw)
		return blockedCase(
			id,
			title,
			'safe-tool-not-configured',
			`Set ${STAGING_ENV.mcpSafeTool} to an allowlisted read-only tool name; no execute request was sent.`
		);
	if (!isSafeReadToolName(safeToolRaw))
		return blockedCase(
			id,
			title,
			'safe-tool-not-read-only',
			'Configured safe tool name did not pass the read-only name guard; no execute request was sent.'
		);
	if (!discovery.names.includes(safeToolRaw))
		return blockedCase(
			id,
			title,
			'safe-tool-not-allowlisted',
			'Configured safe tool is not in the staging allowlisted discovery result; no execute request was sent.'
		);
	if (envValue(ctx.env, STAGING_ENV.enableLiveMcpRead) !== 'true')
		return blockedCase(
			id,
			title,
			'live-mcp-read-not-opted-in',
			`Set ${STAGING_ENV.enableLiveMcpRead}=true to allow explicitly opted-in read-only staging tool execution; no execute request was sent.`
		);
	try {
		const result = await ctx.http.request('/api/mcp/tools', {
			method: 'POST',
			headers: {
				origin: ctx.config.baseUrl,
				authorization: `Bearer ${discovery.capabilityToken}`,
				'content-type': 'application/json',
				accept: 'application/json'
			},
			body: {
				action: 'execute',
				alias: discovery.alias,
				token: discovery.remoteToken,
				tool: safeToolRaw,
				arguments: {},
				confirmed: true
			}
		});
		if (result.status === 404)
			return blockedCase(
				id,
				title,
				'mcp-client-disabled',
				'Staging /api/mcp/tools returned 404; MCP client is not enabled.'
			);
		const content = Array.isArray(result.json?.content) ? result.json.content : null;
		const checks = [
			makeCheck(
				'mcp-read-http',
				result.status === 200,
				`safe read tool returned HTTP ${result.status}`
			),
			makeCheck(
				'mcp-read-result-shape',
				Boolean(content) && content.length > 0,
				'safe read tool returned bounded content items'
			),
			makeCheck(
				'mcp-read-no-tool-error',
				result.json?.isError !== true,
				'safe read tool result did not report isError'
			),
			makeCheck(
				'mcp-read-no-secret-echo',
				!result.text.includes(discovery.remoteToken) &&
					!result.text.includes(discovery.capabilityToken),
				'safe read tool result did not echo supplied credentials'
			)
		];
		return caseFromChecks(id, title, checks, {
			detail: `Only allowlisted read-only tool ${safeToolRaw} on alias ${safeAliasLabel(discovery.alias)} was executed with empty arguments; no mutation tool was called and no automatic retry is performed.`
		});
	} catch (error) {
		return makeCase(
			id,
			title,
			'FAIL',
			'request-failed',
			[],
			`Request failed: ${safeErrorSummary(error)}.`
		);
	}
}

export function computeExitCode(cases) {
	if (!Array.isArray(cases) || cases.length === 0) return EXIT.UNTESTED;
	if (cases.some((item) => item?.status === 'FAIL')) return EXIT.FAIL;
	if (cases.some((item) => item?.status === 'BLOCKED')) return EXIT.BLOCKED;
	if (cases.some((item) => item?.status === 'UNTESTED')) return EXIT.UNTESTED;
	if (cases.every((item) => item?.status === 'PASS')) return EXIT.PASS;
	return EXIT.UNTESTED;
}

const LIMITATIONS = Object.freeze([
	'Live staging requires explicit STAGING_BASE_URL and exact STAGING_ALLOWED_ORIGINS; there is no production fallback.',
	'OAuth A/B checks use two dedicated staging session cookies provided only through environment references; interactive provider consent is a manual prerequisite.',
	'Convex public status is read-only. Private-note isolation is never mutation-tested against staging; --fixture provides a local synthetic notes-behavior check only.',
	'Live AI requires provider deepseek with exact model deepseek-v4.1-flash:1214, STAGING_AI_API_KEY and STAGING_ENABLE_LIVE_AI=true. The stock app has no such adapter. No fallback provider is used.',
	'Live MCP tool execution requires explicit STAGING_MCP_SAFE_TOOL and STAGING_ENABLE_LIVE_MCP_READ=true; the runner refuses mutation-like tool names and never expands the runtime allowlist.',
	'Fixture results are local runner/transport validation over loopback HTTP and the official MCP SDK; they are not live staging or production evidence.'
]);

export async function runStagingAcceptance(config, env = {}, deps = {}) {
	const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
	const evidenceKind = config.mode === 'fixture-local' ? 'fixture-local' : 'live-staging';
	const http = createStagingHttpClient({
		baseUrl: config.baseUrl,
		timeoutMs: config.timeoutMs,
		maxResponseBytes: config.maxResponseBytes,
		fetchImpl
	});
	const convexHttp = config.convexUrl
		? createStagingHttpClient({
				baseUrl: config.convexUrl,
				timeoutMs: config.timeoutMs,
				maxResponseBytes: config.maxResponseBytes,
				fetchImpl
			})
		: null;
	const ctx = {
		config,
		env,
		fetchImpl,
		http,
		convexHttp,
		capabilityConfigPromise: null,
		mcpDiscovery: null
	};
	const cases = [];
	cases.push(await checkOAuthLogin(ctx));
	cases.push(await checkOAuthAbSessions(ctx));
	cases.push(await checkOAuthRefresh(ctx));
	cases.push(await checkOAuthLogout(ctx));
	cases.push(await checkConvexPublicStatus(ctx));
	cases.push(await checkConvexIsolation(ctx));
	cases.push(await checkAiStream(ctx));
	cases.push(await checkAiStop(ctx));
	cases.push(await checkMcpServerStatus(ctx));
	cases.push(await checkMcpToolsList(ctx));
	cases.push(await checkMcpToolsSafeRead(ctx));
	const summary = {
		pass: cases.filter((item) => item.status === 'PASS').length,
		fail: cases.filter((item) => item.status === 'FAIL').length,
		blocked: cases.filter((item) => item.status === 'BLOCKED').length,
		untested: cases.filter((item) => item.status === 'UNTESTED').length,
		total: cases.length
	};
	const exitCode = computeExitCode(cases);
	return {
		schema: 'staging-acceptance/v1',
		generatedAt: new Date().toISOString(),
		mode: config.mode,
		evidenceKind,
		liveClaim: config.mode === 'live-staging',
		build: config.build,
		authProfile: config.authProfile,
		target: {
			origin: config.mode === 'fixture-local' ? 'fixture-loopback' : config.baseUrl,
			allowlistMatch: config.mode === 'fixture-local' ? 'fixture-loopback' : 'exact',
			convexConfigured: Boolean(config.convexUrl),
			convexOrigin:
				config.mode === 'fixture-local' ? 'fixture-loopback' : (config.convexUrl ?? null)
		},
		configuredEnvNames: config.configuredEnvNames ?? [],
		cases,
		summary,
		exitCode,
		limitations: [...LIMITATIONS]
	};
}

export function formatStagingReport(report) {
	const lines = [
		`Staging acceptance (mode=${report.mode}, evidence=${report.evidenceKind}, liveClaim=${report.liveClaim ? 'yes' : 'no'})`,
		`  target   ${report.target?.origin ?? 'unknown'} (allowlist=${report.target?.allowlistMatch ?? 'unknown'})`,
		`  convex   ${report.target?.convexOrigin ?? 'not configured'}`,
		`  profile  ${report.authProfile}`,
		`  build    ${report.build}`
	];
	if (report.configuredEnvNames?.length)
		lines.push(`  env names ${report.configuredEnvNames.join(', ')} (names only; values redacted)`);
	lines.push('Cases:');
	for (const item of report.cases ?? []) {
		const reason = item.reason ? ` [${item.reason}]` : '';
		lines.push(`  [${item.status}] ${item.id}${reason} — ${item.title}`);
		if (item.detail) lines.push(`      ${item.detail}`);
		for (const check of item.checks ?? []) {
			lines.push(
				`      - ${check.pass ? 'ok' : 'failed'} ${check.id}${check.detail ? `: ${check.detail}` : ''}`
			);
		}
	}
	lines.push(
		`Summary: PASS ${report.summary?.pass ?? 0}, FAIL ${report.summary?.fail ?? 0}, BLOCKED ${report.summary?.blocked ?? 0}, UNTESTED ${report.summary?.untested ?? 0} (total ${report.summary?.total ?? 0})`,
		`Result: ${statusLabelForExit(report.exitCode)} (exit ${report.exitCode})`
	);
	return lines.join('\n');
}

export function statusLabelForExit(code) {
	switch (code) {
		case EXIT.PASS:
			return 'PASS';
		case EXIT.FAIL:
			return 'FAIL';
		case EXIT.BLOCKED:
			return 'BLOCKED';
		case EXIT.INVALID_CONFIG:
			return 'UNTESTED_INVALID_CONFIG';
		case EXIT.NO_TARGET:
			return 'UNTESTED_NO_TARGET';
		default:
			return 'UNTESTED';
	}
}

export function parseStagingReport(input) {
	let value = input;
	if (typeof input === 'string') {
		try {
			value = JSON.parse(input);
		} catch {
			throw new Error('Report is not valid JSON.');
		}
	}
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw new Error('Report must be an object.');
	if (value.schema !== 'staging-acceptance/v1') throw new Error('Unsupported report schema.');
	if (!['live-staging', 'fixture-local'].includes(value.mode))
		throw new Error('Unknown report mode.');
	if (value.evidenceKind !== (value.mode === 'fixture-local' ? 'fixture-local' : 'live-staging'))
		throw new Error('Report evidence kind does not match mode.');
	if (value.liveClaim !== (value.mode === 'live-staging'))
		throw new Error('Report liveClaim does not match mode.');
	if (!Array.isArray(value.cases) || value.cases.length === 0)
		throw new Error('Report has no cases.');
	const cases = [];
	for (const item of value.cases) {
		if (!item || typeof item !== 'object' || Array.isArray(item))
			throw new Error('Report case is invalid.');
		if (typeof item.id !== 'string' || !item.id) throw new Error('Report case id is missing.');
		if (!STATUSES.includes(item.status)) throw new Error('Report case status is invalid.');
		if (!Array.isArray(item.checks)) throw new Error('Report case checks are invalid.');
		for (const check of item.checks) {
			if (!check || typeof check.id !== 'string' || typeof check.pass !== 'boolean')
				throw new Error('Report check is invalid.');
		}
		if (item.status === 'PASS' && item.checks.some((check) => !check.pass))
			throw new Error('Report PASS case has failed checks.');
		cases.push(item);
	}
	const summary = value.summary;
	if (!summary || typeof summary !== 'object') throw new Error('Report summary is missing.');
	const expected = {
		pass: cases.filter((item) => item.status === 'PASS').length,
		fail: cases.filter((item) => item.status === 'FAIL').length,
		blocked: cases.filter((item) => item.status === 'BLOCKED').length,
		untested: cases.filter((item) => item.status === 'UNTESTED').length,
		total: cases.length
	};
	for (const key of Object.keys(expected)) {
		if (summary[key] !== expected[key])
			throw new Error('Report summary counts do not match cases.');
	}
	const expectedExit = computeExitCode(cases);
	if (value.exitCode !== expectedExit)
		throw new Error('Report exitCode does not match case statuses.');
	return value;
}

export function formatCliConfigError(error) {
	const message = error instanceof Error ? error.message : 'invalid configuration';
	const code = error instanceof StagingConfigError ? error.code : 'invalid-config';
	return `UNTESTED: ${code === 'no-target' ? 'no target' : 'invalid config'}: ${message}`;
}

export function reportHash(report) {
	return createHash('sha256').update(JSON.stringify(report)).digest('hex').slice(0, 16);
}

export { USAGE };
