import {
	McpRuntimeUnavailableError,
	type McpOperation,
	type McpPermissionDecision,
	type McpPermissionDenialCode,
	type McpPermissionPolicy,
	type McpPermissionRequest,
	type McpToolAccess
} from './contracts';

export const MCP_POLICY_MODES = ['read-only', 'read-write', 'strict'] as const;
export type McpPolicyMode = (typeof MCP_POLICY_MODES)[number];

export function isMcpPolicyMode(value: string): value is McpPolicyMode {
	return (MCP_POLICY_MODES as readonly string[]).includes(value);
}

export type McpToolGrant = {
	readonly connection: string;
	readonly tool: string;
	readonly access: McpToolAccess;
	/** Principal IDs allowed to use this grant. Absent allows any authenticated principal. */
	readonly owners?: readonly string[];
	/** Strict mode only: a product registered the audit, ledger and handler contract for this mutation. */
	readonly supportedMutation?: boolean;
};

export type McpPermissionPolicyOptions = {
	readonly mode: McpPolicyMode;
	readonly grants?: readonly McpToolGrant[];
	/** Optional connection-level owner binding; applies to listing and every tool on that alias. */
	readonly connectionOwners?: Readonly<Record<string, readonly string[]>>;
};

function deny(code: McpPermissionDenialCode, reason: string): McpPermissionDecision {
	return { allowed: false, code, reason };
}

function validAccess(value: unknown): value is McpToolAccess {
	return value === 'read' || value === 'write';
}

function validOperation(value: unknown): value is McpOperation {
	return value === 'list' || value === 'execute' || value === 'status';
}

const DENIAL_CODES: readonly McpPermissionDenialCode[] = [
	'unauthenticated',
	'forbidden',
	'mode-restricted',
	'unsupported-mutation'
];

function isDecision(value: unknown): value is McpPermissionDecision {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const decision = value as Record<string, unknown>;
	if (decision.allowed === true) return validAccess(decision.access);
	if (decision.allowed === false)
		return (
			typeof decision.code === 'string' &&
			DENIAL_CODES.includes(decision.code as McpPermissionDenialCode) &&
			typeof decision.reason === 'string' &&
			decision.reason.length > 0 &&
			decision.reason.length <= 512
		);
	return false;
}

/**
 * Server-side per-principal permission check. Custom policies are trusted code, but a
 * thrown error or malformed decision fails closed as an unavailable runtime.
 */
export async function checkMcpPermission(
	policy: McpPermissionPolicy,
	request: McpPermissionRequest
): Promise<McpPermissionDecision> {
	if (
		!request.principal ||
		typeof request.principal.id !== 'string' ||
		!request.principal.id ||
		typeof request.connection !== 'string' ||
		!request.connection ||
		!validOperation(request.operation)
	)
		throw new McpRuntimeUnavailableError('MCP permission request is invalid.');
	let decision: unknown;
	try {
		decision = await policy.check(request);
	} catch {
		throw new McpRuntimeUnavailableError('MCP permission policy is unavailable.');
	}
	if (!isDecision(decision))
		throw new McpRuntimeUnavailableError('MCP permission policy returned an invalid decision.');
	return decision;
}

/**
 * Static policy used by the starter:
 * - Every tool not listed in `grants` is classified as a mutation (`write`) and fails
 *   closed under `read-only` and `strict`.
 * - `read-write` preserves the legacy direct-tool manual confirmation flow for owned
 *   connections and allowlisted tools.
 * - `strict` additionally rejects mutating tools unless a grant explicitly registers
 *   `supportedMutation` together with the product's audit/ledger contract.
 * - The read-only status endpoint is always classified `read` for `starter_status`.
 */
export function createMcpPermissionPolicy(
	options: McpPermissionPolicyOptions
): McpPermissionPolicy {
	if (!isMcpPolicyMode(options.mode))
		throw new TypeError('MCP policy mode must be read-only, read-write or strict.');
	const { mode } = options;
	const grants = options.grants ?? [];
	const connectionOwners = options.connectionOwners ?? {};
	return {
		kind: `static-${mode}`,
		check(request: McpPermissionRequest): McpPermissionDecision {
			const owners = connectionOwners[request.connection];
			if (owners && !owners.includes(request.principal.id))
				return deny('forbidden', 'Principal is not authorized for this MCP connection.');
			if (request.operation === 'list') return { allowed: true, access: 'read' };
			if (request.operation === 'status') {
				if (request.connection !== 'mcp-server' || request.tool !== 'starter_status')
					return deny('forbidden', 'Unknown MCP status tool.');
				return { allowed: true, access: 'read' };
			}
			const tool = request.tool;
			if (!tool) return deny('forbidden', 'MCP tool name is required for execution.');
			const grant = grants.find(
				(item) => item.connection === request.connection && item.tool === tool
			);
			if (grant?.owners && !grant.owners.includes(request.principal.id))
				return deny('forbidden', 'Principal is not authorized for this MCP tool.');
			const access: McpToolAccess = grant?.access ?? 'write';
			if (access === 'write') {
				if (mode === 'read-only')
					return deny('mode-restricted', 'This MCP policy allows read-only tools only.');
				if (mode === 'strict' && !grant?.supportedMutation)
					return deny(
						'unsupported-mutation',
						'Strict MCP policy rejects mutating tools without a registered execution contract.'
					);
			}
			return { allowed: true, access };
		}
	};
}

/** Legacy direct-tool policy: read-write with allowlisting and manual confirmation still required. */
export const LEGACY_DIRECT_POLICY = createMcpPermissionPolicy({ mode: 'read-write' });
