import { spawn, spawnSync } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { GET as authCallback } from '../src/routes/auth/callback/+server';
import { GET as authLogin } from '../src/routes/auth/login/+server';
import { GET as aiConfig } from '../src/routes/api/ai/config/+server';
import { POST as aiChat } from '../src/routes/api/ai/chat/+server';
import { POST as mcpServer } from '../src/routes/api/mcp/server/+server';
import { authConfiguration, establishSession } from '../src/lib/server/auth/session';
import { sendEmail } from '../src/lib/server/integrations/email';
import { createCheckout } from '../src/lib/server/integrations/payments';
import { resetQuotaLimiter } from '../src/lib/server/limits/registry';

const { privateEnv, publicEnv } = vi.hoisted(() => ({
	privateEnv: {
		AI_ENABLED: undefined,
		AI_MODELS_JSON: undefined,
		MCP_CLIENT_ENABLED: undefined,
		MCP_SERVER_ENABLED: undefined,
		MCP_SERVER_TOKEN: undefined,
		CAPABILITY_ACCESS_TOKEN: undefined,
		CAPABILITY_QUOTA_MODE: undefined,
		AUTH_ENABLED: undefined,
		AUTH_PROVIDER: undefined,
		AUTH_PROFILE: undefined,
		AUTH_CLIENT_ID: undefined,
		AUTH_CLIENT_SECRET: undefined,
		AUTH_SESSION_SECRET: undefined
	} as Record<string, string | undefined>,
	publicEnv: { PUBLIC_SITE_URL: 'https://app.example' }
}));
vi.mock('$app/env/private', () => privateEnv);
vi.mock('$app/env/public', () => publicEnv);

const operatorToken = 'operator-validation-token-1234567890';
const mcpServerToken = 'mcp-server-validation-token-1234567890';
const providerKey = 'fixture-ai-key-12345';
const aiModelsJson = JSON.stringify({ openai: ['fixture-model'] });

beforeEach(() => {
	for (const key of Object.keys(privateEnv)) privateEnv[key] = undefined;
	privateEnv.AI_ENABLED = 'false';
	privateEnv.MCP_CLIENT_ENABLED = 'false';
	privateEnv.MCP_SERVER_ENABLED = 'false';
	resetQuotaLimiter();
});

