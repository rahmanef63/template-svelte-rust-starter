import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET as aiConfig } from '../src/routes/api/ai/config/+server';
import { POST as aiChat } from '../src/routes/api/ai/chat/+server';
import { AiConfigError, aiSettings, parseChat } from '../src/lib/server/ai/config';
import { CHAT_TIMEOUT_MS, chatResponse } from '../src/lib/server/ai/chat';
import { resetQuotaLimiter } from '../src/lib/server/limits/registry';

const { privateEnv, publicEnv } = vi.hoisted(() => ({
	privateEnv: {
		AI_ENABLED: undefined,
		AI_MODELS_JSON: undefined,
		MCP_CLIENT_ENABLED: undefined,
		MCP_SERVER_ENABLED: undefined,
		MCP_SERVER_TOKEN: undefined,
		CAPABILITY_ACCESS_TOKEN: undefined,
		CAPABILITY_QUOTA_MODE: undefined,
		AUTH_ENABLED: undefined,
		AUTH_PROVIDER: undefined,
		AUTH_PROFILE: undefined,
		AUTH_CLIENT_ID: undefined,
		AUTH_CLIENT_SECRET: undefined,
		AUTH_SESSION_SECRET: undefined
	} as Record<string, string | undefined>,
	publicEnv: { PUBLIC_SITE_URL: 'https://app.example' }
}));
vi.mock('$app/env/private', () => privateEnv);
vi.mock('$app/env/public', () => publicEnv);

const operatorToken = 'operator-ai-runtime-token-1234567890';
const providerKey = 'fixture-ai-key-abc123456789';
const model = 'fixture-model';
const aiModelsJson = JSON.stringify({
	openai: [model],
	anthropic: [model],
	google: [model]
});
const input = {
	provider: 'openai' as const,
	model,
	apiKey: providerKey,
	messages: [{ role: 'user' as const, content: 'Fixture question' }]
};

beforeEach(() => {
	for (const key of Object.keys(privateEnv)) privateEnv[key] = undefined;
	privateEnv.AI_ENABLED = 'false';
	privateEnv.MCP_CLIENT_ENABLED = 'false';
	resetQuotaLimiter();
});

afterEach(() => {
	resetQuotaLimiter();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

function requestEvent(
	path: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: string;
		signal?: AbortSignal;
	} = {}
): Parameters<typeof aiChat>[0] {
	const url = new URL(path, 'https://app.example');
	const init: RequestInit = {
		method: options.method ?? 'GET',
		headers: options.headers ?? {}
	};
	if (options.body !== undefined) init.body = options.body;
	if (options.signal) init.signal = options.signal;
	const cookies = {
		get: () => undefined,
		getAll: () => [],
		set: () => {},
		delete: () => {},
		serialize: () => ''
	};
	return {
		request: new Request(url, init),
		url,
		setHeaders: vi.fn(),
		cookies,
		locals: {},
		params: {},
		route: { id: path },
		platform: undefined,
		isDataRequest: false,
		isSubRequest: false,
		fetch
	} as unknown as Parameters<typeof aiChat>[0];
}

function configEvent(
	path: string,
	options: Parameters<typeof requestEvent>[1] = {}
): Parameters<typeof aiConfig>[0] {
	return requestEvent(path, options) as unknown as Parameters<typeof aiConfig>[0];
}

function jsonHeaders(extra: Record<string, string> = {}) {
	return {
		origin: 'https://app.example',
		'content-type': 'application/json',
		authorization: `Bearer ${operatorToken}`,
		...extra
	};
}

function chat(body: string, headers = jsonHeaders(), signal?: AbortSignal) {
	return aiChat(
		requestEvent('/api/ai/chat', {
			method: 'POST',
			headers,
			body,
			signal
		})
	);
}

function chatInput(overrides: Record<string, unknown> = {}) {
	return JSON.stringify({ ...input, ...overrides });
}

type Rejection = { status?: number; body?: { message?: string }; message?: string };

async function rejection(run: () => unknown | Promise<unknown>): Promise<Rejection> {
	try {
		await run();
	} catch (cause) {
		return cause as Rejection;
	}
	throw new Error('Expected the request to fail.');
}

type ChatEvent =
	{ type: 'text'; text: string } | { type: 'error'; message: string } | { type: 'done' };

function parseEvents(text: string): ChatEvent[] {
	return text
		.split('\n')
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as ChatEvent);
}

