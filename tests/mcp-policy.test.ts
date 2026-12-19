import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { executeRemoteTool, listRemoteTools } from '../src/lib/server/mcp/client';
import { createMcpPermissionPolicy, checkMcpPermission } from '../src/lib/server/mcp/policy';
import {
	McpExecutionConflictError,
	McpPermissionDeniedError,
	McpRuntimeUnavailableError,
	type McpAuditEvent,
	type McpAuditEventSink,
	type McpExecutionKey,
	type McpExecutionLedger,
	type McpPermissionPolicy
} from '../src/lib/server/mcp/contracts';
import {
	createMcpAuditEvent,
	createMemoryAuditSink,
	recordMcpAudit
} from '../src/lib/server/mcp/audit';
import { createExecutionKey, createMemoryExecutionLedger } from '../src/lib/server/mcp/ledger';
import { createMcpPrincipal } from '../src/lib/server/mcp/identity';
import {
	configureMcpRuntime,
	resetMcpRuntime,
	resolveMcpRuntime
} from '../src/lib/server/mcp/runtime';
import { resetQuotaLimiter } from '../src/lib/server/limits/registry';
import { POST as postTools } from '../src/routes/api/mcp/tools/+server';
import { POST as postServer } from '../src/routes/api/mcp/server/+server';

const state = vi.hoisted(() => ({
	env: {
		MCP_CLIENT_ENABLED: '',
		MCP_SERVERS_JSON: '',
		MCP_SERVER_ENABLED: '',
		MCP_SERVER_TOKEN: '',
		CAPABILITY_ACCESS_TOKEN: '',
		CAPABILITY_QUOTA_MODE: '',
		MCP_POLICY_MODE: '',
		MCP_RUNTIME_MODE: ''
	},
	session: vi.fn()
}));
vi.mock('$app/env/private', () => state.env);
vi.mock('$app/env/public', () => ({ PUBLIC_SITE_URL: 'https://app.example' }));
vi.mock('#lib/server/auth/session.ts', () => ({ readSession: state.session }));

const connection = {
	alias: 'test',
	url: 'https://mcp.example.com/mcp',
	auth: 'x-api-key' as const,
	tools: ['echo', 'write_note']
};
const operatorToken = 'operator-secret-token-for-tests-1234';
const serverToken = 'server-secret-token-for-tests-1234';
const remoteToken = 'fixture-remote-token-123';
const operator = createMcpPrincipal('operator', operatorToken);
const otherPrincipal = createMcpPrincipal('session', 'https://issuer.example|other');
const schema = { type: 'object', properties: { text: { type: 'string' } } };

beforeEach(() => {
	for (const key of Object.keys(state.env)) state.env[key as keyof typeof state.env] = '';
	state.env.CAPABILITY_ACCESS_TOKEN = operatorToken;
	state.env.MCP_CLIENT_ENABLED = 'true';
	state.env.MCP_SERVERS_JSON = JSON.stringify([connection]);
	state.env.MCP_SERVER_ENABLED = 'true';
	state.env.MCP_SERVER_TOKEN = serverToken;
	state.session.mockReset().mockResolvedValue(null);
	resetQuotaLimiter();
	resetMcpRuntime();
});

afterEach(() => {
	vi.unstubAllGlobals();
	resetMcpRuntime();
	resetQuotaLimiter();
});

function protocol(
	options: {
		failTool?: boolean;
		largeOutput?: boolean;
		hideWrite?: boolean;
		callTool?: () => void | Promise<void>;
		listTools?: () => void | Promise<void>;
	} = {}
) {
	const requests: { method: string; rpc?: Record<string, unknown>; headers: Headers }[] = [];
	vi.stubGlobal(
		'fetch',
		vi.fn(async (_url: unknown, init: RequestInit) => {
			const method = init.method ?? 'GET';
			const rpc = init.body ? JSON.parse(String(init.body)) : undefined;
			requests.push({ method, rpc, headers: new Headers(init.headers) });
			if (method === 'GET') return new Response(null, { status: 405 });
			if (method === 'DELETE') return new Response(null, { status: 200 });
			if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 });
			if (rpc.method === 'initialize')
				return Response.json(
					{
						jsonrpc: '2.0',
						id: rpc.id,
						result: {
							protocolVersion: '2025-11-25',
							capabilities: { tools: {} },
							serverInfo: { name: 'fixture', version: '1.0.0' }
						}
					},
					{ headers: { 'mcp-session-id': 'fixture-session' } }
				);
			if (rpc.method === 'tools/list') {
				await options.listTools?.();
				return Response.json(
					{
						jsonrpc: '2.0',
						id: rpc.id,
						result: {
							tools: [
								{ name: 'echo', description: `Description ${remoteToken}`, inputSchema: schema },
								...(options.hideWrite
									? []
									: [
											{
												name: 'write_note',
												description: 'Write fixture',
												inputSchema: schema
											}
										])
							]
						}
					},
					{ headers: { 'mcp-session-id': 'fixture-session' } }
				);
			}
			if (rpc.method === 'tools/call') {
				await options.callTool?.();
				const text = options.largeOutput ? 'x'.repeat(70_000) : `result ${remoteToken}`;
				return Response.json(
					{
						jsonrpc: '2.0',
						id: rpc.id,
						result: {
							content: [{ type: 'text', text }],
							...(options.failTool ? { isError: true } : {})
						}
					},
					{ headers: { 'mcp-session-id': 'fixture-session' } }
				);
			}
			return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} });
		})
	);
	return requests;
}

