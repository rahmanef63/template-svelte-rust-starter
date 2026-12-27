// Pure security-header policy helpers. Zero imports so reduced profiles can copy this file
// as-is and vite.config.ts can import it without a server runtime.

export type EnvRecord = Readonly<Record<string, string | undefined>>;

export const SECURITY_ENV_KEYS = {
	cspMode: 'SECURITY_CSP_MODE',
	cspReportUri: 'SECURITY_CSP_REPORT_URI',
	cspConnectSrc: 'SECURITY_CSP_CONNECT_SRC',
	hstsMaxAge: 'SECURITY_HSTS_MAX_AGE',
	hstsIncludeSubdomains: 'SECURITY_HSTS_INCLUDE_SUBDOMAINS'
} as const;

export const DEFAULT_CSP_REPORT_URI = '/api/csp-report';
export const MAX_HSTS_MAX_AGE = 63_072_000;

export const PERMISSIONS_POLICY = [
	'accelerometer=()',
	'autoplay=()',
	'camera=()',
	'display-capture=()',
	'encrypted-media=()',
	'fullscreen=(self)',
	'geolocation=()',
	'gyroscope=()',
	'magnetometer=()',
	'microphone=()',
	'midi=()',
	'payment=()',
	'picture-in-picture=()',
	'publickey-credentials-get=(self)',
	'screen-wake-lock=()',
	'usb=()',
	'xr-spatial-tracking=()'
].join(', ');

export type CspMode = 'off' | 'report-only' | 'enforce';

type CspKeyword = 'self' | 'none';
type HostConnectSource = `https://${string}.${string}` | `wss://${string}.${string}`;
type LoopbackConnectSource =
	| `ws://localhost:${number | '*'}`
	| `ws://127.0.0.1:${number | '*'}`
	| `http://localhost:${number}`
	| `http://127.0.0.1:${number}`;
type ConnectSource = CspKeyword | HostConnectSource | LoopbackConnectSource;

// Shape mirrors the SvelteKit CSP directive lists accepted by vite.config.ts csp config.
export interface CspDirectives {
	'default-src'?: CspKeyword[];
	'script-src'?: CspKeyword[];
	'script-src-attr'?: CspKeyword[];
	'style-src'?: CspKeyword[];
	'style-src-attr'?: 'unsafe-inline'[];
	'img-src'?: (CspKeyword | 'data:')[];
	'font-src'?: CspKeyword[];
	'connect-src'?: ConnectSource[];
	'media-src'?: CspKeyword[];
	'object-src'?: CspKeyword[];
	'frame-src'?: CspKeyword[];
	'worker-src'?: CspKeyword[];
	'manifest-src'?: CspKeyword[];
	'base-uri'?: CspKeyword[];
	'form-action'?: CspKeyword[];
	'frame-ancestors'?: CspKeyword[];
	'report-uri'?: string[];
}

export interface NativeCspConfig {
	mode: 'auto';
	directives?: CspDirectives;
	reportOnly?: CspDirectives;
}

export interface NativeCspOptions {
	readonly dev?: boolean;
}

export interface SecurityHeadersConfig {
	readonly cspMode: CspMode;
	readonly cspReportUri: string;
	readonly cspConnectSrc: readonly ConnectSource[];
	readonly hstsMaxAge: number;
	readonly hstsIncludeSubdomains: boolean;
	readonly dev: boolean;
}

export interface SecurityHeaderInput {
	readonly pathname: string;
	readonly protocol: string;
	readonly hostname: string;
	readonly requestId: string;
	readonly config?: SecurityHeadersConfig;
}

