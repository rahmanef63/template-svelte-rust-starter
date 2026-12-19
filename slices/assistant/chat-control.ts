import type { ChatEvent } from './contracts';

export type SubmitKeyEvent = Pick<
	KeyboardEvent,
	'key' | 'shiftKey' | 'altKey' | 'ctrlKey' | 'metaKey' | 'isComposing' | 'keyCode'
>;

export function shouldSubmitOnEnter(event: SubmitKeyEvent, composing: boolean): boolean {
	return (
		event.key === 'Enter' &&
		!event.shiftKey &&
		!event.altKey &&
		!event.ctrlKey &&
		!event.metaKey &&
		!composing &&
		!event.isComposing &&
		event.keyCode !== 229
	);
}

export function failureMessage(status: number): string {
	if (status === 401)
		return 'Sign in or enter the application access token, then check setup again.';
	if (status === 403) return 'The application origin is not authorized. Check server setup.';
	if (status === 429) return 'Too many requests. Wait a minute before trying again.';
	if (status === 503) return 'Server setup is incomplete. Check the private configuration.';
	return 'The request failed. Check your inputs, credentials and configured limits.';
}

export function parseChatEventLine(line: string): ChatEvent | null {
	if (!line.trim()) return null;
	const parsed: unknown = JSON.parse(line);
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
		throw new Error('Invalid chat event');
	const record = parsed as Record<string, unknown>;
	if (record.type === 'text') {
		if (typeof record.text !== 'string') throw new Error('Invalid chat event');
		return { type: 'text', text: record.text };
	}
	if (record.type === 'error') {
		return { type: 'error', message: typeof record.message === 'string' ? record.message : '' };
	}
	if (record.type === 'done') return { type: 'done' };
	throw new Error('Invalid chat event');
}

export function parseChatChunk(
	buffer: string,
	chunk: string,
	flush = false
): { events: ChatEvent[]; rest: string } {
	const lines = (buffer + chunk).split('\n');
	const rest = flush ? '' : (lines.pop() ?? '');
	const events: ChatEvent[] = [];
	for (const line of lines) {
		const event = parseChatEventLine(line);
		if (event) events.push(event);
	}
	return { events, rest };
}

export function isNearBottom(
	scrollHeight: number,
	scrollTop: number,
	clientHeight: number,
	threshold = 48
): boolean {
	return scrollHeight - scrollTop - clientHeight <= threshold;
}

export type ChatStreamStatus =
	| 'stale'
	| 'aborted'
	| 'complete'
	| 'ended-early'
	| 'server-error'
	| 'parse-error'
	| 'display-error';

export interface ChatStreamResult {
	status: ChatStreamStatus;
	receivedText: boolean;
}

export interface ChatStreamCallbacks {
	signal: AbortSignal;
	isStale: () => boolean;
	/** Appends one text event to the transcript; false stops on a display failure. */
	onText: (text: string) => boolean;
}

/**
 * Consumes an NDJSON chat response with split UTF-8/newline safety and always
 * cancels/releases the reader. Callers own transcript state and final copy.
 */
export async function readChatStream(
	body: ReadableStream<Uint8Array>,
	callbacks: ChatStreamCallbacks
): Promise<ChatStreamResult> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = '';
	let receivedText = false;
	let done = false;
	const check = (): 'stale' | 'aborted' | null => {
		if (callbacks.isStale()) return 'stale';
		if (callbacks.signal.aborted) return 'aborted';
		return null;
	};
	const apply = (events: ChatEvent[]): 'ok' | 'server-error' | 'display-error' => {
		for (const part of events) {
			if (part.type === 'error') return 'server-error';
			if (part.type === 'done') {
				done = true;
				continue;
			}
			if (!part.text) continue;
			if (!callbacks.onText(part.text)) return 'display-error';
			receivedText = true;
		}
		return 'ok';
	};
	try {
		while (true) {
			const { done: streamDone, value } = await reader.read();
			const state = check();
			if (state) return { status: state, receivedText };
			if (streamDone) break;
			const textChunk = decoder.decode(value, { stream: true });
			let parsed: { events: ChatEvent[]; rest: string };
			try {
				parsed = parseChatChunk(buffer, textChunk);
			} catch {
				return { status: 'parse-error', receivedText };
			}
			buffer = parsed.rest;
			const applied = apply(parsed.events);
			if (applied !== 'ok') return { status: applied, receivedText };
		}
		const tail = decoder.decode();
		if (tail || buffer) {
			let parsed: { events: ChatEvent[]; rest: string };
			try {
				parsed = parseChatChunk(buffer, tail, true);
			} catch {
				return { status: 'parse-error', receivedText };
			}
			buffer = parsed.rest;
			const applied = apply(parsed.events);
			if (applied !== 'ok') return { status: applied, receivedText };
		}
		return { status: done ? 'complete' : 'ended-early', receivedText };
	} finally {
		await reader.cancel().catch(() => undefined);
		reader.releaseLock();
	}
}