afterEach(() => {
	resetQuotaLimiter();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function requestEvent(
	path: string,
	options: {
		method?: string;
		origin?: string;
		headers?: Record<string, string>;
		body?: string;
		cookies?: Map<string, string>;
	} = {}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any
): any {
	const url = new URL(path, options.origin ?? 'https://app.example');
	const init: RequestInit = {
		method: options.method ?? 'GET',
		headers: options.headers ?? {}
	};
	if (options.body !== undefined) init.body = options.body;
	const store = options.cookies ?? new Map<string, string>();
	const cookies = {
		get: (name: string) => store.get(name),
		getAll: (name: string) => {
			const value = store.get(name);
			return value ? [{ name, value }] : [];
		},
		set: (name: string, value: string) => {
			store.set(name, value);
		},
		delete: (name: string) => {
			store.delete(name);
		},
		serialize: () => ''
	};
	return {
		request: new Request(url, init),
		url,
		setHeaders: vi.fn(),
		cookies
	};
}

type Rejection = { status?: number; body?: { message?: string }; location?: string };

async function rejection(run: () => unknown): Promise<Rejection> {
	try {
		await run();
	} catch (cause) {
		return cause as Rejection;
	}
	throw new Error('Expected the request to fail.');
}

async function rejectionMessage(run: () => Promise<unknown>): Promise<string> {
	try {
		await run();
	} catch (cause) {
		return cause instanceof Error ? cause.message : String(cause);
	}
	throw new Error('Expected the operation to reject.');
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
	return {
		origin: 'https://app.example',
		'content-type': 'application/json',
		...extra
	};
}

interface LoadOptions {
	help: boolean;
	baseUrl: string;
	concurrency: number;
	requests: number;
	timeoutMs: number;
	p95Ms: number;
	maxErrorRate: number;
	paths: string[];
}

interface LoadStats {
	count: number;
	min: number;
	p50: number;
	p95: number;
	max: number;
}

interface LoadResult {
	ok: boolean;
	stats: LoadStats;
	errorRate: number;
	failures: string[];
	requests: number;
	errors: number;
	errorSamples: string[];
	durationsMs: number[];
	options: LoadOptions;
}

interface LoadSmokeModule {
	DEFAULTS: {
		baseUrl: string;
		concurrency: number;
		requests: number;
		timeoutMs: number;
		p95Ms: number;
		maxErrorRate: number;
		paths: readonly string[];
	};
	ALLOWED_PATHS: readonly string[];
	ENV: Record<string, string>;
	normalizeLoopbackBaseUrl: (value: string) => string;
	resolveLoadOptions: (argv?: string[], env?: Record<string, string | undefined>) => LoadOptions;
	computeLatencyStats: (durations: number[]) => LoadStats;
	evaluateLoadResult: (input: {
		requests: number;
		errors: number;
		durationsMs: number[];
		p95Ms: number;
		maxErrorRate: number;
	}) => Pick<LoadResult, 'ok' | 'stats' | 'errorRate' | 'failures'>;
	runLoadSmoke: (options: LoadOptions, deps?: { fetchImpl?: typeof fetch }) => Promise<LoadResult>;
	formatLoadSummary: (result: LoadResult) => string;
}

async function loadScript<T>(name: string): Promise<T> {
	const url = new URL(`../scripts/${name}`, import.meta.url).href;
	return (await import(/* @vite-ignore */ url)) as T;
}

const loadSmokeScriptPath = fileURLToPath(new URL('../scripts/load-smoke.mjs', import.meta.url));

type ScriptResult = { code: number | null; signal: string | null; stdout: string; stderr: string };

function runNode(args: string[], timeoutMs = 15_000): Promise<ScriptResult> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error(`load-smoke child timed out after ${timeoutMs} ms`));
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

async function startFixtureServer(): Promise<{ server: Server; baseUrl: string }> {
	const server = createServer((request, response) => {
		const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
		if (pathname === '/guide') {
			setTimeout(() => {
				response.writeHead(200, { 'content-type': 'text/plain' });
				response.end('slow fixture');
			}, 60);
			return;
		}
		if (pathname === '/' || pathname === '/robots.txt') {
			response.writeHead(200, { 'content-type': 'text/plain' });
			response.end('fixture');
			return;
		}
		response.writeHead(404, { 'content-type': 'text/plain' });
		response.end('missing');
	});
	return await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (!address || typeof address === 'string') {
				server.close();
				reject(new Error('Expected a loopback TCP address.'));
				return;
			}
			resolve({ server, baseUrl: `http://127.0.0.1:${address.port}` });
		});
	});
}

async function stopFixtureServer(server: Server): Promise<void> {
	(server as Server & { closeAllConnections?: () => void }).closeAllConnections?.();
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
	});
}

