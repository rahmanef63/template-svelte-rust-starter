import { z } from 'zod';
import type { AiProvider, ChatMessage } from '#features/assistant';
import type { IntegrationEnv } from '../integrations/config';

const modelName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/);
const modelsSchema = z
	.object({
		openai: z.array(modelName).max(20).default([]),
		anthropic: z.array(modelName).max(20).default([]),
		google: z.array(modelName).max(20).default([])
	})
	.strict();
const keySchema = z
	.string()
	.min(8)
	.max(4096)
	.regex(/^[!-~]+$/);
const chatSchema = z
	.object({
		provider: z.enum(['openai', 'anthropic', 'google']),
		model: modelName,
		apiKey: keySchema,
		messages: z
			.array(
				z.discriminatedUnion('role', [
					z.object({ role: z.literal('user'), content: z.string().min(1).max(8000) }).strict(),
					z.object({ role: z.literal('assistant'), content: z.string().min(1).max(32000) }).strict()
				])
			)
			.min(1)
			.max(16)
	})
	.strict();

export const AI_SETUP_MESSAGE =
	'Assistant setup is incomplete. Check the private server configuration.';

export class AiConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AiConfigError';
	}
}

export function flag(value: string | undefined, name: string) {
	if (!value || value === 'false') return false;
	if (value === 'true') return true;
	throw new AiConfigError(`${name} must be true or false`);
}

export function aiSettings(env: IntegrationEnv) {
	if (!flag(env.AI_ENABLED, 'AI_ENABLED')) return { enabled: false, providers: [] };
	if (!env.AI_MODELS_JSON || env.AI_MODELS_JSON.length > 16000)
		throw new AiConfigError('Configure AI_MODELS_JSON');
	let models: z.infer<typeof modelsSchema>;
	try {
		models = modelsSchema.parse(JSON.parse(env.AI_MODELS_JSON));
	} catch {
		throw new AiConfigError('Configure a valid AI_MODELS_JSON allowlist');
	}
	const labels = { openai: 'OpenAI', anthropic: 'Anthropic', google: 'Google' };
	const providers = (Object.keys(labels) as AiProvider[])
		.filter((id) => models[id].length)
		.map((id) => ({ id, label: labels[id], models: [...new Set(models[id])] }));
	if (!providers.length) throw new AiConfigError('Configure at least one approved AI model');
	return { enabled: true, providers };
}

export function parseChat(
	env: IntegrationEnv,
	value: unknown
): { provider: AiProvider; model: string; apiKey: string; messages: ChatMessage[] } {
	const settings = aiSettings(env);
	if (!settings.enabled) throw new Error('AI is disabled');
	const input = chatSchema.parse(value);
	if (
		!settings.providers
			.find((provider) => provider.id === input.provider)
			?.models.includes(input.model)
	)
		throw new Error('Model is not approved');
	if (
		input.messages.at(-1)?.role !== 'user' ||
		input.messages.reduce((size, message) => size + message.content.length, 0) > 32000
	)
		throw new Error('Conversation exceeds the limit or has no final user message');
	return input;
}

export function byokToken(value: unknown) {
	return keySchema.parse(value);
}
