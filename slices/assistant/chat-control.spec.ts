import { describe, expect, it } from 'vitest';
import {
	failureMessage,
	isNearBottom,
	parseChatChunk,
	parseChatEventLine,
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
