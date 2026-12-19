import {
	createSharedAuditSink,
	createSharedExecutionLedger,
	createSharedQuotaAdapter,
	resolveSharedStoreConfig,
	type SharedExecutionLedger,
	type SharedStoreConfig,
	type SharedStoreOptions
} from '../src/lib/server/shared-store/index';
import type { HashedQuotaKey } from '../src/lib/server/limits/quota';
import { executeRemoteTool } from '../src/lib/server/mcp/client';
import { createMcpPrincipal } from '../src/lib/server/mcp/identity';
import { createExecutionKey } from '../src/lib/server/mcp/ledger';
import { createMcpPermissionPolicy } from '../src/lib/server/mcp/policy';
import type { McpAuditEvent, McpExecutionKey } from '../src/lib/server/mcp/contracts';

const FIXTURE_CONNECTION = {
	alias: 'test',
	url: 'https://mcp.example.com/mcp',
	auth: 'x-api-key' as const,
	tools: ['echo', 'write_note']
};
const FIXTURE_REMOTE_TOKEN = 'fixture-remote-token-123';
const FIXTURE_SCHEMA = { type: 'object', properties: { text: { type: 'string' } } };
const FIXTURE_PRINCIPAL = createMcpPrincipal('operator', 'synthetic-integration-operator-token');

type WorkerConfig = {
	url?: string;
	token?: string;
	prefix?: string;
	timeoutMs?: number;
	maxResponseBytes?: number;
	maxQuotaWindowMs?: number;
	leaseMs?: number;
	executionRetentionMs?: number;
	auditRetentionMs?: number;
	maxAuditEvents?: number;
};

type Job = {
	action: string;
	config?: WorkerConfig;
	key?: string;
	principalId?: string;
	connection?: string;
	tool?: string;
	limit?: number;
	windowMs?: number;
	count?: number;
	startAt?: number;
	leaseToken?: string;
	reasonCode?: string;
	event?: unknown;
	snapshotLimit?: number;
	args?: Record<string, unknown>;
	finishFault?: 'http-401' | 'wrong-token';
	remoteMode?: 'success' | 'tool-error' | 'transport-error' | 'abort-before-submit';
	remoteDelayMs?: number;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function describeError(cause: unknown): { name: string; message: string; code?: string } {
	if (!(cause instanceof Error)) return { name: 'UnknownError', message: 'Unknown error' };
	const code = (cause as { code?: unknown }).code;
	return {
		name: cause.name,
		message: cause.message,
		...(typeof code === 'string' ? { code } : {})
	};
}

function readStdin(): Promise<string> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		process.stdin.on('data', (chunk: Buffer) => chunks.push(chunk));
		process.stdin.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		process.stdin.on('error', reject);
	});
}

function buildConfig(overrides: WorkerConfig = {}) {
	const options: SharedStoreOptions = {
		url: overrides.url ?? process.env.SHARED_STORE_URL ?? '',
		token: overrides.token ?? (process.env.SHARED_STORE_TOKEN || undefined),
		prefix: overrides.prefix ?? (process.env.SHARED_STORE_PREFIX || 'starter'),
		...(overrides.timeoutMs !== undefined ? { timeoutMs: overrides.timeoutMs } : {}),
		...(overrides.maxResponseBytes !== undefined
			? { maxResponseBytes: overrides.maxResponseBytes }
			: {}),
		...(overrides.maxQuotaWindowMs !== undefined
			? { maxQuotaWindowMs: overrides.maxQuotaWindowMs }
			: {}),
		...(overrides.leaseMs !== undefined ? { leaseMs: overrides.leaseMs } : {}),
		...(overrides.executionRetentionMs !== undefined
			? { executionRetentionMs: overrides.executionRetentionMs }
			: {}),
		...(overrides.auditRetentionMs !== undefined
			? { auditRetentionMs: overrides.auditRetentionMs }
			: {}),
		...(overrides.maxAuditEvents !== undefined ? { maxAuditEvents: overrides.maxAuditEvents } : {})
	};
	return resolveSharedStoreConfig(options);
}

