import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	ACP_MAX_TIMEOUT_MS,
	ACP_MIN_TIMEOUT_MS,
	AcpConfigError,
	createCancellationHandle,
	parseAcpConfig,
	parseAcpConfigJson,
	parseAcpTransport,
	resolveCancellationTimeout,
	type AcpCancellationPolicy,
	type AcpTransport
} from '../tooling/agents/acp.ts';
import {
	STARTER_WEBMCP_TOOL_NAME,
	detectWebMcp,
	registerStarterWebMcp,
	toPublicStarterMetadata,
	type WebMcpModelContextLike,
	type WebMcpToolDescriptor,
	type WebMcpToolResult
} from '../tooling/agents/webmcp-starter.ts';

const repoRoot = process.cwd();
const metadata = {
	name: 'Svelte Rust Starter',
	version: '1.0.0',
	description: 'Starter metadata for a synthetic test.'
};

type RegisterMode = 'void' | 'function' | 'object' | 'none';

interface SyntheticBridge {
	bridge: { modelContext: WebMcpModelContextLike };
	tools: Map<string, WebMcpToolDescriptor>;
	registerCalls: WebMcpToolDescriptor[];
	unregisterCalls: string[];
	disposed: { count: number };
}

function createBridge(
	options: { mode?: RegisterMode; throwRegister?: boolean; throwCleanup?: boolean } = {}
): SyntheticBridge {
	const mode = options.mode ?? 'void';
	const tools = new Map<string, WebMcpToolDescriptor>();
	const registerCalls: WebMcpToolDescriptor[] = [];
	const unregisterCalls: string[] = [];
	const disposed = { count: 0 };
	const remove = (name: string): void => {
		unregisterCalls.push(name);
		if (options.throwCleanup) throw new Error('cleanup failed');
		tools.delete(name);
	};
	const modelContext: WebMcpModelContextLike = {
		registerTool(tool) {
			registerCalls.push(tool);
			if (options.throwRegister) throw new Error('register failed');
			if (mode === 'none') return;
			tools.set(tool.name, tool);
			if (mode === 'function') return () => remove(tool.name);
			if (mode === 'object') {
				return {
					dispose() {
						disposed.count += 1;
						remove(tool.name);
					}
				};
			}
		}
	};
	if (mode === 'void' || options.throwCleanup) {
		Object.assign(modelContext, {
			unregisterTool(name: string) {
				remove(name);
			}
		});
	}
	return { bridge: { modelContext }, tools, registerCalls, unregisterCalls, disposed };
}

function readJson(relativePath: string): unknown {
	return JSON.parse(readFileSync(resolve(repoRoot, relativePath), 'utf8')) as unknown;
}

function readText(relativePath: string): string {
	return readFileSync(resolve(repoRoot, relativePath), 'utf8');
}

function stdioInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		schemaVersion: 1,
		agentId: 'fixture-agent',
		protocol: { name: 'acp', version: 2 },
		transport: {
			type: 'stdio',
			command: '/usr/local/bin/example-agent',
			args: ['--acp'],
			cwd: './packages/app/',
			env: { ACP_LOG_LEVEL: 'info' }
		},
		workspace: { roots: ['./packages/app/', 'packages/lib'] },
		cancellation: { method: 'session/cancel', defaultTimeoutMs: 1000, maxTimeoutMs: 5000 },
		...overrides
	};
}

function withTransport(transport: unknown): Record<string, unknown> {
	return stdioInput({ transport });
}

