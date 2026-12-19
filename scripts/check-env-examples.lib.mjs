/* eslint-disable @typescript-eslint/ban-ts-comment -- plain JS helper checked through its typed test contract */
// @ts-nocheck -- validated by ESLint, Prettier and the fixture contract tests.
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

export const BASE_WEB_EXAMPLE_FILES = Object.freeze(['.env.example', '.env.vercel.example']);

const STAGING_KEYS = [
	'STAGING_BASE_URL',
	'STAGING_ALLOWED_ORIGINS',
	'STAGING_CONVEX_URL',
	'STAGING_AUTH_PROFILE',
	'STAGING_AUTH_COOKIE_A',
	'STAGING_AUTH_COOKIE_B',
	'STAGING_NOTES_MARKER_A',
	'STAGING_NOTES_MARKER_B',
	'STAGING_ENABLE_LIVE_AI',
	'STAGING_AI_API_KEY',
	'STAGING_ENABLE_LIVE_MCP_READ',
	'STAGING_MCP_ALIAS',
	'STAGING_MCP_REMOTE_TOKEN',
	'STAGING_MCP_SAFE_TOOL',
	'STAGING_TIMEOUT_MS',
	'STAGING_MAX_RESPONSE_BYTES',
	'STAGING_BUILD'
];

const DEVICE_KEYS = [
	'DEVICE_ACCEPTANCE_ENDPOINT',
	'DEVICE_ACCEPTANCE_STAGING_URL',
	'DEVICE_ACCEPTANCE_ALLOWED_ORIGINS',
	'DEVICE_ACCEPTANCE_DEVICE_TAG',
	'DEVICE_ACCEPTANCE_PLATFORM',
	'DEVICE_ACCEPTANCE_BUILD',
	'DEVICE_ACCEPTANCE_EVIDENCE_DIR',
	'DEVICE_ACCEPTANCE_TIMEOUT_MS'
];

// Platform, runtime and CLI variables actually consumed by this repository.
// Application variables are discovered from src/env.ts and need no entry here.
export const PLATFORM_ALLOWLIST = Object.freeze(
	new Set([
		// SvelteKit adapters, Node server, Docker, Vite and hosting guards
		'DEPLOY_TARGET',
		'ORIGIN',
		'PORT',
		'HOST',
		'SHUTDOWN_TIMEOUT',
		'NODE_ENV',
		'PROJECT_ENV',
		'VERCEL_ENV',
		'CONVEX_DEPLOYMENT',
		'CONVEX_DEPLOY_KEY',
		'CONVEX_EXPECTED_DEPLOYMENT',
		'CONVEX_PRODUCTION_DEPLOYMENT',
		'CONVEX_CLOUD_URL',
		'CONVEX_SITE_URL',
		'RUST_BIND',
		'GOOGLE_APPLICATION_CREDENTIALS',
		'CLOUDFLARE_VITE_FORCE_LOCAL',
		'CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV',
		'WRANGLER_SEND_METRICS',
		// CI, GitHub Actions and runner environment
		'CI',
		'GITHUB_ACTIONS',
		'GITHUB_EVENT_NAME',
		'GITHUB_EVENT_PATH',
		'GITHUB_SHA',
		'GITHUB_REPOSITORY',
		'RUNNER_TEMP',
		'RUNNER_TOOL_CACHE',
		'RUNNER_OS',
		'RUNNER_ARCH',
		'GH_TOKEN',
		'RUN_STAGING_ACCEPTANCE',
		'RUN_DEVICE_ACCEPTANCE',
		// Staging and device acceptance CLI runners
		...STAGING_KEYS,
		...DEVICE_KEYS,
		'BROWSERSTACK_USERNAME',
		'BROWSERSTACK_ACCESS_KEY',
		'SAUCE_USERNAME',
		'SAUCE_ACCESS_KEY',
		'LAMBDA_USERNAME',
		'LAMBDA_ACCESS_KEY',
		'DEVICE_FARM_URL',
		'DEVICE_FARM_TOKEN',
		// Shared store integration and Redis bridge fixtures
		'REDIS_URL',
		'SHARED_STORE_REDIS_URL',
		'BRIDGE_HOST',
		'BRIDGE_PORT',
		'BRIDGE_TOKEN',
		// Load, performance, visual CI, quality report and Rust smoke CLIs
		'LOAD_SMOKE_BASE_URL',
		'LOAD_SMOKE_CONCURRENCY',
		'LOAD_SMOKE_REQUESTS',
		'LOAD_SMOKE_TIMEOUT_MS',
		'LOAD_SMOKE_P95_MS',
		'LOAD_SMOKE_MAX_ERROR_RATE',
		'LOAD_SMOKE_PATHS',
		'PERF_BUDGET_LANDING_KIB',
		'PERF_BUDGET_DASHBOARD_KIB',
		'PERF_LHCI_ORIGIN',
		'PERF_LHCI_RUNS',
		'VISUAL_BASE_URL',
		'VISUAL_BASELINE_DIR',
		'VISUAL_ARTIFACT_DIR',
		'VISUAL_MAX_DIFF_RATIO',
		'VISUAL_COLOR_THRESHOLD',
		'VISUAL_CI_ARTIFACT_DIR',
		'VISUAL_CI_APPROVALS',
		'VISUAL_CI_MAX_DIFF_RATIO',
		'VISUAL_CI_COLOR_THRESHOLD',
		'VISUAL_CI_WORK_ROOT',
		'VISUAL_CI_REPO',
		'QUALITY_REPORT_PLAYWRIGHT_JSON',
		'QUALITY_REPORT_BASE_PLAYWRIGHT_JSON',
		'QUALITY_REPORT_PERF_JSON',
		'QUALITY_REPORT_BASE_PERF_JSON',
		'QUALITY_REPORT_VISUAL_CI_JSON',
		'QUALITY_REPORT_SKIP_ALLOWLIST',
		'QUALITY_REPORT_ARTIFACT_DIR',
		'PLAYWRIGHT_BROWSERS_PATH',
		'PLAYWRIGHT_CHROME_PATH',
		'PLAYWRIGHT_BASE_URL',
		'PLAYWRIGHT_JSON_OUTPUT_NAME',
		'STARTER_SMOKE_CONVEX_URL',
		'CARGO_TARGET_DIR'
	])
);