describe('load smoke script', () => {
	test('accepts only loopback http(s) origins without credentials, paths or query strings', async () => {
		const load = await loadScript<LoadSmokeModule>('load-smoke.mjs');
		expect(load.ALLOWED_PATHS).toEqual(['/', '/guide', '/robots.txt']);
		expect(load.normalizeLoopbackBaseUrl('http://127.0.0.1:4199')).toBe('http://127.0.0.1:4199');
		expect(load.normalizeLoopbackBaseUrl('http://localhost:4199/')).toBe('http://localhost:4199');
		expect(load.normalizeLoopbackBaseUrl('http://[::1]:4199')).toBe('http://[::1]:4199');
		expect(load.normalizeLoopbackBaseUrl('https://localhost:4443')).toBe('https://localhost:4443');
		for (const unsafe of [
			'',
			'not a url',
			'ftp://127.0.0.1:4199',
			'file:///etc/passwd',
			'https://example.com',
			'http://localhost.evil.example:4199',
			'http://127.0.0.1.evil.example:4199',
			'http://127.0.0.2:4199',
			'http://0.0.0.0:4199',
			'http://[::ffff:127.0.0.1]:4199',
			'http://user:pass@127.0.0.1:4199',
			'http://127.0.0.1:4199/path',
			'http://127.0.0.1:4199?x=1',
			'http://127.0.0.1:4199#fragment'
		])
			expect(() => load.normalizeLoopbackBaseUrl(unsafe)).toThrow();
	});

	test('parses bounded CLI and environment options and rejects invalid values', async () => {
		const load = await loadScript<LoadSmokeModule>('load-smoke.mjs');
		expect(load.resolveLoadOptions([], {})).toEqual({
			help: false,
			baseUrl: 'http://127.0.0.1:4199',
			concurrency: 2,
			requests: 20,
			timeoutMs: 5_000,
			p95Ms: 1_000,
			maxErrorRate: 0,
			paths: ['/', '/guide', '/robots.txt']
		});
		expect(
			load.resolveLoadOptions([], {
				LOAD_SMOKE_BASE_URL: 'http://localhost:4300',
				LOAD_SMOKE_CONCURRENCY: '8',
				LOAD_SMOKE_REQUESTS: '200',
				LOAD_SMOKE_TIMEOUT_MS: '250',
				LOAD_SMOKE_P95_MS: '500',
				LOAD_SMOKE_MAX_ERROR_RATE: '0.05',
				LOAD_SMOKE_PATHS: '/,/robots.txt'
			})
		).toMatchObject({
			baseUrl: 'http://localhost:4300',
			concurrency: 8,
			requests: 200,
			timeoutMs: 250,
			p95Ms: 500,
			maxErrorRate: 0.05,
			paths: ['/', '/robots.txt']
		});
		expect(
			load.resolveLoadOptions(
				[
					'--base-url',
					'http://127.0.0.1:4300',
					'--concurrency=4',
					'--requests',
					'30',
					'--timeout-ms',
					'1500',
					'--p95-ms=800',
					'--max-error-rate',
					'0.1',
					'--paths',
					'/,/guide'
				],
				{ LOAD_SMOKE_BASE_URL: 'http://localhost:1' }
			)
		).toMatchObject({
			baseUrl: 'http://127.0.0.1:4300',
			concurrency: 4,
			requests: 30,
			timeoutMs: 1500,
			p95Ms: 800,
			maxErrorRate: 0.1,
			paths: ['/', '/guide']
		});
		expect(load.resolveLoadOptions(['--help'], {}).help).toBe(true);
		for (const argv of [
			['--base-url', 'https://example.com'],
			['--base-url', 'http://127.0.0.1:4199/extra'],
			['--concurrency', '0'],
			['--concurrency', '9'],
			['--concurrency', '1.5'],
			['--requests', '0'],
			['--requests', '201'],
			['--timeout-ms', '99'],
			['--timeout-ms', '30001'],
			['--p95-ms', '0'],
			['--p95-ms', '60001'],
			['--max-error-rate', '-0.1'],
			['--max-error-rate', '1.01'],
			['--max-error-rate', '5%'],
			['--paths', '/api/ai/chat'],
			['--paths', '/?x=1'],
			['--paths', ''],
			['--unknown'],
			['--base-url'],
			['--base-url=']
		])
			expect(() => load.resolveLoadOptions(argv, {})).toThrow();
		for (const env of [
			{ LOAD_SMOKE_CONCURRENCY: '9' },
			{ LOAD_SMOKE_REQUESTS: 'abc' },
			{ LOAD_SMOKE_TIMEOUT_MS: '10' },
			{ LOAD_SMOKE_P95_MS: '0' },
			{ LOAD_SMOKE_MAX_ERROR_RATE: '2' },
			{ LOAD_SMOKE_BASE_URL: 'https://example.com' },
			{ LOAD_SMOKE_PATHS: '/apps/dashboard' }
		])
			expect(() => load.resolveLoadOptions([], env)).toThrow();
	});

	test('computes p50 and p95 and reports actionable latency and error budget failures', async () => {
		const load = await loadScript<LoadSmokeModule>('load-smoke.mjs');
		expect(load.computeLatencyStats([50, 20, 40, 10, 30])).toEqual({
			count: 5,
			min: 10,
			p50: 30,
			p95: 50,
			max: 50
		});
		expect(load.computeLatencyStats([20, 10])).toMatchObject({ count: 2, p50: 10, p95: 20 });
		expect(load.computeLatencyStats([])).toEqual({ count: 0, min: 0, p50: 0, p95: 0, max: 0 });

		const durations = Array.from({ length: 20 }, (_, index) => (index >= 18 ? 950 : 100));
		const pass = load.evaluateLoadResult({
			requests: 20,
			errors: 0,
			durationsMs: durations,
			p95Ms: 1_000,
			maxErrorRate: 0
		});
		expect(pass.ok).toBe(true);
		expect(pass.failures).toEqual([]);
		expect(pass.stats.p95).toBe(950);

		const latencyFail = load.evaluateLoadResult({
			requests: 20,
			errors: 0,
			durationsMs: Array.from({ length: 20 }, () => 1_200),
			p95Ms: 1_000,
			maxErrorRate: 0
		});
		expect(latencyFail.ok).toBe(false);
		expect(latencyFail.failures).toHaveLength(1);
		expect(latencyFail.failures[0]).toMatch(/metric "p95 latency"/);
		expect(latencyFail.failures[0]).toContain('actual 1200.0 ms');
		expect(latencyFail.failures[0]).toContain('budget 1000.0 ms');
		expect(latencyFail.failures[0]).toContain('--p95-ms');
		expect(latencyFail.failures[0]).toContain('LOAD_SMOKE_P95_MS');

		const errorFail = load.evaluateLoadResult({
			requests: 20,
			errors: 1,
			durationsMs: Array.from({ length: 20 }, () => 100),
			p95Ms: 1_000,
			maxErrorRate: 0
		});
		expect(errorFail.ok).toBe(false);
		expect(errorFail.failures[0]).toMatch(/metric "error rate"/);
		expect(errorFail.failures[0]).toContain('actual 1/20 (5.00%)');
		expect(errorFail.failures[0]).toContain('budget 0.00%');
		expect(errorFail.failures[0]).toContain('--max-error-rate');
		expect(errorFail.failures[0]).toContain('LOAD_SMOKE_MAX_ERROR_RATE');
	});

	test('sends only GET without redirects or retries and handles failures and unavailable servers', async () => {
		const load = await loadScript<LoadSmokeModule>('load-smoke.mjs');
		const calls: { url: string; init?: RequestInit }[] = [];
		let active = 0;
		let peak = 0;
		const fetchImpl = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
			active += 1;
			peak = Math.max(peak, active);
			calls.push({ url: String(input), init });
			await Promise.resolve();
			active -= 1;
			return new Response('fixture', { status: 200 });
		});
		const options = load.resolveLoadOptions(
			[
				'--base-url',
				'http://127.0.0.1:4199',
				'--requests',
				'6',
				'--concurrency',
				'2',
				'--paths',
				'/,/robots.txt'
			],
			{}
		);
		const result = await load.runLoadSmoke(options, { fetchImpl: fetchImpl as typeof fetch });
		expect(result.ok).toBe(true);
		expect(result.requests).toBe(6);
		expect(result.errors).toBe(0);
		expect(calls).toHaveLength(6);
		expect(peak).toBeLessThanOrEqual(2);
		for (const call of calls) {
			expect(call.init?.method).toBe('GET');
			expect(call.init?.redirect).toBe('manual');
			expect(call.init?.signal).toBeInstanceOf(AbortSignal);
			const url = new URL(call.url);
			expect(url.origin).toBe('http://127.0.0.1:4199');
			expect(['/', '/robots.txt']).toContain(url.pathname);
			const headers = new Headers(call.init?.headers);
			expect(headers.get('authorization')).toBeNull();
			expect(call.init?.body).toBeUndefined();
		}
		const summary = load.formatLoadSummary(result);
		expect(summary).toContain('requests     6');
		expect(summary).toContain('errors       0');
		expect(summary).toMatch(/p50\s+\d+\.\d ms/);
		expect(summary).toMatch(/p95\s+\d+\.\d ms/);
		expect(summary).toContain('result       PASS');

		const failingFetch = vi.fn(async () => new Response('down', { status: 503 }));
		const failingOptions = load.resolveLoadOptions(
			[
				'--base-url',
				'http://127.0.0.1:4199',
				'--requests',
				'3',
				'--concurrency',
				'1',
				'--paths',
				'/'
			],
			{}
		);
		const failed = await load.runLoadSmoke(failingOptions, {
			fetchImpl: failingFetch as typeof fetch
		});
		expect(failed.ok).toBe(false);
		expect(failed.errors).toBe(3);
		expect(failingFetch).toHaveBeenCalledTimes(3);
		expect(failed.errorSamples[0]).toContain('HTTP 503');
		expect(failed.failures[0]).toContain('metric "error rate"');

		const unavailableFetch = vi.fn(async () => {
			const error = new TypeError('fetch failed');
			Object.assign(error, { cause: { code: 'ECONNREFUSED' } });
			throw error;
		});
		const unavailable = await load.runLoadSmoke(
			load.resolveLoadOptions(['--base-url', 'http://127.0.0.1:4199', '--requests', '2'], {}),
			{ fetchImpl: unavailableFetch as typeof fetch }
		);
		expect(unavailable.ok).toBe(false);
		expect(unavailable.errors).toBe(2);
		expect(unavailable.errorSamples[0]).toContain('ECONNREFUSED');
		expect(load.formatLoadSummary(unavailable)).toContain('result       FAIL');
	});

	test('CLI help, invalid arguments and unsafe URLs exit with the expected status', () => {
		const help = spawnSync(process.execPath, [loadSmokeScriptPath, '--help'], {
			encoding: 'utf8'
		});
		expect(help.status).toBe(0);
		expect(help.stdout).toContain('Usage: node scripts/load-smoke.mjs');
		expect(help.stdout).toContain('loopback');
		const invalidArg = spawnSync(process.execPath, [loadSmokeScriptPath, '--unknown'], {
			encoding: 'utf8'
		});
		expect(invalidArg.status).not.toBe(0);
		expect(invalidArg.stderr).toContain('Unknown argument');
		const unsafeUrl = spawnSync(
			process.execPath,
			[loadSmokeScriptPath, '--base-url', 'https://example.com'],
			{ encoding: 'utf8' }
		);
		expect(unsafeUrl.status).not.toBe(0);
		expect(unsafeUrl.stderr).toMatch(/loopback/);
	});

	test('CLI passes on an isolated loopback fixture and fails clearly on a budget breach', async () => {
		const fixture = await startFixtureServer();
		try {
			const pass = await runNode([
				loadSmokeScriptPath,
				'--base-url',
				fixture.baseUrl,
				'--requests',
				'6',
				'--concurrency',
				'2',
				'--paths',
				'/,/robots.txt',
				'--p95-ms',
				'1000'
			]);
			expect(pass.code).toBe(0);
			expect(pass.stdout).toMatch(/requests\s+6/);
			expect(pass.stdout).toMatch(/errors\s+0/);
			expect(pass.stdout).toMatch(/p50\s+\d+\.\d ms/);
			expect(pass.stdout).toMatch(/p95\s+\d+\.\d ms/);
			expect(pass.stdout).toMatch(/result\s+PASS/);

			const fail = await runNode([
				loadSmokeScriptPath,
				'--base-url',
				fixture.baseUrl,
				'--requests',
				'2',
				'--concurrency',
				'1',
				'--paths',
				'/guide',
				'--p95-ms',
				'10',
				'--timeout-ms',
				'2000'
			]);
			expect(fail.code).toBe(1);
			expect(fail.stdout).toMatch(/result\s+FAIL/);
			expect(fail.stderr).toMatch(/metric "p95 latency" actual \d+\.\d ms exceeds budget 10\.0 ms/);
			expect(fail.stderr).toContain('--p95-ms');
		} finally {
			await stopFixtureServer(fixture.server);
		}
		const unavailable = await runNode([
			loadSmokeScriptPath,
			'--base-url',
			fixture.baseUrl,
			'--requests',
			'2',
			'--timeout-ms',
			'500',
			'--paths',
			'/'
		]);
		expect(unavailable.code).toBe(1);
		expect(unavailable.stdout).toMatch(/errors\s+2/);
		expect(unavailable.stderr).toContain('Request failures (no retries)');
		expect(unavailable.stderr).toContain('metric "error rate"');
	});
});

