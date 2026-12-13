import { error } from '@sveltejs/kit';
import { backendHealth } from '#lib/backend.ts';
import { fetchRustHealth } from '#lib/server/backend/client.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const response = await fetchRustHealth();
	if (!response.ok) {
		await response.body?.cancel();
		error(502, 'The Rust API is not healthy.');
	}
	const result = backendHealth.safeParse(await response.json().catch(() => null));
	if (!result.success) error(502, 'Invalid health response.');
	return Response.json(result.data);
};