function eventText(events: ChatEvent[]) {
	return events
		.filter((event): event is { type: 'text'; text: string } => event.type === 'text')
		.map((event) => event.text)
		.join('');
}

function sse(events: unknown[], extra = '') {
	const encoder = new TextEncoder();
	const body = new ReadableStream<Uint8Array>({
		start(controller) {
			for (const event of events)
				controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
			if (extra) controller.enqueue(encoder.encode(extra));
			controller.close();
		}
	});
	return new Response(body, {
		status: 200,
		headers: { 'content-type': 'text/event-stream' }
	});
}

function openaiTextEvents(parts: string[]) {
	return [
		{
			type: 'response.output_item.added',
			output_index: 0,
			item: { type: 'message', id: 'msg_fixture' }
		},
		...parts.map((text) => ({
			type: 'response.output_text.delta',
			item_id: 'msg_fixture',
			output_index: 0,
			delta: text
		})),
		{
			type: 'response.output_item.done',
			output_index: 0,
			item: { type: 'message', id: 'msg_fixture' }
		},
		{ type: 'response.completed', response: {} }
	];
}

function openaiSse(parts: string[]) {
	return sse(openaiTextEvents(parts), 'data: [DONE]\n\n');
}

function anthropicSse(parts: string[]) {
	return sse([
		{
			type: 'message_start',
			message: {
				id: 'msg_fixture',
				model,
				usage: { input_tokens: 1, output_tokens: 0 }
			}
		},
		{ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
		...parts.map((text) => ({
			type: 'content_block_delta',
			index: 0,
			delta: { type: 'text_delta', text }
		})),
		{ type: 'content_block_stop', index: 0 },
		{
			type: 'message_delta',
			delta: { stop_reason: 'end_turn' },
			usage: { output_tokens: parts.join('').length }
		},
		{ type: 'message_stop' }
	]);
}

function googleSse(parts: string[]) {
	return sse([
		...parts.map((text) => ({
			candidates: [{ content: { role: 'model', parts: [{ text }] } }]
		})),
		{
			candidates: [{ content: { role: 'model', parts: [] }, finishReason: 'STOP' }],
			usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }
		}
	]);
}

test('config route exposes only approved providers and fails closed for invalid server setup', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;

	expect((await rejection(() => aiConfig(configEvent('/api/ai/config')))).status).toBe(401);
	const response = await aiConfig(
		configEvent('/api/ai/config', {
			headers: { authorization: `Bearer ${operatorToken}` }
		})
	);
	expect(response.status).toBe(200);
	expect(response.headers.get('cache-control')).toBe('no-store');
	const body = await response.json();
	expect(body.ai).toEqual({
		enabled: true,
		providers: [
			{ id: 'openai', label: 'OpenAI', models: [model] },
			{ id: 'anthropic', label: 'Anthropic', models: [model] },
			{ id: 'google', label: 'Google', models: [model] }
		]
	});
	expect(JSON.stringify(body)).not.toContain(operatorToken);
	expect(JSON.stringify(body)).not.toContain(providerKey);

	const invalidConfigs: (string | undefined)[] = [
		undefined,
		'not-json',
		'{"openai":["ok"],"other":["bad"]}',
		'{"openai":[]}',
		JSON.stringify({ openai: ['bad model'] }),
		JSON.stringify({ openai: Array.from({ length: 21 }, (_, index) => `model-${index}`) }),
		JSON.stringify({ openai: ['x'.repeat(121)] }),
		JSON.stringify({ openai: ['x'.repeat(16001)] })
	];
	for (const config of invalidConfigs) {
		privateEnv.AI_MODELS_JSON = config;
		resetQuotaLimiter();
		const failed = await rejection(() =>
			aiConfig(
				configEvent('/api/ai/config', {
					headers: { authorization: `Bearer ${operatorToken}` }
				})
			)
		);
		expect(failed.status).toBe(503);
		expect(failed.body?.message ?? failed.message).toBe(
			'Assistant setup is incomplete. Check the private server configuration.'
		);
		expect(failed.body?.message ?? failed.message).not.toContain('AI_MODELS_JSON');
	}

	privateEnv.AI_ENABLED = 'not-a-flag';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	resetQuotaLimiter();
	const invalidFlag = await rejection(() =>
		aiConfig(
			configEvent('/api/ai/config', {
				headers: { authorization: `Bearer ${operatorToken}` }
			})
		)
	);
	expect(invalidFlag.status).toBe(503);
	expect(() => aiSettings({ AI_ENABLED: 'not-a-flag' })).toThrow(AiConfigError);
	expect(() => aiSettings({ AI_ENABLED: 'true' })).toThrow(AiConfigError);
});

