export type McpPrincipalKind = 'operator' | 'session' | 'service';

/** Server-derived caller identity. `id` is a scoped SHA-256 digest, never a raw token or email. */
export type McpPrincipal = {
	readonly id: string;
	readonly kind: McpPrincipalKind;
};

export type McpToolAccess = 'read' | 'write';
export type McpOperation = 'list' | 'execute' | 'status';

export type McpPermissionRequest = {
	readonly principal: McpPrincipal;
	/** Configured server alias, or `mcp-server` for the read-only status endpoint. */
	readonly connection: string;
	readonly operation: McpOperation;
	/** Exact allowlisted tool name. Omitted only for `list`. */
	readonly tool?: string;
};

export type McpPermissionDenialCode =
	'unauthenticated' | 'forbidden' | 'mode-restricted' | 'unsupported-mutation';

export type McpPermissionDecision =
	| { readonly allowed: true; readonly access: McpToolAccess }
	| {
			readonly allowed: false;
			readonly code: McpPermissionDenialCode;
			readonly reason: string;
	  };

export interface McpPermissionPolicy {
	/** Diagnostic label only; never include credentials or principal data. */
	readonly kind: string;
	check(request: McpPermissionRequest): McpPermissionDecision | Promise<McpPermissionDecision>;
}

export type McpAuditOutcome =
	| 'submitted'
	| 'succeeded'
	| 'failed'
	| 'uncertain'
	| 'aborted'
	| 'denied'
	| 'duplicate'
	| 'conflict';

/**
 * Allowlisted audit record. Arguments, credentials, endpoints and free-form errors are
 * deliberately absent so a sink can never receive secret tool input.
 */
export type McpAuditEvent = {
	readonly version: 1;
	readonly at: number;
	readonly principalId: string;
	readonly principalKind: McpPrincipalKind;
	readonly connection: string;
	readonly tool: string;
	readonly operation: McpOperation;
	readonly access: McpToolAccess;
	readonly outcome: McpAuditOutcome;
	readonly reasonCode?: string;
	readonly executionRef?: string;
	readonly durationMs?: number;
};

export interface McpAuditEventSink {
	/** Diagnostic label only; never include credentials or principal data. */
	readonly kind: string;
	record(event: McpAuditEvent): void | Promise<void>;
}

/** SHA-256 hex digest of a principal, connection, tool and canonical argument object. */
export type McpExecutionKey = string & { readonly __brand: 'McpExecutionKey' };

export type McpExecutionStatus = 'submitted' | 'succeeded' | 'uncertain';

export type McpExecutionRecord = {
	readonly key: McpExecutionKey;
	readonly principalId: string;
	readonly connection: string;
	readonly tool: string;
	readonly status: McpExecutionStatus;
	readonly updatedAt: number;
};

export type McpExecutionBeginInput = {
	readonly key: McpExecutionKey;
	readonly principalId: string;
	readonly connection: string;
	readonly tool: string;
};

export type McpExecutionConflict = 'duplicate' | 'conflict' | 'uncertain';

export type McpExecutionBeginResult =
	| {
			readonly status: 'started';
			readonly key: McpExecutionKey;
			readonly executionRef: string;
			/** Optional shared-ledger claim token required by strict shared finish calls. */
			readonly leaseToken?: string;
			readonly leaseExpiresAt?: number;
	  }
	| {
			readonly status: McpExecutionConflict;
			readonly key: McpExecutionKey;
			readonly executionRef: string;
			readonly recordedAt: number;
	  };

export interface McpExecutionLedger {
	/** Diagnostic label only; never include credentials or principal data. */
	readonly kind: string;
	/**
	 * Atomically claim a submission. Shared adapters must implement this in their external
	 * store so two replicas cannot both observe `started` for one key.
	 */
	begin(input: McpExecutionBeginInput): Promise<McpExecutionBeginResult>;
	complete(key: McpExecutionKey): Promise<void>;
	markUncertain(key: McpExecutionKey, reasonCode: string): Promise<void>;
	/** Remove a submission only when no remote call was made yet. */
	cancel(key: McpExecutionKey): Promise<void>;
}

export class McpPermissionDeniedError extends Error {
	constructor(
		readonly code: McpPermissionDenialCode,
		message: string
	) {
		super(message);
		this.name = 'McpPermissionDeniedError';
	}
}

export type McpExecutionConflictCode = McpExecutionConflict | 'aborted';

export class McpExecutionConflictError extends Error {
	constructor(
		readonly code: McpExecutionConflictCode,
		message: string
	) {
		super(message);
		this.name = 'McpExecutionConflictError';
	}
}

export class McpRuntimeUnavailableError extends Error {
	constructor(message = 'MCP permission, audit or execution configuration is unavailable.') {
		super(message);
		this.name = 'McpRuntimeUnavailableError';
	}
}
