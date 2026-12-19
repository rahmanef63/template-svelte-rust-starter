import { afterEach, describe, expect, test } from 'vitest';
import {
	createSharedAuditSink,
	createSharedExecutionLedger,
	createSharedQuotaAdapter,
	createSharedStore,
	hasSharedStoreEnv,
	resolveSharedStoreConfig,
	resolveSharedStoreConfigFromEnv,
	SharedStoreConfigError,
	SHARED_STORE_PREFIX_ENV,
	SHARED_STORE_TOKEN_ENV,
	SHARED_STORE_URL_ENV,
	type SharedExecutionLedger
} from '../src/lib/server/shared-store/index';
import {
	QuotaUnavailableError,
	hashQuotaKey,
	type HashedQuotaKey,
	type QuotaDecision
} from '../src/lib/server/limits/quota';
import {
	configureQuotaLimiter,
	resetQuotaLimiter,
	resolveQuotaAdapter
} from '../src/lib/server/limits/registry';
import { createExecutionKey } from '../src/lib/server/mcp/ledger';
import { createMcpAuditEvent } from '../src/lib/server/mcp/audit';
import { createMcpPrincipal } from '../src/lib/server/mcp/identity';
import {
	McpRuntimeUnavailableError,
	type McpAuditEvent,
	type McpAuditEventSink,
	type McpExecutionLedger as McpExecutionLedgerContract
} from '../src/lib/server/mcp/contracts';
import {
	configureMcpRuntime,
	resetMcpRuntime,
	resolveMcpRuntime
} from '../src/lib/server/mcp/runtime';

type RecordedRequest = {
	readonly url: string;
	readonly init: RequestInit;
	readonly body: unknown;
};

function captureFetch(handler?: (request: RecordedRequest) => Response | Promise<Response>): {
	fetchImpl: typeof fetch;
	requests: RecordedRequest[];
} {
	const requests: RecordedRequest[] = [];
	const fetchImpl: typeof fetch = async (input, init) => {
		const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
		const request = { url: String(input), init: init ?? {}, body };
		requests.push(request);
		if (handler) return handler(request);
		return new Response(JSON.stringify({ result: ['ok'] }), { status: 200 });
	};
	return { fetchImpl, requests };
}

