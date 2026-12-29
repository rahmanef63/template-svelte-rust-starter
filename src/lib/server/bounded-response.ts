export async function cancelBody(body: ReadableStream<Uint8Array> | null) {
	try {
		await body?.cancel();
	} catch {
		// Cancellation cleanup must not replace the original failure.
	}
}

export async function readBounded(response: Response, maxBytes: number) {
	const declared = response.headers.get('content-length')?.trim();
	if (declared && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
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
			if (value.byteLength > maxBytes - total) {
				complete = false;
				break;
			}
			// The usual response fits in one chunk. Keep at most one
			// fixed-size copy buffer, even when the upstream streams single bytes.
			if (!first) first = value;
			else {
				if (!buffer) {
					buffer = new Uint8Array(maxBytes);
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
				// Cancellation cleanup must not replace the original failure.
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