test('chat route rejects empty, malformed and oversized JSON bodies before any provider call', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);

	const cases: [string, Record<string, string>, string | undefined, number][] = [
		['empty body', jsonHeaders(), '', 400],
		['missing body', jsonHeaders(), undefined, 400],
		['malformed JSON', jsonHeaders(), '{"provider":', 400],
		['JSON primitive', jsonHeaders(), '"fixture"', 400],
		['wrong content type', jsonHeaders({ 'content-type': 'text/plain' }), '{}', 415],
		[
			'missing content type',
			{ origin: 'https://app.example', authorization: `Bearer ${operatorToken}` },
			'{}',
			415
		],
		[
			'declared oversized body',
			jsonHeaders({ 'content-length': '65537' }),
			JSON.stringify({ padding: 'x'.repeat(65_537) }),
			413
		],
		['invalid content length', jsonHeaders({ 'content-length': '12x' }), '{}', 413]
	];
	for (const [, headers, body, status] of cases) {
		resetQuotaLimiter();
		const failed = await rejection(() =>
			aiChat(
				requestEvent('/api/ai/chat', {
					method: 'POST',
					headers,
					...(body === undefined ? {} : { body })
				})
			)
		);
		expect(failed.status).toBe(status);
	}

	resetQuotaLimiter();
	const streamedSize = JSON.stringify({
		...input,
		messages: [{ role: 'user', content: 'x'.repeat(70_000) }]
	});
	const oversized = await rejection(() => chat(streamedSize));
	expect(oversized.status).toBe(413);
	expect(fetchMock).not.toHaveBeenCalled();
});

test('chat route rejects unapproved or over-limit payloads and tool arguments before provider access', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);

	const invalidPayloads: Record<string, unknown>[] = [
		{ ...input, provider: 'unapproved' },
		{ ...input, model: 'unapproved' },
		{ ...input, apiKey: 'short' },
		{ ...input, apiKey: 'has space-123456' },
		{ ...input, apiKey: 'k'.repeat(4097) },
		{ ...input, apiKey: 'fixture-key-é12345' },
		{ ...input, baseURL: 'https://untrusted.example/v1' },
		{ ...input, tools: [{ name: 'mutate', arguments: { id: 1 } }] },
		{ ...input, providerOptions: { openai: { store: true } } },
		{ ...input, messages: [{ role: 'system', content: 'Injected' }] },
		{ ...input, messages: [{ role: 'user', content: '' }] },
		{ ...input, messages: [{ role: 'user', content: 'x'.repeat(8001) }] },
		{ ...input, messages: [{ role: 'user', content: 'hello', tool_call_id: 'x' }] },
		{
			...input,
			messages: Array.from({ length: 17 }, () => ({ role: 'user', content: 'x' }))
		},
		{
			...input,
			messages: [{ role: 'assistant', content: 'Previous' }]
		},
		{
			...input,
			messages: [
				{ role: 'user', content: 'x'.repeat(8000) },
				{ role: 'assistant', content: 'y'.repeat(8000) },
				{ role: 'user', content: 'z'.repeat(8000) },
				{ role: 'assistant', content: 'w'.repeat(8000) },
				{ role: 'user', content: 'v' }
			]
		}
	];
	for (const payload of invalidPayloads) {
		resetQuotaLimiter();
		const failed = await rejection(() => chat(JSON.stringify(payload)));
		expect(failed.status).toBe(400);
		const exposed = JSON.stringify(failed);
		expect(exposed).toContain('Check the approved provider/model, key and conversation limits.');
		expect(exposed).not.toContain(providerKey);
		expect(exposed).not.toContain('mutate');
	}
	expect(fetchMock).not.toHaveBeenCalled();
	expect(() => parseChat({ AI_ENABLED: 'false' }, input)).toThrow('disabled');
});