const OFFICIAL = Object.freeze({
	googleAuth: {
		name: 'Google OAuth clients',
		domains: [
			'console.cloud.google.com',
			'developers.google.com',
			'support.google.com',
			'accounts.google.com',
			'cloud.google.com'
		]
	},
	workos: { name: 'WorkOS', domains: ['workos.com'] },
	nodeCrypto: {
		name: 'Node.js crypto or SvelteKit secrets',
		domains: ['nodejs.org', 'svelte.dev', 'kit.svelte.dev']
	},
	googleVerification: {
		name: 'Google Search Console verification',
		domains: ['support.google.com', 'search.google.com', 'developers.google.com']
	},
	bingVerification: { name: 'Bing Webmaster Tools', domains: ['bing.com'] },
	posthog: { name: 'PostHog', domains: ['posthog.com'] },
	doku: { name: 'DOKU', domains: ['doku.com'] },
	resend: { name: 'Resend', domains: ['resend.com'] },
	cloudflare: { name: 'Cloudflare', domains: ['cloudflare.com'] },
	sharedStore: {
		name: 'Redis/Valkey HTTP REST store',
		domains: ['redis.io', 'valkey.io', 'upstash.com']
	},
	convex: { name: 'Convex', domains: ['convex.dev'] },
	deepseek: { name: 'DeepSeek API', domains: ['deepseek.com'] },
	mcp: { name: 'MCP provider', domains: ['modelcontextprotocol.io', 'composio.dev'] },
	cookie: {
		name: 'HTTP cookie reference',
		domains: ['developer.mozilla.org', 'svelte.dev', 'nodejs.org', 'google.com', 'workos.com']
	},
	deviceFarm: {
		name: 'Device farm provider',
		domains: ['browserstack.com', 'saucelabs.com', 'lambdatest.com', 'w3.org']
	},
	browserstack: { name: 'BrowserStack', domains: ['browserstack.com'] },
	saucelabs: { name: 'Sauce Labs', domains: ['saucelabs.com'] },
	lambdatest: { name: 'LambdaTest', domains: ['lambdatest.com'] },
	github: { name: 'GitHub tokens', domains: ['github.com', 'docs.github.com'] }
});

// Every credential ID/token/secret/key/verification field must stay empty in
// examples and its adjacent comment block must document an official HTTPS link,
// a synthetic prefix/format hint (or opaque/no-fixed-prefix wording), and scope.
// AUTH_* entries serve both Google and WorkOS and therefore require both links.
export const CREDENTIAL_RULES = Object.freeze({
	AUTH_CLIENT_ID: { services: [OFFICIAL.googleAuth, OFFICIAL.workos] },
	AUTH_CLIENT_SECRET: { services: [OFFICIAL.googleAuth, OFFICIAL.workos] },
	AUTH_SESSION_SECRET: { services: [OFFICIAL.nodeCrypto] },
	PUBLIC_GOOGLE_SITE_VERIFICATION: { services: [OFFICIAL.googleVerification] },
	PUBLIC_BING_SITE_VERIFICATION: { services: [OFFICIAL.bingVerification] },
	PUBLIC_POSTHOG_KEY: { services: [OFFICIAL.posthog] },
	DOKU_CLIENT_ID: { services: [OFFICIAL.doku] },
	DOKU_SECRET_KEY: { services: [OFFICIAL.doku] },
	RESEND_API_KEY: { services: [OFFICIAL.resend] },
	CLOUDFLARE_EMAIL_TOKEN: { services: [OFFICIAL.cloudflare] },
	CLOUDFLARE_API_TOKEN: { services: [OFFICIAL.cloudflare] },
	CLOUDFLARE_ACCOUNT_ID: { services: [OFFICIAL.cloudflare] },
	CLOUDFLARE_ZONE_ID: { services: [OFFICIAL.cloudflare] },
	CAPABILITY_ACCESS_TOKEN: { services: [OFFICIAL.nodeCrypto] },
	MCP_SERVER_TOKEN: { services: [OFFICIAL.nodeCrypto] },
	SHARED_STORE_TOKEN: { services: [OFFICIAL.sharedStore] },
	CONVEX_DEPLOY_KEY: { services: [OFFICIAL.convex] },
	STAGING_AUTH_COOKIE_A: { services: [OFFICIAL.cookie] },
	STAGING_AUTH_COOKIE_B: { services: [OFFICIAL.cookie] },
	STAGING_NOTES_MARKER_A: { services: [], linkRequired: false },
	STAGING_NOTES_MARKER_B: { services: [], linkRequired: false },
	STAGING_AI_API_KEY: { services: [OFFICIAL.deepseek] },
	STAGING_MCP_REMOTE_TOKEN: { services: [OFFICIAL.mcp] },
	BRIDGE_TOKEN: { services: [], linkRequired: false },
	DEVICE_FARM_TOKEN: { services: [OFFICIAL.deviceFarm] },
	BROWSERSTACK_USERNAME: { services: [OFFICIAL.browserstack] },
	BROWSERSTACK_ACCESS_KEY: { services: [OFFICIAL.browserstack] },
	SAUCE_USERNAME: { services: [OFFICIAL.saucelabs] },
	SAUCE_ACCESS_KEY: { services: [OFFICIAL.saucelabs] },
	LAMBDA_USERNAME: { services: [OFFICIAL.lambdatest] },
	LAMBDA_ACCESS_KEY: { services: [OFFICIAL.lambdatest] },
	GH_TOKEN: { services: [OFFICIAL.github] }
});

