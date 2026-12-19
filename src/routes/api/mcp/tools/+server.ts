import * as env from '$app/env/private';
import { error, isHttpError } from '@sveltejs/kit';
import { z } from 'zod';
import { requireCapabilityAccess, readJsonBody } from '#lib/server/access.ts';
import { byokToken } from '#lib/server/ai/config.ts';
import { connectionFor } from '#lib/server/mcp/config.ts';
import { executeRemoteTool, listRemoteTools } from '#lib/server/mcp/client.ts';
import { validateMcpArguments } from '#lib/server/mcp/ledger.ts';
import {
	McpExecutionConflictError,
	McpPermissionDeniedError,
	McpRuntimeUnavailableError
} from '#lib/server/mcp/contracts.ts';
import { resolveMcpRequestPrincipal } from '#lib/server/mcp/request-principal.ts';
import { resolveMcpRuntime, type McpRuntimeEnv } from '#lib/server/mcp/runtime.ts';
import type { RequestHandler } from './$types';

const bodySchema = z.discriminatedUnion('action', [
	z.object({ action: z.literal('list'), alias: z.string().max(40), token: z.string() }).strict(),
	z
		.object({
			action: z.literal('execute'),
			alias: z.string().max(40),
			token: z.string(),
			tool: z.string().max(128),
			arguments: z.record(z.string(), z.unknown()),
			confirmed: z.literal(true)
		})
		.strict()
]);

export const POST: RequestHandler = async (event) => {
	if (env.MCP_CLIENT_ENABLED !== 'true') error(404, 'Remote tools are disabled.');
	await requireCapabilityAccess(event);
	const value = await readJsonBody(event.request, 48_000);
	let input: z.infer<typeof bodySchema>;
	let connection: ReturnType<typeof connectionFor>;
	try {
		input = bodySchema.parse(value);
		byokToken(input.token);
		connection = connectionFor(env, input.alias);
		if (input.action === 'execute') {
			if (!connection.tools.includes(input.tool)) throw new Error('Unapproved tool');
			validateMcpArguments(input.arguments);
		}
	} catch {
		error(400, 'Check the configured server, token, tool and explicit confirmation.');
	}
	let principal;
	let runtime;
	try {
		principal = await resolveMcpRequestPrincipal(event, env.CAPABILITY_ACCESS_TOKEN);
		runtime = await resolveMcpRuntime(env as unknown as McpRuntimeEnv);
	} catch (cause) {
		if (cause instanceof McpPermissionDeniedError) {
			if (cause.code === 'unauthenticated') error(401, cause.message);
			error(403, cause.message);
		}
		error(
			503,
			cause instanceof McpRuntimeUnavailableError
				? cause.message
				: 'MCP permission, audit or execution configuration is unavailable.'
		);
	}
	try {
		const output =
			input.action === 'list'
				? await listRemoteTools(connection, input.token, event.request.signal, {
						principal,
						policy: runtime.policy
					})
				: await executeRemoteTool(
						connection,
						input.token,
						input.tool,
						input.arguments,
						input.confirmed,
						event.request.signal,
						{
							principal,
							policy: runtime.policy,
							audit: runtime.audit,
							ledger: runtime.ledger
						}
					);
		return Response.json(output, { headers: { 'Cache-Control': 'no-store' } });
	} catch (cause) {
		if (isHttpError(cause)) throw cause;
		if (cause instanceof McpPermissionDeniedError) {
			if (cause.code === 'unauthenticated') error(401, cause.message);
			error(403, cause.message);
		}
		if (cause instanceof McpExecutionConflictError) {
			if (cause.code === 'aborted') error(408, cause.message);
			error(409, cause.message);
		}
		if (cause instanceof McpRuntimeUnavailableError) error(503, cause.message);
		if (event.request.signal.aborted)
			error(
				408,
				'The MCP request was cancelled before a confirmed result. If a tool call was submitted, it may have completed remotely; inspect its state before retrying.'
			);
		error(
			502,
			'The remote tool request failed or exceeded its limits. A submitted action may have completed; inspect its state before retrying.'
		);
	}
};
