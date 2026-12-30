import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';

interface StagingCaseCheck {
	id: string;
	pass: boolean;
	detail: string;
}

interface StagingCase {
	id: string;
	title: string;
	status: 'PASS' | 'FAIL' | 'BLOCKED' | 'UNTESTED';
	reason?: string;
	detail?: string;
	checks: StagingCaseCheck[];
}

interface StagingReport {
	schema: string;
	generatedAt: string;
	mode: 'live-staging' | 'fixture-local';
	evidenceKind: 'live-staging' | 'fixture-local';
	liveClaim: boolean;
	build: string;
	authProfile: string;
	target: {
		origin: string;
		allowlistMatch: string;
		convexConfigured: boolean;
		convexOrigin: string | null;
	};
	configuredEnvNames: string[];
	cases: StagingCase[];
	summary: { pass: number; fail: number; blocked: number; untested: number; total: number };
	exitCode: number;
	limitations: string[];
}

interface FixtureState {
	authLoginCalls: number;
	authTokenCalls: number;
	authRefreshCalls: number;
	authLogoutCalls: number;
	aiChatRequests: number;
	providerRequests: number;
	providerAborts: number;
	mcpReadCalls: number;
	mcpWriteCalls: number;
	mcpHiddenCalls: number;
	mcpListCalls: number;
	mcpToolCalls: string[];
	convexQueries: number;
	convexNotesQueries: number;
	convexMutationCalls: number;
	notesQueryUnavailable: boolean;
	notes: Map<string, { id: string; owner: string; body: string }>;
}

interface Fixtures {
	baseUrl: string;
	providerUrl: string;
	mcpUrl: string;
	env: Record<string, string>;
	secrets: Record<string, string | Map<string, unknown>>;
	state: FixtureState;
	close: () => Promise<void>;
}

interface StagingConfig {
	help?: boolean;
	json?: boolean;
	mode?: string;
	baseUrl?: string;
	allowedOrigins?: string[];
	convexUrl?: string | null;
	authProfile?: string;
	timeoutMs?: number;
	maxResponseBytes?: number;
	build?: string;
	configuredEnvNames?: string[];
	fixture?: Record<string, string>;
}

interface StagingCoreModule {
	EXIT: Record<string, number>;
	STAGING_ENV: Record<string, string>;
	DEEPSEEK_MODEL: string;
	MCP_PRESET_ALIAS: string;
	MCP_PRESET_SAFE_TOOL: string;
	StagingConfigError: new (message?: string) => Error & { code?: string };
	StagingHttpError: new (message?: string) => Error & { code?: string; status?: number };
	normalizeStagingOrigin: (value: string, label?: string) => string;
	parseAllowedStagingOrigins: (value: string | string[]) => string[];
	resolveRunConfig: (argv?: string[], env?: Record<string, string | undefined>) => StagingConfig;
	createFixtureStagingConfig: (
		fixtures: Fixtures,
		options?: Record<string, unknown>
	) => StagingConfig;
	createStagingHttpClient: (options: {
		baseUrl: string;
		timeoutMs?: number;
		maxResponseBytes?: number;
		fetchImpl?: typeof fetch;
	}) => {
		open: (path: string, options?: Record<string, unknown>) => Promise<unknown>;
		request: (
			path: string,
			options?: Record<string, unknown>
		) => Promise<{
			status: number;
			headers: Headers;
			text: string;
			json: unknown;
			setCookies: string[];
		}>;
	};
	formatStagingReport: (report: StagingReport) => string;
	formatCliConfigError: (error: unknown) => string;
	parseStagingReport: (input: string | StagingReport) => StagingReport;
	computeExitCode: (cases: StagingCase[]) => number;
	isSafeReadToolName: (name: string) => boolean;
	redactSecrets: (text: string, secrets?: string[]) => string;
	secretValuesFromEnv: (env?: Record<string, string | undefined>) => string[];
	runStagingAcceptance: (
		config: StagingConfig,
		env?: Record<string, string | undefined>,
		deps?: { fetchImpl?: typeof fetch }
	) => Promise<StagingReport>;
}

interface FixturesModule {
	startStagingFixtures: (options?: Record<string, unknown>) => Promise<Fixtures>;
}

interface RunModule {
	EXIT: Record<string, number>;
	runFixture: (options?: Record<string, unknown>) => Promise<{
		report: StagingReport;
		secrets: string[];
		fixtureState: FixtureState;
	}>;
}

