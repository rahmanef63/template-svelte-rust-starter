import type { SharedStoreConfig } from './config';

const KEY_PATTERN = /^[a-z0-9][a-z0-9:_-]{0,255}$/;

export class SharedStoreUnavailableError extends Error {
	constructor(message = 'Shared store is unavailable.') {
		super(message);
		this.name = 'SharedStoreUnavailableError';
	}
}

export type RedisRestClient = {
	/** Execute one static Lua script against exactly one Redis key via HTTP REST. */
	evalOneKey(script: string, key: string, args: readonly (string | number)[]): Promise<unknown>;
};

export type RedisRestClientConfig = Pick<
	SharedStoreConfig,
	'url' | 'token' | 'fetch' | 'timeoutMs' | 'maxResponseBytes'
>;

async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
	const length = response.headers.get('content-length');
	if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) {
		try {
			await response.body?.cancel();
		} catch {
			/* Ignore cleanup failures; fail closed with the size error. */
		}
		throw new SharedStoreUnavailableError('Shared store response is too large.');
	}
	if (!response.body) {
		let text: string;
		try {
			text = await response.text();
		} catch {
			throw new SharedStoreUnavailableError('Shared store response could not be read.');
		}
		if (new TextEncoder().encode(text).byteLength > maxBytes)
			throw new SharedStoreUnavailableError('Shared store response is too large.');
		return text;
	}
	const reader = response.body.getReader();
	const decoder = new TextDecoder('utf-8', { fatal: true });
	let size = 0;
	let text = '';
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			size += chunk.value.byteLength;
			if (size > maxBytes) {
				try {
					await reader.cancel();
				} catch {
					/* Ignore cleanup failures; fail closed with the size error. */
				}
				throw new SharedStoreUnavailableError('Shared store response is too large.');
			}
			text += decoder.decode(chunk.value, { stream: true });
		}
		text += decoder.decode();
	} catch (cause) {
		if (cause instanceof SharedStoreUnavailableError) throw cause;
		throw new SharedStoreUnavailableError('Shared store response could not be read.');
	} finally {
		reader.releaseLock();
	}
	return text;
}

/**
 * Minimal Redis/Valkey HTTP REST client using the Upstash-compatible command array:
 * POST body `["EVAL", script, "1", key, ...args]` -> `{"result": ...}`.
 * Every request is bounded, timeout-guarded, redirect-free and fails closed without
 * exposing the endpoint, token, keys or upstream error bodies.
 */
export function createRedisRestClient(config: RedisRestClientConfig): RedisRestClient {
	const endpoint = config.url.toString();
	return {
		async evalOneKey(
			script: string,
			key: string,
			args: readonly (string | number)[]
		): Promise<unknown> {
			if (!KEY_PATTERN.test(key)) throw new TypeError('Shared store key is invalid.');
			const body = JSON.stringify(['EVAL', script, '1', key, ...args.map(String)]);
			const headers: Record<string, string> = {
				'content-type': 'application/json',
				accept: 'application/json'
			};
			if (config.token) headers.authorization = `Bearer ${config.token}`;

			const controller = new AbortController();
			let timer: ReturnType<typeof setTimeout> | undefined;
			const timeoutPromise = new Promise<never>((_, reject) => {
				timer = setTimeout(() => {
					controller.abort();
					reject(new SharedStoreUnavailableError('Shared store request timed out.'));
				}, config.timeoutMs);
			});

			const operation = (async (): Promise<unknown> => {
				let response: Response;
				try {
					response = await config.fetch(endpoint, {
						method: 'POST',
						headers,
						body,
						redirect: 'error',
						signal: controller.signal
					});
				} catch {
					throw new SharedStoreUnavailableError('Shared store request failed.');
				}
				if (!response.ok) {
					try {
						await response.body?.cancel();
					} catch {
						/* Ignore cleanup failures; the HTTP status is enough to fail closed. */
					}
					throw new SharedStoreUnavailableError(
						`Shared store responded with HTTP ${response.status}.`
					);
				}
				const text = await readBoundedText(response, config.maxResponseBytes);
				let payload: unknown;
				try {
					payload = JSON.parse(text);
				} catch {
					throw new SharedStoreUnavailableError('Shared store returned malformed JSON.');
				}
				if (!payload || typeof payload !== 'object' || Array.isArray(payload))
					throw new SharedStoreUnavailableError('Shared store returned a malformed response.');
				const record = payload as Record<string, unknown>;
				if ('error' in record && record.error !== undefined)
					throw new SharedStoreUnavailableError('Shared store rejected the command.');
				if (!('result' in record))
					throw new SharedStoreUnavailableError('Shared store returned a malformed response.');
				return record.result;
			})();

			try {
				return await Promise.race([operation, timeoutPromise]);
			} finally {
				if (timer !== undefined) clearTimeout(timer);
			}
		}
	};
}
