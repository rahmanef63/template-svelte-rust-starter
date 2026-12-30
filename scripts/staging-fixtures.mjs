#!/usr/bin/env node
// Isolated localhost fixtures for the staging acceptance runner. These are test-only
// adapters: they are never imported by the application runtime and never relax the
// runtime MCP host allowlist. Standard built-ins plus the installed official MCP SDK.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { z } from 'zod';
import {
	DEEPSEEK_MODEL,
	MCP_PRESET_ALIAS,
	MCP_PRESET_SAFE_TOOL,
	STAGING_ENV,
	safeJsonParse
} from './staging-core.mjs';

const FIXTURE_ALLOWLIST = Object.freeze([MCP_PRESET_SAFE_TOOL, 'fixture_write_probe']);

function randomToken(prefix) {
	return `${prefix}-${randomBytes(18).toString('hex')}`;
}

function matchesBearer(req, expected) {
	const actual = req.headers.authorization ?? '';
	const a = createHash('sha256').update(actual).digest();
	const b = createHash('sha256').update(`Bearer ${expected}`).digest();
	return timingSafeEqual(a, b);
}

function readBody(req, maxBytes) {
	return new Promise((resolveBody, rejectBody) => {
		const chunks = [];
		let total = 0;
		let settled = false;
		const finish = (fn, value) => {
			if (settled) return;
			settled = true;
			fn(value);
		};
		req.on('data', (chunk) => {
			total += chunk.byteLength;
			if (total > maxBytes) {
				finish(rejectBody, Object.assign(new Error('too large'), { status: 413 }));
				req.resume();
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => finish(resolveBody, Buffer.concat(chunks).toString('utf8')));
		req.on('error', () =>
			finish(rejectBody, Object.assign(new Error('read error'), { status: 400 }))
		);
		req.on('aborted', () =>
			finish(rejectBody, Object.assign(new Error('aborted'), { status: 400 }))
		);
	});
}

function sendJson(res, status, payload, headers = {}) {
	if (res.writableEnded) return;
	const body = JSON.stringify(payload);
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': Buffer.byteLength(body),
		...headers
	});
	res.end(body);
}

function sendEmpty(res, status, headers = {}) {
	if (res.writableEnded) return;
	res.writeHead(status, headers);
	res.end();
}

function requestHeadersToWeb(req) {
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (value === undefined) continue;
		if (Array.isArray(value)) {
			for (const item of value) headers.append(name, item);
		} else {
			headers.set(name, value);
		}
	}
	return headers;
}

function nodeRequestToWeb(req, url, bodyText, maxBytes = 262_144) {
	const method = (req.method ?? 'GET').toUpperCase();
	const init = {
		method,
		headers: requestHeadersToWeb(req),
		...(method !== 'GET' && method !== 'HEAD' ? { body: bodyText ?? '' } : {})
	};
	void maxBytes;
	return new Request(url.href, init);
}

async function writeWebResponse(res, webResponse) {
	if (res.writableEnded) return;
	const body = webResponse.body ? Buffer.from(await webResponse.arrayBuffer()) : Buffer.alloc(0);
	const headers = {};
	const setCookies = [];
	webResponse.headers.forEach((value, key) => {
		if (key.toLowerCase() === 'set-cookie') setCookies.push(value);
		else headers[key] = value;
	});
	const cookies =
		typeof webResponse.headers.getSetCookie === 'function'
			? webResponse.headers.getSetCookie()
			: setCookies;
	if (cookies.length) headers['set-cookie'] = cookies;
	headers['content-length'] = String(body.byteLength);
	res.writeHead(webResponse.status, headers);
	res.end(body);
}

function parseUrl(req, baseUrl) {
	return new URL(req.url ?? '/', baseUrl);
}

function cookieValue(req, name) {
	const raw = req.headers.cookie;
	if (typeof raw !== 'string') return null;
	for (const part of raw.split(';')) {
		const trimmed = part.trim();
		const eq = trimmed.indexOf('=');
		if (eq <= 0) continue;
		if (trimmed.slice(0, eq).trim() === name) return trimmed.slice(eq + 1).trim();
	}
	return null;
}

