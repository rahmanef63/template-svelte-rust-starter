import { error } from '@sveltejs/kit';
import { readJsonBody, requireAppOrigin } from '#lib/server/access.ts';
import {
	configuredAuth,
	getConvexAuthSnapshot,
	readConvexIdentity
} from '#lib/server/auth/session.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	const config = configuredAuth();
	requireAppOrigin(event.request, config.origin);
	const body = await readJsonBody(event.request, 1024);
	if (
		!body ||
		typeof body !== 'object' ||
		Array.isArray(body) ||
		Object.keys(body).some(
			(key) => key !== 'forceRefreshToken' && key !== 'expectedTokenIdentifier'
		) ||
		('forceRefreshToken' in body && typeof body.forceRefreshToken !== 'boolean') ||
		('expectedTokenIdentifier' in body &&
			(typeof body.expectedTokenIdentifier !== 'string' ||
				body.expectedTokenIdentifier.length < 1 ||
				body.expectedTokenIdentifier.length > 512))
	)
		error(400, 'Send optional forceRefreshToken and expectedTokenIdentifier values.');
	const forceRefreshToken = 'forceRefreshToken' in body && body.forceRefreshToken === true;
	const expectedTokenIdentifier =
		'expectedTokenIdentifier' in body && typeof body.expectedTokenIdentifier === 'string'
			? body.expectedTokenIdentifier
			: null;
	if (expectedTokenIdentifier !== null) {
		const observedIdentity = await readConvexIdentity(event);
		if (observedIdentity !== null && observedIdentity !== expectedTokenIdentifier) {
			return Response.json(
				{ error: 'session-mismatch' },
				{ status: 409, headers: { 'cache-control': 'no-store', pragma: 'no-cache' } }
			);
		}
	}
	const snapshot = await getConvexAuthSnapshot(event, { forceRefreshToken });
	if (
		snapshot &&
		expectedTokenIdentifier !== null &&
		snapshot.tokenIdentifier !== expectedTokenIdentifier
	) {
		return Response.json(
			{ error: 'session-mismatch' },
			{ status: 409, headers: { 'cache-control': 'no-store', pragma: 'no-cache' } }
		);
	}
	return Response.json(
		{
			idToken: snapshot?.idToken ?? null,
			tokenIdentifier: snapshot?.tokenIdentifier ?? null
		},
		{ headers: { 'cache-control': 'no-store', pragma: 'no-cache' } }
	);
};
