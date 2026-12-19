import * as env from '$app/env/private';
import { error } from '@sveltejs/kit';
import { requireCapabilityAccess, readJsonBody } from '#lib/server/access.ts';
import { AiConfigError, AI_SETUP_MESSAGE, flag, parseChat } from '#lib/server/ai/config.ts';
import { chatResponse } from '#lib/server/ai/chat.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async (event) => {
	let enabled: boolean;
	try {
		enabled = flag(env.AI_ENABLED, 'AI_ENABLED');
	} catch {
		error(503, AI_SETUP_MESSAGE);
	}
	if (!enabled) error(404, 'AI chat is disabled.');
	await requireCapabilityAccess(event);
	const body = await readJsonBody(event.request);
	let input: ReturnType<typeof parseChat>;
	try {
		input = parseChat(env, body);
	} catch (cause) {
		if (cause instanceof AiConfigError) error(503, AI_SETUP_MESSAGE);
		error(400, 'Check the approved provider/model, key and conversation limits.');
	}
	return chatResponse(input, event.request.signal);
};
