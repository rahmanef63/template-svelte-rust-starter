import * as env from '$app/env/private';
import * as publicEnv from '$app/env/public';
import { error } from '@sveltejs/kit';
import {
	matchesSecret,
	readJsonBody,
	requireAppOrigin,
	requireRequestLimit
} from '#lib/server/access.ts';
import { McpPermissionDeniedError, McpRuntimeUnavailableError } from '#lib/server/mcp/contracts.ts';
import { servicePrincipal } from '#lib/server/mcp/identity.ts';
import { resolveMcpPolicy, type McpRuntimeEnv } from '#lib/server/mcp/runtime.ts';
import { statusMcpResponse } from '#lib/server/mcp/server.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request }) => {
	if (env.MCP_SERVER_ENABLED !== 'true') error(404, 'MCP server is disabled.');
	const token = env.MCP_SERVER_TOKEN;
	if (!token || token.length < 32 || token.length > 4096)
		error(503, 'MCP server setup is incomplete.');
	if (!matchesSecret(request.headers.get('authorization') ?? '', `Bearer ${token}`))
		error(401, 'MCP authorization required.');
	if (request.headers.has('origin')) requireAppOrigin(request, publicEnv.PUBLIC_SITE_URL);
	await requireRequestLimit('mcp-server', token);
	const body = await readJsonBody(request, 16_384);
	let policy;
	try {
		policy = await resolveMcpPolicy(env as unknown as McpRuntimeEnv);
	} catch (cause) {
		error(
			503,
			cause instanceof McpRuntimeUnavailableError
				? cause.message
				: 'MCP permission policy is unavailable.'
		);
	}
	try {
		return await statusMcpResponse(request, body, {
			principal: servicePrincipal(token),
			policy
		});
	} catch (cause) {
		if (cause instanceof McpPermissionDeniedError) error(403, cause.message);
		if (cause instanceof McpRuntimeUnavailableError) error(503, cause.message);
		error(500, 'MCP request could not be processed.');
	}
};