function callContext(overrides: Partial<Parameters<typeof executeRemoteTool>[6]> = {}) {
	return {
		principal: operator,
		policy: createMcpPermissionPolicy({ mode: 'read-write' }),
		audit: createMemoryAuditSink(),
		ledger: createMemoryExecutionLedger(),
		now: () => 1_700_000_000_000,
		...overrides
	};
}

type ToolsEvent = Parameters<typeof postTools>[0];
type ServerEvent = Parameters<typeof postServer>[0];

function toolsEvent(
	body: unknown,
	authorization?: string,
	origin: string | null = 'https://app.example'
): ToolsEvent {
	const headers = new Headers({ 'content-type': 'application/json' });
	if (origin !== null) headers.set('origin', origin);
	if (authorization) headers.set('authorization', authorization);
	const request = new Request('https://app.example/api/mcp/tools', {
		method: 'POST',
		headers,
		body: JSON.stringify(body)
	});
	return {
		request,
		url: new URL(request.url),
		cookies: { get: () => undefined, set: () => undefined, delete: () => undefined }
	} as unknown as ToolsEvent;
}

function serverEvent(body: unknown): ServerEvent {
	const request = new Request('https://app.example/api/mcp/server', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			accept: 'application/json, text/event-stream',
			'mcp-protocol-version': '2025-11-25',
			authorization: `Bearer ${serverToken}`
		},
		body: JSON.stringify(body)
	});
	return {
		request,
		url: new URL(request.url),
		cookies: { get: () => undefined, set: () => undefined, delete: () => undefined }
	} as unknown as ServerEvent;
}

function callTools(event: ToolsEvent): Promise<Response> {
	return Promise.resolve(postTools(event));
}

function callServer(event: ServerEvent): Promise<Response> {
	return Promise.resolve(postServer(event));
}

async function rejection(promise: Promise<unknown>) {
	return promise.then(
		() => {
			throw new Error('Expected the request to fail.');
		},
		(cause: unknown) => cause as { status?: number; body?: { message?: string }; code?: string }
	);
}

test('principals are hashed, scoped by kind and never expose raw credentials', () => {
	expect(operator).toEqual(createMcpPrincipal('operator', operatorToken));
	expect(operator.id).toMatch(/^sha256:[0-9a-f]{64}$/);
	expect(operator.id).not.toContain(operatorToken);
	expect(operator).not.toEqual(otherPrincipal);
	expect(createMcpPrincipal('session', operatorToken).id).not.toBe(operator.id);
	expect(() => createMcpPrincipal('session', '')).toThrow();
	expect(() => createMcpPrincipal('session', 'x'.repeat(8193))).toThrow();
});

test('static policies enforce read/write/strict, ownership and typed denial contracts', async () => {
	const readOnly = createMcpPermissionPolicy({
		mode: 'read-only',
		grants: [
			{ connection: 'test', tool: 'echo', access: 'read' },
			{ connection: 'test', tool: 'write_note', access: 'write' }
		]
	});
	const request = (tool: string, principal = operator) => ({
		principal,
		connection: 'test',
		operation: 'execute' as const,
		tool
	});
	expect(await readOnly.check(request('echo'))).toEqual({ allowed: true, access: 'read' });
	expect(await readOnly.check(request('write_note'))).toMatchObject({
		allowed: false,
		code: 'mode-restricted'
	});
	expect(await readOnly.check(request('unclassified'))).toMatchObject({ allowed: false });

	const strict = createMcpPermissionPolicy({
		mode: 'strict',
		grants: [
			{ connection: 'test', tool: 'echo', access: 'read' },
			{
				connection: 'test',
				tool: 'write_note',
				access: 'write',
				supportedMutation: true
			}
		]
	});
	expect(await strict.check(request('echo'))).toEqual({ allowed: true, access: 'read' });
	expect(await strict.check(request('write_note'))).toEqual({ allowed: true, access: 'write' });
	expect(await strict.check(request('unclassified'))).toMatchObject({
		allowed: false,
		code: 'unsupported-mutation'
	});
	expect(await strict.check(request('unclassified'))).toMatchObject({
		reason: expect.stringContaining('Strict MCP policy rejects mutating tools')
	});
	expect(
		await strict.check({
			principal: createMcpPrincipal('service', serverToken),
			connection: 'mcp-server',
			operation: 'status',
			tool: 'starter_status'
		})
	).toEqual({ allowed: true, access: 'read' });
	expect(
		await strict.check({
			principal: operator,
			connection: 'mcp-server',
			operation: 'status',
			tool: 'other'
		})
	).toMatchObject({ allowed: false, code: 'forbidden' });

	const owned = createMcpPermissionPolicy({
		mode: 'read-write',
		grants: [{ connection: 'test', tool: 'echo', access: 'read', owners: [operator.id] }],
		connectionOwners: { other: [operator.id] }
	});
	expect(await owned.check(request('echo'))).toEqual({ allowed: true, access: 'read' });
	expect(await owned.check(request('echo', otherPrincipal))).toMatchObject({
		allowed: false,
		code: 'forbidden'
	});
	expect(
		await owned.check({ principal: otherPrincipal, connection: 'other', operation: 'list' })
	).toMatchObject({ allowed: false, code: 'forbidden' });
	expect(
		await owned.check({ principal: operator, connection: 'other', operation: 'list' })
	).toEqual({ allowed: true, access: 'read' });

	const malformed: McpPermissionPolicy = {
		kind: 'malformed',
		check: () => ({ allowed: true, access: 'admin' }) as never
	};
	await expect(checkMcpPermission(malformed, request('echo'))).rejects.toBeInstanceOf(
		McpRuntimeUnavailableError
	);
	const throwing: McpPermissionPolicy = {
		kind: 'throwing',
		check: () => {
			throw new Error('policy offline');
		}
	};
	await expect(checkMcpPermission(throwing, request('echo'))).rejects.toBeInstanceOf(
		McpRuntimeUnavailableError
	);
});

