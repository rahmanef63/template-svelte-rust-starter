import { createHash } from 'node:crypto';
import type { McpPrincipal, McpPrincipalKind } from './contracts';

/** Derive a stable, non-reversible principal ID from a server-trusted subject or credential. */
export function createMcpPrincipal(kind: McpPrincipalKind, credential: string): McpPrincipal {
	if (!credential || credential.length > 8192)
		throw new TypeError('MCP principal credential must be a bounded non-empty value.');
	const id =
		'sha256:' +
		createHash('sha256')
			.update('starter-mcp-principal:v1\0')
			.update(kind)
			.update('\0')
			.update(credential)
			.digest('hex');
	return { id, kind };
}

export function operatorPrincipal(token: string): McpPrincipal {
	return createMcpPrincipal('operator', token);
}

export function sessionPrincipal(tokenIdentifier: string): McpPrincipal {
	return createMcpPrincipal('session', tokenIdentifier);
}

export function servicePrincipal(token: string): McpPrincipal {
	return createMcpPrincipal('service', token);
}
