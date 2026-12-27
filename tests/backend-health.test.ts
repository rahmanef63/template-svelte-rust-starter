import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { GET } from '../src/routes/api/backend/health/+server';

const { privateEnv } = vi.hoisted(() => ({
	privateEnv: {} as Record<string, string | undefined>
}));
vi.mock('$app/env/private', () => privateEnv);

const fetchMock = vi.fn();
const encoder = new TextEncoder();
const HEALTH_MESSAGE = 'Invalid health response.';
const UNHEALTHY_MESSAGE = 'The Rust API is not healthy.';

async function runHealthRequest(): Promise<Response> {
	return GET({} as unknown as Parameters<typeof GET>[0]);
}

function expectHttpError(promise: Promise<unknown>, status: number, message: string) {
	return expect(promise).rejects.toMatchObject({ status, body: { message } });
}

function jsonBody(overrides: Record<string, unknown> = {}) {
	return JSON.stringify({ ok: true, stack: 'Rust + Axum', version: '1.0.0', ...overrides });
}

function paddedJson(totalBytes: number, pad = 'x') {
	const prefix = JSON.stringify({
		ok: true,
		stack: 'Rust + Axum',
		version: '1.0.0',
		note: ''
	});
	const overhead = Buffer.byteLength(prefix);
	const unit = Buffer.byteLength(pad);
	const target = totalBytes - overhead;
	if (target < 0 || target % unit !== 0) throw new Error('Unsupported payload size');
	return JSON.stringify({
		ok: true,
		stack: 'Rust + Axum',
		version: '1.0.0',
		note: pad.repeat(target / unit)
	});
}

function streamBody(options: {
	chunks?: Uint8Array[];
	error?: Error;
	cancel?: () => void | Promise<void>;
}) {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			if (options.error) {
				controller.error(options.error);
				return;
			}
			for (const chunk of options.chunks ?? []) controller.enqueue(chunk);
		},
		...(options.cancel ? { cancel: options.cancel } : {})
	});
}

beforeEach(() => {
	privateEnv.RUST_API_URL = 'http://127.0.0.1:8080';
	fetchMock.mockReset();
	vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => vi.unstubAllGlobals());

test('valid health JSON returns only the three schema fields', async () => {
	fetchMock.mockResolvedValueOnce(
		new Response(jsonBody({ ignored: 'upstream-extra' }), { status: 200 })
	);
	const response = await runHealthRequest();
	expect(response.status).toBe(200);
	expect(response.headers.get('content-type')).toContain('application/json');
	expect(await response.json()).toEqual({
		ok: true,
		stack: 'Rust + Axum',
		version: '1.0.0'
	});
	expect(fetchMock).toHaveBeenCalledWith(
		'http://127.0.0.1:8080/health',
		expect.objectContaining({ headers: { accept: 'application/json' }, redirect: 'error' })
	);
});

test('UTF-8 multibyte health payloads decode correctly', async () => {
	fetchMock.mockResolvedValueOnce(
		new Response(jsonBody({ version: '1.0.0-é-日本' }), { status: 200 })
	);
	const response = await runHealthRequest();
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		ok: true,
		stack: 'Rust + Axum',
		version: '1.0.0-é-日本'
	});
});

test('a payload exactly at the 4096-byte cap is accepted and stripped to schema fields', async () => {
	const payload = paddedJson(4096);
	expect(Buffer.byteLength(payload)).toBe(4096);
	fetchMock.mockResolvedValueOnce(
		new Response(payload, {
			status: 200,
			headers: { 'content-length': '4096' }
		})
	);
	const response = await runHealthRequest();
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		ok: true,
		stack: 'Rust + Axum',
		version: '1.0.0'
	});
});

test('fragmented responses decode split UTF-8 and enforce the cap across tiny chunks', async () => {
	for (const payload of [jsonBody({ version: '1.0.0-日本' }), paddedJson(4096)]) {
		const bytes = encoder.encode(payload);
		const body = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array());
				for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
				controller.close();
			}
		});
		fetchMock.mockResolvedValueOnce(new Response(body));
		const response = await runHealthRequest();
		expect(await response.json()).toEqual({
			ok: true,
			stack: 'Rust + Axum',
			version: JSON.parse(payload).version
		});
		expect(body.locked).toBe(false);
	}
});

test('a smaller declared length never bypasses the stream limit', async () => {
	const cancel = vi.fn();
	const body = streamBody({
		chunks: [encoder.encode(paddedJson(4096)), Uint8Array.of(32)],
		cancel
	});
	fetchMock.mockResolvedValueOnce(new Response(body, { headers: { 'content-length': '16' } }));
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(cancel).toHaveBeenCalledOnce();
	expect(body.locked).toBe(false);
});

test('a streamed payload one byte over the cap is rejected, canceled and unlocked', async () => {
	const cancel = vi.fn();
	const body = streamBody({
		chunks: [encoder.encode(paddedJson(4097))],
		cancel
	});
	fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(cancel).toHaveBeenCalledOnce();
	expect(body.locked).toBe(false);
});

