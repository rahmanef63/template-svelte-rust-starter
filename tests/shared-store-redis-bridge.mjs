#!/usr/bin/env node
// Local test fixture: exposes an Upstash-compatible HTTP REST EVAL endpoint backed by a
// real local Redis/Valkey server. Test-only; not hardened for production deployment.
import { createHash, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';

const redisUrl = new URL(process.env.REDIS_URL || 'redis://127.0.0.1:6379');
if (redisUrl.protocol !== 'redis:') throw new Error('REDIS_URL must use redis://');
const redisHost = redisUrl.hostname;
const redisPort = Number(redisUrl.port || 6379);
const redisPassword = redisUrl.password ? decodeURIComponent(redisUrl.password) : '';
const redisDb =
	redisUrl.pathname && redisUrl.pathname.length > 1
		? decodeURIComponent(redisUrl.pathname.slice(1))
		: '';

const bridgeHost = process.env.BRIDGE_HOST || '127.0.0.1';
const bridgePort = Number(process.env.BRIDGE_PORT ?? 8791);
const bridgeToken = process.env.BRIDGE_TOKEN || '';
const MAX_BODY_BYTES = 262_144;

function encodeCommand(parts) {
	let out = `*${parts.length}\r\n`;
	for (const part of parts) {
		const value = String(part);
		out += `$${Buffer.byteLength(value)}\r\n${value}\r\n`;
	}
	return out;
}

function tryParseResp(buffer, offset) {
	if (offset >= buffer.length) return null;
	const lineEnd = buffer.indexOf('\r\n', offset);
	if (lineEnd === -1) return null;
	const prefix = String.fromCharCode(buffer[offset]);
	const line = buffer.subarray(offset + 1, lineEnd).toString('utf8');
	const next = lineEnd + 2;
	if (prefix === '+') return { value: line, next };
	if (prefix === '-') {
		const error = new Error(line);
		error.redisError = true;
		throw error;
	}
	if (prefix === ':') return { value: Number.parseInt(line, 10), next };
	if (prefix === '$') {
		const length = Number.parseInt(line, 10);
		if (length === -1) return { value: null, next };
		if (length < 0 || buffer.length < next + length + 2) return null;
		const value = buffer.subarray(next, next + length).toString('utf8');
		return { value, next: next + length + 2 };
	}
	if (prefix === '*') {
		const count = Number.parseInt(line, 10);
		if (count === -1) return { value: null, next };
		if (count < 0) throw new Error('Invalid RESP array length');
		const items = [];
		let cursor = next;
		for (let index = 0; index < count; index++) {
			const item = tryParseResp(buffer, cursor);
			if (!item) return null;
			items.push(item.value);
			cursor = item.next;
		}
		return { value: items, next: cursor };
	}
	throw new Error('Unsupported RESP response');
}

function sendRedisCommands(commands) {
	return new Promise((resolve, reject) => {
		const socket = net.createConnection({ host: redisHost, port: redisPort });
		const queue = [];
		if (redisPassword) queue.push(['AUTH', redisPassword]);
		if (redisDb) queue.push(['SELECT', redisDb]);
		queue.push(...commands);
		let buffer = Buffer.alloc(0);
		const responses = [];
		let settled = false;
		const finish = (error, value) => {
			if (settled) return;
			settled = true;
			socket.destroy();
			if (error) reject(error);
			else resolve(value);
		};
		socket.setTimeout(10_000, () => finish(new Error('Redis fixture timeout')));
		socket.on('error', (error) => finish(error));
		socket.on('connect', () => {
			try {
				socket.write(queue.map(encodeCommand).join(''));
			} catch (error) {
				finish(error);
			}
		});
		socket.on('data', (chunk) => {
			buffer = Buffer.concat([buffer, chunk]);
			try {
				while (responses.length < queue.length) {
					const parsed = tryParseResp(buffer, 0);
					if (!parsed) break;
					if (parsed.value instanceof Error) throw parsed.value;
					responses.push(parsed.value);
					buffer = buffer.subarray(parsed.next);
				}
			} catch (error) {
				finish(error);
				return;
			}
			if (responses.length === queue.length) finish(null, responses.at(-1));
		});
		socket.on('end', () => {
			if (!settled) finish(new Error('Redis connection closed early'));
		});
	});
}

function sendJson(response, status, payload) {
	const body = JSON.stringify(payload);
	response.writeHead(status, {
		'content-type': 'application/json',
		'content-length': Buffer.byteLength(body)
	});
	response.end(body);
}

function authorized(header) {
	if (!bridgeToken) return true;
	if (typeof header !== 'string' || !header.startsWith('Bearer ')) return false;
	const actual = createHash('sha256').update(header.slice(7)).digest();
	const expected = createHash('sha256').update(bridgeToken).digest();
	return timingSafeEqual(actual, expected);
}

function readBody(request) {
	return new Promise((resolve, reject) => {
		let size = 0;
		const chunks = [];
		request.on('data', (chunk) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				reject(new Error('Request body too large'));
				request.destroy();
				return;
			}
			chunks.push(chunk);
		});
		request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
		request.on('error', reject);
	});
}

const server = http.createServer(async (request, response) => {
	if (request.method !== 'POST') {
		sendJson(response, 405, { error: 'Only POST is supported' });
		return;
	}
	if (!authorized(request.headers.authorization)) {
		sendJson(response, 401, { error: 'Unauthorized' });
		return;
	}
	let raw;
	try {
		raw = await readBody(request);
	} catch {
		sendJson(response, 413, { error: 'Request body too large' });
		return;
	}
	let command;
	try {
		command = JSON.parse(raw);
	} catch {
		sendJson(response, 400, { error: 'Invalid JSON body' });
		return;
	}
	if (!Array.isArray(command) || command[0] !== 'EVAL') {
		sendJson(response, 400, { error: 'Only EVAL is supported' });
		return;
	}
	if (Number(command[2]) !== 1 || command.length < 4 || command.length > 64) {
		sendJson(response, 400, { error: 'EVAL must target exactly one key' });
		return;
	}
	try {
		const result = await sendRedisCommands([command.map(String)]);
		sendJson(response, 200, { result });
	} catch (error) {
		const message = error instanceof Error ? error.message : 'Redis command failed';
		sendJson(response, 400, { error: message });
	}
});

server.listen(bridgePort, bridgeHost, () => {
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : bridgePort;
	process.stdout.write(`shared-store-redis-bridge listening http://${bridgeHost}:${port}\n`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
	process.on(signal, () => {
		server.close(() => process.exit(0));
	});
}
