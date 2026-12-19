import * as env from '$app/env/private';
import { error } from '@sveltejs/kit';
import { requireCapabilityAccess } from '#lib/server/access.ts';
import { AI_SETUP_MESSAGE, aiSettings } from '#lib/server/ai/config.ts';
import { mcpConnections } from '#lib/server/mcp/config.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async (event) => {
	if (env.AI_ENABLED === 'true' || env.MCP_CLIENT_ENABLED === 'true')
		await requireCapabilityAccess(event);
	try {
		return Response.json(
			{
				ai: aiSettings(env),
				mcp: {
					enabled: env.MCP_CLIENT_ENABLED === 'true',
					servers: mcpConnections(env).map(({ alias }) => ({ alias }))
				}
			},
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch {
		error(503, AI_SETUP_MESSAGE);
	}
};
