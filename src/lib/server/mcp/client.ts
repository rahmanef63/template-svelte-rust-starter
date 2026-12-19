import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import packageJson from '../../../../package.json';
import type { McpConnection } from './config';
import {
	McpExecutionConflictError,
	McpPermissionDeniedError,
	McpRuntimeUnavailableError,
	type McpAuditEventSink,
	type McpAuditOutcome,
	type McpExecutionConflictCode,
	type McpExecutionKey,
	type McpExecutionLedger,
	type McpPermissionPolicy,
	type McpPrincipal,
	type McpToolAccess
} from './contracts';
import { createMcpAuditEvent, recordMcpAudit } from './audit';
import { createMcpPrincipal } from './identity';
import { createExecutionKey, validateMcpArguments } from './ledger';
import { LEGACY_DIRECT_POLICY, checkMcpPermission } from './policy';

export function redact(value: unknown, secrets: string[]): unknown {
	if (typeof value === 'string')
		return secrets
			.filter(Boolean)
			.reduce((text, secret) => text.split(secret).join('[redacted]'), value);
	if (Array.isArray(value)) return value.map((item) => redact(item, secrets));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [redact(key, secrets), redact(item, secrets)])
		);
	return value;
}

export type McpPermissionContext = {
	readonly principal: McpPrincipal;
	readonly policy: McpPermissionPolicy;
};

export type McpCallContext = McpPermissionContext & {
	readonly audit: McpAuditEventSink;
	readonly ledger: McpExecutionLedger;
	/** Clock in Unix milliseconds; injectable for deterministic tests. */
	readonly now?: () => number;
};

const LEGACY_PRINCIPAL = createMcpPrincipal('service', 'internal-direct-call');
const MAX_RESULT_CHARS = 64_000;

function conflictMessage(code: McpExecutionConflictCode): string {
	if (code === 'duplicate')
		return 'This exact MCP tool call was already executed; inspect its state instead of repeating it.';
	if (code === 'conflict')
		return 'An identical MCP tool call is already in progress; wait for its result.';
	if (code === 'uncertain')
		return 'An earlier identical MCP tool call may have completed remotely; inspect its state before retrying.';
	return 'The MCP request was aborted before submission; nothing was sent.';
}

async function withClient<T>(
	connection: McpConnection,
	token: string,
	signal: AbortSignal,
	run: (client: Client, signal: AbortSignal) => Promise<T>
): Promise<T> {
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
	let cleanup = false;
	const client = new Client({ name: packageJson.name, version: packageJson.version });
	const transport = new StreamableHTTPClientTransport(new URL(connection.url), {
		requestInit: {
			headers:
				connection.auth === 'bearer' ? { Authorization: `Bearer ${token}` } : { 'x-api-key': token }
		},
		fetch: async (url, init) => {
			if (String(url) !== connection.url)
				throw new Error('MCP request escaped its configured endpoint');
			const response = await fetch(url, {
				...init,
				redirect: 'error',
				signal: cleanup
					? AbortSignal.timeout(2000)
					: AbortSignal.any([deadline, ...(init?.signal ? [init.signal] : [])])
			});
			if (!response.body) return response;
			let bytes = 0;
			const limited = response.body.pipeThrough(
				new TransformStream<Uint8Array, Uint8Array>({
					transform(chunk, controller) {
						bytes += chunk.byteLength;
						if (bytes > 2_097_152) throw new Error('MCP response too large');
						controller.enqueue(chunk);
					}
				})
			);
			return new Response(limited, {
				status: response.status,
				statusText: response.statusText,
				headers: response.headers
			});
		}
	});
	// Transport errors reach the request handler; never log remote payloads or credentials.
	client.onerror = () => {};
	try {
		await client.connect(transport, { signal: deadline, timeout: 15_000 });
		return await run(client, deadline);
	} finally {
		cleanup = true;
		if (transport.sessionId) {
			try {
				await transport.terminateSession();
			} catch {
				/* Closing locally remains required if remote cleanup fails. */
			}
		}
		await client.close();
	}
}

async function discover(client: Client, connection: McpConnection, signal: AbortSignal) {
	const tools = [];
	const cursors = new Set<string>();
	let cursor: string | undefined;
	for (let page = 0; page < 8; page++) {
		const result = await client.listTools(cursor ? { cursor } : {}, { signal, timeout: 15_000 });
		tools.push(...result.tools);
		if (tools.length > 128) throw new Error('MCP discovery limit exceeded');
		if (!result.nextCursor)
			return tools
				.filter((tool) => connection.tools.includes(tool.name))
				.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
		if (cursors.has(result.nextCursor)) throw new Error('MCP discovery cursor repeated');
		cursors.add(result.nextCursor);
		cursor = result.nextCursor;
	}
	throw new Error('MCP discovery incomplete');
}

