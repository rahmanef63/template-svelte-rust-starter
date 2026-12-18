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
	const chunks: Uint8Array[] = [];
	let total = 0;
	let complete = true;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > MAX_HEALTH_BYTES) {
				complete = false;
				break;
			}
			chunks.push(value);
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
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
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