const FORMAT_WORD_HINT =
	/\b(?:prefix|suffix|format|opaque|no[- ]fixed[- ]prefix|starts? with|begins? with|ends? with|base64url|hex|alphanumeric|characters?|chars?|bytes?|digits?|integer|uuid|name=value|pem)\b/i;
const FORMAT_CONCRETE_HINT =
	/(?<![A-Za-z0-9_])(?:phc_|re_|GOCSPX-|BRN-|client_|sk-|sk_|pk_|cfut_|cfat_|AQ\.|AIza|starter-session=|(?:preview|prod|dev|project):[A-Za-z0-9*])|\.googleusercontent\.com/;

const SCOPE_HINT =
	/\b(?:scope|scoped|select|selection|provider|project|deployment|environment|account|zone|region|sandbox|production|staging|preview|dedicated|separate|send-only|read-only|read-write|least|permission|role|match(?:ing)?|only|for the|for your|corresponding|specific|single|domain|website|site|sender|merchant|workos|google|cloudflare|resend|doku|posthog|local|shared|live|operator|client|server|session|cookie|test)\b/i;

export const BOOLEAN_DEFAULTS = Object.freeze(
	new Set([
		'PUBLIC_SEO_INDEXABLE',
		'PUBLIC_PERF_VITALS_DIAGNOSTIC',
		'SECURITY_HSTS_INCLUDE_SUBDOMAINS',
		'STAGING_ENABLE_LIVE_AI',
		'STAGING_ENABLE_LIVE_MCP_READ'
	])
);

export const ENUM_VALUES = Object.freeze({
	AUTH_PROVIDER: ['google', 'workos'],
	AUTH_PROFILE: ['google-oidc', 'better-auth', 'workos'],
	PAYMENT_PROVIDER: ['doku'],
	DOKU_ENVIRONMENT: ['sandbox', 'production'],
	EMAIL_PROVIDER: ['resend', 'cloudflare'],
	CAPABILITY_QUOTA_MODE: ['local', 'shared'],
	MCP_POLICY_MODE: ['read-only', 'read-write', 'strict'],
	MCP_RUNTIME_MODE: ['local', 'shared'],
	SECURITY_CSP_MODE: ['off', 'report-only', 'enforce'],
	PUBLIC_SEO_OAI_SEARCHBOT: ['allow', 'disallow', 'inherit'],
	PUBLIC_SEO_GPTBOT_TRAINING: ['allow', 'disallow', 'inherit'],
	DEPLOY_TARGET: ['vercel', 'cloudflare', 'node'],
	PROJECT_ENV: ['preview', 'staging', 'production'],
	STAGING_AUTH_PROFILE: ['google-oidc', 'better-auth', 'workos'],
	DEVICE_ACCEPTANCE_PLATFORM: ['ios-safari', 'android-chrome']
});

const JSON_RULES = Object.freeze({
	AI_MODELS_JSON: validateAiModelsJson,
	MCP_SERVERS_JSON: validateMcpServersJson
});

const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MCP_ALIAS = /^[a-z][a-z0-9-]{0,39}$/;
const MCP_TOOL = /^[A-Za-z0-9_.:-]{1,128}$/;