test('audit sink stores only allowlisted fields, bounds memory and fails closed on error', async () => {
	const sink = createMemoryAuditSink({ maxEvents: 2 });
	const event = createMcpAuditEvent(
		{
			principal: operator,
			connection: 'test',
			tool: 'echo',
			operation: 'execute',
			access: 'write',
			outcome: 'submitted',
			reasonCode: 'submitted',
			executionRef: '0123456789abcdef',
			durationMs: 5
		},
		1000
	);
	expect(event).toEqual({
		version: 1,
		at: 1000,
		principalId: operator.id,
		principalKind: 'operator',
		connection: 'test',
		tool: 'echo',
		operation: 'execute',
		access: 'write',
		outcome: 'submitted',
		reasonCode: 'submitted',
		executionRef: '0123456789abcdef',
		durationMs: 5
	});
	sink.record({
		...event,
		arguments: { apiKey: 'fixture-secret-argument' },
		token: 'fixture-secret-token',
		authorization: 'Bearer fixture-secret-authorization'
	} as McpAuditEvent);
	sink.record({ ...event, tool: 'write_note', outcome: 'succeeded' });
	sink.record({ ...event, tool: 'echo', outcome: 'duplicate' });
	const snapshot = sink.snapshot();
	expect(snapshot.map((item) => item.tool)).toEqual(['write_note', 'echo']);
	expect(snapshot.every((item) => !('arguments' in item))).toBe(true);
	const serialized = JSON.stringify(snapshot);
	for (const secret of [
		'fixture-secret-argument',
		'fixture-secret-token',
		'fixture-secret-authorization',
		operatorToken
	])
		expect(serialized).not.toContain(secret);
	expect(() => sink.record({ ...event, principalId: 'raw-token' } as McpAuditEvent)).toThrow();
	const broken: McpAuditEventSink = {
		kind: 'broken',
		record: () => {
			throw new Error('fixture-secret-cause');
		}
	};
	const failure = await rejection(recordMcpAudit(broken, event));
	expect(failure).toBeInstanceOf(McpRuntimeUnavailableError);
	expect(String((failure as Error).message)).not.toContain('fixture-secret-cause');
});

test('execution ledger derives stable hashed keys, detects conflict/duplicate/uncertain and fails closed at capacity', async () => {
	const now = 1_700_000_000_000;
	const ledger = createMemoryExecutionLedger({ now: () => now, maxEntries: 3 });
	const first = createExecutionKey(operator.id, 'test', 'write_note', { b: 2, a: 1 });
	expect(first).toBe(createExecutionKey(operator.id, 'test', 'write_note', { a: 1, b: 2 }));
	expect(first).toMatch(/^[0-9a-f]{64}$/);
	expect(first).not.toContain('write_note');
	const input = (key: typeof first) => ({
		key,
		principalId: operator.id,
		connection: 'test',
		tool: 'write_note'
	});
	const begun = await ledger.begin(input(first));
	expect(begun).toMatchObject({ status: 'started', key: first });
	if (begun.status !== 'started') throw new Error('Expected ledger start.');
	expect(begun.executionRef).toMatch(/^[0-9a-f]{16}$/);
	expect(await ledger.begin(input(first))).toMatchObject({ status: 'conflict' });
	await ledger.complete(first);
	expect(await ledger.begin(input(first))).toMatchObject({ status: 'duplicate' });
	await ledger.markUncertain(first, 'late-failure');
	expect(ledger.snapshot().find((entry) => entry.key === first)?.status).toBe('succeeded');

	const second = createExecutionKey(operator.id, 'test', 'write_note', { a: 2 });
	await ledger.begin(input(second));
	await ledger.markUncertain(second, 'call-failed');
	expect(await ledger.begin(input(second))).toMatchObject({ status: 'uncertain' });

	const third = createExecutionKey(operator.id, 'test', 'write_note', { a: 3 });
	await ledger.begin(input(third));
	await ledger.cancel(third);
	expect(await ledger.begin(input(third))).toMatchObject({ status: 'started' });
	const fourth = createExecutionKey(operator.id, 'test', 'write_note', { a: 4 });
	await expect(ledger.begin(input(fourth))).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
	await expect(
		ledger.begin({
			key: 'raw-secret-key' as typeof first,
			principalId: operator.id,
			connection: 'test',
			tool: 'write_note'
		})
	).rejects.toThrow('SHA-256');
});

