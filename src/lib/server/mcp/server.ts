import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { z } from 'zod';
import packageJson from '../../../../package.json';
import { McpPermissionDeniedError, type McpPermissionPolicy, type McpPrincipal } from './contracts';
import { checkMcpPermission } from './policy';

export type McpStatusContext = {
	readonly principal: McpPrincipal;
	readonly policy: McpPermissionPolicy;
};

async function authorizeStatus(context: McpStatusContext): Promise<void> {
	const decision = await checkMcpPermission(context.policy, {
		principal: context.principal,
		connection: 'mcp-server',
		operation: 'status',
		tool: 'starter_status'
	});
	if (!decision.allowed) throw new McpPermissionDeniedError(decision.code, decision.reason);
}

export async function statusMcpResponse(
	request: Request,
	parsedBody: unknown,
	context?: McpStatusContext
) {
	if (context) await authorizeStatus(context);
	const server = new McpServer(
		{ name: packageJson.name, version: packageJson.version },
		{ maxToolInputElements: 128 }
	);
	server.registerTool(
		'starter_status',
		{
			description: 'Read template identity and version only; no application data or secrets.',
			inputSchema: z.object({}).strict(),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false
			}
		},
		async () => {
			// Re-check at execution time so a policy change or malformed context fails closed.
			if (context) await authorizeStatus(context);
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							name: packageJson.name,
							version: packageJson.version,
							backend: 'convex'
						})
					}
				]
			};
		}
	);
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true
	});
	try {
		await server.connect(transport);
		const response = await transport.handleRequest(request, { parsedBody });
		const bytes = response.body ? await response.arrayBuffer() : null;
		const headers = new Headers(response.headers);
		headers.set('Cache-Control', 'no-store');
		return new Response(bytes, { status: response.status, headers });
	} finally {
		await server.close();
	}
}