const CSP_MODES: ReadonlySet<string> = new Set(['off', 'report-only', 'enforce']);
const UNSAFE_HEADER_CHARACTERS = /[\s;,'"\\<>`]/;
const HOST_SOURCE =
	/^(https|wss|http|ws):\/\/(\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::(?:\d{1,5}|\*))?$/i;
const QUOTED_SOURCES = new Set([
	'self',
	'unsafe-eval',
	'unsafe-hashes',
	'unsafe-inline',
	'none',
	'strict-dynamic',
	'report-sample',
	'report-sha256',
	'report-sha384',
	'report-sha512',
	'wasm-unsafe-eval',
	'script'
]);
const CRYPTO_SOURCE = /^(nonce|sha\d\d\d)-/;

function hasControlCharacter(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function parseCspMode(value: string | undefined): CspMode {
	const normalized = value?.trim().toLowerCase();
	if (normalized && CSP_MODES.has(normalized)) return normalized as CspMode;
	// Unset, empty and invalid values fall back to the non-breaking report-only default.
	return 'report-only';
}

function parseReportUri(value: string | undefined): string {
	const candidate = value?.trim();
	if (
		!candidate ||
		candidate.length > 512 ||
		hasControlCharacter(candidate) ||
		UNSAFE_HEADER_CHARACTERS.test(candidate)
	)
		return DEFAULT_CSP_REPORT_URI;
	if (candidate.startsWith('/')) {
		if (candidate.startsWith('//') || candidate.includes('://')) return DEFAULT_CSP_REPORT_URI;
		return candidate;
	}
	try {
		const url = new URL(candidate);
		if (
			url.protocol !== 'https:' ||
			url.username ||
			url.password ||
			url.hash ||
			UNSAFE_HEADER_CHARACTERS.test(url.href)
		)
			return DEFAULT_CSP_REPORT_URI;
		return url.href;
	} catch {
		return DEFAULT_CSP_REPORT_URI;
	}
}

function isLoopbackHostname(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return (
		host === 'localhost' ||
		host === '::1' ||
		host === '0:0:0:0:0:0:0:1' ||
		host === '127.0.0.1' ||
		host.startsWith('127.')
	);
}

function parseConnectToken(token: string): ConnectSource | undefined {
	if (token.length > 256 || !HOST_SOURCE.test(token)) return undefined;
	if (/^(?:http|ws):/i.test(token)) {
		let hostname: string;
		try {
			hostname = new URL(token).hostname;
		} catch {
			return undefined;
		}
		if (!isLoopbackHostname(hostname)) return undefined;
	}
	return token as ConnectSource;
}

function resolveConnectSources(env: EnvRecord): ConnectSource[] {
	const sources = new Set<ConnectSource>();
	const configured = env[SECURITY_ENV_KEYS.cspConnectSrc]?.trim();
	if (configured) {
		const tokens = configured.split(/[\s,]+/).filter(Boolean);
		if (configured.length <= 1024 && tokens.length <= 16) {
			const parsed = tokens.map(parseConnectToken);
			// Reject the whole override when any token is malformed instead of accepting a partial list.
			if (parsed.every((token): token is ConnectSource => token !== undefined)) {
				for (const token of parsed) sources.add(token);
			}
		}
	}
	const convexUrl = env.PUBLIC_CONVEX_URL?.trim();
	if (convexUrl && convexUrl.length <= 512) {
		try {
			const url = new URL(convexUrl);
			const secure = url.protocol === 'https:';
			const localHttp = url.protocol === 'http:' && isLoopbackHostname(url.hostname);
			if (
				(secure || localHttp) &&
				!url.username &&
				!url.password &&
				!url.search &&
				!url.hash &&
				(url.pathname === '/' || url.pathname === '')
			) {
				const host = url.origin.slice(url.protocol.length + 2);
				const httpSource = `${secure ? 'https' : 'http'}://${host}`;
				const wsSource = `${secure ? 'wss' : 'ws'}://${host}`;
				const httpToken = parseConnectToken(httpSource);
				if (httpToken) sources.add(httpToken);
				const wsToken = parseConnectToken(wsSource);
				if (wsToken) sources.add(wsToken);
			}
		} catch {
			// Invalid public URLs are ignored; defaults still cover hosted Convex.
		}
	}
	const posthogHost = env.PUBLIC_POSTHOG_HOST?.trim();
	if (posthogHost && posthogHost.length <= 512) {
		try {
			const url = new URL(posthogHost);
			if (
				url.protocol === 'https:' &&
				!url.username &&
				!url.password &&
				!url.search &&
				!url.hash &&
				(url.pathname === '/' || url.pathname === '')
			) {
				const token = parseConnectToken(url.origin);
				if (token) sources.add(token);
			}
		} catch {
			// Invalid public URLs are ignored; default PostHog hosts remain available.
		}
	}
	return [...sources];
}

function parseHstsMaxAge(value: string | undefined): number {
	const normalized = value?.trim();
	if (!normalized || !/^(?:0|[1-9]\d{0,7})$/.test(normalized)) return 0;
	const age = Number(normalized);
	if (!Number.isSafeInteger(age) || age < 0 || age > MAX_HSTS_MAX_AGE) return 0;
	return age;
}

export function isLocalHostname(hostname: string): boolean {
	const host = hostname
		.trim()
		.toLowerCase()
		.replace(/^\[|\]$/g, '');
	if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local'))
		return true;
	if (host === '::1' || host === '0:0:0:0:0:0:0:1' || host === '0.0.0.0') return true;
	if (
		/^fe[89ab][0-9a-f]:/.test(host) ||
		/^f[cd][0-9a-f]{0,2}:/.test(host) ||
		host.startsWith('::ffff:127.') ||
		/^::ffff:7f[0-9a-f]{2}:/.test(host) ||
		host.startsWith('::ffff:10.') ||
		host.startsWith('::ffff:192.168.') ||
		host.startsWith('::ffff:169.254.')
	)
		return true;
	if (host.startsWith('127.') || host.startsWith('10.') || host.startsWith('192.168.')) return true;
	if (host.startsWith('169.254.')) return true;
	const private172 = /^172\.(\d{1,3})\./.exec(host);
	if (private172) {
		const second = Number(private172[1]);
		if (second >= 16 && second <= 31) return true;
	}
	return false;
}

export function resolveSecurityHeadersConfig(env: EnvRecord = {}): SecurityHeadersConfig {
	const hstsMaxAge = parseHstsMaxAge(env[SECURITY_ENV_KEYS.hstsMaxAge]);
	return {
		cspMode: parseCspMode(env[SECURITY_ENV_KEYS.cspMode]),
		cspReportUri: parseReportUri(env[SECURITY_ENV_KEYS.cspReportUri]),
		cspConnectSrc: resolveConnectSources(env),
		hstsMaxAge,
		hstsIncludeSubdomains:
			hstsMaxAge > 0 &&
			env[SECURITY_ENV_KEYS.hstsIncludeSubdomains]?.trim().toLowerCase() === 'true',
		dev: env.NODE_ENV === 'development'
	};
}

function buildConnectSrc(config: SecurityHeadersConfig, dev: boolean): ConnectSource[] {
	const sources = new Set<ConnectSource>([
		'self',
		'https://*.convex.cloud',
		'wss://*.convex.cloud',
		'https://us.i.posthog.com',
		'https://eu.i.posthog.com'
	]);
	for (const source of config.cspConnectSrc) sources.add(source);
	if (dev) {
		sources.add('ws://localhost:*');
		sources.add('ws://127.0.0.1:*');
	}
	return [...sources];
}

function buildDirectives(config: SecurityHeadersConfig, dev: boolean): CspDirectives {
	return {
		'default-src': ['self'],
		'script-src': ['self'],
		'script-src-attr': ['none'],
		'style-src': ['self'],
		// Svelte style attributes and the app.html wrapper use inline style attributes only.
		'style-src-attr': ['unsafe-inline'],
		'img-src': ['self', 'data:'],
		'font-src': ['self'],
		'connect-src': buildConnectSrc(config, dev),
		'media-src': ['self'],
		'object-src': ['none'],
		'frame-src': ['none'],
		'worker-src': ['self'],
		'manifest-src': ['self'],
		'base-uri': ['self'],
		'form-action': ['self'],
		'frame-ancestors': ['none'],
		'report-uri': [config.cspReportUri]
	};
}

export function formatCspHeader(directives: CspDirectives): string {
	const parts: string[] = [];
	const entries = Object.entries(directives) as Array<[string, readonly string[] | undefined]>;
	for (const [name, values] of entries) {
		if (!values || values.length === 0) continue;
		const tokens = values.map((value) =>
			QUOTED_SOURCES.has(value) || CRYPTO_SOURCE.test(value) ? `'${value}'` : value
		);
		parts.push(`${name} ${tokens.join(' ')}`);
	}
	return parts.join('; ');
}

// Cache only the fixed, request-independent policy. Never retain tenant-specific sources or URIs.
const DEFAULT_PRODUCTION_CSP = formatCspHeader(
	buildDirectives(resolveSecurityHeadersConfig(), false)
);

export function nativeCspConfig(
	env: EnvRecord = {},
	options: NativeCspOptions = {}
): NativeCspConfig | undefined {
	const config = resolveSecurityHeadersConfig(env);
	if (config.cspMode === 'off') return undefined;
	const directives = buildDirectives(config, options.dev ?? config.dev);
	return config.cspMode === 'enforce'
		? { mode: 'auto', directives }
		: { mode: 'auto', reportOnly: directives };
}

function isNoStorePath(pathname: string): boolean {
	return pathname.startsWith('/api/') || pathname.startsWith('/auth/');
}

export function applySecurityHeaders(headers: Headers, input: SecurityHeaderInput): void {
	const config = input.config ?? resolveSecurityHeadersConfig();
	headers.set('X-Content-Type-Options', 'nosniff');
	headers.set('X-Frame-Options', 'DENY');
	if (!headers.has('Referrer-Policy'))
		headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
	if (!headers.has('Permissions-Policy')) headers.set('Permissions-Policy', PERMISSIONS_POLICY);
	headers.set('X-Request-Id', input.requestId);
	if (isNoStorePath(input.pathname) && !/\bimmutable\b/i.test(headers.get('Cache-Control') ?? '')) {
		headers.set('Cache-Control', 'no-store');
	}
	if (
		config.cspMode !== 'off' &&
		!headers.has('Content-Security-Policy') &&
		!headers.has('Content-Security-Policy-Report-Only')
	) {
		const policy =
			!config.dev &&
			config.cspReportUri === DEFAULT_CSP_REPORT_URI &&
			config.cspConnectSrc.length === 0
				? DEFAULT_PRODUCTION_CSP
				: formatCspHeader(buildDirectives(config, config.dev));
		if (config.cspMode === 'enforce') headers.set('Content-Security-Policy', policy);
		else headers.set('Content-Security-Policy-Report-Only', policy);
	}
	if (config.hstsMaxAge > 0 && input.protocol === 'https:' && !isLocalHostname(input.hostname)) {
		headers.set(
			'Strict-Transport-Security',
			`max-age=${config.hstsMaxAge}${config.hstsIncludeSubdomains ? '; includeSubDomains' : ''}`
		);
	}
}