test('chat route streams real provider SSE streams from fixed endpoints with bounded requests and no tools', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const calls: { url: string; init: RequestInit }[] = [];
	const fetchMock = vi.fn(async (request: string | URL | Request, init: RequestInit = {}) => {
		const url = new URL(request instanceof Request ? request.url : String(request));
		calls.push({ url: url.href, init });
		if (url.origin === 'https://api.openai.com') {
			expect(url.pathname).toBe('/v1/responses');
			return openaiSse(['Hello ', 'from OpenAI']);
		}
		if (url.origin === 'https://api.anthropic.com') {
			expect(url.pathname).toBe('/v1/messages');
			return anthropicSse(['Hello ', 'from Anthropic']);
		}
		if (url.origin === 'https://generativelanguage.googleapis.com') {
			expect(url.pathname).toBe(`/v1beta/models/${model}:streamGenerateContent`);
			expect(url.searchParams.get('alt')).toBe('sse');
			return googleSse(['Hello ', 'from Google']);
		}
		throw new Error(`Unexpected provider URL: ${url.origin}`);
	});
	vi.stubGlobal('fetch', fetchMock);

	const expectations = [
		['openai', 'Hello from OpenAI'],
		['anthropic', 'Hello from Anthropic'],
		['google', 'Hello from Google']
	] as const;
	for (const [provider, expected] of expectations) {
		resetQuotaLimiter();
		const response = await chat(chatInput({ provider }));
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/x-ndjson; charset=utf-8');
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('x-accel-buffering')).toBe('no');
		const events = parseEvents(await response.text());
		expect(eventText(events)).toBe(expected);
		expect(events.at(-1)).toEqual({ type: 'done' });
		expect(events.filter((event) => event.type === 'error')).toEqual([]);
	}

	expect(fetchMock).toHaveBeenCalledTimes(3);
	expect(calls.map((call) => new URL(call.url).origin)).toEqual([
		'https://api.openai.com',
		'https://api.anthropic.com',
		'https://generativelanguage.googleapis.com'
	]);
	for (const call of calls) {
		expect(call.init.method).toBe('POST');
		expect(call.init.redirect).toBe('error');
		expect(call.init.signal).toBeInstanceOf(AbortSignal);
		const body = JSON.parse(String(call.init.body)) as Record<string, unknown>;
		expect(body).not.toHaveProperty('tools');
		expect(JSON.stringify(body)).not.toContain(providerKey);
		expect(JSON.stringify(body)).not.toContain(operatorToken);
		const headers = new Headers(call.init.headers);
		for (const value of headers.values()) expect(value).not.toContain(operatorToken);
		const origin = new URL(call.url).origin;
		if (origin === 'https://api.openai.com') {
			expect(body.max_output_tokens).toBe(4096);
			expect(body.stream).toBe(true);
			expect(body.store).toBe(false);
			expect(headers.get('authorization')).toBe(`Bearer ${providerKey}`);
		}
		if (origin === 'https://api.anthropic.com') {
			expect(body.max_tokens).toBe(4096);
			expect(body.stream).toBe(true);
			expect(headers.get('x-api-key')).toBe(providerKey);
		}
		if (origin === 'https://generativelanguage.googleapis.com') {
			expect(body.generationConfig).toMatchObject({ maxOutputTokens: 4096 });
			expect(headers.get('x-goog-api-key')).toBe(providerKey);
		}
	}
});

