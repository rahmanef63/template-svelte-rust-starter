import {
	McpRuntimeUnavailableError,
	type McpAuditEvent,
	type McpAuditEventSink,
	type McpAuditOutcome,
	type McpOperation,
	type McpPrincipal,
	type McpPrincipalKind,
	type McpToolAccess
} from './contracts';

export type McpAuditEventInput = {
	readonly principal: McpPrincipal;
	readonly connection: string;
	readonly tool: string;
	readonly operation: McpOperation;
	readonly access: McpToolAccess;
	readonly outcome: McpAuditOutcome;
	readonly reasonCode?: string;
	readonly executionRef?: string;
	readonly durationMs?: number;
};

const PRINCIPAL_ID = /^sha256:[0-9a-f]{64}$/;
const PRINCIPAL_KINDS: readonly McpPrincipalKind[] = ['operator', 'session', 'service'];
const OPERATIONS: readonly McpOperation[] = ['list', 'execute', 'status'];
const ACCESS: readonly McpToolAccess[] = ['read', 'write'];
const OUTCOMES: readonly McpAuditOutcome[] = [
	'submitted',
	'succeeded',
	'failed',
	'uncertain',
	'aborted',
	'denied',
	'duplicate',
	'conflict'
];
const REASON_CODE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const EXECUTION_REF = /^[0-9a-f]{16}$/;
const MAX_LABEL_LENGTH = 128;
const MAX_DURATION_MS = 86_400_000;
const DEFAULT_MAX_EVENTS = 512;

function cleanLabel(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	let cleaned = '';
	for (let index = 0; index < value.length && cleaned.length < MAX_LABEL_LENGTH; index++) {
		const code = value.charCodeAt(index);
		if (code >= 0x20 && code !== 0x7f) cleaned += value[index];
	}
	return cleaned || null;
}

function cleanOptionalString(value: unknown, pattern: RegExp): string | undefined {
	return typeof value === 'string' && pattern.test(value) ? value : undefined;
}

/** Build an audit event from typed fields only; extra caller data (such as arguments) is discarded. */
export function createMcpAuditEvent(input: McpAuditEventInput, now = Date.now()): McpAuditEvent {
	const connection = cleanLabel(input.connection);
	const tool = cleanLabel(input.tool);
	if (!connection || !tool || !PRINCIPAL_ID.test(input.principal.id))
		throw new TypeError('MCP audit event requires valid labels and a hashed principal ID.');
	if (
		!PRINCIPAL_KINDS.includes(input.principal.kind) ||
		!OPERATIONS.includes(input.operation) ||
		!ACCESS.includes(input.access) ||
		!OUTCOMES.includes(input.outcome)
	)
		throw new TypeError('MCP audit event contains an unsupported field value.');
	const reasonCode = cleanOptionalString(input.reasonCode, REASON_CODE);
	const executionRef = cleanOptionalString(input.executionRef, EXECUTION_REF);
	const durationMs =
		typeof input.durationMs === 'number' &&
		Number.isSafeInteger(input.durationMs) &&
		input.durationMs >= 0
			? Math.min(input.durationMs, MAX_DURATION_MS)
			: undefined;
	return {
		version: 1,
		at: Math.trunc(now),
		principalId: input.principal.id,
		principalKind: input.principal.kind,
		connection,
		tool,
		operation: input.operation,
		access: input.access,
		outcome: input.outcome,
		...(reasonCode ? { reasonCode } : {}),
		...(executionRef ? { executionRef } : {}),
		...(durationMs !== undefined ? { durationMs } : {})
	};
}

/**
 * Defensively rebuild an event using only allowlisted fields. Unknown keys such as
 * `arguments`, `token` or `authorization` are dropped before storage.
 */
export function sanitizeMcpAuditEvent(value: unknown): McpAuditEvent | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const source = value as Record<string, unknown>;
	if (
		source.version !== 1 ||
		typeof source.at !== 'number' ||
		!Number.isSafeInteger(source.at) ||
		typeof source.principalId !== 'string' ||
		!PRINCIPAL_ID.test(source.principalId) ||
		typeof source.principalKind !== 'string' ||
		!PRINCIPAL_KINDS.includes(source.principalKind as McpPrincipalKind) ||
		typeof source.operation !== 'string' ||
		!OPERATIONS.includes(source.operation as McpOperation) ||
		typeof source.access !== 'string' ||
		!ACCESS.includes(source.access as McpToolAccess) ||
		typeof source.outcome !== 'string' ||
		!OUTCOMES.includes(source.outcome as McpAuditOutcome)
	)
		return null;
	const connection = cleanLabel(source.connection);
	const tool = cleanLabel(source.tool);
	if (!connection || !tool) return null;
	const reasonCode = cleanOptionalString(source.reasonCode, REASON_CODE);
	const executionRef = cleanOptionalString(source.executionRef, EXECUTION_REF);
	const durationMs =
		typeof source.durationMs === 'number' &&
		Number.isSafeInteger(source.durationMs) &&
		source.durationMs >= 0
			? Math.min(source.durationMs, MAX_DURATION_MS)
			: undefined;
	return {
		version: 1,
		at: source.at,
		principalId: source.principalId,
		principalKind: source.principalKind as McpPrincipalKind,
		connection,
		tool,
		operation: source.operation as McpOperation,
		access: source.access as McpToolAccess,
		outcome: source.outcome as McpAuditOutcome,
		...(reasonCode ? { reasonCode } : {}),
		...(executionRef ? { executionRef } : {}),
		...(durationMs !== undefined ? { durationMs } : {})
	};
}

export async function recordMcpAudit(sink: McpAuditEventSink, event: McpAuditEvent): Promise<void> {
	try {
		await sink.record(event);
	} catch {
		throw new McpRuntimeUnavailableError('MCP audit sink is unavailable.');
	}
}

export type MemoryAuditSink = McpAuditEventSink & {
	/** Snapshot of stored allowlisted events, for focused tests. */
	snapshot(): readonly McpAuditEvent[];
	clear(): void;
};

export type MemoryAuditSinkOptions = {
	/** Maximum retained events; the oldest event is dropped when the buffer is full. */
	maxEvents?: number;
};

/**
 * Process-local bounded audit adapter for development and single-process deployments.
 * It is not durable and is lost on restart; bind a shared sink before scaling or auditing
 * for compliance.
 */
export function createMemoryAuditSink(options: MemoryAuditSinkOptions = {}): MemoryAuditSink {
	const maxEvents = options.maxEvents ?? DEFAULT_MAX_EVENTS;
	if (!Number.isSafeInteger(maxEvents) || maxEvents < 1)
		throw new TypeError('Local audit capacity must be a positive safe integer.');
	const events: McpAuditEvent[] = [];
	return {
		kind: 'memory',
		record(event: McpAuditEvent): void {
			const clean = sanitizeMcpAuditEvent(event);
			if (!clean) throw new TypeError('MCP audit event is invalid.');
			if (events.length >= maxEvents) events.shift();
			events.push(clean);
		},
		snapshot: (): readonly McpAuditEvent[] => events.map((event) => ({ ...event })),
		clear: (): void => {
			events.length = 0;
		}
	};
}