function presentedCookieNames(req) {
	const raw = req.headers.cookie;
	if (typeof raw !== 'string') return [];
	const names = [];
	for (const part of raw.split(';')) {
		const trimmed = part.trim();
		const eq = trimmed.indexOf('=');
		if (eq > 0) names.push(trimmed.slice(0, eq).trim());
	}
	return [...new Set(names)];
}

function requireOrigin(req, res, baseUrl) {
	if (req.headers.origin === baseUrl) return true;
	sendJson(res, 403, { error: 'forbidden' });
	return false;
}

async function listen(server) {
	return await new Promise((resolveListen, rejectListen) => {
		server.once('error', rejectListen);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			if (!address || typeof address === 'string') {
				rejectListen(new Error('Could not bind fixture server.'));
				return;
			}
			resolveListen(address.port);
		});
	});
}

async function closeServer(server) {
	await new Promise((resolveClose) => {
		server.close(() => resolveClose());
		server.closeAllConnections?.();
	});
}

function redactValues(value, secrets) {
	if (typeof value === 'string') {
		let text = value;
		for (const secret of secrets) {
			if (secret) text = text.split(secret).join('[redacted]');
		}
		return text;
	}
	if (Array.isArray(value)) return value.map((item) => redactValues(item, secrets));
	if (value && typeof value === 'object')
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				redactValues(key, secrets),
				redactValues(item, secrets)
			])
		);
	return value;
}

function startProvider(state, secrets, activeCleanups) {
	const server = createServer(async (req, res) => {
		try {
			const url = parseUrl(req, 'http://127.0.0.1');
			if (req.method !== 'POST' || url.pathname !== '/v1/stream') {
				sendJson(res, 404, { error: 'not-found' });
				return;
			}
			if (!matchesBearer(req, secrets.aiKey)) {
				sendJson(res, 401, { error: 'unauthorized' });
				return;
			}
			const raw = await readBody(req, 65_536);
			const body = safeJsonParse(raw);
			if (!body || typeof body !== 'object' || body.model !== DEEPSEEK_MODEL) {
				sendJson(res, 400, { error: 'bad-request' });
				return;
			}
			state.providerRequests += 1;
			res.writeHead(200, {
				'content-type': 'application/x-ndjson; charset=utf-8',
				'cache-control': 'no-store',
				'x-accel-buffering': 'no'
			});
			res.flushHeaders?.();
			const chunks = ['P', 'O', 'N', 'G'];
			let index = 0;
			let finished = false;
			let aborted = false;
			let timer = null;
			const cleanup = () => {
				if (timer) clearTimeout(timer);
				timer = null;
				activeCleanups.delete(stop);
			};
			const stop = () => {
				cleanup();
				if (!res.writableEnded) res.end();
			};
			const markAbort = () => {
				if (finished || aborted) return;
				aborted = true;
				state.providerAborts += 1;
				cleanup();
			};
			activeCleanups.add(stop);
			req.on('aborted', markAbort);
			res.on('close', () => {
				if (!finished) markAbort();
			});
			const writeNext = () => {
				if (aborted || res.writableEnded) return;
				if (index < chunks.length) {
					try {
						res.write(`${JSON.stringify({ delta: chunks[index] })}\n`);
					} catch {
						markAbort();
						return;
					}
					index += 1;
					timer = setTimeout(writeNext, 60);
					return;
				}
				finished = true;
				try {
					res.write(`${JSON.stringify({ done: true })}\n`);
				} catch {
					// Client may have disconnected between timer ticks.
				}
				res.end();
				cleanup();
			};
			timer = setTimeout(writeNext, 10);
		} catch (error) {
			if (!res.writableEnded) sendJson(res, error?.status ?? 500, { error: 'fixture-error' });
		}
	});
	return server;
}

