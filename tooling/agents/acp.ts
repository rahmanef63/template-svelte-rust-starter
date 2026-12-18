// Typed Agent Client Protocol descriptors and validation only.
// This module opens no sockets, starts no processes and sends no requests.

export const ACP_SCHEMA_VERSION = 1;
export const ACP_PROTOCOL_NAME = 'acp';
export const ACP_TRANSPORTS = ['stdio', 'streamable-http'] as const;
export const ACP_MIN_TIMEOUT_MS = 50;
export const ACP_MAX_TIMEOUT_MS = 300_000;

const COMMAND_MAX = 256;
const ARG_MAX = 512;
const ARGS_MAX = 32;
const TOKEN_ENV = /^[A-Z][A-Z0-9_]{1,63}$/;
const CANCEL_METHOD = /^[a-z][A-Za-z0-9]*(?:\/[a-z][A-Za-z0-9]*)+$/;
const SAFE_COMMAND = /^[A-Za-z0-9._@/+-]+$/;
const SHELL_COMMANDS = new Set([
	'sh',
	'bash',
	'zsh',
	'dash',
	'fish',
	'ksh',
	'csh',
	'cmd',
	'cmd.exe',
	'powershell',
	'powershell.exe',
	'pwsh',
	'pwsh.exe',
	'env',
	'xargs'
]);
const MAX_ROOT_LENGTH = 256;

function hasControlChars(value: string): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}
const MAX_ROOTS = 8;

export type AcpTransportType = (typeof ACP_TRANSPORTS)[number];

export interface AcpProtocolDescriptor {
	readonly name: typeof ACP_PROTOCOL_NAME;
	readonly version: number;
}

export interface AcpStdioTransport {
	readonly type: 'stdio';
	readonly command: string;
	readonly args: readonly string[];
	readonly cwd: string;
	readonly env: Readonly<Record<string, string>>;
}

export interface AcpHttpBearerAuth {
	readonly type: 'bearer';
	readonly tokenEnv: string;
}

export interface AcpHttpNoneAuth {
	readonly type: 'none';
}

export interface AcpHttpTransport {
	readonly type: 'streamable-http';
	readonly url: string;
	readonly auth: AcpHttpBearerAuth | AcpHttpNoneAuth;
}

export type AcpTransport = AcpStdioTransport | AcpHttpTransport;

export interface AcpWorkspace {
	readonly roots: readonly string[];
}

export interface AcpCancellationPolicy {
	readonly method: string;
	readonly defaultTimeoutMs: number;
	readonly maxTimeoutMs: number;
}

export interface AcpAgentConfig {
	readonly schemaVersion: typeof ACP_SCHEMA_VERSION;
	readonly agentId: string;
	readonly protocol: AcpProtocolDescriptor;
	readonly transport: AcpTransport;
	readonly workspace: AcpWorkspace;
	readonly cancellation: AcpCancellationPolicy;
}

export class AcpConfigError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AcpConfigError';
	}
}