test('listRemoteTools enforces connection owner permission before network', async () => {
	const requests = protocol();
	const ownerPolicy = createMcpPermissionPolicy({
		mode: 'read-write',
		connectionOwners: { test: [operator.id] }
	});
	await expect(
		listRemoteTools(connection, remoteToken, new AbortController().signal, {
			principal: otherPrincipal,
			policy: ownerPolicy
		})
	).rejects.toBeInstanceOf(McpPermissionDeniedError);
	expect(requests).toHaveLength(0);
	const tools = (await listRemoteTools(connection, remoteToken, new AbortController().signal, {
		principal: operator,
		policy: ownerPolicy
	})) as { name: string }[];
	expect(tools.map((tool) => tool.name)).toEqual(['echo', 'write_note']);
});

test('managed mutation records audit/ledger without storing secret arguments and blocks duplicates', async () => {
	const requests = protocol();
	const context = callContext();
	const output = await executeRemoteTool(
		connection,
		remoteToken,
		'write_note',
		{ text: 'Approved', apiKey: 'fixture-secret-argument-value' },
		true,
		new AbortController().signal,
		context
	);
	expect(JSON.stringify(output)).toContain('[redacted]');
	expect(JSON.stringify(output)).not.toContain(remoteToken);
	expect(context.ledger).toMatchObject({ kind: 'memory' });
	const ledgerSnapshot = (
		context.ledger as ReturnType<typeof createMemoryExecutionLedger>
	).snapshot();
	expect(ledgerSnapshot).toHaveLength(1);
	expect(ledgerSnapshot[0].status).toBe('succeeded');
	const auditSnapshot = (context.audit as ReturnType<typeof createMemoryAuditSink>).snapshot();
	expect(auditSnapshot.map((item) => item.outcome)).toEqual(['submitted', 'succeeded']);
	expect(auditSnapshot.every((item) => item.access === 'write')).toBe(true);
	const serialized = JSON.stringify({ auditSnapshot, ledgerSnapshot });
	for (const secret of ['fixture-secret-argument-value', remoteToken, connection.url])
		expect(serialized).not.toContain(secret);
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);

	const duplicate = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ apiKey: 'fixture-secret-argument-value', text: 'Approved' },
			true,
			new AbortController().signal,
			context
		)
	);
	expect(duplicate).toBeInstanceOf(McpExecutionConflictError);
	expect(duplicate).toMatchObject({ code: 'duplicate' });
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	expect(
		(context.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'duplicate', reasonCode: 'duplicate' });
});

test('executeRemoteTool forwards begin leaseToken to shared finish/cancel ledger calls', async () => {
	const leaseToken = '0123456789abcdef0123456789abcdef';
	const makeLedger = () => {
		const base = createMemoryExecutionLedger();
		const finishes: {
			method: 'complete' | 'markUncertain' | 'cancel';
			key: McpExecutionKey;
			reasonCode?: string;
			options?: unknown;
		}[] = [];
		const ledger: McpExecutionLedger = {
			kind: 'lease-aware-test',
			async begin(input) {
				const begun = await base.begin(input);
				return begun.status === 'started' ? { ...begun, leaseToken } : begun;
			},
			async complete(key, options?: unknown) {
				finishes.push({ method: 'complete', key, options });
				await base.complete(key);
			},
			async markUncertain(key, reasonCode, options?: unknown) {
				finishes.push({ method: 'markUncertain', key, reasonCode, options });
				await base.markUncertain(key, reasonCode);
			},
			async cancel(key, options?: unknown) {
				finishes.push({ method: 'cancel', key, options });
				await base.cancel(key);
			}
		};
		return { base, ledger, finishes };
	};

	protocol();
	const success = makeLedger();
	await executeRemoteTool(
		connection,
		remoteToken,
		'write_note',
		{ text: 'Lease success' },
		true,
		new AbortController().signal,
		callContext({ ledger: success.ledger })
	);
	expect(success.finishes).toEqual([
		{ method: 'complete', key: expect.any(String), options: { leaseToken } }
	]);

	protocol({ failTool: true });
	const uncertain = makeLedger();
	const failed = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Lease uncertain' },
			true,
			new AbortController().signal,
			callContext({ ledger: uncertain.ledger })
		)
	);
	expect(failed).toMatchObject({ code: 'uncertain' });
	expect(uncertain.finishes).toEqual([
		{
			method: 'markUncertain',
			key: expect.any(String),
			reasonCode: 'remote-tool-error',
			options: { leaseToken }
		}
	]);

	const controller = new AbortController();
	protocol({
		listTools: () => {
			controller.abort();
			throw new DOMException('The operation was aborted.', 'AbortError');
		}
	});
	const cancelled = makeLedger();
	await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Lease cancel' },
			true,
			controller.signal,
			callContext({ ledger: cancelled.ledger })
		)
	);
	expect(cancelled.finishes).toEqual([
		{ method: 'cancel', key: expect.any(String), options: { leaseToken } }
	]);
});