async function loadScript<T>(name: string): Promise<T> {
	const url = new URL(`../scripts/${name}`, import.meta.url).href;
	return (await import(/* @vite-ignore */ url)) as T;
}

type ScriptResult = { code: number | null; signal: string | null; stdout: string; stderr: string };

function runNode(
	args: string[],
	env: Record<string, string | undefined> = {},
	timeoutMs = 20_000
): Promise<ScriptResult> {
	return new Promise((resolveRun, rejectRun) => {
		const child = spawn(process.execPath, args, {
			cwd: fileURLToPath(new URL('..', import.meta.url)),
			env: { PATH: process.env.PATH ?? '', ...env },
			stdio: ['ignore', 'pipe', 'pipe']
		});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			rejectRun(new Error(`staging child timed out after ${timeoutMs} ms`));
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
			rejectRun(error);
		});
		child.once('close', (code, signal) => {
			clearTimeout(timer);
			resolveRun({ code, signal, stdout, stderr });
		});
	});
}

const scriptPath = fileURLToPath(new URL('../scripts/staging-run.mjs', import.meta.url));
const openFixtures: Fixtures[] = [];

afterEach(async () => {
	while (openFixtures.length) {
		const fixture = openFixtures.pop();
		if (fixture) await fixture.close();
	}
});

async function fixtureHarness(options: Record<string, unknown> = {}): Promise<Fixtures> {
	const fixturesModule = await loadScript<FixturesModule>('staging-fixtures.mjs');
	const fixtures = await fixturesModule.startStagingFixtures(options);
	openFixtures.push(fixtures);
	return fixtures;
}

function liveFixtureConfig(fixtures: Fixtures): StagingConfig {
	return {
		mode: 'live-staging',
		baseUrl: fixtures.baseUrl,
		allowedOrigins: [fixtures.baseUrl],
		convexUrl: fixtures.baseUrl,
		authProfile: 'google-oidc',
		timeoutMs: 5000,
		maxResponseBytes: 524_288,
		build: 'live-branch-fixture',
		configuredEnvNames: []
	};
}

function fixtureMarkers(fixtures: Fixtures): { markerA: string; markerB: string } {
	return {
		markerA: String(fixtures.secrets.notesMarkerA),
		markerB: String(fixtures.secrets.notesMarkerB)
	};
}

function caseById(report: StagingReport, id: string): StagingCase {
	const found = report.cases.find((item) => item.id === id);
	if (!found) throw new Error(`Missing case ${id}`);
	return found;
}