function fail(message: string): never {
	throw new AcpConfigError(message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function assertKeys(
	value: Record<string, unknown>,
	allowed: readonly string[],
	label: string
): void {
	for (const key of Object.keys(value)) {
		if (!allowed.includes(key)) fail(`${label} has unsupported field "${key}".`);
	}
}

function requiredRecord(value: unknown, label: string): Record<string, unknown> {
	if (!isRecord(value)) fail(`${label} must be an object.`);
	return value;
}

function boundedString(value: unknown, max: number, label: string): string {
	if (typeof value !== 'string') fail(`${label} must be a string.`);
	const trimmed = value.trim();
	if (!trimmed) fail(`${label} must not be empty.`);
	if (trimmed.length > max) fail(`${label} exceeds ${max} characters.`);
	if (hasControlChars(trimmed)) fail(`${label} contains control characters.`);
	return trimmed;
}

function parseProtocol(value: unknown): AcpProtocolDescriptor {
	const protocol = requiredRecord(value, 'protocol');
	assertKeys(protocol, ['name', 'version'], 'protocol');
	if (protocol.name !== ACP_PROTOCOL_NAME) fail('protocol.name must be "acp".');
	const version = protocol.version;
	if (typeof version !== 'number' || !Number.isInteger(version) || version < 1 || version > 1000) {
		fail('protocol.version must be an integer between 1 and 1000.');
	}
	return { name: ACP_PROTOCOL_NAME, version };
}

function parseCommand(value: unknown): string {
	const command = boundedString(value, COMMAND_MAX, 'transport.command');
	if (!SAFE_COMMAND.test(command)) {
		fail('transport.command contains shell or whitespace characters.');
	}
	if (command.startsWith('-')) fail('transport.command must not start with "-".');
	if (command.startsWith('~')) fail('transport.command must not expand a home path.');
	const base = command.split('/').pop()?.toLowerCase() ?? '';
	if (SHELL_COMMANDS.has(base)) {
		fail('transport.command must reference an agent binary, not a shell interpreter.');
	}
	return command;
}

function parseArgs(value: unknown): string[] {
	if (!Array.isArray(value)) fail('transport.args must be an array of strings.');
	if (value.length > ARGS_MAX) fail(`transport.args allows at most ${ARGS_MAX} items.`);
	return value.map((entry, index) => {
		const label = `transport.args[${index}]`;
		if (typeof entry !== 'string') fail(`${label} must be a string.`);
		if (entry.length > ARG_MAX) fail(`${label} exceeds ${ARG_MAX} characters.`);
		if (hasControlChars(entry)) fail(`${label} contains control characters.`);
		return entry;
	});
}

function parseEnv(value: unknown): Record<string, string> {
	if (value === undefined) return {};
	const env = requiredRecord(value, 'transport.env');
	if (Object.keys(env).length > 32) fail('transport.env allows at most 32 entries.');
	const result: Record<string, string> = {};
	for (const [key, entry] of Object.entries(env)) {
		if (!TOKEN_ENV.test(key)) fail('transport.env keys must be uppercase environment names.');
		if (typeof entry !== 'string' || entry.length > 1024 || hasControlChars(entry)) {
			fail(`transport.env.${key} must be a bounded non-secret string.`);
		}
		result[key] = entry;
	}
	return result;
}

function normalizeRelativePath(value: unknown, label: string): string {
	if (typeof value !== 'string') fail(`${label} must be a string.`);
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_ROOT_LENGTH) fail(`${label} must be a bounded path.`);
	if (hasControlChars(trimmed)) fail(`${label} contains control characters.`);
	if (trimmed.includes('\\')) fail(`${label} must use forward slashes.`);
	if (trimmed.startsWith('/') || trimmed.startsWith('~') || /^[A-Za-z]:/.test(trimmed)) {
		fail(`${label} must be relative to the workspace base.`);
	}
	const segments = trimmed.split('/').filter((segment) => segment.length > 0);
	if (segments.includes('..')) fail(`${label} must not traverse above the workspace base.`);
	const cleaned = segments.filter((segment) => segment !== '.' && segment !== '');
	if (cleaned.length === 0) return '.';
	return cleaned.join('/');
}

function parseWorkspace(value: unknown): {
	workspace: AcpWorkspace;
	cwd: (input: unknown) => string;
} {
	const workspace = requiredRecord(value, 'workspace');
	assertKeys(workspace, ['roots'], 'workspace');
	const roots = workspace.roots;
	if (!Array.isArray(roots) || roots.length === 0) {
		fail('workspace.roots must be a non-empty array.');
	}
	if (roots.length > MAX_ROOTS) fail(`workspace.roots allows at most ${MAX_ROOTS} entries.`);
	const normalized: string[] = [];
	for (let index = 0; index < roots.length; index += 1) {
		const root = normalizeRelativePath(roots[index], `workspace.roots[${index}]`);
		if (normalized.includes(root)) fail(`workspace.roots contains duplicate root "${root}".`);
		normalized.push(root);
	}
	function assertInside(cwd: string, label: string): string {
		const inside = normalized.some((root) => {
			if (root === '.') return true;
			return cwd === root || cwd.startsWith(`${root}/`);
		});
		if (!inside) fail(`${label} must stay inside workspace.roots.`);
		return cwd;
	}
	return {
		workspace: { roots: normalized },
		cwd(input: unknown): string {
			if (input === undefined) return normalized[0];
			if (typeof input !== 'string') fail('transport.cwd must be a string.');
			const cwd = normalizeRelativePath(input, 'transport.cwd');
			return assertInside(cwd, 'transport.cwd');
		}
	};
}

function parseStdioTransport(
	transport: Record<string, unknown>,
	cwdFor: (input: unknown) => string
): AcpStdioTransport {
	assertKeys(transport, ['type', 'command', 'args', 'cwd', 'env'], 'stdio transport');
	if (transport.shell !== undefined) fail('stdio transport does not support a shell option.');
	if (!Array.isArray(transport.args)) fail('transport.args must be an array of strings.');
	return {
		type: 'stdio',
		command: parseCommand(transport.command),
		args: parseArgs(transport.args),
		cwd: cwdFor(transport.cwd),
		env: parseEnv(transport.env)
	};
}

function parseHttpAuth(value: unknown): AcpHttpBearerAuth | AcpHttpNoneAuth {
	if (value === undefined) return { type: 'none' };
	const auth = requiredRecord(value, 'http transport.auth');
	if (auth.type === 'none') {
		assertKeys(auth, ['type'], 'http transport.auth');
		return { type: 'none' };
	}
	if (auth.type === 'bearer') {
		assertKeys(auth, ['type', 'tokenEnv'], 'http transport.auth');
		if (typeof auth.tokenEnv !== 'string' || !TOKEN_ENV.test(auth.tokenEnv)) {
			fail('http transport.auth.tokenEnv must name a private environment variable.');
		}
		return { type: 'bearer', tokenEnv: auth.tokenEnv };
	}
	fail('http transport.auth.type must be "bearer" or "none".');
}

function parseHttpUrl(value: unknown): string {
	const raw = boundedString(value, 2048, 'transport.url');
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		fail('transport.url must be a valid URL.');
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:') {
		fail('transport.url must use https, or http only on loopback.');
	}
	if (url.username || url.password) fail('transport.url must not embed credentials.');
	if (url.hash) fail('transport.url must not contain a fragment.');
	if (url.search) fail('transport.url must not contain query parameters.');
	if (!url.hostname) fail('transport.url must include a host.');
	const loopback = ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
	if (url.protocol === 'http:' && !loopback) {
		fail('transport.url must use https outside localhost.');
	}
	return url.toString();
}

