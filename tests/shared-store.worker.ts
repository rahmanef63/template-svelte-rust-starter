import {
	createSharedAuditSink,
	createSharedExecutionLedger,
	createSharedQuotaAdapter,
	resolveSharedStoreConfig,
	type SharedStoreOptions
} from '../src/lib/server/shared-store/index';
import type { HashedQuotaKey } from '../src/lib/server/limits/quota';
import type { McpAuditEvent, McpExecutionKey } from '../src/lib/server/mcp/contracts';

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
};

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

async function run(job: Job): Promise<unknown> {
	const config = buildConfig(job.config);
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
