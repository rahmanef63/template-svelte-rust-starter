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
