import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { handle, handleError } from './hooks.server';
import {
	DEFAULT_CSP_REPORT_URI,
	formatCspHeader,
	nativeCspConfig,
	resolveSecurityHeadersConfig
} from './lib/server/security-headers';

const state = vi.hoisted(() => ({
	privateEnv: {
		SHARED_STORE_URL: '',
		SHARED_STORE_TOKEN: '',
		SHARED_STORE_PREFIX: ''
	} as Record<string, string | undefined>,
	publicEnv: {} as Record<string, string | undefined>
}));
vi.mock('$app/env/private', () => state.privateEnv);
vi.mock('$app/env/public', () => state.publicEnv);

function clearEnv() {
	for (const key of Object.keys(state.privateEnv)) delete state.privateEnv[key];
	for (const key of Object.keys(state.publicEnv)) delete state.publicEnv[key];
}

beforeEach(clearEnv);
afterEach(() => vi.restoreAllMocks());

function event(
	url = 'https://app.example/auth/callback?code=private-code',
	route = '/auth/callback'
) {
	return {
		locals: {},
		url: new URL(url),
		request: new Request(url, {
			headers: { 'x-request-id': 'attacker-supplied-id' }
		}),
		route: { id: route }
	} as RequestEvent;
}

async function run(url: string, response: Response, route = '/') {
	const current = event(url, route);
	const resolved = await handle({ event: current, resolve: async () => response });
	return { current, response: resolved };
}

test('auth responses preserve no-referrer, prevent caching and use a server-created correlation ID', async () => {
	const current = event();
	const response = await handle({
		event: current,
		resolve: async () =>
			new Response(null, {
				status: 303,
				headers: { location: '/apps/notes', 'referrer-policy': 'no-referrer' }
			})
	});
	expect(response.headers.get('referrer-policy')).toBe('no-referrer');
	expect(response.headers.get('cache-control')).toBe('no-store');
	expect(response.headers.get('x-request-id')).toBe(current.locals.requestId);
	expect(current.locals.requestId).not.toBe('attacker-supplied-id');
	expect(current.locals.requestId).toMatch(/^[0-9a-f-]{36}$/);
});

test('unexpected server errors expose correlation data without provider exceptions or request secrets', async () => {
	const log = vi.spyOn(console, 'error').mockImplementation(() => {});
	const current = event();
	current.locals.requestId = 'server-correlation';
	const result = await handleError({
		event: current,
		kind: 'unknown',
		error: new Error('provider-secret-key and private request payload')
	});
	expect(result).toEqual({
		message: 'Something went wrong. Please try again.',
		id: 'server-correlation'
	});
	expect(log).toHaveBeenCalledOnce();
	const logged = JSON.stringify(log.mock.calls);
	expect(logged).toContain('server-correlation');
	expect(logged).not.toMatch(/provider-secret-key|private request payload|private-code|\?code/);
});