test('chat route redacts credentials split across chunks and avoids marker collisions', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const splitKey = [
		'prefix ',
		providerKey.slice(0, 6),
		providerKey.slice(6, 13),
		providerKey.slice(13),
		' suffix'
	];
	const fetchMock = vi.fn(async () => openaiSse(splitKey));
	vi.stubGlobal('fetch', fetchMock);
	const response = await chat(chatInput());
	const raw = await response.text();
	const events = parseEvents(raw);
	expect(eventText(events)).toBe('prefix [redacted] suffix');
	expect(raw).not.toContain(providerKey);
	expect(raw).not.toContain(providerKey.slice(0, 6));
	expect(events.at(-1)).toEqual({ type: 'done' });

	for (const collidingKey of ['[redacted]', 'a[redacted]b']) {
		resetQuotaLimiter();
		const echoed = collidingKey === '[redacted]' ? ['[redac', 'ted]'] : ['a', collidingKey, 'b'];
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => openaiSse(echoed))
		);
		const collided = await chat(chatInput({ apiKey: collidingKey }));
		const collidedRaw = await collided.text();
		expect(collidedRaw).not.toContain(collidingKey);
		expect(eventText(parseEvents(collidedRaw))).not.toContain(collidingKey);
	}
});

test('chat route turns 429 Retry-After and offline failures into one sanitized call with no retry', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
	const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
	const rateLimitedBody = JSON.stringify({
		error: { message: `Rate limited for key ${providerKey}`, type: 'rate_limit_error' }
	});
	const fetchMock = vi.fn(async () => {
		return new Response(rateLimitedBody, {
			status: 429,
			headers: {
				'content-type': 'application/json',
				'retry-after': '30'
			}
		});
	});
	vi.stubGlobal('fetch', fetchMock);
	const limited = await chat(chatInput());
	expect(limited.status).toBe(200);
	const limitedRaw = await limited.text();
	expect(limitedRaw).toContain('"type":"error"');
	expect(limitedRaw).toContain('Generation failed or was stopped');
	expect(limitedRaw).not.toContain(providerKey);
	expect(limitedRaw).not.toContain('Rate limited');
	expect(limitedRaw).not.toContain('"type":"done"');
	expect(fetchMock).toHaveBeenCalledTimes(1);

	resetQuotaLimiter();
	const offlineFetch = vi.fn(async () => {
		throw new TypeError('fetch failed', {
			cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1'), { code: 'ECONNREFUSED' })
		});
	});
	vi.stubGlobal('fetch', offlineFetch);
	const offline = await chat(chatInput({ provider: 'anthropic' }));
	const offlineRaw = await offline.text();
	expect(offlineRaw).toContain('"type":"error"');
	expect(offlineRaw).not.toContain(providerKey);
	expect(offlineRaw).not.toContain('ECONNREFUSED');
	expect(offlineRaw).not.toContain('127.0.0.1');
	expect(offlineFetch).toHaveBeenCalledTimes(1);
	expect(errorSpy).not.toHaveBeenCalled();
	expect(warnSpy).not.toHaveBeenCalled();
});

test('chat route keeps partial output on mid-stream failures without leaking upstream error details', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const partial = 'partial text that is long enough to flush ';
	vi.stubGlobal(
		'fetch',
		vi.fn(async () =>
			sse([
				{
					type: 'response.output_item.added',
					output_index: 0,
					item: { type: 'message', id: 'msg_fixture' }
				},
				{
					type: 'response.output_text.delta',
					item_id: 'msg_fixture',
					output_index: 0,
					delta: partial
				},
				{
					type: 'response.failed',
					sequence_number: 1,
					response: { error: { message: `upstream exploded with ${providerKey}` } }
				}
			])
		)
	);
	const response = await chat(chatInput());
	const raw = await response.text();
	const events = parseEvents(raw);
	expect(eventText(events)).toBe(partial);
	expect(events.at(-1)).toMatchObject({ type: 'error' });
	expect(events.filter((event) => event.type === 'done')).toEqual([]);
	expect(raw).not.toContain(providerKey);
	expect(raw).not.toContain('upstream exploded');
});