describe('WebMCP starter metadata bridge', () => {
	test('registers one read-only action only when enabled and supported', () => {
		const bridge = createBridge();
		const handle = registerStarterWebMcp({ enabled: true, metadata, bridge: bridge.bridge });

		expect(handle.status).toBe('registered');
		expect(handle.toolName).toBe(STARTER_WEBMCP_TOOL_NAME);
		expect(bridge.registerCalls).toHaveLength(1);
		expect(bridge.tools.size).toBe(1);
		const tool = bridge.registerCalls[0];
		expect(tool.name).toBe(STARTER_WEBMCP_TOOL_NAME);
		expect(tool.description).toContain(metadata.name);
		expect(tool.inputSchema).toEqual({
			type: 'object',
			properties: {},
			additionalProperties: false
		});
		expect(tool.annotations).toEqual({
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false
		});
		handle.dispose();
	});

	test('is disabled by default and leaves supported bridges untouched', () => {
		const bridge = createBridge();
		const handle = registerStarterWebMcp({ enabled: false, metadata, bridge: bridge.bridge });
		expect(handle.status).toBe('disabled');
		expect(handle.toolName).toBeNull();
		expect(bridge.registerCalls).toHaveLength(0);
		expect(bridge.tools.size).toBe(0);
		expect(() => handle.dispose()).not.toThrow();
		expect(() => handle.dispose()).not.toThrow();
	});

	test('exposes only whitelisted safe metadata and ignores action input', async () => {
		const bridge = createBridge();
		const injected = {
			...metadata,
			token: 'synthetic-secret-value',
			env: { MCP_SERVER_TOKEN: 'synthetic-secret-value' },
			nested: { secret: 'synthetic-secret-value' }
		};
		const handle = registerStarterWebMcp({
			enabled: true,
			metadata: injected,
			bridge: bridge.bridge
		});
		expect(handle.status).toBe('registered');
		const tool = bridge.registerCalls[0];
		const result = (await tool.execute({
			ignored: 'argument',
			token: 'secret'
		})) as WebMcpToolResult;
		expect(result.isError).toBe(false);
		expect(result.content).toHaveLength(1);
		const text = result.content[0].text;
		expect(text).not.toContain('synthetic-secret-value');
		expect(JSON.parse(text)).toEqual(metadata);
		expect(Object.keys(JSON.parse(text) as Record<string, unknown>).sort()).toEqual([
			'description',
			'name',
			'version'
		]);
		expect(bridge.tools.size).toBe(1);
		handle.dispose();
	});

	test('cleanup removes the registration through unregisterTool, returned function or returned object', () => {
		const viaMethod = createBridge({ mode: 'void' });
		const methodHandle = registerStarterWebMcp({
			enabled: true,
			metadata,
			bridge: viaMethod.bridge
		});
		expect(viaMethod.tools.has(STARTER_WEBMCP_TOOL_NAME)).toBe(true);
		methodHandle.dispose();
		methodHandle.dispose();
		expect(viaMethod.tools.size).toBe(0);
		expect(viaMethod.unregisterCalls).toEqual([STARTER_WEBMCP_TOOL_NAME]);

		const viaFunction = createBridge({ mode: 'function' });
		const functionHandle = registerStarterWebMcp({
			enabled: true,
			metadata,
			bridge: viaFunction.bridge
		});
		expect(viaFunction.tools.size).toBe(1);
		functionHandle.dispose();
		functionHandle.dispose();
		expect(viaFunction.tools.size).toBe(0);
		expect(viaFunction.unregisterCalls).toEqual([STARTER_WEBMCP_TOOL_NAME]);

		const viaObject = createBridge({ mode: 'object' });
		const objectHandle = registerStarterWebMcp({
			enabled: true,
			metadata,
			bridge: viaObject.bridge
		});
		expect(viaObject.tools.size).toBe(1);
		objectHandle.dispose();
		objectHandle.dispose();
		expect(viaObject.tools.size).toBe(0);
		expect(viaObject.disposed.count).toBe(1);
	});

	test('falls back cleanly when unsupported, missing, invalid or throwing', () => {
		expect(detectWebMcp(null)).toEqual({
			supported: false,
			surface: null,
			hasUnregisterTool: false
		});
		expect(detectWebMcp({})).toEqual({
			supported: false,
			surface: null,
			hasUnregisterTool: false
		});
		expect(detectWebMcp({ modelContext: { unregisterTool() {} } }).supported).toBe(false);
		expect(detectWebMcp(createBridge().bridge)).toEqual({
			supported: true,
			surface: 'navigator.modelContext.registerTool',
			hasUnregisterTool: true
		});

		const unsupported = registerStarterWebMcp({
			enabled: true,
			metadata,
			bridge: { modelContext: { unregisterTool() {} } }
		});
		expect(unsupported.status).toBe('unsupported');
		expect(unsupported.toolName).toBeNull();
		expect(() => unsupported.dispose()).not.toThrow();

		const noBridge = registerStarterWebMcp({ enabled: true, metadata, bridge: null });
		expect(noBridge.status).toBe('unsupported');

		const missingContext = registerStarterWebMcp({ enabled: true, metadata, bridge: {} });
		expect(missingContext.status).toBe('unsupported');

		const globalFallback = registerStarterWebMcp({ enabled: true, metadata });
		expect(globalFallback.status).not.toBe('registered');
		expect(() => globalFallback.dispose()).not.toThrow();

		const errors: unknown[] = [];
		const throwing = createBridge({ throwRegister: true });
		const failed = registerStarterWebMcp({
			enabled: true,
			metadata,
			bridge: throwing.bridge,
			onError: (error) => errors.push(error)
		});
		expect(failed.status).toBe('failed');
		expect(failed.toolName).toBeNull();
		expect(errors).toHaveLength(1);
		expect(() => failed.dispose()).not.toThrow();
	});

	test('rejects invalid injected metadata and reports cleanup errors without throwing', () => {
		expect(toPublicStarterMetadata(null)).toBeNull();
		expect(toPublicStarterMetadata({ name: '', version: '1', description: 'x' })).toBeNull();
		expect(toPublicStarterMetadata({ ...metadata, name: 'x'.repeat(121) })).toBeNull();
		expect(toPublicStarterMetadata({ ...metadata, version: '1\n2' })).toBeNull();
		expect(toPublicStarterMetadata({ ...metadata, description: 'x'.repeat(501) })).toBeNull();
		expect(toPublicStarterMetadata(metadata)).toEqual(metadata);

		const bridge = createBridge();
		const invalid = registerStarterWebMcp({
			enabled: true,
			metadata: { name: 'Only name' },
			bridge: bridge.bridge
		});
		expect(invalid.status).toBe('invalid-metadata');
		expect(bridge.registerCalls).toHaveLength(0);

		const errors: unknown[] = [];
		const failingCleanup = createBridge({ throwCleanup: true });
		const handle = registerStarterWebMcp({
			enabled: true,
			metadata,
			bridge: failingCleanup.bridge,
			onError: (error) => errors.push(error)
		});
		expect(handle.status).toBe('registered');
		expect(() => handle.dispose()).not.toThrow();
		expect(errors).toHaveLength(1);
		expect(() => handle.dispose()).not.toThrow();
		expect(errors).toHaveLength(1);
	});
});

