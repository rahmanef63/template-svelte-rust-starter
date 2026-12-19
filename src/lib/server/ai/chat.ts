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

export const CHAT_TIMEOUT_MS = 60_000;
const OUTPUT_CHARACTER_LIMIT = 32_000;
const REDACTED = '[redacted]';

function redactionMarker(secret: string) {
	return REDACTED.includes(secret) ? '*' : REDACTED;
}

function redact(text: string, secret: string, marker: string) {
	let result = text;
	for (let pass = 0; pass < 8 && result.includes(secret); pass += 1)
		result = result.split(secret).join(marker);
	// Marker text must not create a new occurrence of the credential.
	return result.includes(secret) ? result.split(secret).join('') : result;
}

function safePartialTail(pending: string, secret: string) {
	const max = Math.min(pending.length, secret.length - 1);
	for (let length = max; length > 0; length -= 1)
		if (pending.endsWith(secret.slice(0, length))) return pending.slice(0, pending.length - length);
	return pending;
}

export function chatResponse(
	input: ReturnType<typeof parseChat>,
	requestSignal: AbortSignal,
	timeoutMs = CHAT_TIMEOUT_MS
) {
	const stop = new AbortController();
	const signal = AbortSignal.any([requestSignal, stop.signal, AbortSignal.timeout(timeoutMs)]);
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
	let closed = false;
	const marker = redactionMarker(input.apiKey);
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		async start(controller) {
			const close = () => {
				if (closed || cancelled) return;
				closed = true;
				try {
					controller.close();
				} catch {
					// The stream was already closed or cancelled.
				}
			};
			const send = (event: ChatEvent) => {
				if (cancelled || closed) return;
				try {
					controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
				} catch {
					cancelled = true;
					stop.abort();
				}
			};
			let pending = '';
			try {
				if (signal.aborted) throw new Error('Generation stopped');
				const result = streamText({
					model: providers[input.provider](),
					messages: input.messages,
					maxOutputTokens: 4096,
					maxRetries: 0,
					abortSignal: signal,
					telemetry: { isEnabled: false },
					providerOptions: { openai: { store: false } },
					// Errors and warnings are represented by the safe stream event below, never logged with request data.
					onError: () => {},
					onWarning: () => {}
				});
				let length = 0;
				for await (const part of result.fullStream) {
					if (part.type === 'error' || part.type === 'abort') throw new Error('Generation ended');
					if (part.type !== 'text-delta') continue;
					length += part.text.length;
					if (length > OUTPUT_CHARACTER_LIMIT) throw new Error('Output limit');
					pending = redact(pending + part.text, input.apiKey, marker);
					const safeLength = Math.max(0, pending.length - input.apiKey.length + 1);
					if (safeLength) send({ type: 'text', text: pending.slice(0, safeLength) });
					pending = pending.slice(safeLength);
				}
				if (signal.aborted) throw new Error('Generation stopped');
				if (pending) send({ type: 'text', text: pending });
				send({ type: 'done' });
			} catch {
				const tail = pending ? safePartialTail(pending, input.apiKey) : '';
				if (tail) send({ type: 'text', text: tail });
				send({
					type: 'error',
					message:
						'Generation failed or was stopped. Check your key, model access and limits before retrying.'
				});
			} finally {
				stop.abort();
				close();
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