test('chat route turns an in-stream provider error frame before output into a generic single-call error', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const fetchMock = vi.fn(async () =>
		sse([
			{
				type: 'error',
				error: {
					type: 'overloaded_error',
					message: `Provider overloaded for ${providerKey}`
				}
			}
		])
	);
	vi.stubGlobal('fetch', fetchMock);
	const response = await chat(chatInput({ provider: 'anthropic' }));
	const raw = await response.text();
	const events = parseEvents(raw);
	expect(events).toEqual([
		{
			type: 'error',
			message:
				'Generation failed or was stopped. Check your key, model access and limits before retrying.'
		}
	]);
	expect(raw).not.toContain(providerKey);
	expect(raw).not.toContain('overloaded_error');
	expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('chat route stops oversized provider output after partial text and never emits done', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const fetchMock = vi.fn(async () => openaiSse(['partial ', 'x'.repeat(32_000)]));
	vi.stubGlobal('fetch', fetchMock);
	const response = await chat(chatInput());
	const raw = await response.text();
	const events = parseEvents(raw);
	expect(eventText(events)).toBe('partial ');
	expect(events.at(-1)).toMatchObject({ type: 'error' });
	expect(events.filter((event) => event.type === 'done')).toEqual([]);
	expect(raw.length).toBeLessThan(1000);
	expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('chat response rejects an already aborted request before contacting the provider', async () => {
	const fetchMock = vi.fn();
	vi.stubGlobal('fetch', fetchMock);
	const controller = new AbortController();
	controller.abort();
	const raw = await chatResponse(input, controller.signal).text();
	const events = parseEvents(raw);
	expect(events).toEqual([
		{
			type: 'error',
			message:
				'Generation failed or was stopped. Check your key, model access and limits before retrying.'
		}
	]);
	expect(fetchMock).not.toHaveBeenCalled();
});

test('chat route retains partial text and closes the stream when the client aborts mid-stream', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const encoder = new TextEncoder();
	const partial = 'first part that is long enough to flush ';
	let upstreamSignal: AbortSignal | undefined;
	const fetchMock = vi.fn(async (_request: unknown, init: RequestInit = {}) => {
		upstreamSignal = init.signal ?? undefined;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							type: 'response.output_item.added',
							output_index: 0,
							item: { type: 'message', id: 'msg_fixture' }
						})}\n\n`
					)
				);
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							type: 'response.output_text.delta',
							item_id: 'msg_fixture',
							output_index: 0,
							delta: partial
						})}\n\n`
					)
				);
				upstreamSignal?.addEventListener(
					'abort',
					() => {
						try {
							controller.error(new DOMException('Aborted', 'AbortError'));
						} catch {
							// Already closed by cancellation.
						}
					},
					{ once: true }
				);
			}
		});
		return new Response(body, {
			status: 200,
			headers: { 'content-type': 'text/event-stream' }
		});
	});
	vi.stubGlobal('fetch', fetchMock);
	const controller = new AbortController();
	const response = await chat(chatInput(), jsonHeaders(), controller.signal);
	const reader = response.body!.getReader();
	const decoder = new TextDecoder();
	let text = '';
	while (!text.includes('"type":"text"')) {
		const chunk = await reader.read();
		if (chunk.done) break;
		text += decoder.decode(chunk.value, { stream: true });
	}
	expect(text).toContain('first part');
	controller.abort();
	while (true) {
		const chunk = await reader.read();
		if (chunk.done) break;
		text += decoder.decode(chunk.value, { stream: true });
	}
	text += decoder.decode();
	const events = parseEvents(text);
	expect(eventText(events)).toBe(partial);
	expect(events.at(-1)).toMatchObject({ type: 'error' });
	expect(events.filter((event) => event.type === 'done')).toEqual([]);
	expect(upstreamSignal?.aborted).toBe(true);
	expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('cancelling and completing the response stream clean up, abort upstream and ignore late aborts', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	let upstreamSignal: AbortSignal | undefined;
	let streamCancelled = false;
	const hanging = async (_request: unknown, init: RequestInit = {}) => {
		upstreamSignal = init.signal ?? undefined;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				upstreamSignal?.addEventListener(
					'abort',
					() => {
						streamCancelled = true;
						try {
							controller.error(new DOMException('Aborted', 'AbortError'));
						} catch {
							// Already closed by cancellation.
						}
					},
					{ once: true }
				);
			}
		});
		return new Response(body, {
			status: 200,
			headers: { 'content-type': 'text/event-stream' }
		});
	};
	const fetchMock = vi
		.fn(hanging)
		.mockImplementationOnce(hanging)
		.mockImplementationOnce(async () => openaiSse(['completed after cancel']));
	vi.stubGlobal('fetch', fetchMock);

	const response = await chat(chatInput());
	await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
	await response.body?.cancel();
	expect(upstreamSignal?.aborted).toBe(true);
	await vi.waitFor(() => expect(streamCancelled).toBe(true));
	expect(fetchMock).toHaveBeenCalledTimes(1);

	resetQuotaLimiter();
	const completedController = new AbortController();
	const completed = await chat(chatInput(), jsonHeaders(), completedController.signal);
	expect(eventText(parseEvents(await completed.text()))).toBe('completed after cancel');
	completedController.abort();
	expect(fetchMock).toHaveBeenCalledTimes(2);
});