export async function listRemoteTools(
	connection: McpConnection,
	token: string,
	signal: AbortSignal,
	context?: McpPermissionContext
) {
	if (context) {
		const decision = await checkMcpPermission(context.policy, {
			principal: context.principal,
			connection: connection.alias,
			operation: 'list'
		});
		if (!decision.allowed) throw new McpPermissionDeniedError(decision.code, decision.reason);
	}
	return withClient(connection, token, signal, async (client, deadline) =>
		redact(await discover(client, connection, deadline), [token, connection.url])
	);
}

function makeAudit(
	context: McpCallContext,
	connection: McpConnection,
	tool: string,
	access: McpToolAccess
) {
	const startedAt = (context.now ?? Date.now)();
	return (
		outcome: McpAuditOutcome,
		extra?: {
			reasonCode?: string;
			executionRef?: string;
		}
	) => {
		const now = (context.now ?? Date.now)();
		return createMcpAuditEvent(
			{
				principal: context.principal,
				connection: connection.alias,
				tool,
				operation: 'execute',
				access,
				outcome,
				...(extra?.reasonCode ? { reasonCode: extra.reasonCode } : {}),
				...(extra?.executionRef ? { executionRef: extra.executionRef } : {}),
				durationMs: Math.max(0, now - startedAt)
			},
			now
		);
	};
}

type LeaseAwareLedger = McpExecutionLedger & {
	complete(key: McpExecutionKey, options?: { leaseToken: string }): Promise<void>;
	markUncertain(
		key: McpExecutionKey,
		reasonCode: string,
		options?: { leaseToken: string }
	): Promise<void>;
	cancel(key: McpExecutionKey, options?: { leaseToken: string }): Promise<void>;
};

function finishOptions(leaseToken: string | undefined): { leaseToken: string } | undefined {
	return leaseToken ? { leaseToken } : undefined;
}

async function completeLedger(
	ledger: McpExecutionLedger,
	key: McpExecutionKey,
	leaseToken: string | undefined
): Promise<void> {
	const options = finishOptions(leaseToken);
	await (options ? (ledger as LeaseAwareLedger).complete(key, options) : ledger.complete(key));
}

async function cancelLedger(
	ledger: McpExecutionLedger,
	key: McpExecutionKey,
	leaseToken: string | undefined
): Promise<void> {
	const options = finishOptions(leaseToken);
	await (options ? (ledger as LeaseAwareLedger).cancel(key, options) : ledger.cancel(key));
}

async function markUncertain(
	context: McpCallContext,
	key: McpExecutionKey,
	reasonCode: string,
	leaseToken?: string
): Promise<void> {
	try {
		const options = finishOptions(leaseToken);
		await (options
			? (context.ledger as LeaseAwareLedger).markUncertain(key, reasonCode, options)
			: context.ledger.markUncertain(key, reasonCode));
	} catch {
		throw new McpRuntimeUnavailableError(
			'MCP execution ledger could not record an uncertain outcome; inspect remote state before retrying.'
		);
	}
}

