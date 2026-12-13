import { streamText } from 'ai';
import { createOpenAI } from '@ai-sdk/openai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import type { ChatEvent } from '#features/assistant';
import type { parseChat } from './config';

export function providerFetch(
	origin:
		| 'https://api.openai.com'
		| 'https://api.anthropic.com'
		| 'https://generativelanguage.googleapis.com'
): typeof fetch {
	return (input, init) => {
		const url = new URL(input instanceof Request ? input.url : String(input));
		if (url.origin !== origin || url.username || url.password)
			throw new Error('Provider request escaped its fixed endpoint');
		return fetch(input, { ...init, redirect: 'error' });
	};
}

export function chatResponse(input: ReturnType<typeof parseChat>, requestSignal: AbortSignal) {
	const stop = new AbortController();
	const signal = AbortSignal.any([requestSignal, stop.signal, AbortSignal.timeout(60_000)]);
	const providers = {
		openai: () =>
			createOpenAI({
				apiKey: input.apiKey,
				baseURL: 'https://api.openai.com/v1',
				fetch: providerFetch('https://api.openai.com')
			})(input.model),
		anthropic: () =>
			createAnthropic({
				apiKey: input.apiKey,
				baseURL: 'https://api.anthropic.com/v1',
				fetch: providerFetch('https://api.anthropic.com')
			})(input.model),
		google: () =>
			createGoogleGenerativeAI({
				apiKey: input.apiKey,
				baseURL: 'https://generativelanguage.googleapis.com/v1beta',
				fetch: providerFetch('https://generativelanguage.googleapis.com')
			})(input.model)
	};
	let cancelled = false;
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			const send = (event: ChatEvent) => {
				if (!cancelled) controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
			};
			try {
				const result = streamText({
					model: providers[input.provider](),
					messages: input.messages,
					maxOutputTokens: 4096,
					maxRetries: 0,
					abortSignal: signal,
					telemetry: { isEnabled: false },
					providerOptions: { openai: { store: false } },
					// Errors are represented by the safe stream event below, never logged with request data.
					onError: () => {}
				});
				let length = 0;
				let pending = '';
				for await (const part of result.fullStream) {
					if (part.type === 'error' || part.type === 'abort') throw new Error('Generation ended');
					if (part.type !== 'text-delta') continue;
					length += part.text.length;
					if (length > 32000) throw new Error('Output limit');
					pending = (pending + part.text).split(input.apiKey).join('[redacted]');
					const safeLength = Math.max(0, pending.length - input.apiKey.length + 1);
					if (safeLength) send({ type: 'text', text: pending.slice(0, safeLength) });
					pending = pending.slice(safeLength);
				}
				if (signal.aborted) throw new Error('Generation stopped');
				if (pending) send({ type: 'text', text: pending });
				send({ type: 'done' });
			} catch {
				send({
					type: 'error',
					message:
						'Generation failed or was stopped. Check your key, model access and limits before retrying.'
				});
			} finally {
				stop.abort();
				if (!cancelled) controller.close();
			}
		},
		cancel() {
			cancelled = true;
			stop.abort();
		}
	});
	return new Response(body, {
		headers: {
			'Content-Type': 'application/x-ndjson; charset=utf-8',
			'Cache-Control': 'no-store',
			'X-Accel-Buffering': 'no'
		}
	});
}