describe('route auth and denial guards', () => {
	test('MCP server route rejects disabled setup, bad auth, wrong origin and rate limit excess', async () => {
		const event = (headers: Record<string, string> = {}, body = '{}') =>
			requestEvent('/api/mcp/server', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					accept: 'application/json, text/event-stream',
					'mcp-protocol-version': '2025-11-25',
					...headers
				},
				body
			});

		privateEnv.MCP_SERVER_ENABLED = 'false';
		expect(
			(
				await rejection(
					() => mcpServer(event({ authorization: `Bearer ${mcpServerToken}` })) as Promise<unknown>
				)
			).status
		).toBe(404);

		privateEnv.MCP_SERVER_ENABLED = 'true';
		privateEnv.MCP_SERVER_TOKEN = undefined;
		expect((await rejection(() => mcpServer(event()) as Promise<unknown>)).status).toBe(503);

		privateEnv.MCP_SERVER_TOKEN = mcpServerToken;
		expect((await rejection(() => mcpServer(event()) as Promise<unknown>)).status).toBe(401);
		expect(
			(
				await rejection(
					() => mcpServer(event({ authorization: 'Bearer wrong-token' })) as Promise<unknown>
				)
			).status
		).toBe(401);
		expect(
			(
				await rejection(
					() =>
						mcpServer(
							event({
								authorization: `Bearer ${mcpServerToken}`,
								origin: 'https://attacker.example'
							})
						) as Promise<unknown>
				)
			).status
		).toBe(403);

		resetQuotaLimiter();
		const validHeaders = {
			authorization: `Bearer ${mcpServerToken}`,
			origin: 'https://app.example'
		};
		for (let index = 0; index < 20; index += 1) {
			const error = await rejection(() => mcpServer(event(validHeaders, '{')) as Promise<unknown>);
			expect(error.status).toBe(400);
		}
		const limited = await rejection(() => mcpServer(event(validHeaders, '{')) as Promise<unknown>);
		expect(limited.status).toBe(429);
		expect(limited.body?.message).toContain('Too many requests');
	});

	test('AI routes enforce disabled, authentication, origin, config and rate-limit guards', async () => {
		const chatEvent = (headers: Record<string, string>, body: string) =>
			requestEvent('/api/ai/chat', { method: 'POST', headers, body });

		privateEnv.AI_ENABLED = 'false';
		const disabled = await rejection(() => aiChat(chatEvent(jsonHeaders(), '{}')));
		expect(disabled.status).toBe(404);

		privateEnv.AI_ENABLED = 'true';
		privateEnv.AI_MODELS_JSON = aiModelsJson;
		privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
		expect((await rejection(() => aiChat(chatEvent(jsonHeaders(), '{}')))).status).toBe(401);
		expect(
			(
				await rejection(() =>
					aiChat(
						chatEvent(
							jsonHeaders({
								origin: 'https://attacker.example',
								authorization: `Bearer ${operatorToken}`
							}),
							'{}'
						)
					)
				)
			).status
		).toBe(403);
		expect(
			(
				await rejection(() =>
					aiChat(
						chatEvent(
							jsonHeaders({
								'content-type': 'text/plain',
								authorization: `Bearer ${operatorToken}`
							}),
							'{}'
						)
					)
				)
			).status
		).toBe(415);
		expect(
			(
				await rejection(() =>
					aiChat(chatEvent(jsonHeaders({ authorization: `Bearer ${operatorToken}` }), '{}'))
				)
			).status
		).toBe(400);

		expect((await rejection(() => aiConfig(requestEvent('/api/ai/config')))).status).toBe(401);
		const config = await aiConfig(
			requestEvent('/api/ai/config', {
				headers: { authorization: `Bearer ${operatorToken}` }
			})
		);
		expect(config.status).toBe(200);
		expect(config.headers.get('cache-control')).toBe('no-store');
		expect(await config.json()).toEqual({
			ai: {
				enabled: true,
				providers: [{ id: 'openai', label: 'OpenAI', models: ['fixture-model'] }]
			},
			mcp: { enabled: false, servers: [] }
		});

		resetQuotaLimiter();
		for (let index = 0; index < 20; index += 1) {
			const error = await rejection(() =>
				aiChat(chatEvent(jsonHeaders({ authorization: `Bearer ${operatorToken}` }), '{}'))
			);
			expect(error.status).toBe(400);
		}
		const limited = await rejection(() =>
			aiChat(chatEvent(jsonHeaders({ authorization: `Bearer ${operatorToken}` }), '{}'))
		);
		expect(limited.status).toBe(429);
	});

	test('capability route accepts a valid encrypted session and rejects a tampered cookie', async () => {
		privateEnv.AI_ENABLED = 'true';
		privateEnv.AI_MODELS_JSON = aiModelsJson;
		privateEnv.AUTH_ENABLED = 'true';
		privateEnv.AUTH_CLIENT_ID = 'test-client';
		privateEnv.AUTH_CLIENT_SECRET = 'test-secret';
		privateEnv.AUTH_SESSION_SECRET = Buffer.alloc(32, 7).toString('base64url');
		const config = authConfiguration();
		if (!config.enabled) throw new Error('Expected enabled test auth.');
		const cookies = new Map<string, string>();
		await establishSession(
			requestEvent('/api/ai/config', { cookies }) as unknown as Parameters<
				typeof establishSession
			>[0],
			config,
			{
				subject: 'member-validation',
				email: 'member@example.com',
				idToken: 'fixture-id-token',
				idTokenExpiresAt: Math.floor(Date.now() / 1000) + 3600
			}
		);
		const name = '__Host-starter-session';
		expect(cookies.get(name)).toBeTruthy();

		const allowed = await aiConfig(requestEvent('/api/ai/config', { cookies }));
		expect(allowed.status).toBe(200);
		expect(await allowed.json()).toMatchObject({ ai: { enabled: true } });

		const tamperedCookies = new Map(cookies);
		tamperedCookies.set(name, `${tamperedCookies.get(name)!.slice(0, -8)}AAAAAAAA`);
		const denied = await rejection(() =>
			aiConfig(requestEvent('/api/ai/config', { cookies: tamperedCookies }))
		);
		expect(denied.status).toBe(401);
		expect(tamperedCookies.has(name)).toBe(false);
	});

	test('OAuth login and callback fail closed for disabled auth, wrong origin and invalid transactions', async () => {
		const fetchSpy = vi.fn();
		vi.stubGlobal('fetch', fetchSpy);
		privateEnv.AUTH_ENABLED = 'false';
		expect((await rejection(() => authLogin(requestEvent('/auth/login')))).status).toBe(404);

		Object.assign(privateEnv, {
			AUTH_ENABLED: 'true',
			AUTH_PROVIDER: 'workos',
			AUTH_CLIENT_ID: 'client_validation',
			AUTH_CLIENT_SECRET: 'fixture-workos-secret',
			AUTH_SESSION_SECRET: Buffer.alloc(32, 11).toString('base64url')
		});
		const wrongOrigin = await rejection(() =>
			authLogin(requestEvent('/auth/login', { origin: 'https://attacker.example' }))
		);
		expect(wrongOrigin.status).toBe(400);

		const cookies = new Map<string, string>();
		const login = await rejection(() => authLogin(requestEvent('/auth/login', { cookies })));
		expect(login.status).toBe(303);
		expect(login.location).toMatch(/^https:\/\/api\.workos\.com\/user_management\/authorize\?/);
		expect(cookies.get('__Host-starter-transaction')).toBeTruthy();

		const invalidState = await rejection(() =>
			authCallback(requestEvent('/auth/callback?code=fixture-code&state=wrong-state', { cookies }))
		);
		expect(invalidState.status).toBe(400);
		expect(invalidState.body?.message).toContain('Sign-in could not be verified');

		const missing = await rejection(() =>
			authCallback(requestEvent('/auth/callback?code=fixture-code&state=fixture-state'))
		);
		expect(missing.status).toBe(400);
		expect(missing.body?.message).toContain('expired or is invalid');

		const tamperedCookies = new Map<string, string>([
			['__Host-starter-transaction', 'tampered-transaction']
		]);
		const tampered = await rejection(() =>
			authCallback(
				requestEvent('/auth/callback?code=fixture-code&state=fixture-state', {
					cookies: tamperedCookies
				})
			)
		);
		expect(tampered.status).toBe(400);
		expect(tampered.body?.message).toContain('expired or is invalid');
		expect(tamperedCookies.has('__Host-starter-transaction')).toBe(false);
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('mocked provider failure and timeout contracts', () => {
	const emailEnv = {
		EMAIL_ENABLED: 'true',
		RESEND_API_KEY: 'fixture-secret-resend-key',
		EMAIL_FROM: 'Starter <hello@example.com>'
	};
	const emailInput = {
		to: ['reader@example.com'],
		subject: 'Receipt',
		text: 'Your order was received.',
		idempotencyKey: 'receipt/order1'
	};
	const paymentEnv = {
		PAYMENTS_ENABLED: 'true',
		DOKU_CLIENT_ID: 'merchant-fixture',
		DOKU_SECRET_KEY: 'fixture-secret-doku-key'
	};
	const checkoutInput = {
		requestId: 'attempt-fixture',
		invoice: 'INV20260101',
		amount: 150_000,
		currency: 'IDR' as const,
		callbackUrl: 'https://example.com/orders/result'
	};

	test('provider timeouts fail closed once without retry or secret leakage', async () => {
		const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
			expect(init?.signal).toBeInstanceOf(AbortSignal);
			expect(init?.redirect).toBe('error');
			throw new DOMException('The operation timed out.', 'TimeoutError');
		});
		vi.stubGlobal('fetch', fetchMock);
		const emailMessage = await rejectionMessage(() => sendEmail(emailEnv, emailInput));
		expect(emailMessage).toBe(
			'Resend request failed or timed out; outcome may be unknown, reconcile before retrying'
		);
		expect(emailMessage).not.toContain(emailEnv.RESEND_API_KEY);
		const paymentMessage = await rejectionMessage(() => createCheckout(paymentEnv, checkoutInput));
		expect(paymentMessage).toBe(
			'DOKU request failed or timed out; outcome may be unknown, reconcile before retrying'
		);
		expect(paymentMessage).not.toContain(paymentEnv.DOKU_SECRET_KEY);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	test('provider HTTP failures return a generic message without echoing response bodies', async () => {
		const fetchMock = vi.fn(
			async () => new Response('fixture-upstream-secret-body', { status: 503 })
		);
		vi.stubGlobal('fetch', fetchMock);
		const message = await rejectionMessage(() => sendEmail(emailEnv, emailInput));
		expect(message).toBe('Resend request failed (HTTP 503)');
		expect(message).not.toContain('fixture-upstream-secret-body');
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	test('AI chat route turns mocked provider HTTP failures and timeouts into redacted NDJSON errors', async () => {
		privateEnv.AI_ENABLED = 'true';
		privateEnv.AI_MODELS_JSON = aiModelsJson;
		privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
		const fetchMock = vi
			.fn()
			.mockImplementationOnce(async (input: string | URL | Request) => {
				const url = input instanceof Request ? input.url : String(input);
				expect(url.startsWith('https://api.openai.com/')).toBe(true);
				return new Response('fixture-upstream-secret-body', { status: 503 });
			})
			.mockImplementationOnce(async (_input: string | URL | Request, init?: RequestInit) => {
				expect(init?.signal).toBeInstanceOf(AbortSignal);
				throw new DOMException('The operation timed out.', 'TimeoutError');
			});
		vi.stubGlobal('fetch', fetchMock);
		const body = JSON.stringify({
			provider: 'openai',
			model: 'fixture-model',
			apiKey: providerKey,
			messages: [{ role: 'user', content: 'Fixture question' }]
		});
		const headers = jsonHeaders({ authorization: `Bearer ${operatorToken}` });

		const failed = await aiChat(requestEvent('/api/ai/chat', { method: 'POST', headers, body }));
		expect(failed.status).toBe(200);
		expect(failed.headers.get('cache-control')).toBe('no-store');
		const failedText = await failed.text();
		expect(failedText).toContain('"type":"error"');
		expect(failedText).toContain('Generation failed or was stopped');
		expect(failedText).not.toContain(providerKey);
		expect(failedText).not.toContain('fixture-upstream-secret-body');

		const timedOut = await aiChat(requestEvent('/api/ai/chat', { method: 'POST', headers, body }));
		expect(timedOut.headers.get('cache-control')).toBe('no-store');
		const timedOutText = await timedOut.text();
		expect(timedOutText).toContain('"type":"error"');
		expect(timedOutText).not.toContain(providerKey);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});