export async function executeRemoteTool(
	connection: McpConnection,
	token: string,
	tool: string,
	args: Record<string, unknown>,
	confirmed: boolean,
	signal: AbortSignal,
	context?: McpCallContext
) {
	if (!confirmed || !connection.tools.includes(tool))
		throw new Error('Tool is not approved for this call');
	validateMcpArguments(args);
	const permissionRequest = {
		principal: context ? context.principal : LEGACY_PRINCIPAL,
		connection: connection.alias,
		operation: 'execute' as const,
		tool
	};
	const decision = await checkMcpPermission(
		context ? context.policy : LEGACY_DIRECT_POLICY,
		permissionRequest
	);
	if (!decision.allowed) {
		if (context) {
			await recordMcpAudit(
				context.audit,
				makeAudit(context, connection, tool, 'write')('denied', { reasonCode: decision.code })
			);
		}
		throw new McpPermissionDeniedError(decision.code, decision.reason);
	}
	const access: McpToolAccess = decision.access;
	const executionKey: McpExecutionKey | undefined =
		context && access === 'write'
			? createExecutionKey(context.principal.id, connection.alias, tool, args)
			: undefined;
	const audit = context ? makeAudit(context, connection, tool, access) : undefined;
	let executionRef: string | undefined;
	let leaseToken: string | undefined;
	let ledgerClaimed = false;
	let callSubmitted = false;

	// Claim writes before any remote connection so duplicate or uncertain calls never
	// depend on remote availability and parallel identical calls do not both discover.
	if (context && executionKey) {
		let begun;
		try {
			begun = await context.ledger.begin({
				key: executionKey,
				principalId: context.principal.id,
				connection: connection.alias,
				tool
			});
		} catch {
			throw new McpRuntimeUnavailableError('MCP execution ledger is unavailable.');
		}
		if (begun.status !== 'started') {
			await recordMcpAudit(
				context.audit,
				audit!(begun.status, {
					reasonCode: begun.status,
					executionRef: begun.executionRef
				})
			);
			throw new McpExecutionConflictError(begun.status, conflictMessage(begun.status));
		}
		executionRef = begun.executionRef;
		leaseToken = begun.leaseToken;
		ledgerClaimed = true;
	}

	try {
		return await withClient(connection, token, signal, async (client, deadline) => {
			const tools = await discover(client, connection, deadline);
			if (!tools.some((item) => item.name === tool))
				throw new Error('Tool is not currently advertised');
			if (!context) {
				callSubmitted = true;
				const result = await client.callTool(
					{ name: tool, arguments: args },
					CallToolResultSchema,
					{
						signal: deadline,
						timeout: 15_000
					}
				);
				if (result.isError) throw new Error('Remote tool failed');
				const output = redact(
					{ content: result.content, structuredContent: result.structuredContent },
					[token, connection.url]
				);
				if (JSON.stringify(output).length > MAX_RESULT_CHARS)
					throw new Error('Tool result exceeds the display limit');
				return output;
			}
			if (executionKey) {
				try {
					await recordMcpAudit(
						context.audit,
						audit!('submitted', { executionRef, reasonCode: 'submitted' })
					);
				} catch (cause) {
					try {
						await cancelLedger(context.ledger, executionKey, leaseToken);
						ledgerClaimed = false;
					} catch {
						/* Leaving a submitted record blocks retries, which is the safer failure. */
					}
					throw cause;
				}
			} else {
				await recordMcpAudit(context.audit, audit!('submitted', { reasonCode: 'submitted' }));
			}
			if (signal.aborted || deadline.aborted) {
				if (executionKey) {
					try {
						await cancelLedger(context.ledger, executionKey, leaseToken);
						ledgerClaimed = false;
					} catch {
						/* A stuck submitted record still fails closed for later retries. */
					}
				}
				await recordMcpAudit(
					context.audit,
					audit!('aborted', { reasonCode: 'aborted-before-submission', executionRef })
				);
				throw new McpExecutionConflictError('aborted', conflictMessage('aborted'));
			}
			callSubmitted = true;
			const call = await client
				.callTool({ name: tool, arguments: args }, CallToolResultSchema, {
					signal: deadline,
					timeout: 15_000
				})
				.then(
					(result) => ({ ok: true as const, result }),
					(cause: unknown) => ({ ok: false as const, cause })
				);
			if (!call.ok) {
				const aborted = signal.aborted || deadline.aborted;
				if (executionKey) {
					const reasonCode = aborted ? 'aborted' : 'call-failed';
					await markUncertain(context, executionKey, reasonCode, leaseToken);
					await recordMcpAudit(context.audit, audit!('uncertain', { reasonCode, executionRef }));
					throw new McpExecutionConflictError(
						'uncertain',
						'The remote tool request failed or was aborted after submission and may have completed; inspect its state before retrying.'
					);
				}
				await recordMcpAudit(
					context.audit,
					audit!(aborted ? 'aborted' : 'failed', {
						reasonCode: aborted ? 'aborted' : 'call-failed',
						executionRef
					})
				);
				throw call.cause instanceof Error
					? call.cause
					: new Error('The remote tool request failed.');
			}
			const result = call.result;
			if (result.isError) {
				if (executionKey) {
					await markUncertain(context, executionKey, 'remote-tool-error', leaseToken);
					await recordMcpAudit(
						context.audit,
						audit!('uncertain', { reasonCode: 'remote-tool-error', executionRef })
					);
					throw new McpExecutionConflictError(
						'uncertain',
						'The remote tool reported an error after submission and may have partially completed; inspect its state before retrying.'
					);
				}
				await recordMcpAudit(
					context.audit,
					audit!('failed', { reasonCode: 'remote-tool-error', executionRef })
				);
				throw new Error('Remote tool failed');
			}
			if (executionKey) {
				try {
					await completeLedger(context.ledger, executionKey, leaseToken);
				} catch {
					await recordMcpAudit(
						context.audit,
						audit!('uncertain', { reasonCode: 'ledger-complete-failed', executionRef })
					);
					throw new McpRuntimeUnavailableError(
						'MCP execution ledger could not record a completed call; inspect remote state before retrying.'
					);
				}
			}
			const output = redact(
				{ content: result.content, structuredContent: result.structuredContent },
				[token, connection.url]
			);
			await recordMcpAudit(
				context.audit,
				audit!('succeeded', { reasonCode: 'succeeded', executionRef })
			);
			if (JSON.stringify(output).length > MAX_RESULT_CHARS)
				throw new Error('Tool result exceeds the display limit');
			return output;
		});
	} catch (cause) {
		if (ledgerClaimed && !callSubmitted) {
			try {
				await cancelLedger(context!.ledger, executionKey!, leaseToken);
			} catch {
				/* Leaving a submitted record blocks retries, which is the safer failure. */
			}
		}
		throw cause;
	}
}