test('remote failure and abort after submission mark the execution uncertain and never auto-retry', async () => {
	protocol({ failTool: true });
	const context = callContext();
	const failure = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved' },
			true,
			new AbortController().signal,
			context
		)
	);
	expect(failure).toMatchObject({ code: 'uncertain' });
	expect(String(failure.body?.message ?? (failure as Error).message)).toContain(
		'may have partially completed'
	);
	expect(
		(context.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()[0].status
	).toBe('uncertain');
	expect(
		(context.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'uncertain', reasonCode: 'remote-tool-error' });

	const controller = new AbortController();
	const requests = protocol({
		callTool: () => {
			controller.abort();
			throw new DOMException('The operation was aborted.', 'AbortError');
		}
	});
	const abortContext = callContext();
	const abortError = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved abort' },
			true,
			controller.signal,
			abortContext
		)
	);
	expect(abortError).toMatchObject({ code: 'uncertain' });
	expect(
		(abortContext.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()[0].status
	).toBe('uncertain');
	expect(
		(abortContext.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'uncertain', reasonCode: 'aborted' });
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
});

test('abort before submission does not create a ledger record, and bounded outputs never retry', async () => {
	const controller = new AbortController();
	const requests = protocol({
		listTools: () => {
			controller.abort();
			throw new DOMException('The operation was aborted.', 'AbortError');
		}
	});
	const context = callContext();
	const preAbort = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved' },
			true,
			controller.signal,
			context
		)
	);
	expect(preAbort).not.toBeInstanceOf(McpExecutionConflictError);
	expect(
		(context.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()
	).toHaveLength(0);
	expect((context.audit as ReturnType<typeof createMemoryAuditSink>).snapshot()).toHaveLength(0);
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(0);

	const largeRequests = protocol({ largeOutput: true });
	const largeContext = callContext();
	const large = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved large' },
			true,
			new AbortController().signal,
			largeContext
		)
	);
	expect(String((large as Error).message)).toContain('display limit');
	expect(
		(largeContext.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()[0].status
	).toBe('succeeded');
	expect(largeRequests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	const replay = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved large' },
			true,
			new AbortController().signal,
			largeContext
		)
	);
	expect(replay).toMatchObject({ code: 'duplicate' });
	expect(largeRequests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);

	const noRequests = protocol();
	const oversized = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'x'.repeat(16_001) },
			true,
			new AbortController().signal,
			callContext()
		)
	);
	expect(String((oversized as Error).message)).toContain('arguments exceed the limit');
	expect(noRequests).toHaveLength(0);
});

test('audit failure before submission fails closed and policy denials never touch the network', async () => {
	const requests = protocol();
	const brokenAudit: McpAuditEventSink = {
		kind: 'broken',
		record: () => {
			throw new Error('audit unavailable');
		}
	};
	const ledger = createMemoryExecutionLedger();
	const context = callContext({ audit: brokenAudit, ledger });
	const failure = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved', apiKey: 'fixture-secret-argument-value' },
			true,
			new AbortController().signal,
			context
		)
	);
	expect(failure).toBeInstanceOf(McpRuntimeUnavailableError);
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(0);
	expect(ledger.snapshot()).toHaveLength(0);

	const ownerPolicy = createMcpPermissionPolicy({
		mode: 'read-write',
		connectionOwners: { test: [operator.id] }
	});
	const deniedContext = callContext({ policy: ownerPolicy, principal: otherPrincipal });
	const denied = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved', apiKey: 'fixture-secret-argument-value' },
			true,
			new AbortController().signal,
			deniedContext
		)
	);
	expect(denied).toBeInstanceOf(McpPermissionDeniedError);
	expect(denied).toMatchObject({ code: 'forbidden' });
	const auditSnapshot = (
		deniedContext.audit as ReturnType<typeof createMemoryAuditSink>
	).snapshot();
	expect(auditSnapshot).toHaveLength(1);
	expect(auditSnapshot[0]).toMatchObject({ outcome: 'denied', reasonCode: 'forbidden' });
	expect(JSON.stringify(auditSnapshot)).not.toContain('fixture-secret-argument-value');
});

test('shared runtime adapters fail closed when missing, invalid or failing, with no local fallback', async () => {
	await expect(resolveMcpRuntime({ MCP_RUNTIME_MODE: 'shared' })).rejects.toBeInstanceOf(
		McpRuntimeUnavailableError
	);
	await expect(resolveMcpRuntime({ MCP_RUNTIME_MODE: 'remote' })).rejects.toBeInstanceOf(
		McpRuntimeUnavailableError
	);
	await expect(resolveMcpRuntime({ MCP_POLICY_MODE: 'boss' })).rejects.toBeInstanceOf(
		McpRuntimeUnavailableError
	);
	configureMcpRuntime({
		audit: { mode: 'shared', provider: () => undefined },
		ledger: { mode: 'shared', adapter: createMemoryExecutionLedger() }
	});
	await expect(resolveMcpRuntime({})).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: createMemoryAuditSink() },
		ledger: {
			mode: 'shared',
			provider: () => {
				throw new Error('ledger offline');
			}
		}
	});
	await expect(resolveMcpRuntime({})).rejects.toBeInstanceOf(McpRuntimeUnavailableError);
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', provider: async () => ledger }
	});
	const runtime = await resolveMcpRuntime({});
	expect(runtime.audit).toBe(audit);
	expect(runtime.ledger).toBe(ledger);
	expect(runtime.policy.kind).toBe('static-read-write');
});

