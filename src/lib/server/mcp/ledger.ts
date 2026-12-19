import { createHash } from 'node:crypto';
import {
	McpRuntimeUnavailableError,
	type McpExecutionBeginInput,
	type McpExecutionBeginResult,
	type McpExecutionKey,
	type McpExecutionLedger,
	type McpExecutionRecord
} from './contracts';

const EXECUTION_KEY = /^[0-9a-f]{64}$/;
const REASON_CODE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const DEFAULT_MAX_ENTRIES = 2048;
const MAX_LABEL_LENGTH = 256;

export function isMcpExecutionKey(value: string): value is McpExecutionKey {
	return EXECUTION_KEY.test(value);
}

/** Bound tool arguments before policy, ledger or network work: 16,000 serialized characters and depth 32. */
export function validateMcpArguments(args: Record<string, unknown>, maxChars = 16_000): void {
	if (!args || typeof args !== 'object' || Array.isArray(args))
		throw new TypeError('MCP arguments must be a JSON object.');
	let serialized: string | undefined;
	try {
		serialized = JSON.stringify(args);
	} catch {
		throw new TypeError('MCP arguments must be JSON values.');
	}
	if (!serialized || serialized.length > maxChars)
		throw new Error('Tool arguments exceed the limit');
	canonicalJson(args);
}

function canonicalJson(value: unknown, depth = 0): string {
	if (depth > 32) throw new TypeError('MCP arguments are nested too deeply.');
	if (value === null || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new TypeError('MCP arguments must be finite JSON numbers.');
		return JSON.stringify(value);
	}
	if (typeof value === 'string') return JSON.stringify(value);
	if (Array.isArray(value))
		return `[${value.map((item) => canonicalJson(item, depth + 1)).join(',')}]`;
	if (typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>).sort(([left], [right]) =>
			left < right ? -1 : left > right ? 1 : 0
		);
		return `{${entries
			.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item, depth + 1)}`)
			.join(',')}}`;
	}
	throw new TypeError('MCP arguments must be JSON values.');
}

/**
 * Stable key for identical mutations by one principal on one connection/tool/arguments.
 * Only the digest is stored; argument values (including secrets) never enter the ledger.
 */
export function createExecutionKey(
	principalId: string,
	connection: string,
	tool: string,
	args: Record<string, unknown>
): McpExecutionKey {
	if (!principalId || principalId.length > MAX_LABEL_LENGTH || !connection || !tool)
		throw new TypeError('MCP execution key inputs must be bounded non-empty values.');
	return createHash('sha256')
		.update('starter-mcp-execution:v1\0')
		.update(principalId)
		.update('\0')
		.update(connection)
		.update('\0')
		.update(tool)
		.update('\0')
		.update(canonicalJson(args))
		.digest('hex') as McpExecutionKey;
}

function executionRef(key: McpExecutionKey): string {
	return key.slice(0, 16);
}

function validateKey(key: McpExecutionKey): void {
	if (!isMcpExecutionKey(key))
		throw new TypeError('MCP execution keys must be SHA-256 hex digests.');
}

function validateLabel(value: string, field: string): void {
	if (!value || value.length > MAX_LABEL_LENGTH)
		throw new TypeError(`MCP execution ${field} must be a bounded non-empty value.`);
}

export type MemoryExecutionLedger = McpExecutionLedger & {
	/** Snapshot of stored execution records, for focused tests. */
	snapshot(): readonly McpExecutionRecord[];
	clear(): void;
};

export type MemoryExecutionLedgerOptions = {
	/** Maximum tracked executions before failing closed as unavailable. */
	maxEntries?: number;
	/** Clock in Unix milliseconds; injectable for deterministic tests. */
	now?: () => number;
};

/**
 * Process-local in-memory execution ledger. It detects duplicates and uncertain calls only
 * within one process lifetime and is lost on restart. It is not a durable or cross-replica
 * idempotency guarantee; shared deployments must bind a shared ledger adapter.
 */
export function createMemoryExecutionLedger(
	options: MemoryExecutionLedgerOptions = {}
): MemoryExecutionLedger {
	const maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
	if (!Number.isSafeInteger(maxEntries) || maxEntries < 1)
		throw new TypeError('Local MCP execution ledger capacity must be a positive safe integer.');
	const now = options.now ?? Date.now;
	const entries = new Map<McpExecutionKey, McpExecutionRecord>();
	return {
		kind: 'memory',
		async begin(input: McpExecutionBeginInput): Promise<McpExecutionBeginResult> {
			validateKey(input.key);
			validateLabel(input.principalId, 'principal');
			validateLabel(input.connection, 'connection');
			validateLabel(input.tool, 'tool');
			const existing = entries.get(input.key);
			if (existing) {
				const status =
					existing.status === 'submitted'
						? 'conflict'
						: existing.status === 'succeeded'
							? 'duplicate'
							: 'uncertain';
				return {
					status,
					key: input.key,
					executionRef: executionRef(input.key),
					recordedAt: existing.updatedAt
				};
			}
			if (entries.size >= maxEntries)
				throw new McpRuntimeUnavailableError('MCP execution ledger is at capacity.');
			entries.set(input.key, {
				key: input.key,
				principalId: input.principalId,
				connection: input.connection,
				tool: input.tool,
				status: 'submitted',
				updatedAt: now()
			});
			return { status: 'started', key: input.key, executionRef: executionRef(input.key) };
		},
		async complete(key: McpExecutionKey): Promise<void> {
			validateKey(key);
			const entry = entries.get(key);
			if (!entry) throw new McpRuntimeUnavailableError('MCP execution record is unavailable.');
			entries.set(key, { ...entry, status: 'succeeded', updatedAt: now() });
		},
		async markUncertain(key: McpExecutionKey, reasonCode: string): Promise<void> {
			validateKey(key);
			if (!REASON_CODE.test(reasonCode))
				throw new TypeError('MCP reason code must be a short identifier.');
			const entry = entries.get(key);
			if (!entry) throw new McpRuntimeUnavailableError('MCP execution record is unavailable.');
			if (entry.status === 'succeeded') return;
			entries.set(key, { ...entry, status: 'uncertain', updatedAt: now() });
		},
		async cancel(key: McpExecutionKey): Promise<void> {
			validateKey(key);
			const entry = entries.get(key);
			if (entry?.status === 'submitted') entries.delete(key);
		},
		snapshot: (): readonly McpExecutionRecord[] =>
			[...entries.values()].map((entry) => ({ ...entry })),
		clear: (): void => {
			entries.clear();
		}
	};
}