function parseHttpTransport(transport: Record<string, unknown>): AcpHttpTransport {
	assertKeys(transport, ['type', 'url', 'auth'], 'streamable-http transport');
	return {
		type: 'streamable-http',
		url: parseHttpUrl(transport.url),
		auth: parseHttpAuth(transport.auth)
	};
}

export function parseAcpTransport(value: unknown, workspace?: AcpWorkspace): AcpTransport {
	const transport = requiredRecord(value, 'transport');
	if (typeof transport.type !== 'string') fail('transport.type must be a string.');
	const roots = workspace?.roots ?? ['.'];
	const cwdFor = (input: unknown): string => {
		const parsed = parseWorkspace({ roots });
		return parsed.cwd(input);
	};
	switch (transport.type) {
		case 'stdio':
			return parseStdioTransport(transport, cwdFor);
		case 'streamable-http':
			return parseHttpTransport(transport);
		default:
			fail(`Unsupported ACP transport "${transport.type}".`);
	}
}

function boundedTimeout(value: unknown, label: string): number {
	if (
		typeof value !== 'number' ||
		!Number.isInteger(value) ||
		value < ACP_MIN_TIMEOUT_MS ||
		value > ACP_MAX_TIMEOUT_MS
	) {
		fail(`${label} must be an integer between ${ACP_MIN_TIMEOUT_MS} and ${ACP_MAX_TIMEOUT_MS}.`);
	}
	return value;
}

function parseCancellation(value: unknown): AcpCancellationPolicy {
	const cancellation = requiredRecord(value, 'cancellation');
	assertKeys(cancellation, ['method', 'defaultTimeoutMs', 'maxTimeoutMs'], 'cancellation');
	if (typeof cancellation.method !== 'string' || !CANCEL_METHOD.test(cancellation.method)) {
		fail('cancellation.method must be a namespaced method such as "session/cancel".');
	}
	const defaultTimeoutMs = boundedTimeout(
		cancellation.defaultTimeoutMs,
		'cancellation.defaultTimeoutMs'
	);
	const maxTimeoutMs = boundedTimeout(cancellation.maxTimeoutMs, 'cancellation.maxTimeoutMs');
	if (defaultTimeoutMs > maxTimeoutMs) {
		fail('cancellation.defaultTimeoutMs must not exceed cancellation.maxTimeoutMs.');
	}
	return {
		method: cancellation.method,
		defaultTimeoutMs,
		maxTimeoutMs
	};
}