test('disabled routes stay 404 and server status applies policy checks', async () => {
	state.env.MCP_CLIENT_ENABLED = '';
	state.env.MCP_SERVER_ENABLED = '';
	const disabledTools = await rejection(
		callTools(
			toolsEvent({ action: 'list', alias: 'test', token: remoteToken }, `Bearer ${operatorToken}`)
		)
	);
	expect(disabledTools.status).toBe(404);
	const disabledServer = await rejection(callServer(serverEvent({ jsonrpc: '2.0', id: 1 })));
	expect(disabledServer.status).toBe(404);

	state.env.MCP_SERVER_ENABLED = 'true';
	state.env.MCP_POLICY_MODE = 'strict';
	const call = {
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: { name: 'starter_status', arguments: {} }
	};
	const statusResponse = await callServer(serverEvent(call));
	expect(statusResponse.status).toBe(200);
	const statusBody = await statusResponse.json();
	expect(JSON.parse(statusBody.result.content[0].text)).toMatchObject({ backend: 'convex' });

	configureMcpRuntime({
		policy: {
			kind: 'deny-status',
			check: () => ({
				allowed: false,
				code: 'forbidden',
				reason: 'Status access denied by test policy.'
			})
		}
	});
	const denied = await rejection(callServer(serverEvent(call)));
	expect(denied.status).toBe(403);
	expect(denied.body?.message).toContain('Status access denied by test policy.');
});

test('tools route preserves legacy manual confirmation for allowed read/write tools and redacts output', async () => {
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	protocol();
	const event = toolsEvent(
		{
			action: 'execute',
			alias: 'test',
			token: remoteToken,
			tool: 'write_note',
			arguments: { text: 'Approved', apiKey: 'fixture-secret-argument-value' },
			confirmed: true
		},
		`Bearer ${operatorToken}`
	);
	const response = await callTools(event);
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	const body = JSON.stringify(await response.json());
	expect(body).toContain('[redacted]');
	expect(body).not.toContain(remoteToken);
	expect(ledger.snapshot()[0].status).toBe('succeeded');
	const snapshot = audit.snapshot();
	expect(snapshot.map((item) => item.outcome)).toEqual(['submitted', 'succeeded']);
	expect(JSON.stringify(snapshot)).not.toContain('fixture-secret-argument-value');
	expect(JSON.stringify(snapshot)).not.toContain(operatorToken);
});

test('tools route enforces strict policy, owner binding and session principal identity', async () => {
	protocol();
	state.env.MCP_POLICY_MODE = 'strict';
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	const body = {
		action: 'execute',
		alias: 'test',
		token: remoteToken,
		tool: 'write_note',
		arguments: { apiKey: 'fixture-secret-argument-value' },
		confirmed: true
	};
	const strictError = await rejection(callTools(toolsEvent(body, `Bearer ${operatorToken}`)));
	expect(strictError.status).toBe(403);
	expect(strictError.body?.message).toContain('Strict MCP policy rejects mutating tools');
	expect(ledger.snapshot()).toHaveLength(0);
	expect(audit.snapshot()).toHaveLength(1);
	expect(audit.snapshot()[0]).toMatchObject({
		outcome: 'denied',
		reasonCode: 'unsupported-mutation'
	});

	state.env.MCP_POLICY_MODE = '';
	configureMcpRuntime({
		policy: createMcpPermissionPolicy({
			mode: 'read-write',
			connectionOwners: { test: [operator.id] }
		}),
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	state.session.mockResolvedValue({
		subject: 'beta',
		tokenIdentifier: 'https://issuer.example|beta',
		expiresAt: Date.now() + 3_600_000
	});
	const listBody = { action: 'list', alias: 'test', token: remoteToken };
	const wrongOwner = await rejection(callTools(toolsEvent(listBody)));
	expect(wrongOwner.status).toBe(403);
	expect(wrongOwner.body?.message).toContain('Principal is not authorized for this MCP connection');
	const owner = await callTools(toolsEvent(listBody, `Bearer ${operatorToken}`));
	expect(owner.status).toBe(200);
});

test('tools route maps duplicate, uncertain and abort outcomes to conflict without retrying', async () => {
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	let requests = protocol();
	const body = {
		action: 'execute',
		alias: 'test',
		token: remoteToken,
		tool: 'write_note',
		arguments: { text: 'Approved' },
		confirmed: true
	};
	const first = await callTools(toolsEvent(body, `Bearer ${operatorToken}`));
	expect(first.status).toBe(200);
	const duplicate = await rejection(callTools(toolsEvent(body, `Bearer ${operatorToken}`)));
	expect(duplicate.status).toBe(409);
	expect(duplicate.body?.message).toContain('already executed');
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);

	requests = protocol({ failTool: true });
	const failedBody = { ...body, arguments: { text: 'Will fail remotely' } };
	const failed = await rejection(callTools(toolsEvent(failedBody, `Bearer ${operatorToken}`)));
	expect(failed.status).toBe(409);
	expect(failed.body?.message).toContain('may have partially completed');
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	const repeat = await rejection(callTools(toolsEvent(failedBody, `Bearer ${operatorToken}`)));
	expect(repeat.status).toBe(409);
	expect(repeat.body?.message).toContain('may have completed remotely');
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);

	const controller = new AbortController();
	requests = protocol({
		callTool: () => {
			controller.abort();
			throw new DOMException('The operation was aborted.', 'AbortError');
		}
	});
	const abortHeaders = new Headers({
		'content-type': 'application/json',
		origin: 'https://app.example',
		authorization: `Bearer ${operatorToken}`
	});
	const abortRequest = new Request('https://app.example/api/mcp/tools', {
		method: 'POST',
		headers: abortHeaders,
		body: JSON.stringify({ ...body, arguments: { text: 'Aborted fixture' } }),
		signal: controller.signal
	});
	const abortEvent = {
		request: abortRequest,
		url: new URL(abortRequest.url),
		cookies: { get: () => undefined, set: () => undefined, delete: () => undefined }
	} as unknown as ToolsEvent;
	const aborted = await rejection(callTools(abortEvent));
	expect(aborted.status).toBe(409);
	expect(aborted.body?.message).toContain('may have completed');
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	expect(audit.snapshot().at(-1)).toMatchObject({ outcome: 'uncertain', reasonCode: 'aborted' });
});

