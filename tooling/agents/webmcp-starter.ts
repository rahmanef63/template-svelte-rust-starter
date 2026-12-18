// Experimental WebMCP starter metadata bridge. Dependency-free and opt-in.
// No sockets, storage, cookies or DOM mutations. The host page owns the flag.

export const STARTER_WEBMCP_TOOL_NAME = 'starter_metadata';
export const STARTER_WEBMCP_ENABLED_FLAG = 'PUBLIC_WEBMCP_ENABLED';

const NAME_MAX = 120;
const VERSION_MAX = 64;
const DESCRIPTION_MAX = 500;

function hasControlChars(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

export interface StarterMetadata {
	readonly name: string;
	readonly version: string;
	readonly description: string;
}

export interface WebMcpToolAnnotations {
	readonly readOnlyHint: true;
	readonly destructiveHint: false;
	readonly idempotentHint: true;
	readonly openWorldHint: false;
}

export interface WebMcpToolResult {
	readonly content: readonly { readonly type: 'text'; readonly text: string }[];
	readonly isError?: boolean;
}

export interface WebMcpToolDescriptor {
	readonly name: string;
	readonly description: string;
	readonly inputSchema: {
		readonly type: 'object';
		readonly properties: Readonly<Record<string, never>>;
		readonly additionalProperties: false;
	};
	readonly annotations: WebMcpToolAnnotations;
	execute(input?: unknown): WebMcpToolResult | Promise<WebMcpToolResult>;
}

export type WebMcpUnregister = () => void;

export interface WebMcpRegistrationResult {
	readonly unregister?: WebMcpUnregister;
	readonly dispose?: WebMcpUnregister;
}

export type WebMcpRegisterTool = (
	tool: WebMcpToolDescriptor
) => void | WebMcpUnregister | WebMcpRegistrationResult;

export interface WebMcpModelContextLike {
	readonly registerTool?: WebMcpRegisterTool;
	readonly unregisterTool?: (name: string) => void;
}

export interface WebMcpCapabilities {
	readonly supported: boolean;
	readonly surface: 'navigator.modelContext.registerTool' | null;
	readonly hasUnregisterTool: boolean;
}

export type StarterWebMcpStatus =
	'disabled' | 'unsupported' | 'invalid-metadata' | 'registered' | 'failed';

export interface StarterWebMcpHandle {
	readonly status: StarterWebMcpStatus;
	readonly toolName: typeof STARTER_WEBMCP_TOOL_NAME | null;
	dispose(): void;
}

export interface RegisterStarterWebMcpOptions {
	readonly enabled: boolean;
	readonly metadata: unknown;
	/** Injected navigator-like bridge. Defaults to globalThis.navigator when omitted. */
	readonly bridge?: unknown;
	readonly onError?: (error: unknown) => void;
}

function globalNavigator(): unknown {
	const scope = globalThis as { navigator?: unknown };
	return scope.navigator;
}

function readModelContext(bridge: unknown): WebMcpModelContextLike | null {
	if (!bridge || typeof bridge !== 'object') return null;
	const context = (bridge as { modelContext?: unknown }).modelContext;
	if (!context || typeof context !== 'object') return null;
	return context as WebMcpModelContextLike;
}

export function detectWebMcp(bridge?: unknown): WebMcpCapabilities {
	const context = readModelContext(bridge === undefined ? globalNavigator() : bridge);
	if (!context || typeof context.registerTool !== 'function') {
		return { supported: false, surface: null, hasUnregisterTool: false };
	}
	return {
		supported: true,
		surface: 'navigator.modelContext.registerTool',
		hasUnregisterTool: typeof context.unregisterTool === 'function'
	};
}

function cleanText(value: unknown, max: number): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > max || hasControlChars(trimmed)) return null;
	return trimmed;
}

/** Whitelists only the three public fields so extra injected data cannot leak. */
export function toPublicStarterMetadata(input: unknown): StarterMetadata | null {
	if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
	const source = input as Record<string, unknown>;
	const name = cleanText(source.name, NAME_MAX);
	const version = cleanText(source.version, VERSION_MAX);
	const description = cleanText(source.description, DESCRIPTION_MAX);
	if (!name || !version || !description) return null;
	return { name, version, description };
}

function createTool(metadata: StarterMetadata): WebMcpToolDescriptor {
	const snapshot = JSON.stringify(metadata);
	return {
		name: STARTER_WEBMCP_TOOL_NAME,
		description: `Read-only metadata for ${metadata.name}.`,
		inputSchema: {
			type: 'object',
			properties: {},
			additionalProperties: false
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		},
		execute() {
			return {
				content: [{ type: 'text', text: snapshot }],
				isError: false
			};
		}
	};
}

function resolveUnregister(
	context: WebMcpModelContextLike,
	result: void | WebMcpUnregister | WebMcpRegistrationResult
): WebMcpUnregister | null {
	if (typeof result === 'function') return result;
	if (result && typeof result === 'object') {
		if (typeof result.unregister === 'function') return () => result.unregister?.();
		if (typeof result.dispose === 'function') return () => result.dispose?.();
	}
	if (typeof context.unregisterTool === 'function') {
		return () => context.unregisterTool?.(STARTER_WEBMCP_TOOL_NAME);
	}
	return null;
}

export function registerStarterWebMcp(options: RegisterStarterWebMcpOptions): StarterWebMcpHandle {
	const noop = (): void => {};
	if (!options.enabled) {
		return { status: 'disabled', toolName: null, dispose: noop };
	}
	const target = options.bridge === undefined ? globalNavigator() : options.bridge;
	const capabilities = detectWebMcp(target);
	const context = readModelContext(target);
	if (!capabilities.supported || !context) {
		return { status: 'unsupported', toolName: null, dispose: noop };
	}
	const metadata = toPublicStarterMetadata(options.metadata);
	if (!metadata) {
		return { status: 'invalid-metadata', toolName: null, dispose: noop };
	}
	let unregister: WebMcpUnregister | null = null;
	try {
		const result = context.registerTool!(createTool(metadata));
		unregister = resolveUnregister(context, result);
	} catch (error) {
		options.onError?.(error);
		return { status: 'failed', toolName: null, dispose: noop };
	}
	let disposed = false;
	return {
		status: 'registered',
		toolName: STARTER_WEBMCP_TOOL_NAME,
		dispose() {
			if (disposed) return;
			disposed = true;
			try {
				unregister?.();
			} catch (error) {
				options.onError?.(error);
			}
		}
	};
}
