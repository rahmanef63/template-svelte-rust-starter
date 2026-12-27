import { error } from '@sveltejs/kit';
import { backendHealth } from '#lib/backend.ts';
import { fetchRustHealth } from '#lib/server/backend/client.ts';
import type { RequestHandler } from './$types';

// Health payloads are tiny; bound reads so a misbehaving upstream cannot exhaust memory.
const MAX_HEALTH_BYTES = 4096;

async function cancelBody(body: ReadableStream<Uint8Array> | null) {
	try {
		await body?.cancel();
	} catch {
		// Cancellation cleanup must not replace the health error response.
	}
}

async function readBounded(response: Response) {
	const declared = response.headers.get('content-length')?.trim();
	if (declared && /^\d+$/.test(declared) && Number(declared) > MAX_HEALTH_BYTES) {
		await cancelBody(response.body);
		return null;
	}
	if (!response.body) return null;
	const reader = response.body.getReader();
	let first: Uint8Array | undefined;
	let buffer: Uint8Array | undefined;
	let total = 0;
	let complete = true;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value?.byteLength) continue;
			if (value.byteLength > MAX_HEALTH_BYTES - total) {
				complete = false;
				break;
			}
			// The usual health response fits in one chunk. Keep at most one
			// fixed-size copy buffer, even when the upstream streams single bytes.
			if (!first) first = value;
			else {
				if (!buffer) {
					buffer = new Uint8Array(MAX_HEALTH_BYTES);
					buffer.set(first);
				}
				buffer.set(value, total);
			}
			total += value.byteLength;
		}
	} catch {
		complete = false;
	} finally {
		if (!complete) {
			try {
				await reader.cancel();
			} catch {
				// Cancellation cleanup must not replace the health error response.
			}
		}
		try {
			reader.releaseLock();
		} catch {
			// The reader is already unusable; the response fails closed below.
		}
	}
	if (!complete) return null;
	return buffer ? buffer.subarray(0, total) : (first ?? null);
}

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
	const bytes = await readBounded(response);
	if (!bytes) error(502, 'Invalid health response.');
	const result = backendHealth.safeParse(decodePayload(bytes));
	if (!result.success) error(502, 'Invalid health response.');
	return Response.json(result.data);
};