describe('staging runner configuration and safety', () => {
	test('no explicit target is UNTESTED with non-zero exit and no production fallback', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		expect(() => core.resolveRunConfig([], {})).toThrow();
		try {
			core.resolveRunConfig([], {
				PUBLIC_SITE_URL: 'https://production.example',
				PUBLIC_CONVEX_URL: 'https://production.convex.cloud'
			});
			throw new Error('Expected no-target error');
		} catch (error) {
			expect(error).toBeInstanceOf(core.StagingConfigError);
			expect((error as Error & { code?: string }).code).toBe('no-target');
		}
		const result = await runNode([scriptPath, '--json'], {
			PUBLIC_SITE_URL: 'https://production.example',
			PUBLIC_CONVEX_URL: 'https://production.convex.cloud'
		});
		expect(result.code).toBe(core.EXIT.NO_TARGET);
		expect(result.stdout).toBe('');
		expect(result.stderr).toContain('UNTESTED: no target');
		expect(result.stderr).not.toContain('production.example');
	});

	test('invalid config, non-allowlisted origins, wildcards and credentials are refused', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const base = {
			STAGING_BASE_URL: 'https://staging.example.test',
			STAGING_ALLOWED_ORIGINS: 'https://staging.example.test'
		};
		expect(core.resolveRunConfig([], base).mode).toBe('live-staging');
		const invalidCases: Array<[string[], Record<string, string>]> = [
			[
				['--base-url', 'http://staging.example.test'],
				{ STAGING_ALLOWED_ORIGINS: 'http://staging.example.test' }
			],
			[[], { STAGING_BASE_URL: 'https://staging.example.test' }],
			[
				['--base-url', 'https://other.example.test'],
				{ STAGING_ALLOWED_ORIGINS: 'https://staging.example.test' }
			],
			[
				['--base-url', 'https://staging.example.test'],
				{ STAGING_ALLOWED_ORIGINS: 'https://*.example.test' }
			],
			[
				['--base-url', 'https://user:pass@staging.example.test'],
				{ STAGING_ALLOWED_ORIGINS: 'https://staging.example.test' }
			],
			[
				['--base-url', 'https://staging.example.test/path'],
				{ STAGING_ALLOWED_ORIGINS: 'https://staging.example.test' }
			],
			[
				['--base-url', 'https://staging.example.test?x=1'],
				{ STAGING_ALLOWED_ORIGINS: 'https://staging.example.test' }
			],
			[[], { ...base, STAGING_CONVEX_URL: 'https://other.convex.cloud' }],
			[['--timeout-ms', '10'], base],
			[['--max-response-bytes', '999999999'], base],
			[['--auth-profile', 'unknown'], base],
			[['--build', 'bad label'], base]
		];
		for (const [argv, env] of invalidCases) {
			expect(() => core.resolveRunConfig(argv, env)).toThrow(core.StagingConfigError);
		}
		const convexOk = core.resolveRunConfig([], {
			...base,
			STAGING_CONVEX_URL: 'https://staging-convex.example.test',
			STAGING_ALLOWED_ORIGINS: 'https://staging.example.test,https://staging-convex.example.test'
		});
		expect(convexOk.convexUrl).toBe('https://staging-convex.example.test');
		expect(
			core.resolveRunConfig([], { ...base, STAGING_AUTH_PROFILE: 'better-auth' }).authProfile
		).toBe('better-auth');
		expect(core.resolveRunConfig([], { ...base, STAGING_AUTH_PROFILE: 'workos' }).authProfile).toBe(
			'workos'
		);
		const fixtureConfig = core.resolveRunConfig(['--fixture', '--json'], {});
		expect(fixtureConfig.mode).toBe('fixture-local');

		const invalidResult = await runNode([scriptPath, '--json'], {
			STAGING_BASE_URL: 'http://staging.example.test',
			STAGING_ALLOWED_ORIGINS: 'http://staging.example.test'
		});
		expect(invalidResult.code).toBe(core.EXIT.INVALID_CONFIG);
		expect(invalidResult.stdout).toBe('');
		expect(invalidResult.stderr).toContain('UNTESTED: invalid config');
	});

	test('configured env report lists names only and never secret values', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const secretA = 'synthetic-secret-cookie-a-value';
		const secretB = 'synthetic-secret-ai-key-value';
		const markerA = 'synthetic-marker-a-value';
		const markerB = 'synthetic-marker-b-value';
		const config = core.resolveRunConfig([], {
			STAGING_BASE_URL: 'https://staging.example.test',
			STAGING_ALLOWED_ORIGINS: 'https://staging.example.test',
			STAGING_AUTH_COOKIE_A: `starter-session=${secretA}`,
			STAGING_NOTES_MARKER_A: markerA,
			STAGING_NOTES_MARKER_B: markerB,
			STAGING_AI_API_KEY: secretB,
			STAGING_ENABLE_LIVE_AI: 'false'
		});
		expect(config.configuredEnvNames).toContain('STAGING_AUTH_COOKIE_A');
		expect(config.configuredEnvNames).toContain('STAGING_AI_API_KEY');
		expect(config.configuredEnvNames).toContain('STAGING_NOTES_MARKER_A');
		expect(config.configuredEnvNames).toContain('STAGING_NOTES_MARKER_B');
		const serialized = JSON.stringify(config);
		expect(serialized).not.toContain(secretA);
		expect(serialized).not.toContain(secretB);
		expect(serialized).not.toContain(markerA);
		expect(serialized).not.toContain(markerB);
		const error = new core.StagingConfigError('safe config message');
		expect(core.formatCliConfigError(error)).toBe('UNTESTED: invalid config: safe config message');
	});

	test('HTTP client refuses redirects, unsafe paths and oversized bodies without retries', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const requests: { url: string; init: RequestInit }[] = [];
		const redirectFetch = (async (url: string | URL | Request, init?: RequestInit) => {
			requests.push({ url: String(url), init: init ?? {} });
			return new Response(null, { status: 302, headers: { location: 'https://evil.example/' } });
		}) as typeof fetch;
		const client = core.createStagingHttpClient({
			baseUrl: 'https://staging.example.test',
			timeoutMs: 2000,
			maxResponseBytes: 4096,
			fetchImpl: redirectFetch
		});
		await expect(client.request('/auth/login')).rejects.toMatchObject({
			code: 'redirect-refused',
			status: 302
		});
		expect(requests).toHaveLength(1);
		expect(requests[0].init.redirect).toBe('manual');
		const allowed = await client.request('/auth/login', {
			allowRedirectStatuses: [302]
		});
		expect(allowed.status).toBe(302);
		expect(requests).toHaveLength(2);
		await expect(client.request('//evil.example/path')).rejects.toMatchObject({
			code: 'invalid-path'
		});
		await expect(client.request('/auth/token?redirect=https://evil.example')).rejects.toMatchObject(
			{
				code: 'invalid-path'
			}
		);
		expect(requests).toHaveLength(2);

		const largeFetch = (async () =>
			new Response(new Uint8Array(5000).fill(65), { status: 200 })) as typeof fetch;
		const largeClient = core.createStagingHttpClient({
			baseUrl: 'https://staging.example.test',
			timeoutMs: 2000,
			maxResponseBytes: 4096,
			fetchImpl: largeFetch
		});
		await expect(largeClient.request('/api/mcp/tools')).rejects.toMatchObject({
			code: 'response-too-large'
		});

		const timeoutFetch = (async () => {
			throw Object.assign(new Error('timed out'), { name: 'TimeoutError' });
		}) as typeof fetch;
		const timeoutClient = core.createStagingHttpClient({
			baseUrl: 'https://staging.example.test',
			timeoutMs: 500,
			fetchImpl: timeoutFetch
		});
		await expect(timeoutClient.request('/api/query')).rejects.toMatchObject({ code: 'timeout' });
	});

	test('redaction masks values and cookie contents; safe tool names reject mutations', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const cookie = 'starter-session=super-secret-cookie-value';
		const key = 'super-secret-ai-key-value';
		const markerA = 'super-secret-marker-a-value';
		const markerB = 'super-secret-marker-b-value';
		const secrets = core.secretValuesFromEnv({
			STAGING_AUTH_COOKIE_A: cookie,
			STAGING_AI_API_KEY: key,
			STAGING_NOTES_MARKER_A: markerA,
			STAGING_NOTES_MARKER_B: markerB,
			CAPABILITY_ACCESS_TOKEN: 'synthetic-operator-token-1234567890'
		});
		expect(secrets).toContain('super-secret-cookie-value');
		expect(secrets).toContain(key);
		expect(secrets).toContain(markerA);
		expect(secrets).toContain(markerB);
		const redacted = core.redactSecrets(
			`cookie ${cookie} key ${key} marker ${markerA} marker ${markerB} token synthetic-operator-token-1234567890`,
			secrets
		);
		expect(redacted).not.toContain('super-secret-cookie-value');
		expect(redacted).not.toContain(key);
		expect(redacted).not.toContain(markerA);
		expect(redacted).not.toContain(markerB);
		expect(redacted).not.toContain('synthetic-operator-token-1234567890');
		expect(redacted).toContain('[redacted]');
		expect(core.isSafeReadToolName('fixture_read_status')).toBe(true);
		expect(core.isSafeReadToolName('starter_status')).toBe(true);
		expect(core.isSafeReadToolName('list_items')).toBe(true);
		expect(core.isSafeReadToolName('fixture_write_probe')).toBe(false);
		expect(core.isSafeReadToolName('write_note')).toBe(false);
		expect(core.isSafeReadToolName('delete_note')).toBe(false);
		expect(core.isSafeReadToolName('execute_tool')).toBe(false);
		expect(core.isSafeReadToolName('something')).toBe(false);
	});
});

