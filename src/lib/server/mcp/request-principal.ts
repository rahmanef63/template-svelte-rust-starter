import type { RequestEvent } from '@sveltejs/kit';
import { matchesSecret } from '#lib/server/access.ts';
import { readSession } from '#lib/server/auth/session.ts';
import {
	McpPermissionDeniedError,
	McpRuntimeUnavailableError,
	type McpPrincipal
} from './contracts';
import { operatorPrincipal, sessionPrincipal } from './identity';

/**
 * Resolve a typed server-side principal after requireCapabilityAccess has authenticated
 * the request. Operator tokens are hashed; sessions use their authenticated tokenIdentifier.
 */
export async function resolveMcpRequestPrincipal(
	event: RequestEvent,
	configuredOperatorToken?: string
): Promise<McpPrincipal> {
	const authorization = event.request.headers.get('authorization') ?? '';
	if (
		configuredOperatorToken &&
		configuredOperatorToken.length >= 32 &&
		matchesSecret(authorization, `Bearer ${configuredOperatorToken}`)
	)
		return operatorPrincipal(configuredOperatorToken);
	let session;
	try {
		session = await readSession(event);
	} catch {
		throw new McpRuntimeUnavailableError('MCP principal could not be resolved.');
	}
	if (!session)
		throw new McpPermissionDeniedError(
			'unauthenticated',
			'Sign in or provide the application access token.'
		);
	return sessionPrincipal(session.tokenIdentifier);
}