test('defensive headers cover HTML, API and immutable responses without overriding route headers', async () => {
	const html = await run(
		'https://app.example/',
		new Response('<h1>Home</h1>', { headers: { 'content-type': 'text/html; charset=utf-8' } })
	);
	expect(html.response.headers.get('x-content-type-options')).toBe('nosniff');
	expect(html.response.headers.get('x-frame-options')).toBe('DENY');
	expect(html.response.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
	expect(html.response.headers.get('permissions-policy')).toContain('camera=()');
	expect(html.response.headers.get('x-request-id')).toBe(html.current.locals.requestId);
	expect(html.response.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
	expect(html.response.headers.get('x-request-id')).not.toBe('attacker-supplied-id');
	expect(html.response.headers.get('cache-control')).toBeNull();
	expect(html.response.headers.get('content-security-policy-report-only')).toContain(
		"default-src 'self'"
	);
	expect(html.response.headers.get('content-security-policy')).toBeNull();
	expect(html.response.headers.get('strict-transport-security')).toBeNull();

	const api = await run(
		'https://app.example/api/backend/health',
		new Response('{}', { headers: { 'content-type': 'application/json' } }),
		'/api/backend/health'
	);
	expect(api.response.headers.get('cache-control')).toBe('no-store');
	expect(api.response.headers.get('x-content-type-options')).toBe('nosniff');
	expect(api.response.headers.get('content-security-policy-report-only')).toContain(
		"frame-ancestors 'none'"
	);

	const immutable = await run(
		'https://app.example/api/assets/app.abc.js',
		new Response('body', {
			headers: { 'cache-control': 'public, max-age=31536000, immutable' }
		}),
		'/api/assets/app.abc.js'
	);
	expect(immutable.response.headers.get('cache-control')).toBe(
		'public, max-age=31536000, immutable'
	);
	expect(immutable.response.headers.get('x-frame-options')).toBe('DENY');

	const routePolicy = await run(
		'https://app.example/auth/callback',
		new Response(null, {
			status: 303,
			headers: { location: '/apps/notes', 'referrer-policy': 'no-referrer' }
		}),
		'/auth/callback'
	);
	expect(routePolicy.response.headers.get('referrer-policy')).toBe('no-referrer');
	expect(routePolicy.response.headers.get('cache-control')).toBe('no-store');
});

test('CSP report-only, enforced and off modes are validated and rendered safely', async () => {
	state.privateEnv.SECURITY_CSP_MODE = 'report-only';
	const reportOnly = await run(
		'https://app.example/',
		new Response('<p>ok</p>', { headers: { 'content-type': 'text/html' } })
	);
	const reportOnlyHeader =
		reportOnly.response.headers.get('content-security-policy-report-only') ?? '';
	expect(reportOnlyHeader).toContain("script-src 'self'");
	expect(reportOnlyHeader).toContain("style-src 'self'");
	expect(reportOnlyHeader).toContain("style-src-attr 'unsafe-inline'");
	expect(reportOnlyHeader).toContain("frame-ancestors 'none'");
	expect(reportOnlyHeader).toContain(`report-uri ${DEFAULT_CSP_REPORT_URI}`);
	expect(reportOnlyHeader).toContain('https://*.convex.cloud');
	expect(reportOnlyHeader).toContain('wss://*.convex.cloud');
	expect(reportOnlyHeader).toContain('https://us.i.posthog.com');
	expect(reportOnlyHeader).not.toMatch(/script-src[^;]*unsafe-inline/);
	expect(reportOnlyHeader).not.toMatch(/unsafe-eval/);
	expect(reportOnly.response.headers.get('content-security-policy')).toBeNull();

	state.privateEnv.SECURITY_CSP_MODE = 'enforce';
	state.privateEnv.SECURITY_CSP_REPORT_URI = 'https://collector.example/csp';
	const enforced = await run(
		'https://app.example/',
		new Response('<p>ok</p>', { headers: { 'content-type': 'text/html' } })
	);
	const enforcedHeader = enforced.response.headers.get('content-security-policy') ?? '';
	expect(enforcedHeader).toContain("script-src 'self'");
	expect(enforcedHeader).toContain('report-uri https://collector.example/csp');
	expect(enforcedHeader).not.toMatch(/script-src[^;]*unsafe-inline/);
	expect(enforced.response.headers.get('content-security-policy-report-only')).toBeNull();

	state.privateEnv.SECURITY_CSP_MODE = 'off';
	const off = await run('https://app.example/', new Response('<p>ok</p>'));
	expect(off.response.headers.get('content-security-policy')).toBeNull();
	expect(off.response.headers.get('content-security-policy-report-only')).toBeNull();

	const nativeReport = nativeCspConfig({ SECURITY_CSP_MODE: 'report-only' }, { dev: false });
	expect(nativeReport?.mode).toBe('auto');
	expect(nativeReport?.directives).toBeUndefined();
	expect(nativeReport?.reportOnly?.['report-uri']).toEqual([DEFAULT_CSP_REPORT_URI]);
	expect(nativeReport?.reportOnly?.['script-src']).toEqual(['self']);
	expect(nativeReport?.reportOnly?.['style-src-attr']).toEqual(['unsafe-inline']);
	expect(nativeReport?.reportOnly?.['connect-src']).toEqual(
		expect.arrayContaining(['https://*.convex.cloud', 'wss://*.convex.cloud'])
	);

	const nativeEnforced = nativeCspConfig({ SECURITY_CSP_MODE: 'enforce' }, { dev: false });
	expect(nativeEnforced?.reportOnly).toBeUndefined();
	expect(nativeEnforced?.directives?.['script-src']).toEqual(['self']);
	expect(nativeEnforced?.directives?.['frame-ancestors']).toEqual(['none']);
	expect(nativeEnforced?.directives?.['style-src-attr']).toEqual(['unsafe-inline']);
	expect(nativeCspConfig({ SECURITY_CSP_MODE: 'off' })).toBeUndefined();

	const devDirectives = nativeCspConfig({ SECURITY_CSP_MODE: 'enforce' }, { dev: true });
	expect(devDirectives?.directives?.['connect-src']).toEqual(
		expect.arrayContaining(['ws://localhost:*', 'ws://127.0.0.1:*'])
	);
});

test('default API policy stays byte-identical across per-request overrides', async () => {
	const cases: Record<string, string>[] = [
		{},
		{ SECURITY_CSP_MODE: 'enforce' },
		{ SECURITY_CSP_CONNECT_SRC: 'https://custom.example' },
		{ PUBLIC_CONVEX_URL: 'https://tenant.example' },
		{ SECURITY_CSP_REPORT_URI: '/custom-report' },
		{ NODE_ENV: 'development' },
		{}
	];
	const ids = new Set<string>();
	for (const env of cases) {
		clearEnv();
		Object.assign(state.privateEnv, env);
		const { response } = await run('https://app.example/api/backend/health', new Response('ok'));
		const native = nativeCspConfig(env);
		const mode = native?.directives
			? 'content-security-policy'
			: 'content-security-policy-report-only';
		expect(response.headers.get(mode)).toBe(
			formatCspHeader(native?.directives ?? native?.reportOnly ?? {})
		);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const id = response.headers.get('x-request-id');
		expect(id).toBeTruthy();
		if (id) ids.add(id);
	}
	expect(ids.size).toBe(cases.length);
});

test('native SvelteKit CSP headers are preserved without adding a conflicting policy', async () => {
	state.privateEnv.SECURITY_CSP_MODE = 'enforce';
	const nativeHeader =
		"default-src 'self'; script-src 'nonce-native' 'self'; style-src 'self'; frame-ancestors 'none'";
	const current = event('https://app.example/');
	const response = await handle({
		event: current,
		resolve: async () =>
			new Response('<p>ok</p>', {
				headers: { 'content-type': 'text/html', 'content-security-policy': nativeHeader }
			})
	});
	expect(response.headers.get('content-security-policy')).toBe(nativeHeader);
	expect(response.headers.get('content-security-policy-report-only')).toBeNull();

	state.privateEnv.SECURITY_CSP_MODE = 'off';
	const preserved = await run(
		'https://app.example/',
		new Response('<p>ok</p>', {
			headers: { 'content-type': 'text/html', 'content-security-policy-report-only': nativeHeader }
		})
	);
	expect(preserved.response.headers.get('content-security-policy-report-only')).toBe(nativeHeader);
});

test('invalid configuration fails safe and rejects directive or header injection via env', async () => {
	const malicious = {
		SECURITY_CSP_MODE: 'enforce\r\nX-Injected: 1',
		SECURITY_CSP_REPORT_URI: "/api/csp-report; script-src 'unsafe-inline'\r\nX-Evil: 1",
		SECURITY_CSP_CONNECT_SRC: 'https://good.example https://evil.example; script-src *',
		SECURITY_HSTS_MAX_AGE: '31536000\r\nX-Hsts: 1',
		SECURITY_HSTS_INCLUDE_SUBDOMAINS: 'yes'
	};
	const config = resolveSecurityHeadersConfig(malicious);
	expect(config.cspMode).toBe('report-only');
	expect(config.cspReportUri).toBe(DEFAULT_CSP_REPORT_URI);
	expect(config.cspConnectSrc).toEqual([]);
	expect(config.hstsMaxAge).toBe(0);
	expect(config.hstsIncludeSubdomains).toBe(false);
	expect(resolveSecurityHeadersConfig({ SECURITY_CSP_MODE: 'bogus' }).cspMode).toBe('report-only');
	expect(
		resolveSecurityHeadersConfig({
			SECURITY_CSP_MODE: 'enforce',
			SECURITY_HSTS_MAX_AGE: '63072001'
		}).hstsMaxAge
	).toBe(0);
	expect(
		resolveSecurityHeadersConfig({ SECURITY_CSP_CONNECT_SRC: "'unsafe-inline'" }).cspConnectSrc
	).toEqual([]);
	expect(
		resolveSecurityHeadersConfig({ SECURITY_CSP_CONNECT_SRC: 'https://*.cdn.example' })
			.cspConnectSrc
	).toEqual(['https://*.cdn.example']);
	const injectedPublic = resolveSecurityHeadersConfig({
		PUBLIC_CONVEX_URL: 'https://ok.convex.cloud; script-src *',
		PUBLIC_POSTHOG_HOST: 'http://evil.example'
	});
	expect(injectedPublic.cspConnectSrc).toEqual([]);
	const legitimatePublic = resolveSecurityHeadersConfig({
		PUBLIC_CONVEX_URL: 'https://demo.convex.cloud',
		PUBLIC_POSTHOG_HOST: 'https://posthog.example'
	});
	expect(legitimatePublic.cspConnectSrc).toEqual([
		'https://demo.convex.cloud',
		'wss://demo.convex.cloud',
		'https://posthog.example'
	]);

	Object.assign(state.privateEnv, malicious);
	const result = await run(
		'https://app.example/',
		new Response('<p>ok</p>', { headers: { 'content-type': 'text/html' } })
	);
	expect(result.response.headers.get('x-injected')).toBeNull();
	expect(result.response.headers.get('x-evil')).toBeNull();
	expect(result.response.headers.get('x-hsts')).toBeNull();
	expect(result.response.headers.get('strict-transport-security')).toBeNull();
	expect(result.response.headers.get('content-security-policy')).toBeNull();
	const csp = result.response.headers.get('content-security-policy-report-only') ?? '';
	expect(csp).toContain("script-src 'self'");
	expect(csp).toContain('report-uri /api/csp-report');
	expect(csp).not.toMatch(/script-src[^;]*unsafe-inline/);
	expect(csp).not.toContain('script-src *');
	expect(csp).not.toContain('evil.example');
	expect(csp).not.toContain('good.example');

	const native = nativeCspConfig(malicious, { dev: false });
	expect(native?.directives).toBeUndefined();
	expect(native?.reportOnly?.['script-src']).toEqual(['self']);
	expect(native?.reportOnly?.['report-uri']).toEqual([DEFAULT_CSP_REPORT_URI]);
	expect(native?.reportOnly?.['connect-src']).not.toContain('https://good.example');

	clearEnv();
	state.privateEnv.SECURITY_CSP_MODE = 'enforce';
	state.privateEnv.SECURITY_CSP_CONNECT_SRC = 'https://api.example https://*.cdn.example';
	const valid = await run('https://app.example/', new Response('<p>ok</p>'));
	const validHeader = valid.response.headers.get('content-security-policy') ?? '';
	expect(validHeader).toContain('https://api.example');
	expect(validHeader).toContain('https://*.cdn.example');
});

test('formatCspHeader quotes keywords and omits empty directives', () => {
	expect(
		formatCspHeader({
			'default-src': ['self'],
			'style-src-attr': ['unsafe-inline'],
			'img-src': ['self', 'data:'],
			'report-uri': ['/api/csp-report']
		})
	).toBe(
		"default-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; report-uri /api/csp-report"
	);
	expect(formatCspHeader({ 'object-src': [] })).toBe('');
});

test('HSTS is emitted only when explicitly configured for non-local HTTPS requests', async () => {
	const noHsts = await run('https://app.example/', new Response('ok'));
	expect(noHsts.response.headers.get('strict-transport-security')).toBeNull();

	state.privateEnv.SECURITY_HSTS_MAX_AGE = '31536000';
	const https = await run('https://app.example/', new Response('ok'));
	expect(https.response.headers.get('strict-transport-security')).toBe('max-age=31536000');

	state.privateEnv.SECURITY_HSTS_INCLUDE_SUBDOMAINS = 'true';
	const includeSubdomains = await run('https://staging.app.example/', new Response('ok'));
	expect(includeSubdomains.response.headers.get('strict-transport-security')).toBe(
		'max-age=31536000; includeSubDomains'
	);

	for (const url of [
		'http://app.example/',
		'http://localhost:5173/',
		'https://localhost:5173/',
		'https://127.0.0.1:5173/',
		'https://[::1]:5173/',
		'https://[fe80::1]/',
		'https://[fc00::1]/',
		'https://[fd12::1]/',
		'https://[::ffff:127.0.0.1]/'
	]) {
		const local = await run(url, new Response('ok'));
		expect(local.response.headers.get('strict-transport-security'), url).toBeNull();
	}

	state.privateEnv.SECURITY_HSTS_MAX_AGE = '0';
	const disabled = await run('https://app.example/', new Response('ok'));
	expect(disabled.response.headers.get('strict-transport-security')).toBeNull();

	state.privateEnv.SECURITY_HSTS_MAX_AGE = 'abc';
	const invalid = await run('https://app.example/', new Response('ok'));
	expect(invalid.response.headers.get('strict-transport-security')).toBeNull();
});