test('tools route fails closed with 503 when shared runtime mode has no configured adapters', async () => {
	state.env.MCP_RUNTIME_MODE = 'shared';
	const listBody = { action: 'list', alias: 'test', token: remoteToken };
	const event = () => toolsEvent(listBody, `Bearer ${operatorToken}`);
	const error = await rejection(callTools(event()));
	expect(error.status).toBe(503);
	expect(error.body?.message).toContain('Shared MCP');
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	protocol();
	const ok = await callTools(event());
	expect(ok.status).toBe(200);
});

test('parallel identical writes claim once before discovery and stale tools cancel the claim', async () => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let enteredCall!: () => void;
	const callEntered = new Promise<void>((resolve) => {
		enteredCall = resolve;
	});
	const requests = protocol({
		callTool: () => {
			enteredCall();
			return gate;
		}
	});
	const context = callContext();
	const args = { text: 'Parallel mutation' };
	const first = executeRemoteTool(
		connection,
		remoteToken,
		'write_note',
		args,
		true,
		new AbortController().signal,
		context
	);
	await callEntered;
	const duplicate = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			args,
			true,
			new AbortController().signal,
			context
		)
	);
	expect(duplicate).toBeInstanceOf(McpExecutionConflictError);
	expect(duplicate).toMatchObject({ code: 'conflict' });
	expect(requests.filter(({ rpc }) => rpc?.method === 'initialize')).toHaveLength(1);
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	expect(
		(context.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'conflict', reasonCode: 'conflict' });
	release();
	await first;
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	expect(
		(context.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()[0].status
	).toBe('succeeded');

	const staleRequests = protocol({ hideWrite: true });
	const staleContext = callContext();
	const stale = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			{ text: 'Approved removed tool' },
			true,
			new AbortController().signal,
			staleContext
		)
	);
	expect(String((stale as Error).message)).toContain('not currently advertised');
	expect(
		(staleContext.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()
	).toHaveLength(0);
	expect((staleContext.audit as ReturnType<typeof createMemoryAuditSink>).snapshot()).toHaveLength(
		0
	);
	expect(staleRequests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(0);
});

test('replay after duplicate or uncertain outcome is rejected before contacting the remote server', async () => {
	const failedRequests = protocol({ failTool: true });
	const context = callContext();
	const failedArgs = { text: 'Unknown outcome fixture' };
	const failed = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			failedArgs,
			true,
			new AbortController().signal,
			context
		)
	);
	expect(failed).toMatchObject({ code: 'uncertain' });
	expect(failedRequests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(1);
	let remoteAttempts = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			remoteAttempts++;
			throw new Error('remote unavailable');
		})
	);
	const replay = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			failedArgs,
			true,
			new AbortController().signal,
			context
		)
	);
	expect(replay).toBeInstanceOf(McpExecutionConflictError);
	expect(replay).toMatchObject({ code: 'uncertain' });
	expect(remoteAttempts).toBe(0);
	expect(
		(context.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'uncertain', reasonCode: 'uncertain' });

	protocol();
	const successContext = callContext();
	const successArgs = { text: 'Succeeded fixture' };
	await executeRemoteTool(
		connection,
		remoteToken,
		'write_note',
		successArgs,
		true,
		new AbortController().signal,
		successContext
	);
	remoteAttempts = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => {
			remoteAttempts++;
			throw new Error('remote unavailable');
		})
	);
	const duplicate = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'write_note',
			successArgs,
			true,
			new AbortController().signal,
			successContext
		)
	);
	expect(duplicate).toBeInstanceOf(McpExecutionConflictError);
	expect(duplicate).toMatchObject({ code: 'duplicate' });
	expect(remoteAttempts).toBe(0);
});