describe('ACP transport descriptors and validation', () => {
	test('accepts valid stdio and Streamable HTTP descriptors with normalized workspace roots', () => {
		const stdio = parseAcpConfig(stdioInput());
		expect(stdio.schemaVersion).toBe(1);
		expect(stdio.protocol).toEqual({ name: 'acp', version: 2 });
		expect(stdio.workspace.roots).toEqual(['packages/app', 'packages/lib']);
		expect(stdio.transport).toEqual({
			type: 'stdio',
			command: '/usr/local/bin/example-agent',
			args: ['--acp'],
			cwd: 'packages/app',
			env: { ACP_LOG_LEVEL: 'info' }
		});

		const httpConfig = parseAcpConfig(
			stdioInput({
				transport: {
					type: 'streamable-http',
					url: 'https://acp.agent.example/acp',
					auth: { type: 'bearer', tokenEnv: 'ACP_AGENT_TOKEN' }
				},
				workspace: { roots: ['.'] }
			})
		);
		expect(httpConfig.transport).toEqual({
			type: 'streamable-http',
			url: 'https://acp.agent.example/acp',
			auth: { type: 'bearer', tokenEnv: 'ACP_AGENT_TOKEN' }
		});
		expect(httpConfig.workspace.roots).toEqual(['.']);

		const loopback = parseAcpConfig(
			stdioInput({
				transport: {
					type: 'streamable-http',
					url: 'http://127.0.0.1:8787/acp',
					auth: { type: 'none' }
				},
				workspace: { roots: ['.'] }
			})
		);
		expect(loopback.transport).toEqual({
			type: 'streamable-http',
			url: 'http://127.0.0.1:8787/acp',
			auth: { type: 'none' }
		});

		const localhost = parseAcpTransport(
			{ type: 'streamable-http', url: 'http://localhost:8787/acp' },
			{ roots: ['.'] }
		) as AcpTransport;
		expect(localhost).toEqual({
			type: 'streamable-http',
			url: 'http://localhost:8787/acp',
			auth: { type: 'none' }
		});
	});

	test('rejects unsafe stdio commands, shell options and malformed args', () => {
		const valid = stdioInput().transport as Record<string, unknown>;
		const cases: unknown[] = [
			{ ...valid, command: 'example-agent; rm -rf /' },
			{ ...valid, command: 'example-agent && curl https://evil.example' },
			{ ...valid, command: '$(whoami)' },
			{ ...valid, command: 'example-agent --flag' },
			{ ...valid, command: '-rf' },
			{ ...valid, command: 'bash' },
			{ ...valid, command: '/bin/sh' },
			{ ...valid, command: 'pwsh.exe' },
			{ ...valid, command: '~/bin/agent' },
			{ ...valid, command: '' },
			{ ...valid, args: '--acp --danger' },
			{ ...valid, args: ['--acp', 42] },
			{ ...valid, args: ['--acp\nrm'] },
			{ ...valid, args: new Array(33).fill('--x') },
			{ ...valid, shell: true },
			{ ...valid, command: 'example-agent', cwd: '../outside' },
			{ ...valid, command: 'example-agent', cwd: '/tmp' },
			{ ...valid, env: { lower_case: 'value' } },
			{ ...valid, env: { ACP_TOKEN: 'value\ninjected' } },
			{ ...valid, type: 'stdio ' }
		];
		for (const transport of cases) {
			expect(() => parseAcpConfig(withTransport(transport))).toThrow(AcpConfigError);
		}
	});

	test('rejects unknown transports and unsafe HTTP URLs or auth shapes', () => {
		const unknown = withTransport({ type: 'websocket', url: 'wss://agent.example/acp' });
		expect(() => parseAcpConfig(unknown)).toThrow(AcpConfigError);
		expect(() =>
			parseAcpConfig(withTransport({ type: 'sse', url: 'https://agent.example' }))
		).toThrow(AcpConfigError);

		const invalidTransports: unknown[] = [
			{ type: 'streamable-http', url: 'http://agent.example.com/acp' },
			{ type: 'streamable-http', url: 'file:///etc/passwd' },
			{ type: 'streamable-http', url: 'javascript:alert(1)' },
			{ type: 'streamable-http', url: 'https://user:pass@agent.example/acp' },
			{ type: 'streamable-http', url: 'https://agent.example/acp#fragment' },
			{ type: 'streamable-http', url: 'https://agent.example/acp?token=123' },
			{ type: 'streamable-http', url: 'not a url' },
			{ type: 'streamable-http', url: '' },
			{
				type: 'streamable-http',
				url: 'https://agent.example/acp',
				auth: { type: 'bearer', token: 'literal-secret' }
			},
			{
				type: 'streamable-http',
				url: 'https://agent.example/acp',
				auth: { type: 'bearer', tokenEnv: 'lowercase_env' }
			},
			{
				type: 'streamable-http',
				url: 'https://agent.example/acp',
				auth: { type: 'basic', tokenEnv: 'ACP_AGENT_TOKEN' }
			}
		];
		for (const transport of invalidTransports) {
			expect(() => parseAcpConfig(withTransport(transport))).toThrow(AcpConfigError);
		}
	});

	test('rejects non-workspace paths, protocol mistakes and bad cancellation policies', () => {
		const badWorkspaceCases: unknown[] = [
			{ roots: [] },
			{ roots: ['/etc'] },
			{ roots: ['../outside'] },
			{ roots: ['packages/../../etc'] },
			{ roots: ['packages\\app'] },
			{ roots: ['packages/app', './packages/app'] },
			{ roots: ['C:/workspace'] },
			{ roots: ['~/.ssh'] },
			{ roots: ['packages/app'], cwd: 'packages/lib' }
		];
		for (const workspace of badWorkspaceCases) {
			const transport = { ...(stdioInput().transport as Record<string, unknown>) };
			if (
				Array.isArray((workspace as { roots?: unknown }).roots) &&
				'cwd' in (workspace as object)
			) {
				transport.cwd = (workspace as { cwd: string }).cwd;
			}
			const rootOnly = { roots: (workspace as { roots: unknown }).roots };
			expect(() => parseAcpConfig(stdioInput({ workspace: rootOnly, transport }))).toThrow(
				AcpConfigError
			);
		}

		const badProtocols: unknown[] = [
			{ name: 'acp', version: 0 },
			{ name: 'acp', version: 1.5 },
			{ name: 'acp', version: '1' },
			{ name: 'other', version: 1 },
			{ version: 1 }
		];
		for (const protocol of badProtocols) {
			expect(() => parseAcpConfig(stdioInput({ protocol }))).toThrow(AcpConfigError);
		}
		expect(() => parseAcpConfig(stdioInput({ schemaVersion: 2 }))).toThrow(AcpConfigError);
		expect(() => parseAcpConfig(stdioInput({ schemaVersion: '1' }))).toThrow(AcpConfigError);
		expect(() => parseAcpConfig(stdioInput({ agentId: 'bad agent id' }))).toThrow(AcpConfigError);
		expect(() => parseAcpConfig(stdioInput({ extra: true }))).toThrow(AcpConfigError);
		expect(() => parseAcpConfig(null)).toThrow(AcpConfigError);
		expect(() => parseAcpConfig([])).toThrow(AcpConfigError);
		expect(() => parseAcpConfigJson('{not json')).toThrow(AcpConfigError);
		expect(() => parseAcpConfig(stdioInput({ cancellation: undefined }))).toThrow(AcpConfigError);

		const badCancellation: unknown[] = [
			{ method: 'cancel', defaultTimeoutMs: 1000, maxTimeoutMs: 5000 },
			{ method: 'session cancel', defaultTimeoutMs: 1000, maxTimeoutMs: 5000 },
			{ method: 'session/cancel', defaultTimeoutMs: 10, maxTimeoutMs: 5000 },
			{ method: 'session/cancel', defaultTimeoutMs: 1000, maxTimeoutMs: ACP_MAX_TIMEOUT_MS + 1 },
			{ method: 'session/cancel', defaultTimeoutMs: 6000, maxTimeoutMs: 5000 },
			{ method: 'session/cancel', defaultTimeoutMs: 100.5, maxTimeoutMs: 5000 },
			{ method: 'session/cancel', defaultTimeoutMs: 1000, maxTimeoutMs: 5000, extra: true }
		];
		for (const cancellation of badCancellation) {
			expect(() => parseAcpConfig(stdioInput({ cancellation }))).toThrow(AcpConfigError);
		}
		expect(ACP_MIN_TIMEOUT_MS).toBeLessThan(1000);
	});
});