async function runExecuteTool(job: Job, config: SharedStoreConfig) {
	if (job.startAt && job.startAt > Date.now()) await sleep(job.startAt - Date.now());
	const realLedger = createSharedExecutionLedger(config);
	let ledger: SharedExecutionLedger = realLedger;
	if (job.finishFault === 'wrong-token') {
		ledger = {
			kind: realLedger.kind,
			begin: (input) => realLedger.begin(input),
			complete: (key) => realLedger.complete(key, { leaseToken: 'f'.repeat(32) }),
			markUncertain: (key, reasonCode, options) =>
				realLedger.markUncertain(key, reasonCode, options),
			cancel: (key, options) => realLedger.cancel(key, options),
			read: (key) => realLedger.read(key)
		};
	}
	const audit = createSharedAuditSink(config);
	const policy = createMcpPermissionPolicy({ mode: 'read-write' });
	const tool = job.tool ?? 'write_note';
	const args = job.args ?? { text: 'Approved' };
	const executionKey = createExecutionKey(
		FIXTURE_PRINCIPAL.id,
		FIXTURE_CONNECTION.alias,
		tool,
		args
	);
	const context = { principal: FIXTURE_PRINCIPAL, policy, audit, ledger };
	const realFetch = globalThis.fetch.bind(globalThis);
	const redisEndpoint = config.url.toString();
	const remoteMode = job.remoteMode ?? 'success';
	const remoteDelayMs = job.remoteDelayMs ?? 0;
	const controller = remoteMode === 'abort-before-submit' ? new AbortController() : undefined;
	let dispatchCount = 0;
	let injectedFaultCount = 0;
	const protocolCalls: string[] = [];
	const stubFetch: typeof fetch = async (input, init) => {
		const url = String(input);
		if (url === FIXTURE_CONNECTION.url) {
			const method = init?.method ?? 'GET';
			const rpc = init?.body
				? (JSON.parse(String(init.body)) as Record<string, unknown>)
				: undefined;
			protocolCalls.push(`${method}:${String(rpc?.method ?? '')}`);
			if (method === 'GET') return new Response(null, { status: 405 });
			if (method === 'DELETE') return new Response(null, { status: 200 });
			if (rpc?.method === 'notifications/initialized') return new Response(null, { status: 202 });
			if (rpc?.method === 'initialize')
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
			if (rpc?.method === 'tools/list') {
				if (remoteMode === 'abort-before-submit') {
					controller?.abort();
					throw new DOMException('The operation was aborted.', 'AbortError');
				}
				return Response.json(
					{
						jsonrpc: '2.0',
						id: rpc.id,
						result: {
							tools: [
								{ name: 'echo', description: 'Description fixture', inputSchema: FIXTURE_SCHEMA },
								{
									name: 'write_note',
									description: 'Write fixture',
									inputSchema: FIXTURE_SCHEMA
								}
							]
						}
					},
					{ headers: { 'mcp-session-id': 'fixture-session' } }
				);
			}
			if (rpc?.method === 'tools/call') {
				dispatchCount++;
				if (remoteDelayMs > 0) await sleep(remoteDelayMs);
				if (remoteMode === 'transport-error') throw new Error('fixture remote transport exploded');
				const text =
					remoteMode === 'tool-error' ? 'fixture remote failure' : `result ${FIXTURE_REMOTE_TOKEN}`;
				return Response.json(
					{
						jsonrpc: '2.0',
						id: rpc.id,
						result: {
							content: [{ type: 'text', text }],
							...(remoteMode === 'tool-error' ? { isError: true } : {})
						}
					},
					{ headers: { 'mcp-session-id': 'fixture-session' } }
				);
			}
			return Response.json({ jsonrpc: '2.0', id: rpc?.id, result: {} });
		}
		if (url === redisEndpoint && job.finishFault === 'http-401') {
			let command: unknown;
			try {
				command = init?.body ? JSON.parse(String(init.body)) : undefined;
			} catch {
				command = undefined;
			}
			if (
				Array.isArray(command) &&
				command[0] === 'EVAL' &&
				typeof command[1] === 'string' &&
				command[1].includes("return {'ok', 'completed'}")
			) {
				injectedFaultCount++;
				return new Response(JSON.stringify({ error: 'synthetic unauthorized finish' }), {
					status: 401
				});
			}
		}
		return realFetch(input, init);
	};
	const runCall = () =>
		executeRemoteTool(
			FIXTURE_CONNECTION,
			FIXTURE_REMOTE_TOKEN,
			tool,
			args,
			true,
			controller?.signal ?? new AbortController().signal,
			context
		);
	type Attempt =
		| { outcome: 'resolved'; output: unknown }
		| { outcome: 'rejected'; error: ReturnType<typeof describeError> };
	let results: Attempt[];
	try {
		globalThis.fetch = stubFetch;
		if (job.action === 'execute-tool-race') {
			const settled = await Promise.allSettled([runCall(), runCall()]);
			results = settled.map((entry) =>
				entry.status === 'fulfilled'
					? { outcome: 'resolved' as const, output: entry.value }
					: { outcome: 'rejected' as const, error: describeError(entry.reason) }
			);
		} else {
			try {
				results = [{ outcome: 'resolved' as const, output: await runCall() }];
			} catch (cause) {
				results = [{ outcome: 'rejected' as const, error: describeError(cause) }];
			}
		}
	} finally {
		globalThis.fetch = realFetch;
	}
	const auditEvents = await audit.snapshot(50);
	const record = await realLedger.read(executionKey);
	return {
		key: executionKey,
		results,
		dispatchCount,
		injectedFaultCount,
		protocolCalls,
		auditEvents,
		record
	};
}