function validateAiModelsJson(value) {
	let parsed;
	try {
		parsed = JSON.parse(value);
	} catch {
		return 'must be valid JSON';
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
		return 'must be an object keyed by openai, anthropic and google';
	const keys = Object.keys(parsed);
	if (keys.some((key) => !['openai', 'anthropic', 'google'].includes(key)))
		return 'contains an unsupported provider key';
	for (const provider of ['openai', 'anthropic', 'google']) {
		const models = parsed[provider] ?? [];
		if (!Array.isArray(models)) return `${provider} must be an array of model IDs`;
		if (models.length > 20) return `${provider} has too many model IDs`;
		if (models.some((model) => typeof model !== 'string' || !MODEL_NAME.test(model)))
			return `${provider} contains an invalid model ID`;
	}
	return undefined;
}

function validateMcpServersJson(value) {
	let parsed;
	try {
		parsed = JSON.parse(value);
	} catch {
		return 'must be valid JSON';
	}
	if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 8)
		return 'must be an array of 1 to 8 MCP connections';
	const aliases = new Set();
	for (const entry of parsed) {
		if (!entry || typeof entry !== 'object' || Array.isArray(entry))
			return 'each MCP connection must be an object';
		const keys = Object.keys(entry).sort();
		if (keys.join(',') !== 'alias,auth,tools,url')
			return 'each MCP connection must contain only alias, url, auth and tools';
		if (typeof entry.alias !== 'string' || !MCP_ALIAS.test(entry.alias))
			return 'MCP alias must match [a-z][a-z0-9-]{0,39}';
		if (aliases.has(entry.alias)) return 'MCP aliases must be unique';
		aliases.add(entry.alias);
		if (!['bearer', 'x-api-key'].includes(entry.auth))
			return 'MCP auth must be bearer or x-api-key';
		if (
			!Array.isArray(entry.tools) ||
			entry.tools.length < 1 ||
			entry.tools.length > 128 ||
			entry.tools.some((tool) => typeof tool !== 'string' || !MCP_TOOL.test(tool))
		)
			return 'MCP tools must be a bounded allowlist of valid tool names';
		if (entry.tools.some((tool) => tool.startsWith('COMPOSIO_')))
			return 'MCP tools must not include Composio router metatools';
		if (typeof entry.url !== 'string') return 'MCP url must be a string';
		let url;
		try {
			url = new URL(entry.url);
		} catch {
			return 'MCP url must be a valid URL';
		}
		if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.port)
			return 'MCP url must be a public HTTPS URL without credentials, port or hash';
		if (/^(localhost|.*\.localhost|.*\.local|\[.*\]|\d+(?:\.\d+){3})$/i.test(url.hostname))
			return 'MCP url must not target localhost or a literal IP address';
		for (const key of url.searchParams.keys())
			if (/token|secret|key|password/i.test(key))
				return 'MCP credentials must not be placed in URL query parameters';
	}
	return undefined;
}

const FORMULA_PREFIXES = /^PUBLIC_.*_KEY$/;

function looksLikeCredential(key) {
	return (
		FORMULA_PREFIXES.test(key) ||
		/(?:_SECRET|_TOKEN|_API_KEY|_ACCESS_KEY|_SECRET_KEY|_CLIENT_SECRET|_SESSION_SECRET|_DEPLOY_KEY|_COOKIE(?:_[AB])?|_VERIFICATION|_PASSWORD)$/.test(
			key
		)
	);
}

function isBooleanKey(key) {
	return BOOLEAN_DEFAULTS.has(key) || key.endsWith('_ENABLED');
}

export function isSyntheticExample(value) {
	const text = value.trim();
	if (!text) return true;
	if (
		/example|placeholder|replace|dummy|fake|synthetic|sample|not[-_ ]?real|invalid|changeme|todo|your[-_ ]|youraccount|xxxx|verification[-_ ]value|test[-_ ]?(?:only|token|key|value)/i.test(
			text
		)
	)
		return true;
	if (/\b0{4,}\b/.test(text)) return true;
	if (/(.)\1{7,}/.test(text)) return true;
	if (text.length >= 8 && /^(.{1,})\1+$/.test(text)) return true;
	if (/^<[^>]+>$/.test(text)) return true;
	return false;
}

export function hasCredentialFormatHint(text) {
	return FORMAT_WORD_HINT.test(text) || FORMAT_CONCRETE_HINT.test(text);
}

function hostMatches(hostname, domain) {
	const host = hostname.toLowerCase();
	const base = domain.toLowerCase();
	return host === base || host.endsWith(`.${base}`);
}

function extractHttpsHosts(text) {
	const hosts = [];
	for (const match of text.matchAll(/https:\/\/[^\s)>\]'"]+/gi)) {
		try {
			const url = new URL(match[0].replace(/[.,;:]+$/, ''));
			hosts.push(url.hostname);
		} catch {
			// Invalid URL text is ignored here; malformed lines are reported separately.
		}
	}
	return hosts;
}

function extractUrls(text) {
	const urls = [];
	for (const match of text.matchAll(/https?:\/\/[^\s)>\]'"]+/gi)) {
		urls.push(match[0].replace(/[.,;:]+$/, ''));
	}
	return urls;
}

function isSyntheticUrl(urlText, rawText) {
	if (isSyntheticExample(rawText)) return true;
	try {
		const url = new URL(urlText);
		const host = url.hostname.toLowerCase();
		if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1')
			return true;
		return (
			host === 'example.com' ||
			host === 'example.org' ||
			host === 'example.net' ||
			host.endsWith('.example.com') ||
			host.endsWith('.example.org') ||
			host.endsWith('.example.net') ||
			host.endsWith('.example') ||
			host.endsWith('.test') ||
			host.endsWith('.invalid')
		);
	} catch {
		return false;
	}
}

