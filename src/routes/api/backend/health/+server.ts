import { cancelBody, readBounded } from '#lib/server/bounded-response.ts';
import { error } from '@sveltejs/kit';
import { backendHealth } from '#lib/backend.ts';
import { fetchRustHealth } from '#lib/server/backend/client.ts';
import type { RequestHandler } from './$types';

// Health payloads are tiny; bound reads so a misbehaving upstream cannot exhaust memory.
const MAX_HEALTH_BYTES = 4096;

function decodePayload(bytes: Uint8Array): unknown {
	try {
		return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	} catch {
		return null;
	}
}

export const GET: RequestHandler = async () => {
	const response = await fetchRustHealth();
	if (!response.ok) {
		await cancelBody(response.body);
		error(502, 'The Rust API is not healthy.');
	}
	const bytes = await readBounded(response, MAX_HEALTH_BYTES);
	if (!bytes) error(502, 'Invalid health response.');
	const result = backendHealth.safeParse(decodePayload(bytes));
	if (!result.success) error(502, 'Invalid health response.');
	return Response.json(result.data);
};
