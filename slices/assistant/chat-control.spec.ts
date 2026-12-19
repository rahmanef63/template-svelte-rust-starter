import { describe, expect, it } from 'vitest';
import {
	failureMessage,
	isNearBottom,
	parseChatChunk,
	parseChatEventLine,
	readChatStream,
	shouldSubmitOnEnter
} from './chat-control';

function keyEvent(overrides: Partial<Parameters<typeof shouldSubmitOnEnter>[0]> = {}) {
	return {
		key: 'Enter',
		shiftKey: false,
		altKey: false,
		ctrlKey: false,
		metaKey: false,
		isComposing: false,
		keyCode: 13,
		...overrides
	};
}

describe('assistant submit key rules', () => {
	it('submits on plain Enter only', () => {
		expect(shouldSubmitOnEnter(keyEvent(), false)).toBe(true);
		expect(shouldSubmitOnEnter(keyEvent({ key: 'a' }), false)).toBe(false);
		expect(shouldSubmitOnEnter(keyEvent({ shiftKey: true }), false)).toBe(false);
		expect(shouldSubmitOnEnter(keyEvent({ altKey: true }), false)).toBe(false);
		expect(shouldSubmitOnEnter(keyEvent({ ctrlKey: true }), false)).toBe(false);
		expect(shouldSubmitOnEnter(keyEvent({ metaKey: true }), false)).toBe(false);
	});

	it('never submits while an IME composition is active', () => {
		expect(shouldSubmitOnEnter(keyEvent(), true)).toBe(false);
		expect(shouldSubmitOnEnter(keyEvent({ isComposing: true }), false)).toBe(false);
		expect(shouldSubmitOnEnter(keyEvent({ keyCode: 229 }), false)).toBe(false);
	});
});

describe('assistant NDJSON stream parsing', () => {
	it('holds partial lines until the next chunk and flushes the tail', () => {
		const first = parseChatChunk('', '{"type":"text","text":"Hel');
		expect(first.events).toEqual([]);
		expect(first.rest).toBe('{"type":"text","text":"Hel');

		const second = parseChatChunk(first.rest, 'lo"}\n{"type":"done"}');
		expect(second.events).toEqual([{ type: 'text', text: 'Hello' }]);
		expect(second.rest).toBe('{"type":"done"}');

		const flushed = parseChatChunk(second.rest, '', true);
		expect(flushed.events).toEqual([{ type: 'done' }]);
		expect(flushed.rest).toBe('');
	});

	it('skips blank lines and parses error events without trusting missing fields', () => {
		expect(parseChatChunk('', '\n  \n')).toEqual({ events: [], rest: '' });
		expect(parseChatEventLine('{"type":"error","message":"safe copy"}')).toEqual({
			type: 'error',
			message: 'safe copy'
		});
		expect(parseChatEventLine('{"type":"error"}')).toEqual({ type: 'error', message: '' });
	});

	it('rejects malformed or unknown stream events', () => {
		expect(() => parseChatEventLine('not json')).toThrow();
		expect(() => parseChatEventLine('[]')).toThrow();
		expect(() => parseChatEventLine('{"type":"text"}')).toThrow();
		expect(() => parseChatEventLine('{"type":"unknown"}')).toThrow();
		expect(() => parseChatChunk('', '{"type":"text","text":1}\n')).toThrow();
	});
});

describe('assistant failure copy and scroll threshold', () => {
	it('keeps the existing status copy for authorization and rate limits', () => {
		expect(failureMessage(401)).toContain('Sign in or enter the application access token');
		expect(failureMessage(403)).toContain('origin is not authorized');
		expect(failureMessage(429)).toBe('Too many requests. Wait a minute before trying again.');
		expect(failureMessage(503)).toContain('Server setup is incomplete');
		expect(failureMessage(500)).toContain('The request failed');
	});

	it('treats a scrolled-up transcript as detached from the bottom', () => {
		expect(isNearBottom(2000, 1200, 800)).toBe(true);
		expect(isNearBottom(2000, 1100, 800)).toBe(false);
		expect(isNearBottom(2000, 1152, 800)).toBe(true);
	});
});

function byteStream(
	chunks: Uint8Array[],
	onCancel?: () => void,
	close = true
): ReadableStream<Uint8Array> {
	return new ReadableStream<Uint8Array>({
		start(controller) {
			for (const chunk of chunks) controller.enqueue(chunk);
			if (close) controller.close();
		},
		cancel() {
			onCancel?.();
		}
	});
}

