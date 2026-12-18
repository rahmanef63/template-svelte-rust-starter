import {
	McpRuntimeUnavailableError,
	type McpAuditEventSink,
	type McpExecutionLedger,
	type McpPermissionPolicy
} from './contracts';
import { createMemoryAuditSink, type MemoryAuditSink } from './audit';
import { createMemoryExecutionLedger, type MemoryExecutionLedger } from './ledger';
import { createMcpPermissionPolicy, isMcpPolicyMode } from './policy';

export type McpRuntimeEnv = Readonly<Record<string, string | undefined>>;

/** Resolve a shared adapter during request handling, or return undefined when unconfigured. */
export type McpAdapterProvider<T> = () => T | undefined | Promise<T | undefined>;

export type McpAdapterBinding<T> =
	| { readonly mode: 'local' }
	| { readonly mode: 'shared'; readonly adapter: T }
	| { readonly mode: 'shared'; readonly provider: McpAdapterProvider<T> };

/**
 * Process-wide MCP policy/audit/ledger binding. Products inject ready shared adapters
 * at server startup; the starter ships no production shared adapter.
 */
export type McpRuntimeBinding = {
	readonly policy?: McpPermissionPolicy;
	readonly audit?: McpAdapterBinding<McpAuditEventSink>;
	readonly ledger?: McpAdapterBinding<McpExecutionLedger>;
};

export type McpRuntime = {
	readonly policy: McpPermissionPolicy;
	readonly audit: McpAuditEventSink;
	readonly ledger: McpExecutionLedger;
};

let binding: McpRuntimeBinding | undefined;
let localAudit: MemoryAuditSink = createMemoryAuditSink();
let localLedger: MemoryExecutionLedger = createMemoryExecutionLedger();

export function configureMcpRuntime(next?: McpRuntimeBinding): void {
	binding = next;
}

/** Clear injected bindings and process-local audit/ledger state; intended for tests. */
export function resetMcpRuntime(): void {
	binding = undefined;
	localAudit = createMemoryAuditSink();
	localLedger = createMemoryExecutionLedger();
}

function isPolicy(value: unknown): value is McpPermissionPolicy {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { check?: unknown }).check === 'function'
	);
}

function isAuditSink(value: unknown): value is McpAuditEventSink {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { record?: unknown }).record === 'function'
	);
}

function isLedger(value: unknown): value is McpExecutionLedger {
	if (typeof value !== 'object' || value === null) return false;
	const candidate = value as Record<string, unknown>;
	return ['begin', 'complete', 'markUncertain', 'cancel'].every(
		(method) => typeof candidate[method] === 'function'
	);
}

function requestedRuntimeMode(env: McpRuntimeEnv | undefined): 'local' | 'shared' | undefined {
	const raw = env?.MCP_RUNTIME_MODE?.trim();
	if (!raw) return undefined;
	if (raw === 'local' || raw === 'shared') return raw;
	throw new McpRuntimeUnavailableError('MCP runtime mode is invalid.');
}

function resolvePolicy(env: McpRuntimeEnv | undefined): McpPermissionPolicy {
	if (binding?.policy !== undefined) {
		if (!isPolicy(binding.policy))
			throw new McpRuntimeUnavailableError('MCP permission policy is invalid.');
		return binding.policy;
	}
	const raw = env?.MCP_POLICY_MODE?.trim() || 'read-write';
	if (!isMcpPolicyMode(raw)) throw new McpRuntimeUnavailableError('MCP policy mode is invalid.');
	return createMcpPermissionPolicy({ mode: raw });
}

async function resolveAdapter<T>(
	current: McpAdapterBinding<T> | undefined,
	fallback: T,
	valid: (value: unknown) => value is T,
	effective: 'local' | 'shared',
	label: string
): Promise<T> {
	if (effective === 'local') return fallback;
	if (!current || current.mode !== 'shared')
		throw new McpRuntimeUnavailableError(`Shared MCP ${label} is not configured.`);
	let candidate: unknown;
	if ('adapter' in current) candidate = current.adapter;
	else if (typeof current.provider === 'function') {
		try {
			candidate = await current.provider();
		} catch {
			throw new McpRuntimeUnavailableError(`Shared MCP ${label} provider failed.`);
		}
	}
	if (!valid(candidate))
		throw new McpRuntimeUnavailableError(`Shared MCP ${label} is not configured.`);
	return candidate;
}

/** Resolve only the policy for read-only paths such as the status server. */
export async function resolveMcpPolicy(
	env: McpRuntimeEnv | undefined
): Promise<McpPermissionPolicy> {
	return resolvePolicy(env);
}

/**
 * Resolve the policy, audit sink and execution ledger for a request. Shared mode never
 * falls back to local adapters: a missing, invalid or failing shared configuration fails
 * closed with McpRuntimeUnavailableError.
 */
export async function resolveMcpRuntime(env: McpRuntimeEnv | undefined): Promise<McpRuntime> {
	const requested = requestedRuntimeMode(env);
	const bindingShared = binding?.audit?.mode === 'shared' || binding?.ledger?.mode === 'shared';
	const effective = requested ?? (bindingShared ? 'shared' : 'local');
	const policy = resolvePolicy(env);
	const audit = await resolveAdapter(
		binding?.audit,
		localAudit,
		isAuditSink,
		effective,
		'audit sink'
	);
	const ledger = await resolveAdapter(
		binding?.ledger,
		localLedger,
		isLedger,
		effective,
		'execution ledger'
	);
	return { policy, audit, ledger };
}