describe('ACP cancellation semantics', () => {
	const policy: AcpCancellationPolicy = {
		method: 'session/cancel',
		defaultTimeoutMs: 1000,
		maxTimeoutMs: 5000
	};

	afterEach(() => {
		vi.useRealTimers();
	});

	test('times out once with the configured method and bounded timeout', () => {
		vi.useFakeTimers();
		const events: unknown[] = [];
		const handle = createCancellationHandle({
			policy,
			timeoutMs: 500,
			onCancel: (event) => events.push(event)
		});
		expect(handle.cancelled).toBe(false);
		expect(handle.reason).toBeNull();
		expect(handle.signal.aborted).toBe(false);

		vi.advanceTimersByTime(499);
		expect(handle.cancelled).toBe(false);
		expect(handle.signal.aborted).toBe(false);

		vi.advanceTimersByTime(1);
		expect(handle.cancelled).toBe(true);
		expect(handle.reason).toBe('timeout');
		expect(handle.signal.aborted).toBe(true);
		expect(handle.signal.reason).toBe('timeout');
		expect(events).toEqual([{ reason: 'timeout', method: 'session/cancel', timeoutMs: 500 }]);

		expect(handle.cancel()).toBe(false);
		vi.advanceTimersByTime(5000);
		expect(events).toHaveLength(1);
		handle.dispose();
		expect(handle.reason).toBe('timeout');
	});

	test('caller cancellation is idempotent and clears the timer callback', () => {
		vi.useFakeTimers();
		const events: unknown[] = [];
		const handle = createCancellationHandle({
			policy,
			onCancel: (event) => events.push(event)
		});
		expect(handle.cancel()).toBe(true);
		expect(handle.cancel()).toBe(false);
		expect(handle.cancelled).toBe(true);
		expect(handle.reason).toBe('requested');
		expect(handle.signal.aborted).toBe(true);
		expect(handle.signal.reason).toBe('requested');
		expect(events).toEqual([{ reason: 'requested', method: 'session/cancel', timeoutMs: 1000 }]);

		vi.advanceTimersByTime(10_000);
		expect(events).toHaveLength(1);
		handle.dispose();
		expect(handle.reason).toBe('requested');
		expect(events).toHaveLength(1);
	});

	test('dispose aborts pending work without notifying and prevents late timeout events', () => {
		vi.useFakeTimers();
		const events: unknown[] = [];
		const handle = createCancellationHandle({
			policy,
			timeoutMs: 250,
			onCancel: (event) => events.push(event)
		});
		handle.dispose();
		expect(handle.cancelled).toBe(true);
		expect(handle.reason).toBe('disposed');
		expect(handle.signal.aborted).toBe(true);
		expect(handle.signal.reason).toBe('disposed');
		expect(handle.cancel()).toBe(false);
		vi.advanceTimersByTime(5000);
		expect(events).toHaveLength(0);
		expect(() => handle.dispose()).not.toThrow();
	});

	test('cancellation timeout bounds are enforced and default to the policy', () => {
		expect(resolveCancellationTimeout(policy)).toBe(1000);
		expect(resolveCancellationTimeout(policy, 2500)).toBe(2500);
		expect(() => resolveCancellationTimeout(policy, 0)).toThrow(RangeError);
		expect(() => resolveCancellationTimeout(policy, -1)).toThrow(RangeError);
		expect(() => resolveCancellationTimeout(policy, 1.5)).toThrow(RangeError);
		expect(() => resolveCancellationTimeout(policy, 5001)).toThrow(RangeError);
		expect(() => createCancellationHandle({ policy, timeoutMs: policy.maxTimeoutMs + 1 })).toThrow(
			RangeError
		);

		vi.useFakeTimers();
		const events: Array<{ reason: string }> = [];
		const handle = createCancellationHandle({
			policy,
			onCancel: (event) => {
				events.push({ reason: event.reason });
				throw new Error('listener failed');
			}
		});
		vi.advanceTimersByTime(1000);
		expect(handle.reason).toBe('timeout');
		expect(events).toEqual([{ reason: 'timeout' }]);
		handle.dispose();
	});
});