const encoder = new TextEncoder();

describe('assistant chat stream boundary', () => {
	it('decodes split UTF-8/newline chunks, flushes a partial tail and reports completion', async () => {
		const payload = encoder.encode(
			'{"type":"text","text":"Hé😀"}\n{"type":"text","text":"tail"}\n{"type":"done"}'
		);
		const chunks: Uint8Array[] = [];
		for (let offset = 0; offset < payload.length; offset += 2) {
			chunks.push(payload.slice(offset, offset + 2));
		}
		const received: string[] = [];
		const result = await readChatStream(byteStream(chunks), {
			signal: new AbortController().signal,
			isStale: () => false,
			onText: (text) => {
				received.push(text);
				return true;
			}
		});
		expect(result).toEqual({ status: 'complete', receivedText: true });
		expect(received).toEqual(['Hé😀', 'tail']);
	});

	it('reports early end, server errors and display failures without losing text state', async () => {
		const early = await readChatStream(
			byteStream([encoder.encode('{"type":"text","text":"part"}\n')]),
			{ signal: new AbortController().signal, isStale: () => false, onText: () => true }
		);
		expect(early).toEqual({ status: 'ended-early', receivedText: true });

		const serverError = await readChatStream(
			byteStream([
				encoder.encode('{"type":"text","text":"partial"}\n{"type":"error","message":"x"}\n')
			]),
			{ signal: new AbortController().signal, isStale: () => false, onText: () => true }
		);
		expect(serverError).toEqual({ status: 'server-error', receivedText: true });

		const displayError = await readChatStream(
			byteStream([encoder.encode('{"type":"text","text":"lost"}\n')]),
			{ signal: new AbortController().signal, isStale: () => false, onText: () => false }
		);
		expect(displayError).toEqual({ status: 'display-error', receivedText: false });
	});

	it('fails parse errors and cancels/releases the reader', async () => {
		let cancelled = 0;
		const stream = byteStream(
			[encoder.encode('not json\n')],
			() => {
				cancelled += 1;
			},
			false
		);
		const result = await readChatStream(stream, {
			signal: new AbortController().signal,
			isStale: () => false,
			onText: () => true
		});
		expect(result).toEqual({ status: 'parse-error', receivedText: false });
		expect(cancelled).toBe(1);
		expect(stream.locked).toBe(false);
	});

	it('handles abort, stale identity and malformed trailing bytes', async () => {
		const stale = await readChatStream(byteStream([encoder.encode('{"type":"done"}\n')]), {
			signal: new AbortController().signal,
			isStale: () => true,
			onText: () => true
		});
		expect(stale).toEqual({ status: 'stale', receivedText: false });

		const abortController = new AbortController();
		let received = '';
		const aborted = await readChatStream(
			byteStream([encoder.encode('{"type":"text","text":"partial"}\n')]),
			{
				signal: abortController.signal,
				isStale: () => false,
				onText: (text) => {
					received += text;
					abortController.abort();
					return true;
				}
			}
		);
		expect(aborted).toEqual({ status: 'aborted', receivedText: true });
		expect(received).toBe('partial');

		const trailing = await readChatStream(
			byteStream([encoder.encode('{"type":"text","text":"ok"}\n')]),
			{ signal: new AbortController().signal, isStale: () => false, onText: () => true }
		);
		expect(trailing.status).toBe('ended-early');

		const malformedTail = await readChatStream(
			byteStream([encoder.encode('{"type":"text","text":"ok"}\n{bad')]),
			{ signal: new AbortController().signal, isStale: () => false, onText: () => true }
		);
		expect(malformedTail).toEqual({ status: 'parse-error', receivedText: true });
	});

	it('propagates reader failures after delivering text and releases the reader', async () => {
		let text = '';
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(encoder.encode('{"type":"text","text":"partial"}\n'));
			},
			pull(controller) {
				controller.error(new Error('network dropped'));
			}
		});
		await expect(
			readChatStream(stream, {
				signal: new AbortController().signal,
				isStale: () => false,
				onText: (chunk) => {
					text += chunk;
					return true;
				}
			})
		).rejects.toThrow('network dropped');
		expect(text).toBe('partial');
		expect(stream.locked).toBe(false);
	});
});