test('Content-Length above the cap is rejected without reading and the body is canceled', async () => {
	const cancel = vi.fn();
	const body = streamBody({ cancel });
	fetchMock.mockResolvedValueOnce(
		new Response(body, { status: 200, headers: { 'content-length': '4097' } })
	);
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(cancel).toHaveBeenCalledOnce();
	expect(body.locked).toBe(false);
});

test('invalid Content-Length headers are ignored and the stream bound is enforced', async () => {
	fetchMock.mockResolvedValueOnce(
		new Response(jsonBody(), { status: 200, headers: { 'content-length': 'not-a-number' } })
	);
	const response = await runHealthRequest();
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		ok: true,
		stack: 'Rust + Axum',
		version: '1.0.0'
	});
});

test('chunked responses without Content-Length are canceled once over the cap', async () => {
	const cancel = vi.fn();
	const body = streamBody({
		chunks: [new Uint8Array(3000).fill(0x20), new Uint8Array(2000).fill(0x20)],
		cancel
	});
	const upstream = new Response(body, { status: 200 });
	expect(upstream.headers.get('content-length')).toBeNull();
	fetchMock.mockResolvedValueOnce(upstream);
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(cancel).toHaveBeenCalledOnce();
	expect(body.locked).toBe(false);
});

test('multibyte payloads are limited by UTF-8 bytes rather than string length', async () => {
	const payload = paddedJson(4097, 'é');
	expect(payload.length).toBeLessThan(4096);
	expect(Buffer.byteLength(payload)).toBe(4097);
	const cancel = vi.fn();
	const body = streamBody({ chunks: [encoder.encode(payload)], cancel });
	fetchMock.mockResolvedValueOnce(new Response(body, { status: 200 }));
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(cancel).toHaveBeenCalledOnce();
});

test('malformed JSON, empty bodies and missing bodies fail with 502', async () => {
	fetchMock
		.mockResolvedValueOnce(new Response('{"ok":true', { status: 200 }))
		.mockResolvedValueOnce(new Response('', { status: 200 }))
		.mockResolvedValueOnce(new Response(null, { status: 200 }))
		.mockResolvedValueOnce(new Response(new Uint8Array([0x7b, 0xff, 0x7d]), { status: 200 }));
	for (let index = 0; index < 4; index++)
		await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(fetchMock).toHaveBeenCalledTimes(4);
});

test('JSON that does not match the health schema fails with 502', async () => {
	fetchMock
		.mockResolvedValueOnce(new Response(jsonBody({ ok: false }), { status: 200 }))
		.mockResolvedValueOnce(new Response(jsonBody({ stack: 'Node' }), { status: 200 }))
		.mockResolvedValueOnce(new Response(jsonBody({ version: '' }), { status: 200 }))
		.mockResolvedValueOnce(new Response('null', { status: 200 }));
	for (let index = 0; index < 4; index++)
		await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
});

test('upstream non-2xx responses are canceled and mapped to 502', async () => {
	const cancel = vi.fn();
	const body = streamBody({ chunks: [encoder.encode('{"error":"down"}')], cancel });
	fetchMock.mockResolvedValueOnce(new Response(body, { status: 503 }));
	await expectHttpError(runHealthRequest(), 502, UNHEALTHY_MESSAGE);
	expect(cancel).toHaveBeenCalledOnce();
});

test('cancel failures do not mask the 502 response on non-2xx or oversized bodies', async () => {
	const failing = () => Promise.reject(new Error('cancel failed'));
	const unhealthyCancel = vi.fn(failing);
	fetchMock.mockResolvedValueOnce(
		new Response(streamBody({ cancel: unhealthyCancel }), { status: 500 })
	);
	await expectHttpError(runHealthRequest(), 502, UNHEALTHY_MESSAGE);
	expect(unhealthyCancel).toHaveBeenCalledOnce();

	const oversizedCancel = vi.fn(failing);
	fetchMock.mockResolvedValueOnce(
		new Response(
			streamBody({ chunks: [encoder.encode(paddedJson(4097))], cancel: oversizedCancel }),
			{ status: 200 }
		)
	);
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);
	expect(oversizedCancel).toHaveBeenCalledOnce();
});

test('stream errors and aborted upstream fetches map to 502', async () => {
	const cancel = vi.fn();
	fetchMock.mockResolvedValueOnce(
		new Response(streamBody({ error: new Error('stream aborted'), cancel }), { status: 200 })
	);
	await expectHttpError(runHealthRequest(), 502, HEALTH_MESSAGE);

	fetchMock.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
	await expectHttpError(runHealthRequest(), 502, 'The Rust API could not be reached.');
});

test('missing or invalid RUST_API_URL stays 503 without calling upstream', async () => {
	privateEnv.RUST_API_URL = undefined;
	await expectHttpError(runHealthRequest(), 503, 'Set RUST_API_URL to connect the Rust service.');
	privateEnv.RUST_API_URL = 'http://backend.example.com';
	await expectHttpError(runHealthRequest(), 503, 'The Rust API origin is invalid.');
	expect(fetchMock).not.toHaveBeenCalled();
});