test('tools route rejects invalid input, confirmation bypass fields, wrong origin and out-of-scope targets before network', async () => {
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	const requests = protocol();
	const base = {
		action: 'execute',
		alias: 'test',
		token: remoteToken,
		tool: 'write_note',
		arguments: { text: 'Approved' },
		confirmed: true
	};
	const authorization = `Bearer ${operatorToken}`;
	const invalidBodies: Record<string, unknown>[] = [
		{ ...base, confirmed: false },
		{ ...base, confirmed: undefined },
		{ ...base, principal: operator.id, policy: 'allow-all' },
		{ ...base, alias: 'other' },
		{ ...base, tool: 'echo-not-allowed' },
		{ ...base, arguments: { text: 'x'.repeat(16_001) } },
		{ ...base, arguments: { nested: { deep: JSON.parse('['.repeat(40) + ']'.repeat(40)) } } }
	];
	for (const body of invalidBodies) {
		const failure = await rejection(callTools(toolsEvent(body, authorization)));
		expect(failure.status).toBe(400);
	}
	const crossOrigin = await rejection(
		callTools(toolsEvent(base, authorization, 'https://evil.example'))
	);
	expect(crossOrigin.status).toBe(403);
	expect(requests).toHaveLength(0);
	expect(ledger.snapshot()).toHaveLength(0);
	expect(audit.snapshot()).toHaveLength(0);
});

test('tools route cancels a claimed write and returns 408 when aborted before tools/call', async () => {
	const audit = createMemoryAuditSink();
	const ledger = createMemoryExecutionLedger();
	configureMcpRuntime({
		audit: { mode: 'shared', adapter: audit },
		ledger: { mode: 'shared', adapter: ledger }
	});
	const controller = new AbortController();
	const requests = protocol({
		listTools: () => {
			controller.abort();
			throw new DOMException('The operation was aborted.', 'AbortError');
		}
	});
	const request = new Request('https://app.example/api/mcp/tools', {
		method: 'POST',
		headers: {
			'content-type': 'application/json',
			origin: 'https://app.example',
			authorization: `Bearer ${operatorToken}`
		},
		body: JSON.stringify({
			action: 'execute',
			alias: 'test',
			token: remoteToken,
			tool: 'write_note',
			arguments: { text: 'Cancelled fixture' },
			confirmed: true
		}),
		signal: controller.signal
	});
	const event = {
		request,
		url: new URL(request.url),
		cookies: { get: () => undefined, set: () => undefined, delete: () => undefined }
	} as unknown as ToolsEvent;
	const cancelled = await rejection(callTools(event));
	expect(cancelled.status).toBe(408);
	expect(cancelled.body?.message).toContain('cancelled');
	expect(requests.filter(({ rpc }) => rpc?.method === 'tools/call')).toHaveLength(0);
	expect(ledger.snapshot()).toHaveLength(0);
	expect(audit.snapshot()).toHaveLength(0);
});

test('read tool errors, transport failures and aborts are audited distinctly without consuming the ledger', async () => {
	const readPolicy = createMcpPermissionPolicy({
		mode: 'read-only',
		grants: [{ connection: 'test', tool: 'echo', access: 'read' }]
	});
	protocol({ failTool: true });
	const toolErrorContext = callContext({ policy: readPolicy });
	await expect(
		executeRemoteTool(
			connection,
			remoteToken,
			'echo',
			{ text: 'Read tool error' },
			true,
			new AbortController().signal,
			toolErrorContext
		)
	).rejects.toThrow('Remote tool failed');
	expect(
		(toolErrorContext.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'failed', reasonCode: 'remote-tool-error' });
	expect(
		(toolErrorContext.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()
	).toHaveLength(0);

	protocol({
		callTool: () => {
			throw new Error('transport exploded');
		}
	});
	const transportContext = callContext({ policy: readPolicy });
	await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'echo',
			{ text: 'Read transport error' },
			true,
			new AbortController().signal,
			transportContext
		)
	);
	expect(
		(transportContext.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'failed', reasonCode: 'call-failed' });
	expect(
		(transportContext.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()
	).toHaveLength(0);

	const controller = new AbortController();
	const abortRequests = protocol({
		callTool: () => {
			controller.abort();
			throw new DOMException('The operation was aborted.', 'AbortError');
		}
	});
	const abortContext = callContext({ policy: readPolicy });
	const aborted = await rejection(
		executeRemoteTool(
			connection,
			remoteToken,
			'echo',
			{ text: 'Read abort' },
			true,
			controller.signal,
			abortContext
		)
	);
	expect(aborted).not.toBeInstanceOf(McpExecutionConflictError);
	expect(
		(abortContext.audit as ReturnType<typeof createMemoryAuditSink>).snapshot().at(-1)
	).toMatchObject({ outcome: 'aborted', reasonCode: 'aborted' });
	expect(
		(abortContext.ledger as ReturnType<typeof createMemoryExecutionLedger>).snapshot()
	).toHaveLength(0);
	expect(abortRequests.some(({ method }) => method === 'DELETE')).toBe(true);
});