describe('agent tooling configuration examples and documentation', () => {
	test('Playwright MCP example uses an exact pinned package, isolated session and explicit hosts', () => {
		const parsed = readJson('tooling/agents/playwright-mcp.json') as {
			mcpServers: Record<string, { command: string; args: string[]; env: Record<string, string> }>;
		};
		const server = parsed.mcpServers['playwright-isolated'];
		expect(server.command).toBe('npx');
		expect(server.env).toEqual({});
		expect(server.args).toContain('--yes');
		const packageArg = server.args.find((arg) => arg.startsWith('@playwright/mcp@'));
		expect(packageArg).toBeDefined();
		const pinned = packageArg!.slice('@playwright/mcp@'.length);
		expect(pinned).toMatch(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/);
		expect(pinned).toBe('0.0.88');
		expect(packageArg).not.toMatch(/[\^~*x]/);
		expect(server.args).toContain('--isolated');
		const hostFlag = server.args.indexOf('--allowed-hosts');
		expect(hostFlag).toBeGreaterThan(-1);
		expect(server.args[hostFlag + 1]).toBe('127.0.0.1,localhost');
		expect(server.args.join(' ')).not.toContain('--user-data-dir');
		expect(JSON.stringify(parsed)).not.toMatch(/token|secret|password|api[_-]?key/i);
	});

	test('MCP and ACP JSON examples parse, validate and contain no literal secrets', () => {
		const client = readJson('tooling/agents/mcp-starter-client.json') as {
			mcpServers: Record<string, { type: string; url: string; headers: Record<string, string> }>;
		};
		const starter = client.mcpServers['starter-status'];
		expect(starter.type).toBe('http');
		expect(starter.url).toBe('https://your-domain.example/api/mcp/server');
		expect(starter.headers.Authorization).toBe('Bearer ${STARTER_MCP_TOKEN}');
		expect(starter.headers.Authorization).not.toMatch(/Bearer\s+[A-Za-z0-9._-]{20,}/);

		const stdio = parseAcpConfigJson(readText('tooling/agents/acp-stdio.json'));
		expect(stdio.transport.type).toBe('stdio');
		expect(stdio.transport).toMatchObject({
			type: 'stdio',
			command: 'example-acp-agent',
			args: ['--acp', '--stdio'],
			cwd: '.',
			env: {}
		});
		expect(stdio.workspace.roots).toEqual(['.']);
		expect(stdio.protocol).toEqual({ name: 'acp', version: 1 });
		expect(stdio.cancellation.method).toBe('session/cancel');

		const httpConfig = parseAcpConfigJson(readText('tooling/agents/acp-http.json'));
		expect(httpConfig.transport).toEqual({
			type: 'streamable-http',
			url: 'https://acp.agent.example/acp',
			auth: { type: 'bearer', tokenEnv: 'ACP_AGENT_TOKEN' }
		});
		expect(httpConfig.workspace.roots).toEqual(['.']);
		expect(httpConfig.protocol).toEqual({ name: 'acp', version: 1 });
		for (const path of [
			'tooling/agents/playwright-mcp.json',
			'tooling/agents/mcp-starter-client.json',
			'tooling/agents/acp-stdio.json',
			'tooling/agents/acp-http.json'
		]) {
			expect(existsSync(resolve(repoRoot, path)), path).toBe(true);
		}
		for (const path of ['tooling/agents/acp-stdio.json', 'tooling/agents/acp-http.json']) {
			expect(readText(path)).not.toMatch(/"token"\s*:/);
		}
	});

	test('documentation states experimental opt-in, review limits, transports, TCP role and A2A scope', () => {
		const doc = readText('docs/agent-tools.md');
		expect(doc).toContain('@playwright/mcp@0.0.88');
		expect(doc.toLowerCase()).toContain('review before first use');
		expect(doc).toContain('--isolated');
		expect(doc).toContain('--allowed-hosts');
		expect(doc.toLowerCase()).toContain('no global install');
		expect(doc.toLowerCase()).toContain('personal browser profile');
		expect(doc.toLowerCase()).toContain('no repository secrets');
		expect(doc).toContain('navigator.modelContext');
		expect(doc).toContain('experimental');
		expect(doc).toContain('off by default');
		expect(doc).toContain('opt-in');
		expect(doc).toContain('readOnlyHint');
		expect(doc).toContain('starter_metadata');
		expect(doc).toContain('normal UI');
		expect(doc).toContain('registerStarterWebMcp');
		expect(doc).toContain('dispose');
		expect(doc).toContain('stdio');
		expect(doc).toContain('streamable-http');
		expect(doc).toContain('session/cancel');
		expect(doc).toContain('workspace.roots');
		expect(doc).toContain('maxTimeoutMs');
		expect(doc).toContain('RUST_BIND');
		expect(doc).toContain('127.0.0.1:8788');
		expect(doc).toContain('open extra sockets');
		expect(doc).toMatch(/A2A[\s\S]{0,120}not implemented/i);
		for (const path of [
			'tooling/agents/playwright-mcp.json',
			'tooling/agents/webmcp-starter.ts',
			'tooling/agents/acp.ts',
			'tooling/agents/acp-stdio.json',
			'tooling/agents/acp-http.json',
			'tooling/agents/mcp-starter-client.json'
		]) {
			expect(doc).toContain(`../${path}`);
			expect(existsSync(resolve(repoRoot, path)), path).toBe(true);
		}
	});
});