describe('staging runner fixture end-to-end and report parsing', () => {
	test('local fixture run exercises OAuth, Convex, streaming AI and real MCP SDK over HTTP', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const config = core.createFixtureStagingConfig(fixtures, { build: 'fixture-test' });
		const report = await core.runStagingAcceptance(config, fixtures.env);
		const serialized = JSON.stringify(report);
		expect(report.mode).toBe('fixture-local');
		expect(report.evidenceKind).toBe('fixture-local');
		expect(report.liveClaim).toBe(false);
		expect(report.summary).toEqual({ pass: 11, fail: 0, blocked: 0, untested: 0, total: 11 });
		expect(report.exitCode).toBe(core.EXIT.PASS);
		expect(core.parseStagingReport(serialized)).toMatchObject({
			schema: 'staging-acceptance/v1',
			mode: 'fixture-local'
		});
		const { markerA, markerB } = fixtureMarkers(fixtures);
		const secretValues = [
			...core.secretValuesFromEnv(fixtures.env),
			String(fixtures.secrets.cookieA),
			String(fixtures.secrets.cookieB),
			String(fixtures.secrets.userAToken),
			String(fixtures.secrets.userBToken),
			markerA,
			markerB
		];
		for (const secret of secretValues) {
			expect(serialized).not.toContain(secret);
		}
		expect(serialized).not.toContain(markerA);
		expect(serialized).not.toContain(markerB);
		expect(serialized).not.toContain('fixture-subject-a');
		expect(serialized).not.toContain('fixture-subject-b');
		expect(serialized).not.toContain('fixture-id-token');
		expect(caseById(report, 'oauth-ab-sessions').status).toBe('PASS');
		expect(caseById(report, 'oauth-refresh').status).toBe('PASS');
		expect(caseById(report, 'oauth-logout').status).toBe('PASS');
		expect(caseById(report, 'convex-public-status').status).toBe('PASS');
		expect(caseById(report, 'convex-isolation').status).toBe('PASS');
		expect(caseById(report, 'convex-isolation').detail).toContain('Fixture-local');
		expect(caseById(report, 'ai-deepseek-1214-stream').status).toBe('PASS');
		expect(caseById(report, 'ai-deepseek-1214-stop').status).toBe('PASS');
		expect(caseById(report, 'mcp-server-discovery-status').status).toBe('PASS');
		expect(caseById(report, 'mcp-tools-list').status).toBe('PASS');
		expect(caseById(report, 'mcp-tools-safe-read').status).toBe('PASS');

		expect(fixtures.state.authLoginCalls).toBe(1);
		expect(fixtures.state.authRefreshCalls).toBeGreaterThanOrEqual(1);
		expect(fixtures.state.authLogoutCalls).toBe(1);
		expect(fixtures.state.convexQueries).toBe(1);
		expect(fixtures.state.convexNotesQueries).toBe(0);
		expect(fixtures.state.convexMutationCalls).toBe(0);
		expect(fixtures.state.providerRequests).toBeGreaterThanOrEqual(2);
		expect(fixtures.state.providerAborts).toBeGreaterThanOrEqual(1);
		expect(fixtures.state.mcpListCalls).toBe(1);
		expect(fixtures.state.mcpReadCalls).toBe(1);
		expect(fixtures.state.mcpWriteCalls).toBe(0);
		expect(fixtures.state.mcpHiddenCalls).toBe(0);
		expect(fixtures.state.mcpToolCalls).toEqual([core.MCP_PRESET_SAFE_TOOL]);
	});

	test('matching model on the wrong provider never receives the staging key', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness({ aiProvider: 'openai' });
		const config = core.createFixtureStagingConfig(fixtures, {});
		const report = await core.runStagingAcceptance(config, fixtures.env);
		for (const id of ['ai-deepseek-1214-stream', 'ai-deepseek-1214-stop']) {
			expect(caseById(report, id)).toMatchObject({
				status: 'BLOCKED',
				reason: 'deepseek-1214-not-configured'
			});
		}
		expect(fixtures.state.aiChatRequests).toBe(0);
		expect(fixtures.state.providerRequests).toBe(0);
	});

	test('missing prerequisites are BLOCKED/non-zero, never reported as PASS', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const config = core.createFixtureStagingConfig(fixtures, {});
		const env = { ...fixtures.env };
		delete env.STAGING_AUTH_COOKIE_B;
		delete env.STAGING_AI_API_KEY;
		const report = await core.runStagingAcceptance(config, env);
		expect(caseById(report, 'oauth-ab-sessions').status).toBe('BLOCKED');
		expect(caseById(report, 'oauth-ab-sessions').reason).toBe('auth-cookie-not-provided');
		expect(caseById(report, 'ai-deepseek-1214-stream').status).toBe('BLOCKED');
		expect(caseById(report, 'ai-deepseek-1214-stream').reason).toBe('ai-key-not-provided');
		expect(caseById(report, 'ai-deepseek-1214-stop').status).toBe('BLOCKED');
		expect(report.exitCode).toBe(core.EXIT.BLOCKED);
		expect(report.exitCode).not.toBe(core.EXIT.PASS);
		expect(report.summary.blocked).toBeGreaterThanOrEqual(3);
		expect(core.parseStagingReport(report).exitCode).toBe(core.EXIT.BLOCKED);
	});

	test('live mode without Convex URL marks isolation BLOCKED and keeps live evidence labels', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		let fetchCalls = 0;
		const fetchImpl = (async () => {
			fetchCalls += 1;
			return new Response(JSON.stringify({ message: 'missing' }), {
				status: 404,
				headers: { 'content-type': 'application/json' }
			});
		}) as typeof fetch;
		const config: StagingConfig = {
			mode: 'live-staging',
			baseUrl: 'https://staging.example.test',
			allowedOrigins: ['https://staging.example.test'],
			convexUrl: null,
			authProfile: 'google-oidc',
			timeoutMs: 2000,
			maxResponseBytes: 4096,
			build: 'test',
			configuredEnvNames: []
		};
		const report = await core.runStagingAcceptance(config, {}, { fetchImpl });
		expect(report.mode).toBe('live-staging');
		expect(report.evidenceKind).toBe('live-staging');
		expect(report.liveClaim).toBe(true);
		expect(caseById(report, 'oauth-login-redirect').status).toBe('BLOCKED');
		expect(caseById(report, 'convex-public-status').status).toBe('BLOCKED');
		expect(caseById(report, 'convex-isolation').status).toBe('BLOCKED');
		expect(caseById(report, 'convex-isolation').reason).toBe('convex-url-not-configured');
		expect(caseById(report, 'convex-isolation').detail).toContain('STAGING_CONVEX_URL');
		expect(report.exitCode).toBe(core.EXIT.BLOCKED);
		expect(fetchCalls).toBe(1);
	});

	test('live read-only notes isolation passes against pre-seeded fixture accounts and redacts markers/tokens', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const { markerA, markerB } = fixtureMarkers(fixtures);
		const report = await core.runStagingAcceptance(liveFixtureConfig(fixtures), fixtures.env);
		const isolation = caseById(report, 'convex-isolation');
		expect(report.mode).toBe('live-staging');
		expect(isolation.status).toBe('PASS');
		expect(isolation.reason).toBeUndefined();
		expect(isolation.detail).toContain('no mutation');
		expect(isolation.checks.map((check) => check.id)).toEqual(
			expect.arrayContaining([
				'notes-query-a-http',
				'notes-query-b-http',
				'marker-a-visible-only-to-a',
				'marker-b-visible-only-to-b',
				'no-cross-visible-markers'
			])
		);
		expect(fixtures.state.convexNotesQueries).toBe(2);
		expect(fixtures.state.convexMutationCalls).toBe(0);
		const serialized = JSON.stringify(report);
		for (const secret of [
			...core.secretValuesFromEnv(fixtures.env),
			markerA,
			markerB,
			'fixture-id-token-a',
			'fixture-id-token-b',
			'fixture-refreshed-id'
		]) {
			expect(serialized).not.toContain(secret);
		}
		expect(serialized).not.toContain(markerA);
		expect(serialized).not.toContain(markerB);
	});

	test('live notes isolation FAILS when one account can see the other marker', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const { markerA, markerB } = fixtureMarkers(fixtures);
		fixtures.state.notes.set('fx-cross-leak', {
			id: 'fx-cross-leak',
			owner: 'user-a',
			body: markerB
		});
		const report = await core.runStagingAcceptance(liveFixtureConfig(fixtures), fixtures.env);
		const isolation = caseById(report, 'convex-isolation');
		expect(isolation.status).toBe('FAIL');
		expect(isolation.reason).toBe('marker-cross-visible');
		expect(isolation.checks.find((check) => check.id === 'no-cross-visible-markers')?.pass).toBe(
			false
		);
		expect(isolation.checks.find((check) => check.id === 'marker-a-visible-only-to-a')?.pass).toBe(
			false
		);
		expect(report.exitCode).toBe(core.EXIT.FAIL);
		expect(fixtures.state.convexMutationCalls).toBe(0);
		const serialized = JSON.stringify(report);
		expect(serialized).not.toContain(markerA);
		expect(serialized).not.toContain(markerB);
		expect(serialized).not.toContain('fixture-id-token');
	});

	test('live notes isolation is BLOCKED when a seed marker or prerequisite is missing', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const { markerA, markerB } = fixtureMarkers(fixtures);
		fixtures.state.notes.delete('fx-seed-a');
		const seedReport = await core.runStagingAcceptance(liveFixtureConfig(fixtures), fixtures.env);
		const seedIsolation = caseById(seedReport, 'convex-isolation');
		expect(seedIsolation.status).toBe('BLOCKED');
		expect(seedIsolation.reason).toBe('seed-marker-missing');
		expect(seedIsolation.checks.find((check) => check.id === 'seed-marker-a-present')?.pass).toBe(
			false
		);
		expect(
			seedIsolation.checks.find((check) => check.id === 'no-cross-visible-markers')?.pass
		).toBe(true);
		expect(seedReport.exitCode).toBe(core.EXIT.BLOCKED);
		expect(fixtures.state.convexMutationCalls).toBe(0);
		for (const marker of [markerA, markerB]) {
			expect(JSON.stringify(seedReport)).not.toContain(marker);
		}

		const markerFixtures = await fixtureHarness();
		const missingMarkersEnv = { ...markerFixtures.env };
		delete missingMarkersEnv.STAGING_NOTES_MARKER_A;
		delete missingMarkersEnv.STAGING_NOTES_MARKER_B;
		const markerReport = await core.runStagingAcceptance(
			liveFixtureConfig(markerFixtures),
			missingMarkersEnv
		);
		expect(caseById(markerReport, 'convex-isolation').status).toBe('BLOCKED');
		expect(caseById(markerReport, 'convex-isolation').reason).toBe('notes-marker-not-provided');
		expect(markerReport.exitCode).toBe(core.EXIT.BLOCKED);

		const missingCookiesEnv = { ...markerFixtures.env };
		delete missingCookiesEnv.STAGING_AUTH_COOKIE_A;
		delete missingCookiesEnv.STAGING_AUTH_COOKIE_B;
		const cookiesReport = await core.runStagingAcceptance(
			liveFixtureConfig(markerFixtures),
			missingCookiesEnv
		);
		expect(caseById(cookiesReport, 'convex-isolation').status).toBe('BLOCKED');
		expect(caseById(cookiesReport, 'convex-isolation').reason).toBe('auth-cookie-not-provided');

		markerFixtures.state.notesQueryUnavailable = true;
		const unavailableReport = await core.runStagingAcceptance(
			liveFixtureConfig(markerFixtures),
			markerFixtures.env
		);
		const unavailableIsolation = caseById(unavailableReport, 'convex-isolation');
		expect(unavailableIsolation.status).toBe('BLOCKED');
		expect(unavailableIsolation.reason).toBe('notes-query-unavailable');
		expect(unavailableReport.exitCode).toBe(core.EXIT.BLOCKED);
		expect(markerFixtures.state.convexMutationCalls).toBe(0);
	});

	test('safe read guards refuse mutation tool names and opt-in gates without network execution', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const config = core.createFixtureStagingConfig(fixtures, {});
		const toolReport = await core.runStagingAcceptance(config, {
			...fixtures.env,
			STAGING_MCP_SAFE_TOOL: 'fixture_write_probe'
		});
		expect(caseById(toolReport, 'mcp-tools-safe-read').status).toBe('BLOCKED');
		expect(caseById(toolReport, 'mcp-tools-safe-read').reason).toBe('safe-tool-not-read-only');
		expect(fixtures.state.mcpWriteCalls).toBe(0);
		expect(fixtures.state.mcpToolCalls).toEqual([]);

		const optInReport = await core.runStagingAcceptance(config, {
			...fixtures.env,
			STAGING_ENABLE_LIVE_MCP_READ: 'false'
		});
		expect(caseById(optInReport, 'mcp-tools-safe-read').status).toBe('BLOCKED');
		expect(caseById(optInReport, 'mcp-tools-safe-read').reason).toBe('live-mcp-read-not-opted-in');
		expect(fixtures.state.mcpReadCalls).toBe(0);
		expect(fixtures.state.mcpWriteCalls).toBe(0);
	});

	test('report parser rejects malformed or inconsistent reports', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness();
		const config = core.createFixtureStagingConfig(fixtures, {});
		const report = await core.runStagingAcceptance(config, fixtures.env);
		expect(() => core.parseStagingReport('{')).toThrow('valid JSON');
		const wrongSchema = { ...report, schema: 'other/v1' };
		expect(() => core.parseStagingReport(wrongSchema)).toThrow('schema');
		const wrongSummary = {
			...report,
			summary: { ...report.summary, pass: report.summary.pass - 1 }
		};
		expect(() => core.parseStagingReport(wrongSummary)).toThrow('summary');
		const wrongExit = {
			...report,
			exitCode: core.EXIT.PASS,
			cases: [{ ...report.cases[0], status: 'FAIL' as const }]
		};
		// Recompute summary is intentionally stale here; parser must reject either mismatch.
		expect(() => core.parseStagingReport(wrongExit)).toThrow();
		const badPass = {
			...report,
			cases: report.cases.map((item, index) =>
				index === 0
					? {
							...item,
							checks: [{ id: 'broken', pass: false, detail: 'failed' }]
						}
					: item
			)
		};
		expect(() => core.parseStagingReport(badPass)).toThrow('PASS');
		expect(
			core.computeExitCode([
				{ id: 'a', title: '', status: 'PASS', checks: [] },
				{ id: 'b', title: '', status: 'UNTESTED', checks: [] }
			])
		).toBe(core.EXIT.UNTESTED);
		expect(
			core.computeExitCode([
				{ id: 'a', title: '', status: 'UNTESTED', checks: [] },
				{ id: 'b', title: '', status: 'FAIL', checks: [] }
			])
		).toBe(core.EXIT.FAIL);
		expect(core.formatStagingReport(report)).toContain('Result: PASS (exit 0)');
	});

	test('CLI fixture smoke exits 0 with parseable JSON and help works', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const result = await runNode([scriptPath, '--fixture', '--json', '--build', 'fixture-cli']);
		expect(result.code).toBe(0);
		expect(result.stderr).toBe('');
		const report = core.parseStagingReport(result.stdout);
		expect(report.mode).toBe('fixture-local');
		expect(report.liveClaim).toBe(false);
		expect(report.build).toBe('fixture-cli');
		expect(report.summary.pass).toBe(11);
		expect(result.stdout).not.toMatch(
			/fx(?:cap|mcp|remote|key|sessa|sessb|usera|userb|marker-a|marker-b)-[0-9a-f]{36}/
		);
		const help = await runNode([scriptPath, '--help']);
		expect(help.code).toBe(0);
		expect(help.stdout).toContain('Usage: node scripts/staging-run.mjs');
		expect(help.stdout).toContain('STAGING_BASE_URL');
	});

	test('runFixture helper returns sanitized fixture state', async () => {
		const runModule = await loadScript<RunModule>('staging-run.mjs');
		const result = await runModule.runFixture({ build: 'helper' });
		expect(result.report.exitCode).toBe(0);
		expect(result.fixtureState.mcpWriteCalls).toBe(0);
		expect(result.fixtureState.mcpReadCalls).toBe(1);
		expect(result.fixtureState.providerAborts).toBeGreaterThanOrEqual(1);
		const serialized = JSON.stringify(result.report);
		for (const secret of result.secrets) expect(serialized).not.toContain(secret);
	});

	test('fixture server returns 404 for unknown paths and rejects unauthorized MCP', async () => {
		const fixtures = await fixtureHarness();
		const response = await fetch(`${fixtures.baseUrl}/fixture/not-a-route`);
		expect(response.status).toBe(404);
		const unauthorized = await fetch(`${fixtures.baseUrl}/api/mcp/server`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: '{}'
		});
		expect(unauthorized.status).toBe(401);
	});

	test('explicit auth profile selects the expected provider redirect host', async () => {
		const core = await loadScript<StagingCoreModule>('staging-core.mjs');
		const fixtures = await fixtureHarness({ authProfile: 'workos' });
		const config = core.createFixtureStagingConfig(fixtures, { authProfile: 'workos' });
		const report = await core.runStagingAcceptance(config, fixtures.env);
		expect(report.authProfile).toBe('workos');
		expect(caseById(report, 'oauth-login-redirect').status).toBe('PASS');
		expect(caseById(report, 'oauth-login-redirect').checks).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ id: 'provider-redirect-match', pass: true })
			])
		);
	});
});