export function parseAcpConfig(value: unknown): AcpAgentConfig {
	const input = requiredRecord(value, 'ACP config');
	assertKeys(
		input,
		['schemaVersion', 'agentId', 'protocol', 'transport', 'workspace', 'cancellation'],
		'ACP config'
	);
	if (input.schemaVersion !== ACP_SCHEMA_VERSION) {
		fail(`ACP config schemaVersion must be ${ACP_SCHEMA_VERSION}.`);
	}
	const agentId = boundedString(input.agentId, 128, 'agentId');
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(agentId)) {
		fail('agentId must contain only letters, digits, dots, underscores and hyphens.');
	}
	const parsedWorkspace = parseWorkspace(input.workspace);
	const transportRecord = requiredRecord(input.transport, 'transport');
	let transport: AcpTransport;
	if (transportRecord.type === 'stdio') {
		transport = parseStdioTransport(transportRecord, parsedWorkspace.cwd);
	} else if (transportRecord.type === 'streamable-http') {
		transport = parseHttpTransport(transportRecord);
	} else if (typeof transportRecord.type === 'string') {
		fail(`Unsupported ACP transport "${transportRecord.type}".`);
	} else {
		fail('transport.type must be a string.');
	}
	return {
		schemaVersion: ACP_SCHEMA_VERSION,
		agentId,
		protocol: parseProtocol(input.protocol),
		transport,
		workspace: parsedWorkspace.workspace,
		cancellation: parseCancellation(input.cancellation)
	};
}

export function parseAcpConfigJson(text: string): AcpAgentConfig {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		fail('ACP config is not valid JSON.');
	}
	return parseAcpConfig(parsed);
}

export type CancellationReason = 'requested' | 'timeout' | 'disposed';

export interface CancellationEvent {
	readonly reason: CancellationReason;
	readonly method: string;
	readonly timeoutMs: number;
}

export interface CancellationHandle {
	readonly signal: AbortSignal;
	readonly cancelled: boolean;
	readonly reason: CancellationReason | null;
	cancel(): boolean;
	dispose(): void;
}

export interface CancellationOptions {
	readonly policy: AcpCancellationPolicy;
	readonly timeoutMs?: number;
	readonly onCancel?: (event: CancellationEvent) => void;
}

export function resolveCancellationTimeout(
	policy: AcpCancellationPolicy,
	timeoutMs?: number
): number {
	const effective = timeoutMs ?? policy.defaultTimeoutMs;
	if (
		typeof effective !== 'number' ||
		!Number.isInteger(effective) ||
		effective <= 0 ||
		effective > policy.maxTimeoutMs
	) {
		throw new RangeError(`timeoutMs must be an integer between 1 and ${policy.maxTimeoutMs}.`);
	}
	return effective;
}

export function createCancellationHandle(options: CancellationOptions): CancellationHandle {
	const timeoutMs = resolveCancellationTimeout(options.policy, options.timeoutMs);
	const controller = new AbortController();
	let cancelled = false;
	let reason: CancellationReason | null = null;
	let timer: ReturnType<typeof setTimeout> | null = null;

	function transition(next: CancellationReason, notify: boolean): boolean {
		if (cancelled) return false;
		cancelled = true;
		reason = next;
		if (timer !== null) {
			clearTimeout(timer);
			timer = null;
		}
		controller.abort(next);
		if (notify) {
			try {
				options.onCancel?.({ reason: next, method: options.policy.method, timeoutMs });
			} catch {
				// Cancellation notification must not make cleanup throw.
			}
		}
		return true;
	}

	timer = setTimeout(() => {
		timer = null;
		transition('timeout', true);
	}, timeoutMs);

	return {
		signal: controller.signal,
		get cancelled() {
			return cancelled;
		},
		get reason() {
			return reason;
		},
		cancel() {
			return transition('requested', true);
		},
		dispose() {
			if (!cancelled) transition('disposed', false);
			else if (timer !== null) {
				clearTimeout(timer);
				timer = null;
			}
		}
	};
}