async function run(job: Job): Promise<unknown> {
	const config = buildConfig(job.config);
	if (job.action === 'execute-tool' || job.action === 'execute-tool-race') {
		return runExecuteTool(job, config);
	}
	if (job.action === 'quota-race') {
		const adapter = createSharedQuotaAdapter(config);
		const startAt = job.startAt ?? 0;
		if (startAt > Date.now())
			await new Promise((resolve) => setTimeout(resolve, startAt - Date.now()));
		const decisions = await Promise.all(
			Array.from({ length: job.count ?? 1 }, () =>
				adapter.consume({
					key: job.key as HashedQuotaKey,
					limit: job.limit ?? 20,
					windowMs: job.windowMs ?? 60_000
				})
			)
		);
		return decisions;
	}
	if (job.action === 'quota-consume') {
		const adapter = createSharedQuotaAdapter(config);
		return adapter.consume({
			key: job.key as HashedQuotaKey,
			limit: job.limit ?? 20,
			windowMs: job.windowMs ?? 60_000
		});
	}
	if (job.action === 'ledger-begin') {
		const ledger = createSharedExecutionLedger(config);
		return ledger.begin({
			key: job.key as McpExecutionKey,
			principalId: job.principalId ?? '',
			connection: job.connection ?? '',
			tool: job.tool ?? ''
		});
	}
	if (job.action === 'ledger-complete') {
		const ledger = createSharedExecutionLedger(config);
		await ledger.complete(
			job.key as McpExecutionKey,
			job.leaseToken !== undefined ? { leaseToken: job.leaseToken } : undefined
		);
		return null;
	}
	if (job.action === 'ledger-uncertain') {
		const ledger = createSharedExecutionLedger(config);
		await ledger.markUncertain(
			job.key as McpExecutionKey,
			job.reasonCode ?? '',
			job.leaseToken !== undefined ? { leaseToken: job.leaseToken } : undefined
		);
		return null;
	}
	if (job.action === 'ledger-cancel') {
		const ledger = createSharedExecutionLedger(config);
		await ledger.cancel(
			job.key as McpExecutionKey,
			job.leaseToken !== undefined ? { leaseToken: job.leaseToken } : undefined
		);
		return null;
	}
	if (job.action === 'ledger-read') {
		const ledger = createSharedExecutionLedger(config);
		return ledger.read(job.key as McpExecutionKey);
	}
	if (job.action === 'audit-record') {
		const sink = createSharedAuditSink(config);
		await sink.record(job.event as McpAuditEvent);
		return null;
	}
	if (job.action === 'audit-snapshot') {
		const sink = createSharedAuditSink(config);
		return job.snapshotLimit !== undefined ? sink.snapshot(job.snapshotLimit) : sink.snapshot();
	}
	throw new TypeError(`Unknown worker action: ${job.action}`);
}

const job = JSON.parse(await readStdin()) as Job;
try {
	const value = await run(job);
	process.stdout.write(JSON.stringify({ ok: true, value }));
} catch (cause) {
	process.stdout.write(
		JSON.stringify({
			ok: false,
			error:
				cause instanceof Error
					? { name: cause.name, message: cause.message }
					: { name: 'UnknownError', message: 'Unknown error' }
		})
	);
}