function parseQuoted(raw, file, line, errors, label) {
	const quote = raw[0];
	let value = '';
	let index = 1;
	let closed = false;
	for (; index < raw.length; index += 1) {
		const char = raw[index];
		if (quote === "'") {
			if (char === "'") {
				closed = true;
				index += 1;
				break;
			}
			if (char === '\\' && raw[index + 1] === "'") {
				value += "'";
				index += 1;
				continue;
			}
			value += char;
			continue;
		}
		if (char === '"') {
			closed = true;
			index += 1;
			break;
		}
		if (char === '\\' && index + 1 < raw.length) {
			const next = raw[index + 1];
			index += 1;
			const escapes = { n: '\n', r: '\r', t: '\t', '\\': '\\', '"': '"', "'": "'" };
			value += escapes[next] ?? next;
			continue;
		}
		value += char;
	}
	if (!closed) {
		errors.push({
			code: 'malformed-quote',
			file,
			line,
			message: `${label} has an unterminated ${quote === "'" ? 'single' : 'double'} quote`
		});
		return { value: raw, trailing: '' };
	}
	return { value, trailing: raw.slice(index).trim() };
}

function parseActiveValue(raw, file, line, errors, key) {
	const trimmed = raw.trim();
	if (!trimmed) return { value: '', inlineComment: '' };
	if (trimmed[0] === '"' || trimmed[0] === "'") {
		const parsed = parseQuoted(trimmed, file, line, errors, `Value for ${key}`);
		let trailing = parsed.trailing;
		let inlineComment = '';
		if (trailing.startsWith('#')) inlineComment = trailing.slice(1).trim();
		else if (trailing) {
			errors.push({
				code: 'malformed-value',
				file,
				line,
				key,
				message: `Unexpected text after closing quote for ${key}`
			});
		}
		return { value: parsed.value, inlineComment };
	}
	let inlineComment = '';
	let body = trimmed;
	const commentIndex = body.search(/\s#/);
	if (commentIndex >= 0) {
		inlineComment = body
			.slice(commentIndex)
			.replace(/^\s*#\s?/, '')
			.trim();
		body = body.slice(0, commentIndex).trim();
	}
	return { value: body, inlineComment };
}

function parseCommentAssignment(text) {
	const example = text.match(
		/^(?:Example|example|EXAMPLE)\b\s*:?\s*(?:[A-Za-z][A-Za-z0-9_-]*\s+)?([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/
	);
	if (example) return { key: example[1], rawValue: example[2].trim() };
	const direct = text.match(/^([A-Z][A-Z0-9_]*)\s*=\s*(.*)$/);
	if (direct) return { key: direct[1], rawValue: direct[2].trim() };
	return null;
}

export function parseEnvExample(source, file = '<example>') {
	const errors = [];
	const assignments = [];
	const commentedExamples = [];
	const activeKeys = new Map();
	const lines = source.replace(/\r\n?/g, '\n').split('\n');
	let commentBlock = [];

	function flushCommentBlock() {
		if (!commentBlock.length) return;
		const block = commentBlock.slice();
		for (const entry of block) {
			const parsed = parseCommentAssignment(entry.text);
			if (!parsed) continue;
			const { key, rawValue } = parsed;
			let value;
			if (rawValue.startsWith("'") || rawValue.startsWith('"')) {
				const quoted = parseQuoted(
					rawValue,
					file,
					entry.line,
					errors,
					`Commented example for ${key}`
				);
				value = quoted.value;
			} else {
				value = rawValue.split(/\s+/)[0] || '';
			}
			commentedExamples.push({
				key,
				rawValue,
				value,
				line: entry.line,
				comments: block
			});
		}
		commentBlock = [];
	}

	for (let index = 0; index < lines.length; index += 1) {
		const lineNumber = index + 1;
		const line = lines[index];
		if (!line.trim()) {
			flushCommentBlock();
			continue;
		}
		if (/^\s*#/.test(line)) {
			commentBlock.push({ line: lineNumber, text: line.replace(/^\s*#\s?/, '').trimEnd() });
			continue;
		}

		const comments = commentBlock.slice();
		flushCommentBlock();
		const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
		if (!match) {
			errors.push({
				code: 'malformed-line',
				file,
				line: lineNumber,
				message: 'Expected KEY=value assignment or a comment'
			});
			continue;
		}
		const key = match[1];
		if (!/^[A-Z][A-Z0-9_]*$/.test(key)) {
			errors.push({
				code: 'invalid-key',
				file,
				line: lineNumber,
				key,
				message: `Environment key "${key}" must match [A-Z][A-Z0-9_]*`
			});
			continue;
		}
		const parsedValue = parseActiveValue(match[2], file, lineNumber, errors, key);
		if (activeKeys.has(key)) {
			errors.push({
				code: 'duplicate-key',
				file,
				line: lineNumber,
				key,
				message: `Duplicate active assignment for ${key} (first on line ${activeKeys.get(key)})`
			});
		} else {
			activeKeys.set(key, lineNumber);
		}
		if (parsedValue.inlineComment)
			comments.push({ line: lineNumber, text: parsedValue.inlineComment });
		assignments.push({
			key,
			value: parsedValue.value,
			rawValue: match[2].trim(),
			line: lineNumber,
			comments
		});
	}
	flushCommentBlock();

	return {
		file,
		assignments,
		commentedExamples,
		errors
	};
}

export function parseEnvDeclarations(source) {
	const errors = [];
	const declarations = new Map();
	const block = source.match(/defineEnvVars\s*\(\s*\{([\s\S]*)\}\s*\)/);
	const body = block ? block[1] : source;
	for (const match of body.matchAll(/([A-Z][A-Z0-9_]*)\s*:\s*\{([^{}]*)\}/g)) {
		const key = match[1];
		const attrs = match[2];
		if (declarations.has(key)) {
			errors.push({
				code: 'duplicate-declaration',
				file: 'src/env.ts',
				key,
				message: `Duplicate declaration for ${key}`
			});
			continue;
		}
		const publicTrue = /\bpublic\s*:\s*true\b/.test(attrs);
		const publicFalse = /\bpublic\s*:\s*false\b/.test(attrs);
		if (publicTrue && publicFalse) {
			errors.push({
				code: 'invalid-declaration',
				file: 'src/env.ts',
				key,
				message: `${key} sets public to both true and false`
			});
		}
		declarations.set(key, {
			public: publicTrue,
			line: source.slice(0, match.index).split('\n').length
		});
	}
	if (!declarations.size) {
		errors.push({
			code: 'empty-declarations',
			file: 'src/env.ts',
			message: 'No defineEnvVars declarations found in src/env.ts'
		});
	}
	for (const [key, declaration] of declarations) {
		if (declaration.public !== key.startsWith('PUBLIC_')) {
			errors.push({
				code: 'public-private-mismatch',
				file: 'src/env.ts',
				line: declaration.line,
				key,
				message: `${key} must be declared ${key.startsWith('PUBLIC_') ? 'public: true' : 'private (no public: true)'}`
			});
		}
	}
	return { declarations, errors };
}

const SKIPPED_DIRECTORIES = new Set([
	'node_modules',
	'.git',
	'.svelte-kit',
	'build',
	'.vercel',
	'.cloudflare',
	'.wrangler',
	'.convex',
	'target',
	'.device-acceptance',
	'test-results',
	'playwright-report',
	'blob-report',
	'coverage',
	'qa-artifacts',
	'.mso',
	'.agent'
]);

export function isExampleFileName(name) {
	return /^\.env.*\.example$/.test(name) || name === '.dev.vars.example';
}

export function discoverExampleFiles(root) {
	const files = [];
	function walk(directory, prefix) {
		for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name)
		)) {
			const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) {
				if (!SKIPPED_DIRECTORIES.has(entry.name)) walk(path.join(directory, entry.name), relative);
				continue;
			}
			if (entry.isFile() && isExampleFileName(entry.name)) files.push(relative);
		}
	}
	walk(root, '');
	return files.sort();
}

function levenshtein(a, b) {
	const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
	for (let i = 1; i <= a.length; i += 1) {
		let last = previous[0];
		previous[0] = i;
		for (let j = 1; j <= b.length; j += 1) {
			const saved = previous[j];
			previous[j] = Math.min(
				previous[j] + 1,
				previous[j - 1] + 1,
				last + (a[i - 1] === b[j - 1] ? 0 : 1)
			);
			last = saved;
		}
	}
	return previous[b.length];
}

function closestKnownKey(key, knownKeys) {
	let best;
	let bestDistance = Infinity;
	for (const candidate of knownKeys) {
		if (Math.abs(candidate.length - key.length) > 2) continue;
		const distance = levenshtein(key, candidate);
		if (distance < bestDistance) {
			bestDistance = distance;
			best = candidate;
		}
	}
	const threshold = Math.max(1, Math.min(2, Math.floor(key.length / 4)));
	return best && bestDistance <= threshold ? best : undefined;
}

function expandReferenceComments(comments, key, activeCommentsByKey) {
	const seen = new Set([key]);
	const expanded = comments.slice();
	for (let pass = 0; pass < 3; pass += 1) {
		const text = expanded.map((comment) => comment.text).join('\n');
		const references = new Set();
		for (const match of text.matchAll(/\bsame\b[\s\S]*?\bas\s+([A-Z][A-Z0-9_]*)\b/gi))
			references.add(match[1]);
		let added = false;
		for (const reference of references) {
			if (seen.has(reference)) continue;
			const referenced = activeCommentsByKey.get(reference);
			if (!referenced) continue;
			seen.add(reference);
			expanded.push(...referenced);
			added = true;
		}
		if (!added) break;
	}
	return expanded;
}

function hasCredentialDocumentation(comments, key, file, line) {
	const rule = CREDENTIAL_RULES[key];
	const text = comments.map((comment) => comment.text).join('\n');
	const hosts = extractHttpsHosts(text);
	const errors = [];
	if (rule.linkRequired !== false) {
		for (const service of rule.services) {
			const linked = hosts.some((host) =>
				service.domains.some((domain) => hostMatches(host, domain))
			);
			if (!linked) {
				errors.push({
					code: 'credential-missing-official-link',
					file,
					line,
					key,
					message: `${key} needs an official HTTPS link for ${service.name} (${service.domains.join(', ')})`
				});
			}
		}
	}
	let hasFormatHint = hasCredentialFormatHint(text);
	if (!hasFormatHint) {
		for (const comment of comments) {
			const parsed = parseCommentAssignment(comment.text);
			if (!parsed || parsed.key !== key) continue;
			const raw = parsed.rawValue.trim();
			let value;
			if (raw.startsWith("'") || raw.startsWith('"')) {
				const quote = raw[0];
				const end = raw.indexOf(quote, 1);
				value = end > 0 ? raw.slice(1, end) : raw;
			} else {
				value = raw.split(/\s+/)[0] || '';
			}
			if (value && isSyntheticExample(value)) {
				hasFormatHint = true;
				break;
			}
		}
	}
	if (!hasFormatHint) {
		errors.push({
			code: 'credential-missing-format-hint',
			file,
			line,
			key,
			message: `${key} needs a prefix/format hint or explicit opaque/no-fixed-prefix note in its comment block`
		});
	}
	if (!SCOPE_HINT.test(text)) {
		errors.push({
			code: 'credential-missing-scope',
			file,
			line,
			key,
			message: `${key} needs a scope or selection hint in its comment block`
		});
	}
	return errors;
}

function validateJsonExample(key, value) {
	const validator = JSON_RULES[key];
	if (validator) return validator(value);
	try {
		JSON.parse(value);
		return undefined;
	} catch {
		return 'must be valid JSON';
	}
}

function checkTrackable(root, files) {
	const repo = spawnSync('git', ['-C', root, 'rev-parse', '--is-inside-work-tree'], {
		encoding: 'utf8'
	});
	if (repo.status !== 0 || repo.stdout.trim() !== 'true') return [];
	const errors = [];
	for (const file of files) {
		const ignored = spawnSync('git', ['-C', root, 'check-ignore', '-q', '--', file]);
		if (ignored.status === 0) {
			errors.push({
				code: 'ignored-example-file',
				file,
				message: `${file} is ignored by Git and cannot be committed; update .gitignore negations`
			});
		}
	}
	return errors;
}

function pushUnknownKey(errors, key, file, line, knownKeys) {
	if (knownKeys.has(key)) return;
	const suggestion = closestKnownKey(key, knownKeys);
	errors.push({
		code: suggestion ? 'typo-key' : 'unknown-key',
		file,
		line,
		key,
		message: suggestion
			? `Unknown key ${key}; did you mean ${suggestion}?`
			: `Unknown or fictitious environment key ${key}`
	});
}

export function validateEnvExamples(root, options = {}) {
	const rootAbs = path.resolve(root);
	const errors = [];
	const warnings = [];
	const envTs = path.join(rootAbs, 'src/env.ts');
	let declarations = new Map();
	if (!statSync(envTs, { throwIfNoEntry: false })?.isFile()) {
		errors.push({
			code: 'missing-src-env',
			file: 'src/env.ts',
			message: 'src/env.ts is required to validate declarations'
		});
	} else {
		const parsed = parseEnvDeclarations(readFileSync(envTs, 'utf8'));
		declarations = parsed.declarations;
		errors.push(...parsed.errors);
	}

	const files = discoverExampleFiles(rootAbs);
	const parsedFiles = [];
	for (const file of files) {
		const source = readFileSync(path.join(rootAbs, file), 'utf8');
		const parsed = parseEnvExample(source, file);
		parsedFiles.push(parsed);
		errors.push(...parsed.errors);
	}

	for (const required of BASE_WEB_EXAMPLE_FILES) {
		if (!files.includes(required)) {
			errors.push({
				code: 'missing-required-example',
				file: required,
				message: `Required base web example ${required} was not found`
			});
		}
	}

	const knownKeys = new Set([
		...declarations.keys(),
		...PLATFORM_ALLOWLIST,
		...Object.keys(CREDENTIAL_RULES)
	]);
	const parsedByFile = new Map(parsedFiles.map((parsed) => [parsed.file, parsed]));

	for (const parsed of parsedFiles) {
		const isBase = BASE_WEB_EXAMPLE_FILES.includes(parsed.file);
		const activeKeySet = new Set(parsed.assignments.map((assignment) => assignment.key));
		const activeCommentsByKey = new Map(
			parsed.assignments.map((assignment) => [assignment.key, assignment.comments])
		);

		for (const assignment of parsed.assignments) {
			const { key, value, line, comments } = assignment;
			if (!knownKeys.has(key)) {
				pushUnknownKey(errors, key, parsed.file, line, knownKeys);
				continue;
			}
			if (isBase && !declarations.has(key)) {
				errors.push({
					code: 'platform-key-in-base',
					file: parsed.file,
					line,
					key,
					message: `${key} is a platform/runtime/CLI key and must not be an active assignment in ${parsed.file}`
				});
			}
			if (declarations.has(key)) {
				const declaration = declarations.get(key);
				if (declaration.public !== key.startsWith('PUBLIC_') && !isBase) {
					// The declaration check already reports src/env.ts; keep file context when a platform file uses it.
					errors.push({
						code: 'public-private-mismatch',
						file: parsed.file,
						line,
						key,
						message: `${key} declaration public/private flag does not match its PUBLIC_ prefix`
					});
				}
			}
			if (Object.hasOwn(CREDENTIAL_RULES, key)) {
				if (value !== '') {
					errors.push({
						code: 'active-credential-assignment',
						file: parsed.file,
						line,
						key,
						message: `${key} is a credential/verification field and must be empty in examples`
					});
				}
				errors.push(
					...hasCredentialDocumentation(
						expandReferenceComments(comments, key, activeCommentsByKey),
						key,
						parsed.file,
						line
					)
				);
			} else if (looksLikeCredential(key) && !isSyntheticExample(value)) {
				errors.push({
					code: 'unclassified-credential',
					file: parsed.file,
					line,
					key,
					message: `${key} looks like a credential but has no documented credential rule`
				});
			}
			if (JSON_RULES[key] || key.endsWith('_JSON')) {
				if (value !== '') {
					const problem = validateJsonExample(key, value);
					if (problem) {
						errors.push({
							code: 'malformed-json',
							file: parsed.file,
							line,
							key,
							message: `${key} ${problem}`
						});
					}
				}
			}
			if (isBooleanKey(key) && value !== '' && value !== 'false') {
				errors.push({
					code: 'unsafe-default',
					file: parsed.file,
					line,
					key,
					message: `${key} must default to false or empty in examples (found "${value}")`
				});
			}
			const allowedValues = ENUM_VALUES[key];
			if (allowedValues && value !== '' && !allowedValues.includes(value)) {
				errors.push({
					code: 'invalid-enum-default',
					file: parsed.file,
					line,
					key,
					message: `${key} must be empty or one of ${allowedValues.join(', ')} (found "${value}")`
				});
			}
			if (key === 'PUBLIC_PERF_VITALS_SAMPLE_RATE' && value !== '') {
				const number = Number(value);
				if (!Number.isFinite(number) || number < 0 || number > 1) {
					errors.push({
						code: 'invalid-default',
						file: parsed.file,
						line,
						key,
						message: `${key} must be a number between 0 and 1`
					});
				}
			}
		}

		for (const example of parsed.commentedExamples) {
			const { key, value, rawValue, line, comments } = example;
			if (!knownKeys.has(key)) {
				pushUnknownKey(errors, key, parsed.file, line, knownKeys);
				continue;
			}
			if (Object.hasOwn(CREDENTIAL_RULES, key)) {
				if (value !== '' && !isSyntheticExample(value)) {
					errors.push({
						code: 'nonsynthetic-credential-example',
						file: parsed.file,
						line,
						key,
						message: `Commented example for ${key} must be an obviously synthetic placeholder`
					});
				}
				if (!activeKeySet.has(key)) {
					errors.push(
						...hasCredentialDocumentation(
							expandReferenceComments(comments, key, activeCommentsByKey),
							key,
							parsed.file,
							line
						)
					);
				}
			}
			if (JSON_RULES[key] || key.endsWith('_JSON')) {
				if (value !== '') {
					const problem = validateJsonExample(key, value);
					if (problem) {
						errors.push({
							code: 'malformed-json-example',
							file: parsed.file,
							line,
							key,
							message: `Commented example for ${key} ${problem}`
						});
					}
				}
			}
			for (const url of extractUrls(rawValue)) {
				if (!isSyntheticUrl(url, rawValue)) {
					errors.push({
						code: 'nonsynthetic-example-url',
						file: parsed.file,
						line,
						key,
						message: `Commented example URL for ${key} must use a synthetic example host`
					});
				}
			}
		}
	}

	const baseResults = BASE_WEB_EXAMPLE_FILES.map((file) => parsedByFile.get(file)).filter(Boolean);
	for (const parsed of baseResults) {
		const present = new Set(parsed.assignments.map((assignment) => assignment.key));
		for (const key of declarations.keys()) {
			if (!present.has(key)) {
				errors.push({
					code: 'missing-declared-key',
					file: parsed.file,
					key,
					message: `Declared variable ${key} from src/env.ts is missing in ${parsed.file}`
				});
			}
		}
	}
	if (baseResults.length === BASE_WEB_EXAMPLE_FILES.length) {
		const [first, second] = baseResults;
		const firstValues = new Map();
		for (const assignment of first.assignments) firstValues.set(assignment.key, assignment.value);
		for (const assignment of second.assignments) {
			if (!firstValues.has(assignment.key)) continue;
			if (firstValues.get(assignment.key) !== assignment.value) {
				errors.push({
					code: 'base-inconsistent',
					file: second.file,
					line: assignment.line,
					key: assignment.key,
					message: `${assignment.key} default differs between ${first.file} and ${second.file}`
				});
			}
		}
	}

	if (options.checkTrackable !== false) errors.push(...checkTrackable(rootAbs, files));

	return {
		ok: errors.length === 0,
		root: rootAbs,
		files,
		declarations: Object.fromEntries(declarations),
		errors,
		warnings
	};
}

export function formatReport(result) {
	const lines = [];
	lines.push(`Env example check: ${result.ok ? 'PASS' : 'FAIL'}`);
	lines.push(`Root: ${result.root}`);
	lines.push(`Example files (${result.files.length}): ${result.files.join(', ') || '(none)'}`);
	if (result.errors.length) {
		lines.push('', `Errors (${result.errors.length}):`);
		for (const error of result.errors) {
			const location = `${error.file}${error.line ? `:${error.line}` : ''}`;
			lines.push(
				`- [${error.code}] ${location}${error.key ? ` (${error.key})` : ''}: ${error.message}`
			);
		}
	}
	if (result.warnings.length) {
		lines.push('', `Warnings (${result.warnings.length}):`);
		for (const warning of result.warnings) lines.push(`- [${warning.code}] ${warning.message}`);
	}
	lines.push(
		'',
		result.ok
			? 'All environment example contracts satisfied.'
			: 'Gaps remain; only example files were read (never populated .env/.dev.vars files).'
	);
	return lines.join('\n');
}