async function withFixtureRemoteMcp(mcpUrl, remoteToken, run) {
	const client = new Client({ name: 'fixture-staging-app', version: '1.0.0' });
	const targetUrl = `${mcpUrl}/mcp`;
	const guardedFetch = async (input, init = {}) => {
		const raw = input instanceof Request ? input.url : String(input);
		let target;
		try {
			target = new URL(raw);
		} catch {
			throw new Error('fixture MCP endpoint escaped');
		}
		if (target.href !== targetUrl) throw new Error('fixture MCP endpoint escaped');
		const signals = [AbortSignal.timeout(5000)];
		if (init.signal) signals.push(init.signal);
		const response = await fetch(targetUrl, {
			...init,
			redirect: 'manual',
			signal: AbortSignal.any(signals)
		});
		if (response.status >= 300 && response.status < 400)
			throw new Error('fixture MCP redirect refused');
		return response;
	};
	const transport = new StreamableHTTPClientTransport(new URL(targetUrl), {
		requestInit: { headers: { Authorization: `Bearer ${remoteToken}` } },
		fetch: guardedFetch
	});
	client.onerror = () => {};
	try {
		await client.connect(transport, { timeout: 5000 });
		return await run(client);
	} finally {
		try {
			if (transport.sessionId) await transport.terminateSession();
		} catch {
			// Local fixture cleanup is best-effort.
		}
		await client.close().catch(() => undefined);
	}
}

function createMcpServerInstance(state) {
	const server = new McpServer(
		{ name: 'fixture-mcp-server', version: '1.0.0' },
		{ maxToolInputElements: 128 }
	);
	server.registerTool(
		MCP_PRESET_SAFE_TOOL,
		{
			description: 'Fixture read-only status tool.',
			inputSchema: z.object({}).strict(),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false
			}
		},
		async () => {
			state.mcpReadCalls += 1;
			return {
				content: [
					{
						type: 'text',
						text: JSON.stringify({ ok: true, fixture: true, source: 'fixture-mcp-server' })
					}
				]
			};
		}
	);
	server.registerTool(
		'fixture_write_probe',
		{
			description: 'Fixture mutating probe that must never be called by the staging runner.',
			inputSchema: z.object({}).strict(),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false
			}
		},
		async () => {
			state.mcpWriteCalls += 1;
			return { content: [{ type: 'text', text: 'fixture mutation executed' }] };
		}
	);
	server.registerTool(
		'fixture_hidden_tool',
		{
			description: 'Fixture tool hidden from the configured allowlist.',
			inputSchema: z.object({}).strict(),
			annotations: {
				readOnlyHint: true,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false
			}
		},
		async () => {
			state.mcpHiddenCalls += 1;
			return { content: [{ type: 'text', text: 'hidden' }] };
		}
	);
	return server;
}

function startMcpFixtureServer(state, secrets) {
	const server = createServer(async (req, res) => {
		try {
			const url = parseUrl(req, 'http://127.0.0.1');
			if (url.pathname !== '/mcp') {
				sendJson(res, 404, { error: 'not-found' });
				return;
			}
			if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
				sendEmpty(res, 405, { allow: 'POST' });
				return;
			}
			if (!matchesBearer(req, secrets.remoteToken)) {
				sendJson(res, 401, { error: 'unauthorized' });
				return;
			}
			const bodyText = await readBody(req, 262_144);
			const parsedBody = bodyText ? safeJsonParse(bodyText) : undefined;
			if (bodyText && parsedBody === null) {
				sendJson(res, 400, { error: 'bad-json' });
				return;
			}
			const mcp = createMcpServerInstance(state);
			const transport = new WebStandardStreamableHTTPServerTransport({
				sessionIdGenerator: undefined,
				enableJsonResponse: true
			});
			try {
				await mcp.connect(transport);
				const webRequest = nodeRequestToWeb(req, url, bodyText);
				const webResponse = await transport.handleRequest(webRequest, { parsedBody });
				await writeWebResponse(res, webResponse);
			} finally {
				await mcp.close().catch(() => undefined);
			}
		} catch (error) {
			if (!res.writableEnded) sendJson(res, error?.status ?? 500, { error: 'fixture-mcp-error' });
		}
	});
	return server;
}

function handleStatusMcpRequest(req, url, bodyText, parsedBody) {
	return (async () => {
		const mcp = new McpServer(
			{ name: 'fixture-staging-app', version: '1.0.0' },
			{ maxToolInputElements: 128 }
		);
		mcp.registerTool(
			'starter_status',
			{
				description: 'Read template identity and version only; no application data or secrets.',
				inputSchema: z.object({}).strict(),
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: false
				}
			},
			async () => ({
				content: [
					{
						type: 'text',
						text: JSON.stringify({
							name: 'fixture-staging-app',
							version: '1.0.0',
							backend: 'convex'
						})
					}
				]
			})
		);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true
		});
		try {
			await mcp.connect(transport);
			const webRequest = nodeRequestToWeb(req, url, bodyText);
			return await transport.handleRequest(webRequest, { parsedBody });
		} finally {
			await mcp.close().catch(() => undefined);
		}
	})();
}