function resultFetch(result: unknown) {
	return captureFetch(
		() =>
			new Response(JSON.stringify({ result }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
	);
}

const operator = createMcpPrincipal('operator', 'synthetic-operator-token-for-tests-1234');
const executionKey = createExecutionKey(operator.id, 'test', 'write_note', { b: 2, a: 1 });
const quotaKey = hashQuotaKey('operator', 'synthetic-operator-token-for-tests-1234');

afterEach(() => {
	resetQuotaLimiter();
	resetMcpRuntime();
});

describe('shared store config', () => {
	test('resolves defaults and loopback HTTP without exposing credentials', () => {
		const config = resolveSharedStoreConfig({ url: 'https://store.example' });
		expect(config.url.href).toBe('https://store.example/');
		expect(config.prefix).toBe('starter');
		expect(config.token).toBeUndefined();
		expect(config.timeoutMs).toBe(5_000);
		expect(config.maxResponseBytes).toBe(65_536);
		expect(config.leaseMs).toBe(30_000);
		expect(config.executionRetentionMs).toBeGreaterThan(config.leaseMs);
		expect(config.maxAuditEvents).toBe(512);
		for (const url of ['http://127.0.0.1:8791', 'http://localhost:8791', 'http://[::1]:8791'])
			expect(resolveSharedStoreConfig({ url }).prefix).toBe('starter');
		const withToken = resolveSharedStoreConfig({
			url: 'https://store.example',
			token: 'synthetic-private-token',
			prefix: 'app_one-2'
		});
		expect(withToken.token).toBe('synthetic-private-token');
		expect(withToken.prefix).toBe('app_one-2');
	});

	test('rejects unsafe endpoints, tokens, prefixes and bounds without echoing values', () => {
		const secret = 'synthetic-secret-token-value';
		expect(() => resolveSharedStoreConfig({ url: 'http://store.example' })).toThrow(
			SharedStoreConfigError
		);
		expect(() => resolveSharedStoreConfig({ url: 'https://user:pass@store.example' })).toThrow(
			SharedStoreConfigError
		);
		expect(() => resolveSharedStoreConfig({ url: 'https://store.example?token=abc' })).toThrow(
			SharedStoreConfigError
		);
		expect(() => resolveSharedStoreConfig({ url: 'https://store.example#frag' })).toThrow(
			SharedStoreConfigError
		);
		expect(() => resolveSharedStoreConfig({ url: 'not a url' })).toThrow(SharedStoreConfigError);
		expect(() =>
			resolveSharedStoreConfig({ url: 'https://store.example', prefix: 'Bad Prefix' })
		).toThrow(SharedStoreConfigError);
		expect(() =>
			resolveSharedStoreConfig({ url: 'https://store.example', token: `${secret}\nnext` })
		).toThrow(SharedStoreConfigError);
		try {
			resolveSharedStoreConfig({
				url: 'https://store.example',
				token: `${secret} with space`
			});
			throw new Error('Expected config rejection.');
		} catch (error) {
			expect(error).toBeInstanceOf(SharedStoreConfigError);
			expect(String((error as Error).message)).not.toContain(secret);
		}
		expect(() => resolveSharedStoreConfig({ url: 'https://store.example', timeoutMs: 0 })).toThrow(
			SharedStoreConfigError
		);
		expect(() =>
			resolveSharedStoreConfig({
				url: 'https://store.example',
				leaseMs: 5_000,
				executionRetentionMs: 4_000
			})
		).toThrow('greater than leaseMs');
		expect(() =>
			resolveSharedStoreConfig({ url: 'https://store.example', maxAuditEvents: 0 })
		).toThrow(SharedStoreConfigError);
	});

	test('reads documented environment keys passed explicitly and fails closed when missing', () => {
		expect(hasSharedStoreEnv({})).toBe(false);
		expect(hasSharedStoreEnv({ [SHARED_STORE_URL_ENV]: 'https://store.example' })).toBe(true);
		expect(() => resolveSharedStoreConfigFromEnv({})).toThrow('SHARED_STORE_URL');
		const config = resolveSharedStoreConfigFromEnv(
			{
				[SHARED_STORE_URL_ENV]: 'https://store.example',
				[SHARED_STORE_TOKEN_ENV]: 'synthetic-token',
				[SHARED_STORE_PREFIX_ENV]: 'tenant-a'
			},
			{ timeoutMs: 1_000 }
		);
		expect(config.token).toBe('synthetic-token');
		expect(config.prefix).toBe('tenant-a');
		expect(config.timeoutMs).toBe(1_000);
		try {
			resolveSharedStoreConfigFromEnv({
				[SHARED_STORE_URL_ENV]: 'http://store.example',
				[SHARED_STORE_TOKEN_ENV]: 'synthetic-secret-value'
			});
			throw new Error('Expected env rejection.');
		} catch (error) {
			expect(error).toBeInstanceOf(SharedStoreConfigError);
			expect(String((error as Error).message)).not.toContain('synthetic-secret-value');
		}
	});
});

describe('shared quota adapter', () => {
	test('sends one-key EVAL with namespace, auth and bounded timeout, and parses decisions', async () => {
		const allowed = resultFetch(['allowed', '4', '1700000060000']);
		const adapter = createSharedQuotaAdapter(
			resolveSharedStoreConfig({
				url: 'https://store.example',
				token: 'synthetic-token',
				prefix: 'app',
				timeoutMs: 2_000,
				fetch: allowed.fetchImpl
			})
		);
		expect(adapter.kind).toBe('shared-redis');
		const decision = await adapter.consume({ key: quotaKey, limit: 5, windowMs: 60_000 });
		expect(decision).toEqual({ allowed: true, remaining: 4, resetAt: 1700000060000 });
		const request = allowed.requests[0];
		expect(request.url).toBe('https://store.example/');
		expect(request.init.method).toBe('POST');
		expect(request.init.redirect).toBe('error');
		expect(request.init.signal).toBeInstanceOf(AbortSignal);
		const headers = new Headers(request.init.headers);
		expect(headers.get('content-type')).toBe('application/json');
		expect(headers.get('authorization')).toBe('Bearer synthetic-token');
		const body = request.body as string[];
		expect(body[0]).toBe('EVAL');
		expect(body[2]).toBe('1');
		expect(body[3]).toBe(`app:quota:${quotaKey}`);
		expect(body.slice(4)).toEqual(['5', '60000']);
		expect(body[1]).toContain("redis.call('TIME')");
		expect(body[1]).toContain("redis.call('PEXPIREAT'");
		expect(JSON.stringify(body)).not.toContain('synthetic-operator-token-for-tests-1234');

		const denied = resultFetch(['denied', '1700000060000', '12']);
		const deniedAdapter = createSharedQuotaAdapter(
			resolveSharedStoreConfig({
				url: 'http://127.0.0.1:8791',
				fetch: denied.fetchImpl
			})
		);
		await expect(
			deniedAdapter.consume({ key: quotaKey, limit: 5, windowMs: 60_000 })
		).resolves.toEqual({
			allowed: false,
			remaining: 0,
			resetAt: 1700000060000,
			retryAfterSeconds: 12
		});
		const anonymousHeaders = new Headers(denied.requests[0].init.headers);
		expect(anonymousHeaders.get('authorization')).toBeNull();
	});

	test('rejects invalid input and bounds before touching the network', async () => {
		const { fetchImpl, requests } = resultFetch(['allowed', '1', '1']);
		const adapter = createSharedQuotaAdapter(
			resolveSharedStoreConfig({
				url: 'https://store.example',
				fetch: fetchImpl,
				maxQuotaWindowMs: 10_000
			})
		);
		await expect(
			adapter.consume({
				key: 'raw-principal-secret' as unknown as HashedQuotaKey,
				limit: 5,
				windowMs: 60_000
			})
		).rejects.toThrow('SHA-256');
		await expect(adapter.consume({ key: quotaKey, limit: 0, windowMs: 60_000 })).rejects.toThrow(
			'positive safe integer'
		);
		await expect(adapter.consume({ key: quotaKey, limit: 5, windowMs: 10_001 })).rejects.toThrow(
			'exceeds the shared adapter maximum'
		);
		expect(requests).toHaveLength(0);
	});

	test('fails closed on non-2xx, malformed payloads, oversized bodies, network errors and timeouts', async () => {
		const cases: Array<{
			label: string;
			fetchImpl: typeof fetch;
			options?: { maxResponseBytes?: number; timeoutMs?: number };
		}> = [
			{
				label: 'http error',
				fetchImpl: captureFetch(
					() => new Response('synthetic-upstream-body-secret', { status: 500 })
				).fetchImpl
			},
			{
				label: 'invalid json',
				fetchImpl: captureFetch(() => new Response('not-json-secret', { status: 200 })).fetchImpl
			},
			{
				label: 'error wrapper',
				fetchImpl: captureFetch(
					() => new Response(JSON.stringify({ error: 'synthetic-store-error' }), { status: 200 })
				).fetchImpl
			},
			{
				label: 'missing result',
				fetchImpl: captureFetch(() => new Response(JSON.stringify({ ok: true }), { status: 200 }))
					.fetchImpl
			},
			{
				label: 'malformed allowed result',
				fetchImpl: resultFetch(['allowed', 'many', '1700000000000']).fetchImpl
			},
			{
				label: 'wrong result length',
				fetchImpl: resultFetch(['allowed', '1']).fetchImpl
			},
			{
				label: 'unexpected code',
				fetchImpl: resultFetch(['maybe', '1', '1700000000000']).fetchImpl
			},
			{
				label: 'store error result',
				fetchImpl: resultFetch(['error', 'malformed']).fetchImpl
			},
			{
				label: 'oversized body',
				fetchImpl: resultFetch(['allowed', '1', '1700000000000']).fetchImpl,
				options: { maxResponseBytes: 256 }
			},
			{
				label: 'network error',
				fetchImpl: captureFetch(() => {
					throw new Error('synthetic-network-secret');
				}).fetchImpl
			},
			{
				label: 'timeout',
				fetchImpl: captureFetch(() => new Promise<Response>(() => {})).fetchImpl,
				options: { timeoutMs: 20 }
			}
		];
		for (const item of cases) {
			const adapter = createSharedQuotaAdapter(
				resolveSharedStoreConfig({
					url: 'https://store.example',
					token: 'synthetic-token',
					fetch:
						item.label === 'oversized body'
							? captureFetch(
									() =>
										new Response('x'.repeat(400), {
											status: 200,
											headers: { 'content-type': 'application/json' }
										})
								).fetchImpl
							: item.fetchImpl,
					...(item.options ?? {})
				})
			);
			const failure = await adapter.consume({ key: quotaKey, limit: 5, windowMs: 60_000 }).then(
				() => {
					throw new Error(`Expected ${item.label} to fail closed.`);
				},
				(cause: unknown) => cause
			);
			expect(failure, item.label).toBeInstanceOf(QuotaUnavailableError);
			const message = String((failure as Error).message);
			for (const secret of [
				'synthetic-upstream-body-secret',
				'synthetic-store-error',
				'synthetic-network-secret',
				'synthetic-token',
				quotaKey,
				'store.example'
			])
				expect(message).not.toContain(secret);
		}
	});
});

describe('shared MCP execution ledger', () => {
	function config(
		fetchImpl: typeof fetch,
		overrides: Partial<Parameters<typeof resolveSharedStoreConfig>[0]> = {}
	) {
		return resolveSharedStoreConfig({
			url: 'https://store.example',
			token: 'synthetic-token',
			prefix: 'app',
			leaseMs: 5_000,
			executionRetentionMs: 60_000,
			fetch: fetchImpl,
			...overrides
		});
	}

	test('begin sends one-key EVAL with identity digest separation and returns a lease token', async () => {
		let captured: string[] = [];
		const { fetchImpl, requests } = captureFetch((request) => {
			captured = request.body as string[];
			return new Response(JSON.stringify({ result: ['started', captured[6], '1700000005000'] }), {
				status: 200
			});
		});
		const ledger = createSharedExecutionLedger(config(fetchImpl));
		expect(ledger.kind).toBe('shared-redis');
		const contract: McpExecutionLedgerContract = ledger;
		expect(contract.kind).toBe('shared-redis');
		const begin = await ledger.begin({
			key: executionKey,
			principalId: operator.id,
			connection: 'test',
			tool: 'write_note'
		});
		expect(begin).toMatchObject({
			status: 'started',
			key: executionKey,
			executionRef: executionKey.slice(0, 16),
			leaseExpiresAt: 1700000005000
		});
		if (begin.status !== 'started') throw new Error('Expected started claim.');
		expect(begin.leaseToken).toMatch(/^[0-9a-f]{32}$/);
		expect(captured[0]).toBe('EVAL');
		expect(captured[2]).toBe('1');
		expect(captured[3]).toBe(`app:mcp:ledger:${executionKey}`);
		expect(captured.slice(4, 7)).toEqual(['5000', '60000', begin.leaseToken]);
		expect(captured.slice(7)).toEqual([executionKey, operator.id, 'test', 'write_note']);
		expect(captured[1]).toContain("redis.call('TIME')");
		expect(captured[1]).toContain('cjson.encode');
		expect(captured[1]).toContain("rec.status = 'uncertain'");
		expect(captured[1]).toContain("if token == ''");
		expect(requests).toHaveLength(1);
	});

	test('maps conflict responses and fail-closed error codes without leaking details', async () => {
		for (const status of ['duplicate', 'conflict', 'uncertain'] as const) {
			const { fetchImpl, requests } = resultFetch(['conflict', status, '1700000000123']);
			const ledger = createSharedExecutionLedger(config(fetchImpl));
			await expect(
				ledger.begin({
					key: executionKey,
					principalId: operator.id,
					connection: 'test',
					tool: 'write_note'
				})
			).resolves.toEqual({
				status,
				key: executionKey,
				executionRef: executionKey.slice(0, 16),
				recordedAt: 1700000000123
			});
			expect(requests).toHaveLength(1);
		}
		for (const code of [
			'mismatch',
			'malformed',
			'missing',
			'token',
			'lease-expired',
			'uncertain',
			'unknown'
		]) {
			const { fetchImpl } = resultFetch(['error', code]);
			const ledger = createSharedExecutionLedger(config(fetchImpl));
			const failure = await ledger
				.begin({
					key: executionKey,
					principalId: operator.id,
					connection: 'test',
					tool: 'write_note'
				})
				.then(
					() => {
						throw new Error(`Expected ${code} to fail closed.`);
					},
					(cause: unknown) => cause
				);
			expect(failure).toBeInstanceOf(McpRuntimeUnavailableError);
			const message = String((failure as Error).message);
			expect(message).not.toContain(executionKey);
			expect(message).not.toContain(operator.id);
			expect(message).not.toContain('synthetic-token');
		}
		for (const result of [
			null,
			'ok',
			['started'],
			['started', 'short', '1700000000000'],
			['conflict', 'unknown', '1700000000000'],
			['conflict', 'duplicate', 'not-a-number'],
			{ status: 'started' }
		]) {
			const { fetchImpl } = resultFetch(result);
			const ledger = createSharedExecutionLedger(config(fetchImpl));
			await expect(
				ledger.begin({
					key: executionKey,
					principalId: operator.id,
					connection: 'test',
					tool: 'write_note'
				})
			).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
		}
	});

	test('finish operations require a lease token, send it and map transitions strictly', async () => {
		const { fetchImpl, requests } = resultFetch(['ok', 'completed']);
		const ledger = createSharedExecutionLedger(config(fetchImpl));
		const token = 'synthetic-lease-token';
		await ledger.complete(executionKey, { leaseToken: token });
		await ledger.markUncertain(executionKey, 'call-failed', { leaseToken: token });
		await ledger.cancel(executionKey, { leaseToken: token });
		expect(requests.map((request) => (request.body as string[]).slice(3))).toEqual([
			[`app:mcp:ledger:${executionKey}`, '60000', token, executionKey],
			[`app:mcp:ledger:${executionKey}`, '60000', token, executionKey, 'call-failed'],
			[`app:mcp:ledger:${executionKey}`, '60000', token, executionKey]
		]);
		for (const request of requests) {
			const script = (request.body as string[])[1];
			expect(script).toContain(
				"if token == '' or type(rec.leaseToken) ~= 'string' or rec.leaseToken == '' or rec.leaseToken ~= token then"
			);
			expect(script).not.toContain("token ~= ''");
		}
		for (const code of ['missing', 'token', 'lease-expired', 'uncertain', 'malformed']) {
			const errorFetch = resultFetch(['error', code]).fetchImpl;
			const errorLedger = createSharedExecutionLedger(config(errorFetch));
			await expect(
				errorLedger.complete(executionKey, { leaseToken: token })
			).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
			await expect(
				errorLedger.markUncertain(executionKey, 'call-failed', { leaseToken: token })
			).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
			await expect(errorLedger.cancel(executionKey, { leaseToken: token })).rejects.toBeInstanceOf(
				McpRuntimeUnavailableError
			);
		}
	});

	test('finish without a lease token fails closed before any store request', async () => {
		const { fetchImpl, requests } = resultFetch(['ok', 'completed']);
		const ledger = createSharedExecutionLedger(config(fetchImpl));
		const missingTokenCalls: Array<() => Promise<void>> = [
			() => ledger.complete(executionKey),
			() => ledger.complete(executionKey, {} as { leaseToken: string }),
			() => ledger.complete(executionKey, { leaseToken: '' }),
			() => ledger.complete(executionKey, null as unknown as { leaseToken: string }),
			() => ledger.markUncertain(executionKey, 'call-failed'),
			() => ledger.markUncertain(executionKey, 'call-failed', {} as { leaseToken: string }),
			() => ledger.markUncertain(executionKey, 'call-failed', { leaseToken: '' }),
			() => ledger.cancel(executionKey),
			() => ledger.cancel(executionKey, {} as { leaseToken: string }),
			() => ledger.cancel(executionKey, { leaseToken: '' })
		];
		for (const call of missingTokenCalls) {
			const failure = await call().then(
				() => {
					throw new Error('Expected missing lease token rejection.');
				},
				(cause: unknown) => cause
			);
			expect(failure).toBeInstanceOf(McpRuntimeUnavailableError);
			expect(String((failure as Error).message)).toContain('leaseToken');
		}
		expect(requests).toHaveLength(0);
		const wrongToken = resultFetch(['error', 'token']);
		const wrongTokenLedger = createSharedExecutionLedger(config(wrongToken.fetchImpl));
		const wrongFailure = await wrongTokenLedger
			.complete(executionKey, { leaseToken: 'f'.repeat(32) })
			.then(
				() => {
					throw new Error('Expected wrong lease token rejection.');
				},
				(cause: unknown) => cause
			);
		expect(wrongFailure).toBeInstanceOf(McpRuntimeUnavailableError);
		expect(String((wrongFailure as Error).message)).toContain('lease token');
		expect(wrongToken.requests).toHaveLength(1);
	});

	test('read returns sanitized records or null and rejects malformed stored data', async () => {
		const record = {
			v: 1,
			key: executionKey,
			principalId: operator.id,
			connection: 'test',
			tool: 'write_note',
			status: 'uncertain',
			updatedAt: 1700000000000,
			reasonCode: 'lease-expired',
			leaseToken: 'synthetic-lease-secret',
			extra: 'synthetic-extra-secret'
		};
		const ok = resultFetch(['ok', JSON.stringify(record)]);
		const ledger = createSharedExecutionLedger(config(ok.fetchImpl));
		const parsed = await ledger.read(executionKey);
		expect(parsed).toEqual({
			key: executionKey,
			principalId: operator.id,
			connection: 'test',
			tool: 'write_note',
			status: 'uncertain',
			updatedAt: 1700000000000,
			reasonCode: 'lease-expired'
		});
		expect(JSON.stringify(parsed)).not.toContain('synthetic-lease-secret');
		expect(JSON.stringify(parsed)).not.toContain('synthetic-extra-secret');
		const none = resultFetch(['none']);
		await expect(
			createSharedExecutionLedger(config(none.fetchImpl)).read(executionKey)
		).resolves.toBeNull();
		for (const result of [
			['ok', 'not-json'],
			['ok', JSON.stringify({ ...record, v: 2 })],
			['ok', JSON.stringify({ ...record, key: 'different' })],
			['ok', JSON.stringify({ ...record, status: 'unknown' })],
			['error', 'malformed'],
			'not-an-array'
		]) {
			const { fetchImpl } = resultFetch(result);
			await expect(
				createSharedExecutionLedger(config(fetchImpl)).read(executionKey)
			).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
		}
	});

	test('validates inputs before network and fails closed on transport errors', async () => {
		const { fetchImpl, requests } = resultFetch(['ok']);
		const ledger = createSharedExecutionLedger(config(fetchImpl));
		await expect(
			ledger.begin({
				key: 'raw-secret' as unknown as typeof executionKey,
				principalId: operator.id,
				connection: 'test',
				tool: 'write_note'
			})
		).rejects.toThrow('SHA-256');
		await expect(
			ledger.begin({
				key: executionKey,
				principalId: '',
				connection: 'test',
				tool: 'write_note'
			})
		).rejects.toThrow('principal');
		await expect(ledger.markUncertain(executionKey, 'bad reason!')).rejects.toThrow(
			'short identifier'
		);
		await expect(ledger.complete(executionKey, { leaseToken: 'line\nbreak' })).rejects.toThrow(
			'single-line'
		);
		expect(requests).toHaveLength(0);
		const network = captureFetch(() => {
			throw new Error('synthetic-network-secret');
		});
		const offline = createSharedExecutionLedger(config(network.fetchImpl));
		const failure = await offline
			.begin({
				key: executionKey,
				principalId: operator.id,
				connection: 'test',
				tool: 'write_note'
			})
			.then(
				() => {
					throw new Error('Expected ledger offline failure.');
				},
				(cause: unknown) => cause
			);
		expect(failure).toBeInstanceOf(McpRuntimeUnavailableError);
		expect(String((failure as Error).message)).not.toContain('synthetic-network-secret');
	});
});

describe('shared MCP audit sink', () => {
	const baseEvent = createMcpAuditEvent(
		{
			principal: operator,
			connection: 'test',
			tool: 'write_note',
			operation: 'execute',
			access: 'write',
			outcome: 'submitted',
			reasonCode: 'submitted',
			executionRef: executionKey.slice(0, 16),
			durationMs: 5
		},
		1_700_000_000_000
	);

	function auditConfig(fetchImpl: typeof fetch) {
		return resolveSharedStoreConfig({
			url: 'https://store.example',
			token: 'synthetic-token',
			prefix: 'app',
			auditRetentionMs: 60_000,
			maxAuditEvents: 8,
			fetch: fetchImpl
		});
	}

	test('sanitizes events before sending the bounded single-key append', async () => {
		const { fetchImpl, requests } = resultFetch(['ok']);
		const sink = createSharedAuditSink(auditConfig(fetchImpl));
		expect(sink.kind).toBe('shared-redis');
		const contract: McpAuditEventSink = sink;
		expect(contract.kind).toBe('shared-redis');
		await sink.record({
			...baseEvent,
			arguments: { apiKey: 'synthetic-secret-argument' },
			token: 'synthetic-secret-token',
			authorization: 'Bearer synthetic-secret-authorization'
		} as McpAuditEvent);
		await sink.record({ ...baseEvent, outcome: 'succeeded', reasonCode: 'succeeded' });
		expect(requests).toHaveLength(2);
		const request = requests[1];
		const body = request.body as string[];
		expect(body[0]).toBe('EVAL');
		expect(body[2]).toBe('1');
		expect(body[3]).toBe('app:mcp:audit');
		expect(body.slice(4, 6)).toEqual(['60000', '8']);
		const payload = JSON.parse(body[6]) as Record<string, unknown>;
		expect(Object.keys(payload).sort()).toEqual([
			'access',
			'at',
			'connection',
			'durationMs',
			'executionRef',
			'operation',
			'outcome',
			'principalId',
			'principalKind',
			'reasonCode',
			'tool',
			'version'
		]);
		const serialized = body[6];
		for (const secret of [
			'synthetic-secret-argument',
			'synthetic-secret-token',
			'synthetic-secret-authorization',
			'synthetic-operator-token-for-tests-1234'
		])
			expect(serialized).not.toContain(secret);
		expect(body[1]).toContain("redis.call('RPUSH'");
		expect(body[1]).toContain("redis.call('LTRIM'");
		expect(body[1]).toContain("redis.call('PEXPIRE'");
	});

	test('rejects invalid events locally and fails closed on store or malformed snapshot errors', async () => {
		const { fetchImpl, requests } = resultFetch(['ok']);
		const sink = createSharedAuditSink(auditConfig(fetchImpl));
		await expect(
			sink.record({ ...baseEvent, principalId: 'raw-token' } as McpAuditEvent)
		).rejects.toThrow(TypeError);
		expect(requests).toHaveLength(0);
		for (const stub of [
			captureFetch(() => new Response('bad', { status: 500 })).fetchImpl,
			captureFetch(() => {
				throw new Error('synthetic-network-secret');
			}).fetchImpl,
			resultFetch({ ok: false }).fetchImpl,
			resultFetch(['error', 'x']).fetchImpl
		]) {
			const failing = createSharedAuditSink(auditConfig(stub));
			const failure = await Promise.resolve(failing.record(baseEvent)).then(
				() => {
					throw new Error('Expected audit failure.');
				},
				(cause: unknown) => cause
			);
			expect(failure).toBeInstanceOf(McpRuntimeUnavailableError);
			expect(String((failure as Error).message)).not.toContain('synthetic-network-secret');
		}
		const snapshot = await Promise.all(
			[
				[],
				['not-json'],
				[JSON.stringify(baseEvent), 'not-json'],
				[JSON.stringify({ version: 1 })],
				'not-an-array'
			].map(async (result) => {
				const { fetchImpl: snapshotFetch } = resultFetch(result);
				const snapSink = createSharedAuditSink(auditConfig(snapshotFetch));
				if (Array.isArray(result) && result.length === 0)
					await expect(snapSink.snapshot()).resolves.toEqual([]);
				else await expect(snapSink.snapshot()).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
			})
		);
		expect(snapshot).toHaveLength(5);
	});

	test('snapshot returns allowlisted events in order, strips extras and clamps bounds', async () => {
		const second = { ...baseEvent, outcome: 'succeeded', reasonCode: 'succeeded' };
		const { fetchImpl, requests } = resultFetch([
			JSON.stringify(baseEvent),
			JSON.stringify({ ...second, arguments: { secret: 'synthetic-snapshot-secret' } })
		]);
		const sink = createSharedAuditSink(auditConfig(fetchImpl));
		const events = await sink.snapshot(100);
		expect(events).toEqual([baseEvent, second]);
		expect(JSON.stringify(events)).not.toContain('synthetic-snapshot-secret');
		const body = requests[0].body as string[];
		expect(body.slice(3, 5)).toEqual(['app:mcp:audit', '8']);
		await expect(sink.snapshot(0)).rejects.toThrow(TypeError);
		await expect(sink.snapshot(1.5)).rejects.toThrow(TypeError);
		expect(requests).toHaveLength(1);
	});
});

describe('shared store integration with existing runtime contracts', () => {
	test('adapters satisfy and bind through existing quota and MCP runtime registries', async () => {
		const { fetchImpl } = resultFetch(['allowed', '0', '1700000000000']);
		const config = resolveSharedStoreConfig({
			url: 'https://store.example',
			prefix: 'app',
			fetch: fetchImpl
		});
		const adapters = createSharedStore(config);
		expect(adapters.quota.kind).toBe('shared-redis');
		expect(adapters.ledger.kind).toBe('shared-redis');
		expect(adapters.audit.kind).toBe('shared-redis');
		configureQuotaLimiter({ mode: 'shared', adapter: adapters.quota });
		expect(await resolveQuotaAdapter('shared')).toBe(adapters.quota);
		configureMcpRuntime({
			audit: { mode: 'shared', adapter: adapters.audit },
			ledger: { mode: 'shared', adapter: adapters.ledger }
		});
		const runtime = await resolveMcpRuntime({ MCP_RUNTIME_MODE: 'shared' });
		expect(runtime.audit).toBe(adapters.audit);
		expect(runtime.ledger).toBe(adapters.ledger);
		const ledgerAsContract: McpExecutionLedgerContract = adapters.ledger;
		expect(typeof ledgerAsContract.begin).toBe('function');
		const sharedLedger: SharedExecutionLedger = adapters.ledger;
		expect(typeof sharedLedger.read).toBe('function');
		const decision = (await adapters.quota.consume({
			key: quotaKey,
			limit: 1,
			windowMs: 1_000
		})) as QuotaDecision;
		expect(decision).toEqual({ allowed: true, remaining: 0, resetAt: expect.any(Number) });
	});
});
