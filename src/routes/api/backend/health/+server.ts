import { error, json } from '@sveltejs/kit';
import { backendHealth } from '$lib/backend';
import { fetchBackend } from '$lib/server/backend/client';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async () => {
	const response = await fetchBackend('/health');
	if (!response.ok) {
		await response.body?.cancel();
		error(502, 'The Rust API is not healthy.');
	}
	const result = backendHealth.safeParse(await response.json().catch(() => null));
	if (!result.success) error(502, 'Invalid health response.');
	return json(result.data);
};
