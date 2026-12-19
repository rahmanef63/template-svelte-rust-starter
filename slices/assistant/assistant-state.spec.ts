import { describe, expect, it } from 'vitest';
import {
	conversationExceeded,
	createToolReview,
	requestPhase,
	resolveChatFailure,
	retryConversation,
	stoppedChatMessage,
	takeToolReview,
	TOOL_REVIEW_ERROR,
	type McpReview
} from './assistant-state';

describe('assistant conversation state helpers', () => {
	it('enforces the message and character limits used before sending', () => {
		expect(conversationExceeded(Array.from({ length: 16 }, () => ({ content: 'x' })))).toBe(false);
		expect(conversationExceeded(Array.from({ length: 17 }, () => ({ content: 'x' })))).toBe(true);
		expect(conversationExceeded([{ content: 'x'.repeat(32000) }])).toBe(false);
		expect(conversationExceeded([{ content: 'x'.repeat(32001) }])).toBe(true);
	});

	it('rebuilds retry input through the last user turn without reusing objects', () => {
		const messages = [
			{ role: 'user' as const, content: 'first' },
			{ role: 'assistant' as const, content: 'partial answer' }
		];
		const retry = retryConversation(messages);
		expect(retry).toEqual([{ role: 'user', content: 'first' }]);
		expect(retry?.[0]).not.toBe(messages[0]);
		expect(retryConversation([{ role: 'assistant', content: 'orphan' }])).toBeNull();
	});

	it('classifies stale generations before aborted signals', () => {
		const controller = new AbortController();
		expect(requestPhase(3, 3)).toBe('active');
		expect(requestPhase(2, 3)).toBe('stale');
		controller.abort();
		expect(requestPhase(3, 3, controller.signal)).toBe('aborted');
		expect(requestPhase(2, 3, controller.signal)).toBe('stale');
	});
});

describe('assistant chat failure and stop copy', () => {
	it('keeps stop copy specific to partial, new and retry turns', () => {
		expect(stoppedChatMessage(true, 'new')).toBe(
			'Generation stopped. Any partial response is retained.'
		);
		expect(stoppedChatMessage(true, 'retry')).toBe(
			'Generation stopped. Any partial response is retained.'
		);
		expect(stoppedChatMessage(false, 'new')).toBe(
			'Generation stopped. Your message is back in the composer.'
		);
		expect(stoppedChatMessage(false, 'retry')).toBe(
			'Generation stopped. You can retry the message.'
		);
	});

	it('retains partial responses and appends the retention suffix only once', () => {
		const partial = resolveChatFailure({
			errorMessage: 'Generation failed.',
			receivedText: true,
			kind: 'new',
			previous: []
		});
		expect(partial).toEqual({
			canRetry: true,
			chatError: 'Generation failed. Any partial response is retained.'
		});
		const retained = resolveChatFailure({
			errorMessage: 'The response ended early. Your partial response is retained.',
			receivedText: true,
			kind: 'retry',
			previous: []
		});
		expect(retained.chatError).toBe('The response ended early. Your partial response is retained.');
	});

	it('restores the composer after an empty new turn and retries after an empty retry', () => {
		const previous = [
			{ role: 'user' as const, content: 'earlier' },
			{ role: 'assistant' as const, content: 'reply' }
		];
		const fresh = resolveChatFailure({
			errorMessage: 'The network request failed.',
			receivedText: false,
			kind: 'new',
			previous,
			submittedPrompt: 'kept draft'
		});
		expect(fresh).toEqual({
			messages: previous,
			prompt: 'kept draft',
			canRetry: false,
			chatError: 'The network request failed. Your message is still in the composer.'
		});
		const composerCopy = resolveChatFailure({
			errorMessage: 'You are offline. Your message is still in the composer.',
			receivedText: false,
			kind: 'new',
			previous: [],
			submittedPrompt: 'offline draft'
		});
		expect(composerCopy.chatError).toBe('You are offline. Your message is still in the composer.');
		const retried = resolveChatFailure({
			errorMessage: 'Generation failed.',
			receivedText: false,
			kind: 'retry',
			previous
		});
		expect(retried).toEqual({
			messages: previous,
			canRetry: true,
			chatError: 'Generation failed.'
		});
		expect(retried.messages).not.toBe(previous);
	});
});

describe('assistant MCP review approval state', () => {
	const validReview: McpReview = {
		alias: 'fixture-service',
		tool: 'fixture_tool',
		arguments: { text: 'Approved fixture' }
	};

	it('snapshots a valid JSON object and rejects invalid or oversized reviews', () => {
		expect(
			createToolReview('fixture-service', 'fixture_tool', '{"text":"Approved fixture"}')
		).toEqual({ ok: true, review: validReview });
		expect(createToolReview('fixture-service', '', '{}')).toEqual({
			ok: false,
			message: TOOL_REVIEW_ERROR
		});
		expect(createToolReview('fixture-service', 'fixture_tool', '[]')).toEqual({
			ok: false,
			message: TOOL_REVIEW_ERROR
		});
		expect(createToolReview('fixture-service', 'fixture_tool', 'null')).toEqual({
			ok: false,
			message: TOOL_REVIEW_ERROR
		});
		expect(createToolReview('fixture-service', 'fixture_tool', '{bad')).toEqual({
			ok: false,
			message: TOOL_REVIEW_ERROR
		});
		expect(
			createToolReview('fixture-service', 'fixture_tool', `{"text":"${'x'.repeat(16000)}"}`)
		).toEqual({ ok: false, message: TOOL_REVIEW_ERROR });
	});

	it('consumes a confirmation once and ignores cancelled or busy approvals', () => {
		const first = takeToolReview(validReview, false);
		expect(first).toEqual({ approved: validReview, nextReview: null });
		expect(takeToolReview(first?.nextReview ?? null, false)).toBeNull();
		expect(takeToolReview(null, false)).toBeNull();
		expect(takeToolReview(validReview, true)).toBeNull();
	});
});