test('a single timeout deadline aborts a hanging provider stream with a sanitized error', async () => {
	privateEnv.AI_ENABLED = 'true';
	privateEnv.AI_MODELS_JSON = aiModelsJson;
	privateEnv.CAPABILITY_ACCESS_TOKEN = operatorToken;
	const encoder = new TextEncoder();
	let upstreamSignal: AbortSignal | undefined;
	const fetchMock = vi.fn(async (_request: unknown, init: RequestInit = {}) => {
		upstreamSignal = init.signal ?? undefined;
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							type: 'response.output_item.added',
							output_index: 0,
							item: { type: 'message', id: 'msg_fixture' }
						})}\n\n`
					)
				);
				controller.enqueue(
					encoder.encode(
						`data: ${JSON.stringify({
							type: 'response.output_text.delta',
							item_id: 'msg_fixture',
							output_index: 0,
							delta: 'pending '
						})}\n\n`
					)
				);
				upstreamSignal?.addEventListener(
					'abort',
					() => {
						try {
							controller.error(new DOMException('Timed out', 'TimeoutError'));
						} catch {
							// Already closed by cancellation.
						}
					},
					{ once: true }
				);
			}
		});
		return new Response(body, {
			status: 200,
			headers: { 'content-type': 'text/event-stream' }
		});
	});
	vi.stubGlobal('fetch', fetchMock);
	const timeoutSpy = vi.spyOn(AbortSignal, 'timeout');
	const response = await chatResponse(input, new AbortController().signal, 25);
	const raw = await response.text();
	const events = parseEvents(raw);
	expect(eventText(events)).toBe('pending ');
	expect(events.at(-1)).toMatchObject({ type: 'error' });
	expect(events.filter((event) => event.type === 'done')).toEqual([]);
	expect(raw).not.toContain(providerKey);
	expect(upstreamSignal?.aborted).toBe(true);
	expect(timeoutSpy).toHaveBeenCalledTimes(1);
	expect(timeoutSpy).toHaveBeenCalledWith(25);
	expect(fetchMock).toHaveBeenCalledTimes(1);
	expect(CHAT_TIMEOUT_MS).toBe(60_000);
});
