export const SHARED_STORE_URL_ENV = 'SHARED_STORE_URL';
export const SHARED_STORE_TOKEN_ENV = 'SHARED_STORE_TOKEN';
export const SHARED_STORE_PREFIX_ENV = 'SHARED_STORE_PREFIX';

export const DEFAULT_SHARED_STORE_PREFIX = 'starter';
export const DEFAULT_SHARED_STORE_TIMEOUT_MS = 5_000;
export const DEFAULT_SHARED_STORE_MAX_RESPONSE_BYTES = 65_536;
export const DEFAULT_SHARED_STORE_MAX_QUOTA_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_SHARED_STORE_LEASE_MS = 30_000;
export const DEFAULT_SHARED_STORE_EXECUTION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_SHARED_STORE_AUDIT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_SHARED_STORE_MAX_AUDIT_EVENTS = 512;

const PREFIX_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TOKEN_PATTERN = /^[\x21-\x7e]{1,4096}$/;
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

export class SharedStoreConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'SharedStoreConfigError';
	}
}

export type SharedStoreEnv = Readonly<Record<string, string | undefined>>;

export type SharedStoreOptions = {
	/** Redis/Valkey HTTP REST endpoint (Upstash-compatible EVAL command array). */
	readonly url: string;
	/** Optional bearer token. Never logged, returned or placed in keys. */
	readonly token?: string;
	/** Key namespace prefix; defaults to `starter`. */
	readonly prefix?: string;
	/** Fetch implementation; injectable for tests. Defaults to the runtime fetch. */
	readonly fetch?: typeof fetch;
	/** Whole-request deadline in milliseconds, including body reading. */
	readonly timeoutMs?: number;
	/** Maximum response body size in bytes. */
	readonly maxResponseBytes?: number;
	/** Upper bound for accepted quota fixed windows in milliseconds. */
	readonly maxQuotaWindowMs?: number;
	/** Claim lease for MCP ledger records in milliseconds. */
	readonly leaseMs?: number;
	/** Retention TTL for finished/uncertain MCP ledger records. */
	readonly executionRetentionMs?: number;
	/** Retention TTL for the shared audit list. */
	readonly auditRetentionMs?: number;
	/** Bounded audit list capacity; oldest entries are dropped. */
	readonly maxAuditEvents?: number;
};

export type SharedStoreConfig = {
	readonly url: URL;
	readonly token?: string;
	readonly prefix: string;
	readonly fetch: typeof fetch;
	readonly timeoutMs: number;
	readonly maxResponseBytes: number;
	readonly maxQuotaWindowMs: number;
	readonly leaseMs: number;
	readonly executionRetentionMs: number;
	readonly auditRetentionMs: number;
	readonly maxAuditEvents: number;
};

const defaultFetch: typeof fetch = (input, init) => globalThis.fetch(input, init);

function integerOption(
	value: unknown,
	fallback: number,
	minimum: number,
	maximum: number,
	name: string
): number {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || (value as number) < minimum || (value as number) > maximum)
		throw new SharedStoreConfigError(
			`${name} must be an integer between ${minimum} and ${maximum}.`
		);
	return value as number;
}

function resolveEndpoint(raw: string): URL {
	if (typeof raw !== 'string' || !raw.trim() || raw.length > 2048)
		throw new SharedStoreConfigError('Shared store URL must be a bounded absolute URL.');
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		throw new SharedStoreConfigError('Shared store URL must be an absolute URL.');
	}
	if (url.username || url.password || url.hash || url.search)
		throw new SharedStoreConfigError(
			'Shared store URL must not contain credentials, query parameters or a fragment.'
		);
	if (url.protocol === 'https:') return url;
	if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return url;
	throw new SharedStoreConfigError(
		'Shared store URL must use HTTPS, or HTTP only on a loopback host for local testing.'
	);
}

function resolveToken(raw: string | undefined): string | undefined {
	if (raw === undefined || raw === '') return undefined;
	if (typeof raw !== 'string' || !TOKEN_PATTERN.test(raw))
		throw new SharedStoreConfigError(
			'Shared store token must be a single line of visible ASCII characters up to 4096 bytes.'
		);
	return raw;
}