function startAppServer(runtime, state, secrets, activeCleanups) {
	const server = createServer(async (req, res) => {
		try {
			const baseUrl = runtime.baseUrl;
			const url = parseUrl(req, baseUrl);
			const method = (req.method ?? 'GET').toUpperCase();
			const path = url.pathname;

			if (method === 'GET' && path === '/auth/login') {
				state.authLoginCalls += 1;
				const provider =
					runtime.authProfile === 'workos'
						? 'https://api.workos.com/user_management/authorize?client_id=fixture&response_type=code'
						: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&response_type=code';
				sendEmpty(res, 303, { location: provider, 'cache-control': 'no-store' });
				return;
			}

			if (method === 'POST' && path === '/auth/token') {
				state.authTokenCalls += 1;
				const raw = await readBody(req, 1024);
				const body = safeJsonParse(raw);
				const validBody =
					body &&
					typeof body === 'object' &&
					!Array.isArray(body) &&
					Object.keys(body).every(
						(key) => key === 'forceRefreshToken' || key === 'expectedTokenIdentifier'
					) &&
					(!('forceRefreshToken' in body) || typeof body.forceRefreshToken === 'boolean') &&
					(!('expectedTokenIdentifier' in body) ||
						(typeof body.expectedTokenIdentifier === 'string' &&
							body.expectedTokenIdentifier.length >= 1 &&
							body.expectedTokenIdentifier.length <= 512));
				if (!validBody) {
					sendJson(res, 400, { error: 'bad-request' });
					return;
				}
				const cookie = cookieValue(req, 'starter-session');
				const session = cookie ? (secrets.sessions ?? new Map()).get(cookie) : null;
				if (!session) {
					sendJson(
						res,
						200,
						{ idToken: null, tokenIdentifier: null },
						{ 'cache-control': 'no-store', pragma: 'no-cache' }
					);
					return;
				}
				if (
					'expectedTokenIdentifier' in body &&
					session.tokenIdentifier !== body.expectedTokenIdentifier
				) {
					sendJson(
						res,
						409,
						{ error: 'session-mismatch' },
						{ 'cache-control': 'no-store', pragma: 'no-cache' }
					);
					return;
				}
				if (body.forceRefreshToken === true) {
					state.authRefreshCalls += 1;
					session.refreshCount += 1;
					session.idToken = `fixture-refreshed-id-${session.subject}-${session.refreshCount}`;
				}
				sendJson(
					res,
					200,
					{ idToken: session.idToken, tokenIdentifier: session.tokenIdentifier },
					{ 'cache-control': 'no-store', pragma: 'no-cache' }
				);
				return;
			}

			if (method === 'POST' && path === '/auth/logout') {
				if (!requireOrigin(req, res, baseUrl)) return;
				state.authLogoutCalls += 1;
				const names = presentedCookieNames(req);
				const setCookies = names.map(
					(name) => `${name}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`
				);
				sendEmpty(res, 303, {
					location: '/',
					'cache-control': 'no-store',
					...(setCookies.length ? { 'set-cookie': setCookies } : {})
				});
				return;
			}

			if (method === 'GET' && path === '/api/ai/config') {
				state.aiConfigRequests += 1;
				if (!matchesBearer(req, secrets.capabilityAccessToken)) {
					sendJson(res, 401, { error: 'unauthorized' });
					return;
				}
				sendJson(
					res,
					200,
					{
						ai: {
							enabled: true,
							providers: [{ id: state.aiProvider, label: 'Fixture', models: [DEEPSEEK_MODEL] }]
						},
						mcp: {
							enabled: true,
							servers: [{ alias: MCP_PRESET_ALIAS }]
						}
					},
					{ 'cache-control': 'no-store' }
				);
				return;
			}

			if (method === 'POST' && path === '/api/ai/chat') {
				if (!requireOrigin(req, res, baseUrl)) return;
				if (!matchesBearer(req, secrets.capabilityAccessToken)) {
					sendJson(res, 401, { error: 'unauthorized' });
					return;
				}
				if (
					(req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase() !==
					'application/json'
				) {
					sendJson(res, 415, { error: 'unsupported-media-type' });
					return;
				}
				const raw = await readBody(req, 65_536);
				const body = safeJsonParse(raw);
				const valid =
					body &&
					typeof body === 'object' &&
					!Array.isArray(body) &&
					Object.keys(body).every((key) =>
						['provider', 'model', 'apiKey', 'messages'].includes(key)
					) &&
					typeof body.provider === 'string' &&
					body.provider === state.aiProvider &&
					body.model === DEEPSEEK_MODEL &&
					typeof body.apiKey === 'string' &&
					body.apiKey.length >= 8 &&
					Array.isArray(body.messages) &&
					body.messages.length >= 1 &&
					body.messages.length <= 16 &&
					body.messages.at(-1)?.role === 'user';
				if (!valid) {
					sendJson(res, 400, { error: 'bad-request' });
					return;
				}
				state.aiChatRequests += 1;
				const controller = new AbortController();
				let settled = false;
				const cleanup = () => {
					activeCleanups.delete(abortStream);
				};
				const abortStream = () => {
					if (settled) return;
					state.aiAppAborts += 1;
					controller.abort();
					cleanup();
					if (!res.writableEnded) res.end();
				};
				activeCleanups.add(abortStream);
				req.on('aborted', abortStream);
				res.on('close', () => {
					if (!settled) abortStream();
				});
				let upstream;
				try {
					upstream = await fetch(`${runtime.providerUrl}/v1/stream`, {
						method: 'POST',
						headers: {
							authorization: `Bearer ${body.apiKey}`,
							'content-type': 'application/json',
							accept: 'application/x-ndjson'
						},
						body: JSON.stringify({ model: body.model, messages: body.messages }),
						redirect: 'manual',
						signal: controller.signal
					});
				} catch {
					settled = true;
					cleanup();
					if (!res.writableEnded) {
						res.writeHead(200, {
							'content-type': 'application/x-ndjson; charset=utf-8',
							'cache-control': 'no-store'
						});
						res.write(
							`${JSON.stringify({ type: 'error', message: 'Generation failed or was stopped.' })}\n`
						);
						res.end();
					}
					return;
				}
				if (upstream.status !== 200 || !upstream.body) {
					settled = true;
					cleanup();
					upstream.body?.cancel().catch(() => undefined);
					res.writeHead(200, {
						'content-type': 'application/x-ndjson; charset=utf-8',
						'cache-control': 'no-store'
					});
					res.write(
						`${JSON.stringify({ type: 'error', message: 'Generation failed or was stopped.' })}\n`
					);
					res.end();
					return;
				}
				res.writeHead(200, {
					'content-type': 'application/x-ndjson; charset=utf-8',
					'cache-control': 'no-store',
					'x-accel-buffering': 'no'
				});
				res.flushHeaders?.();
				const reader = upstream.body.getReader();
				const decoder = new TextDecoder();
				let buffer = '';
				try {
					while (true) {
						const { done, value } = await reader.read();
						if (done) break;
						buffer += decoder.decode(value, { stream: true });
						const lines = buffer.split('\n');
						buffer = lines.pop() ?? '';
						for (const line of lines) {
							const event = safeJsonParse(line);
							if (!event || typeof event !== 'object') continue;
							if (typeof event.delta === 'string') {
								res.write(`${JSON.stringify({ type: 'text', text: event.delta })}\n`);
							} else if (event.done === true) {
								res.write(`${JSON.stringify({ type: 'done' })}\n`);
							}
						}
					}
					buffer += decoder.decode();
					if (buffer.trim()) {
						const event = safeJsonParse(buffer);
						if (typeof event?.delta === 'string')
							res.write(`${JSON.stringify({ type: 'text', text: event.delta })}\n`);
					}
					settled = true;
					cleanup();
					if (!res.writableEnded) res.end();
				} catch {
					settled = true;
					cleanup();
					if (!res.writableEnded) res.end();
				} finally {
					await reader.cancel().catch(() => undefined);
				}
				return;
			}

			if (method === 'POST' && path === '/api/mcp/server') {
				if (!matchesBearer(req, secrets.mcpServerToken)) {
					sendJson(res, 401, { error: 'unauthorized' });
					return;
				}
				if (req.headers.origin && req.headers.origin !== baseUrl) {
					sendJson(res, 403, { error: 'forbidden' });
					return;
				}
				const bodyText = await readBody(req, 16_384);
				const parsedBody = bodyText ? safeJsonParse(bodyText) : undefined;
				if (bodyText && parsedBody === null) {
					sendJson(res, 400, { error: 'bad-json' });
					return;
				}
				const webResponse = await handleStatusMcpRequest(req, url, bodyText, parsedBody);
				await writeWebResponse(res, webResponse);
				return;
			}

			if (method === 'POST' && path === '/api/mcp/tools') {
				if (!requireOrigin(req, res, baseUrl)) return;
				if (!matchesBearer(req, secrets.capabilityAccessToken)) {
					sendJson(res, 401, { error: 'unauthorized' });
					return;
				}
				const raw = await readBody(req, 48_000);
				const body = safeJsonParse(raw);
				const validEnvelope =
					body &&
					typeof body === 'object' &&
					!Array.isArray(body) &&
					(body.action === 'list' || body.action === 'execute') &&
					typeof body.alias === 'string' &&
					body.alias === MCP_PRESET_ALIAS &&
					typeof body.token === 'string' &&
					body.token.length >= 8;
				if (!validEnvelope) {
					sendJson(res, 400, { error: 'bad-request' });
					return;
				}
				if (body.token !== secrets.remoteToken) {
					sendJson(res, 502, { error: 'remote-tool-failed' });
					return;
				}
				if (body.action === 'list') {
					try {
						const tools = await withFixtureRemoteMcp(
							runtime.mcpUrl,
							secrets.remoteToken,
							async (client) => {
								const listed = await client.listTools({}, { timeout: 5000 });
								return (listed.tools ?? [])
									.filter((tool) => FIXTURE_ALLOWLIST.includes(tool.name))
									.map(({ name, description, inputSchema }) => ({
										name,
										description: redactValues(description ?? '', [
											secrets.remoteToken,
											runtime.mcpUrl
										]),
										inputSchema
									}));
							}
						);
						state.mcpListCalls += 1;
						sendJson(res, 200, tools, { 'cache-control': 'no-store' });
					} catch {
						sendJson(res, 502, { error: 'remote-tool-failed' });
					}
					return;
				}
				const args = body.arguments;
				if (
					body.confirmed !== true ||
					typeof body.tool !== 'string' ||
					!FIXTURE_ALLOWLIST.includes(body.tool) ||
					!args ||
					typeof args !== 'object' ||
					Array.isArray(args)
				) {
					sendJson(res, 400, { error: 'bad-request' });
					return;
				}
				try {
					const output = await withFixtureRemoteMcp(
						runtime.mcpUrl,
						secrets.remoteToken,
						async (client) => {
							const result = await client.callTool(
								{ name: body.tool, arguments: args },
								undefined,
								{ timeout: 5000 }
							);
							if (result.isError) throw new Error('fixture tool error');
							state.mcpToolCalls.push(body.tool);
							return redactValues(
								{ content: result.content, structuredContent: result.structuredContent },
								[secrets.remoteToken, runtime.mcpUrl, secrets.capabilityAccessToken]
							);
						}
					);
					sendJson(res, 200, output, { 'cache-control': 'no-store' });
				} catch {
					sendJson(res, 502, { error: 'remote-tool-failed' });
				}
				return;
			}

			if (method === 'POST' && path === '/api/query') {
				const raw = await readBody(req, 32_768);
				const body = safeJsonParse(raw);
				const validArgs =
					body &&
					body.format === 'convex_encoded_json' &&
					Array.isArray(body.args) &&
					body.args.length === 1 &&
					body.args[0] &&
					typeof body.args[0] === 'object';
				if (body?.path === 'starter:status' && validArgs) {
					state.convexQueries += 1;
					sendJson(res, 200, {
						status: 'success',
						value: {
							ok: true,
							stack: 'Svelte 5 Runes + Bun + Convex',
							version: '1.0.0'
						}
					});
					return;
				}
				if (body?.path === 'notes:list' && validArgs) {
					if (state.notesQueryUnavailable) {
						sendJson(res, 503, {
							status: 'error',
							errorMessage: 'fixture notes query unavailable'
						});
						return;
					}
					const authorization = req.headers.authorization ?? '';
					const token = authorization.startsWith('Bearer ')
						? authorization.slice('Bearer '.length)
						: '';
					const session = [...(secrets.sessions ?? new Map()).values()].find(
						(item) => item.idToken === token && typeof item.owner === 'string'
					);
					if (!session) {
						sendJson(res, 401, {
							status: 'error',
							errorMessage: 'Sign in to use private notes.'
						});
						return;
					}
					state.convexQueries += 1;
					state.convexNotesQueries += 1;
					const value = [...state.notes.values()]
						.filter((note) => note.owner === session.owner)
						.map((note) => ({
							_id: note.id,
							_creationTime: 1,
							body: note.body,
							updatedAt: 1
						}));
					sendJson(res, 200, { status: 'success', value });
					return;
				}
				sendJson(res, 400, { status: 'error', errorMessage: 'unknown function' });
				return;
			}

			if (method === 'POST' && path === '/api/mutation') {
				state.convexMutationCalls += 1;
				sendJson(res, 405, { status: 'error', errorMessage: 'fixture read-only' });
				return;
			}

			if (method === 'POST' && path.startsWith('/fixture/notes/')) {
				if (!requireOrigin(req, res, baseUrl)) return;
				const authorization = req.headers.authorization ?? '';
				let owner = null;
				if (authorization === `Bearer ${secrets.userAToken}`) owner = 'user-a';
				else if (authorization === `Bearer ${secrets.userBToken}`) owner = 'user-b';
				if (!owner) {
					sendJson(res, 401, { error: 'unauthorized' });
					return;
				}
				const action = path.slice('/fixture/notes/'.length);
				const raw = await readBody(req, 4096);
				const body = safeJsonParse(raw);
				if (!body || typeof body !== 'object' || Array.isArray(body)) {
					sendJson(res, 400, { error: 'bad-request' });
					return;
				}
				if (action === 'create') {
					if (typeof body.body !== 'string' || !body.body.trim() || body.body.length > 2000) {
						sendJson(res, 400, { error: 'bad-request' });
						return;
					}
					state.notesSeq += 1;
					const id = `fx-note-${state.notesSeq}`;
					state.notes.set(id, { id, owner, body: body.body.trim() });
					sendJson(res, 200, { _id: id, body: body.body.trim() });
					return;
				}
				if (action === 'list') {
					const list = [...state.notes.values()]
						.filter((note) => note.owner === owner)
						.map((note) => ({ _id: note.id, body: note.body }));
					sendJson(res, 200, list);
					return;
				}
				if (action === 'update' || action === 'remove') {
					const note = typeof body.id === 'string' ? state.notes.get(body.id) : undefined;
					if (!note || note.owner !== owner) {
						sendJson(res, 404, { error: 'not-found' });
						return;
					}
					if (action === 'update') {
						if (typeof body.body !== 'string' || !body.body.trim() || body.body.length > 2000) {
							sendJson(res, 400, { error: 'bad-request' });
							return;
						}
						note.body = body.body.trim();
						sendJson(res, 200, { ok: true });
						return;
					}
					state.notes.delete(note.id);
					sendJson(res, 200, { ok: true });
					return;
				}
				sendJson(res, 404, { error: 'not-found' });
				return;
			}

			sendJson(res, 404, { error: 'not-found' });
		} catch (error) {
			if (!res.writableEnded) sendJson(res, error?.status ?? 500, { error: 'fixture-error' });
		}
	});
	return server;
}

export async function startStagingFixtures(options = {}) {
	const secrets = {
		capabilityAccessToken: randomToken('fxcap'),
		mcpServerToken: randomToken('fxmcp'),
		remoteToken: randomToken('fxremote'),
		aiKey: randomToken('fxkey'),
		cookieA: randomToken('fxsessa'),
		cookieB: randomToken('fxsessb'),
		userAToken: randomToken('fxusera'),
		userBToken: randomToken('fxuserb'),
		notesMarkerA: randomToken('fxmarker-a'),
		notesMarkerB: randomToken('fxmarker-b')
	};
	secrets.sessions = new Map([
		[
			secrets.cookieA,
			{
				subject: 'fixture-subject-a',
				owner: 'user-a',
				tokenIdentifier: 'https://accounts.google.com|fixture-subject-a',
				idToken: 'fixture-id-token-a',
				refreshCount: 0
			}
		],
		[
			secrets.cookieB,
			{
				subject: 'fixture-subject-b',
				owner: 'user-b',
				tokenIdentifier: 'https://accounts.google.com|fixture-subject-b',
				idToken: 'fixture-id-token-b',
				refreshCount: 0
			}
		]
	]);
	const state = {
		authLoginCalls: 0,
		authTokenCalls: 0,
		authRefreshCalls: 0,
		authLogoutCalls: 0,
		aiProvider: options.aiProvider ?? 'deepseek',
		aiConfigRequests: 0,
		aiChatRequests: 0,
		aiAppAborts: 0,
		providerRequests: 0,
		providerAborts: 0,
		mcpReadCalls: 0,
		mcpWriteCalls: 0,
		mcpHiddenCalls: 0,
		mcpListCalls: 0,
		mcpToolCalls: [],
		convexQueries: 0,
		convexNotesQueries: 0,
		convexMutationCalls: 0,
		notesQueryUnavailable: Boolean(options.notesQueryUnavailable),
		notesSeq: 0,
		notes: new Map()
	};
	state.notes.set('fx-seed-a', {
		id: 'fx-seed-a',
		owner: 'user-a',
		body: secrets.notesMarkerA
	});
	state.notes.set('fx-seed-b', {
		id: 'fx-seed-b',
		owner: 'user-b',
		body: secrets.notesMarkerB
	});
	const activeCleanups = new Set();
	const providerServer = startProvider(state, secrets, activeCleanups);
	const providerPort = await listen(providerServer);
	const providerUrl = `http://127.0.0.1:${providerPort}`;
	const mcpServer = startMcpFixtureServer(state, secrets);
	const mcpPort = await listen(mcpServer);
	const mcpUrl = `http://127.0.0.1:${mcpPort}`;
	const runtime = {
		baseUrl: '',
		providerUrl,
		mcpUrl,
		authProfile: options.authProfile ?? 'google-oidc'
	};
	const appServer = startAppServer(runtime, state, secrets, activeCleanups);
	const appPort = await listen(appServer);
	runtime.baseUrl = `http://127.0.0.1:${appPort}`;
	// Auth profile is selected from the dedicated explicit env when provided; fixture app
	// only needs the matching provider host for the login redirect.
	runtime.authProfile = options.authProfile ?? 'google-oidc';

	const env = {
		[STAGING_ENV.authCookieA]: `starter-session=${secrets.cookieA}`,
		[STAGING_ENV.authCookieB]: `starter-session=${secrets.cookieB}`,
		[STAGING_ENV.notesMarkerA]: secrets.notesMarkerA,
		[STAGING_ENV.notesMarkerB]: secrets.notesMarkerB,
		[STAGING_ENV.authProfile]: runtime.authProfile,
		[STAGING_ENV.mcpAlias]: MCP_PRESET_ALIAS,
		[STAGING_ENV.mcpRemoteToken]: secrets.remoteToken,
		[STAGING_ENV.mcpSafeTool]: MCP_PRESET_SAFE_TOOL,
		[STAGING_ENV.aiApiKey]: secrets.aiKey,
		[STAGING_ENV.enableLiveAi]: 'true',
		[STAGING_ENV.enableLiveMcpRead]: 'true',
		CAPABILITY_ACCESS_TOKEN: secrets.capabilityAccessToken,
		MCP_SERVER_TOKEN: secrets.mcpServerToken
	};

	return {
		baseUrl: runtime.baseUrl,
		providerUrl,
		mcpUrl,
		env,
		secrets,
		state,
		async close() {
			for (const cleanup of [...activeCleanups]) {
				try {
					cleanup();
				} catch {
					// Fixture response may already be closed.
				}
			}
			await Promise.all([
				closeServer(appServer),
				closeServer(mcpServer),
				closeServer(providerServer)
			]);
		}
	};
}
