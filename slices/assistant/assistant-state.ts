import type { ChatMessage } from './contracts';

export const CONVERSATION_MESSAGE_LIMIT = 16;
export const CONVERSATION_CHARACTER_LIMIT = 32000;
export const TOOL_ARGUMENT_CHARACTER_LIMIT = 16000;
export const TOOL_REVIEW_ERROR =
	'Select a tool and enter a JSON object of at most 16,000 characters.';

export type ChatTurnKind = 'new' | 'retry';
export type RequestPhase = 'stale' | 'aborted' | 'active';
export type McpReview = {
	alias: string;
	tool: string;
	arguments: Record<string, unknown>;
};

export function requestPhase(
	session: number,
	currentSession: number,
	signal?: AbortSignal
): RequestPhase {
	if (session !== currentSession) return 'stale';
	if (signal?.aborted) return 'aborted';
	return 'active';
}

export function conversationExceeded(conversation: Pick<ChatMessage, 'content'>[]): boolean {
	return (
		conversation.length > CONVERSATION_MESSAGE_LIMIT ||
		conversation.reduce((size, message) => size + message.content.length, 0) >
			CONVERSATION_CHARACTER_LIMIT
	);
}

export function retryConversation(messages: ChatMessage[]): ChatMessage[] | null {
	let lastUser = -1;
	for (let index = messages.length - 1; index >= 0; index -= 1) {
		if (messages[index].role === 'user') {
			lastUser = index;
			break;
		}
	}
	if (lastUser < 0) return null;
	return messages.slice(0, lastUser + 1).map((message) => ({
		role: message.role,
		content: message.content
	}));
}

export function stoppedChatMessage(receivedText: boolean, kind: ChatTurnKind): string {
	return receivedText
		? 'Generation stopped. Any partial response is retained.'
		: kind === 'new'
			? 'Generation stopped. Your message is back in the composer.'
			: 'Generation stopped. You can retry the message.';
}

export interface ChatFailureResolution {
	messages?: ChatMessage[];
	prompt?: string;
	canRetry: boolean;
	chatError: string;
}

export function resolveChatFailure(input: {
	errorMessage: string;
	receivedText: boolean;
	kind: ChatTurnKind;
	previous: ChatMessage[];
	submittedPrompt?: string;
}): ChatFailureResolution {
	const { errorMessage, receivedText, kind, previous, submittedPrompt } = input;
	if (receivedText) {
		return {
			canRetry: true,
			chatError: errorMessage.includes('retained')
				? errorMessage
				: `${errorMessage} Any partial response is retained.`
		};
	}
	if (kind === 'new') {
		return {
			messages: previous,
			...(submittedPrompt !== undefined ? { prompt: submittedPrompt } : {}),
			canRetry: false,
			chatError: errorMessage.includes('composer')
				? errorMessage
				: `${errorMessage} Your message is still in the composer.`
		};
	}
	return {
		messages: [...previous],
		canRetry: true,
		chatError: errorMessage
	};
}

export type ToolReviewResult = { ok: true; review: McpReview } | { ok: false; message: string };

export function createToolReview(
	alias: string,
	selectedTool: string,
	argumentsText: string
): ToolReviewResult {
	try {
		const args: unknown = JSON.parse(argumentsText);
		if (
			!args ||
			typeof args !== 'object' ||
			Array.isArray(args) ||
			argumentsText.length > TOOL_ARGUMENT_CHARACTER_LIMIT ||
			!selectedTool
		)
			throw new Error();
		return {
			ok: true,
			review: { alias, tool: selectedTool, arguments: args as Record<string, unknown> }
		};
	} catch {
		return { ok: false, message: TOOL_REVIEW_ERROR };
	}
}

export function takeToolReview(
	review: McpReview | null,
	mcpBusy: boolean
): { approved: McpReview; nextReview: null } | null {
	if (!review || mcpBusy) return null;
	return { approved: review, nextReview: null };
}