function resolvePrefix(raw: string | undefined): string {
	const prefix = raw === undefined ? DEFAULT_SHARED_STORE_PREFIX : raw;
	if (!PREFIX_PATTERN.test(prefix))
		throw new SharedStoreConfigError(
			'Shared store prefix must be lowercase letters, digits, underscores or hyphens up to 64 characters.'
		);
	return prefix;
}

/** Validate explicit options or environment-derived values into an immutable config. */
export function resolveSharedStoreConfig(options: SharedStoreOptions): SharedStoreConfig {
	const url = resolveEndpoint(options.url);
	const token = resolveToken(options.token);
	const prefix = resolvePrefix(options.prefix);
	const timeoutMs = integerOption(
		options.timeoutMs,
		DEFAULT_SHARED_STORE_TIMEOUT_MS,
		1,
		60_000,
		'shared store timeoutMs'
	);
	const maxResponseBytes = integerOption(
		options.maxResponseBytes,
		DEFAULT_SHARED_STORE_MAX_RESPONSE_BYTES,
		256,
		1_048_576,
		'shared store maxResponseBytes'
	);
	const maxQuotaWindowMs = integerOption(
		options.maxQuotaWindowMs,
		DEFAULT_SHARED_STORE_MAX_QUOTA_WINDOW_MS,
		1,
		30 * 24 * 60 * 60 * 1000,
		'shared store maxQuotaWindowMs'
	);
	const leaseMs = integerOption(
		options.leaseMs,
		DEFAULT_SHARED_STORE_LEASE_MS,
		100,
		600_000,
		'shared store leaseMs'
	);
	const executionRetentionMs = integerOption(
		options.executionRetentionMs,
		DEFAULT_SHARED_STORE_EXECUTION_RETENTION_MS,
		1_000,
		90 * 24 * 60 * 60 * 1000,
		'shared store executionRetentionMs'
	);
	if (executionRetentionMs <= leaseMs)
		throw new SharedStoreConfigError(
			'shared store executionRetentionMs must be greater than leaseMs.'
		);
	const auditRetentionMs = integerOption(
		options.auditRetentionMs,
		DEFAULT_SHARED_STORE_AUDIT_RETENTION_MS,
		1_000,
		90 * 24 * 60 * 60 * 1000,
		'shared store auditRetentionMs'
	);
	const maxAuditEvents = integerOption(
		options.maxAuditEvents,
		DEFAULT_SHARED_STORE_MAX_AUDIT_EVENTS,
		1,
		10_000,
		'shared store maxAuditEvents'
	);
	return {
		url,
		...(token ? { token } : {}),
		prefix,
		fetch: options.fetch ?? defaultFetch,
		timeoutMs,
		maxResponseBytes,
		maxQuotaWindowMs,
		leaseMs,
		executionRetentionMs,
		auditRetentionMs,
		maxAuditEvents
	};
}

/** True when the runtime environment provides a shared store endpoint. */
export function hasSharedStoreEnv(env: SharedStoreEnv): boolean {
	return Boolean(env[SHARED_STORE_URL_ENV]?.trim());
}

/**
 * Resolve config from runtime environment values passed explicitly by the caller.
 * Reading `process.env` is the caller's responsibility; no secrets are logged.
 */
export function resolveSharedStoreConfigFromEnv(
	env: SharedStoreEnv,
	overrides: Partial<SharedStoreOptions> = {}
): SharedStoreConfig {
	const rawUrl = overrides.url ?? env[SHARED_STORE_URL_ENV];
	if (typeof rawUrl !== 'string' || !rawUrl.trim())
		throw new SharedStoreConfigError('SHARED_STORE_URL is required for shared storage.');
	const envPrefix = env[SHARED_STORE_PREFIX_ENV];
	const rawToken =
		'token' in overrides ? overrides.token : env[SHARED_STORE_TOKEN_ENV] || undefined;
	const prefix =
		overrides.prefix ??
		(envPrefix === undefined || envPrefix === '' ? DEFAULT_SHARED_STORE_PREFIX : envPrefix);
	return resolveSharedStoreConfig({
		...overrides,
		url: rawUrl,
		token: rawToken,
		prefix
	});
}
