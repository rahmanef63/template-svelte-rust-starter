import { randomBytes } from 'node:crypto';
import {
	McpRuntimeUnavailableError,
	type McpExecutionBeginInput,
	type McpExecutionKey,
	type McpExecutionLedger,
	type McpExecutionRecord,
	type McpExecutionStatus
} from '../mcp/contracts';
import { isMcpExecutionKey } from '../mcp/ledger';
import type { SharedStoreConfig } from './config';
import { createRedisRestClient } from './redis-rest';

export const SHARED_LEDGER_KIND = 'shared-redis';
const REASON_CODE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const MAX_LABEL_LENGTH = 256;
const LEASE_TOKEN_PATTERN = /^[0-9a-f]{16,128}$/;
const MAX_TOKEN_LENGTH = 256;

export type SharedFinishOptions = {
	/** Required lease token returned by `begin`; must match the active claim. */
	readonly leaseToken: string;
};

export type SharedExecutionStart = {
	readonly status: 'started';
	readonly key: McpExecutionKey;
	readonly executionRef: string;
	readonly leaseToken: string;
	readonly leaseExpiresAt: number;
};

export type SharedExecutionConflictResult = {
	readonly status: 'duplicate' | 'conflict' | 'uncertain';
	readonly key: McpExecutionKey;
	readonly executionRef: string;
	readonly recordedAt: number;
};

export type SharedExecutionBeginResult = SharedExecutionStart | SharedExecutionConflictResult;

export type SharedExecutionRecord = McpExecutionRecord & {
	readonly reasonCode?: string;
	readonly leaseExpiresAt?: number;
};

/**
 * Shared ledger keeps the `McpExecutionLedger` method shapes (options are optional at the
 * type level for structural compatibility) but refuses finish calls without the leaseToken
 * returned by `begin()` at runtime, in TypeScript and in the atomic Lua scripts.
 */
export interface SharedExecutionLedger extends McpExecutionLedger {
	begin(input: McpExecutionBeginInput): Promise<SharedExecutionBeginResult>;
	complete(key: McpExecutionKey, options?: SharedFinishOptions): Promise<void>;
	markUncertain(
		key: McpExecutionKey,
		reasonCode: string,
		options?: SharedFinishOptions
	): Promise<void>;
	cancel(key: McpExecutionKey, options?: SharedFinishOptions): Promise<void>;
	/** Read one sanitized execution record for diagnostics and contract tests. */
	read(key: McpExecutionKey): Promise<SharedExecutionRecord | null>;
}

const BEGIN_SCRIPT = `
local function fmt(n)
  return string.format('%.0f', n)
end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local leaseMs = tonumber(ARGV[1])
local retentionMs = tonumber(ARGV[2])
local token = ARGV[3]
local key = ARGV[4]
if token == '' then
  return {'error', 'malformed'}
end
local raw = redis.call('GET', KEYS[1])
if not raw then
  local rec = {
    v = 1,
    key = key,
    principalId = ARGV[5],
    connection = ARGV[6],
    tool = ARGV[7],
    status = 'submitted',
    updatedAt = now,
    leaseExpiresAt = now + leaseMs,
    leaseToken = token
  }
  redis.call('SET', KEYS[1], cjson.encode(rec))
  redis.call('PEXPIRE', KEYS[1], retentionMs)
  return {'started', token, fmt(now + leaseMs)}
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or type(rec.status) ~= 'string' or type(rec.updatedAt) ~= 'number' or type(rec.key) ~= 'string' or type(rec.principalId) ~= 'string' or type(rec.connection) ~= 'string' or type(rec.tool) ~= 'string' then
  return {'error', 'malformed'}
end
if rec.key ~= key or rec.principalId ~= ARGV[5] or rec.connection ~= ARGV[6] or rec.tool ~= ARGV[7] then
  return {'error', 'mismatch'}
end
if rec.status == 'succeeded' then
  return {'conflict', 'duplicate', fmt(rec.updatedAt)}
end
if rec.status == 'uncertain' then
  return {'conflict', 'uncertain', fmt(rec.updatedAt)}
end
if rec.status ~= 'submitted' then
  return {'error', 'malformed'}
end
local leaseExpiresAt = tonumber(rec.leaseExpiresAt) or 0
if now < leaseExpiresAt then
  return {'conflict', 'conflict', fmt(rec.updatedAt)}
end
rec.status = 'uncertain'
rec.reasonCode = 'lease-expired'
rec.updatedAt = now
rec.leaseExpiresAt = 0
redis.call('SET', KEYS[1], cjson.encode(rec))
redis.call('PEXPIRE', KEYS[1], retentionMs)
return {'conflict', 'uncertain', fmt(now)}
`;

const COMPLETE_SCRIPT = `
local function fmt(n)
  return string.format('%.0f', n)
end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local retentionMs = tonumber(ARGV[1])
local token = ARGV[2]
local key = ARGV[3]
if token == '' then
  return {'error', 'token'}
end
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'error', 'missing'}
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or type(rec.status) ~= 'string' or type(rec.updatedAt) ~= 'number' or type(rec.key) ~= 'string' then
  return {'error', 'malformed'}
end
if rec.key ~= key then
  return {'error', 'malformed'}
end
if token == '' or type(rec.leaseToken) ~= 'string' or rec.leaseToken == '' or rec.leaseToken ~= token then
  return {'error', 'token'}
end
if rec.status == 'succeeded' then
  redis.call('PEXPIRE', KEYS[1], retentionMs)
  return {'ok', 'succeeded'}
end
if rec.status == 'uncertain' then
  return {'error', 'uncertain'}
end
if rec.status ~= 'submitted' then
  return {'error', 'malformed'}
end
local leaseExpiresAt = tonumber(rec.leaseExpiresAt) or 0
if now >= leaseExpiresAt then
  rec.status = 'uncertain'
  rec.reasonCode = 'lease-expired'
  rec.updatedAt = now
  rec.leaseExpiresAt = 0
  redis.call('SET', KEYS[1], cjson.encode(rec))
  redis.call('PEXPIRE', KEYS[1], retentionMs)
  return {'error', 'lease-expired'}
end
rec.status = 'succeeded'
rec.updatedAt = now
rec.leaseExpiresAt = 0
redis.call('SET', KEYS[1], cjson.encode(rec))
redis.call('PEXPIRE', KEYS[1], retentionMs)
return {'ok', 'completed'}
`;

const UNCERTAIN_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local retentionMs = tonumber(ARGV[1])
local token = ARGV[2]
local key = ARGV[3]
local reasonCode = ARGV[4]
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'error', 'missing'}
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or type(rec.status) ~= 'string' or type(rec.updatedAt) ~= 'number' or type(rec.key) ~= 'string' then
  return {'error', 'malformed'}
end
if rec.key ~= key then
  return {'error', 'malformed'}
end
if token == '' or type(rec.leaseToken) ~= 'string' or rec.leaseToken == '' or rec.leaseToken ~= token then
  return {'error', 'token'}
end
if rec.status == 'succeeded' then
  redis.call('PEXPIRE', KEYS[1], retentionMs)
  return {'ok', 'succeeded'}
end
if rec.status == 'uncertain' then
  rec.reasonCode = reasonCode
  rec.updatedAt = now
  rec.leaseExpiresAt = 0
  redis.call('SET', KEYS[1], cjson.encode(rec))
  redis.call('PEXPIRE', KEYS[1], retentionMs)
  return {'ok', 'uncertain'}
end
if rec.status ~= 'submitted' then
  return {'error', 'malformed'}
end
rec.status = 'uncertain'
rec.reasonCode = reasonCode
rec.updatedAt = now
rec.leaseExpiresAt = 0
redis.call('SET', KEYS[1], cjson.encode(rec))
redis.call('PEXPIRE', KEYS[1], retentionMs)
return {'ok', 'uncertain'}
`;

const CANCEL_SCRIPT = `
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local retentionMs = tonumber(ARGV[1])
local token = ARGV[2]
local key = ARGV[3]
if token == '' then
  return {'error', 'token'}
end
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'ok', 'missing'}
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or type(rec.status) ~= 'string' or type(rec.updatedAt) ~= 'number' or type(rec.key) ~= 'string' then
  return {'error', 'malformed'}
end
if rec.key ~= key then
  return {'error', 'malformed'}
end
if token == '' or type(rec.leaseToken) ~= 'string' or rec.leaseToken == '' or rec.leaseToken ~= token then
  return {'error', 'token'}
end
if rec.status ~= 'submitted' then
  return {'ok', 'unchanged'}
end
local leaseExpiresAt = tonumber(rec.leaseExpiresAt) or 0
if now < leaseExpiresAt then
  redis.call('DEL', KEYS[1])
  return {'ok', 'cancelled'}
end
rec.status = 'uncertain'
rec.reasonCode = 'lease-expired'
rec.updatedAt = now
rec.leaseExpiresAt = 0
redis.call('SET', KEYS[1], cjson.encode(rec))
redis.call('PEXPIRE', KEYS[1], retentionMs)
return {'ok', 'uncertain'}
`;

const READ_SCRIPT = `
local raw = redis.call('GET', KEYS[1])
if not raw then
  return {'none'}
end
local ok, rec = pcall(cjson.decode, raw)
if not ok or type(rec) ~= 'table' or rec.v ~= 1 or type(rec.status) ~= 'string' or type(rec.updatedAt) ~= 'number' or type(rec.key) ~= 'string' or type(rec.principalId) ~= 'string' or type(rec.connection) ~= 'string' or type(rec.tool) ~= 'string' then
  return {'error', 'malformed'}
end
return {'ok', raw}
`;

function validateKey(key: McpExecutionKey): void {
	if (!isMcpExecutionKey(key))
		throw new TypeError('MCP execution keys must be SHA-256 hex digests.');
}

function validateLabel(value: string, field: string): void {
	if (typeof value !== 'string' || !value || value.length > MAX_LABEL_LENGTH)
		throw new TypeError(`MCP execution ${field} must be a bounded non-empty value.`);
}

function validateReasonCode(reasonCode: string): void {
	if (typeof reasonCode !== 'string' || !REASON_CODE.test(reasonCode))
		throw new TypeError('MCP reason code must be a short identifier.');
}

function hasControlCharacters(value: string): boolean {
	for (let index = 0; index < value.length; index++) {
		const code = value.charCodeAt(index);
		if (code < 0x20 || code === 0x7f) return true;
	}
	return false;
}

function requireLeaseToken(options: SharedFinishOptions | undefined): string {
	if (
		options === undefined ||
		options === null ||
		typeof options !== 'object' ||
		typeof options.leaseToken !== 'string' ||
		options.leaseToken.length === 0
	)
		throw new McpRuntimeUnavailableError(
			'Shared MCP execution ledger requires the leaseToken returned by begin().'
		);
	const token = options.leaseToken;
	if (token.length > MAX_TOKEN_LENGTH || hasControlCharacters(token))
		throw new TypeError('MCP execution lease token must be a bounded single-line value.');
	return token;
}

function parseInteger(value: unknown, minimum: number): number | null {
	if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : null;
}

function isStringArray(value: unknown): value is string[] {
	return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function unavailable(code: string): McpRuntimeUnavailableError {
	if (code === 'mismatch')
		return new McpRuntimeUnavailableError('MCP execution record identity mismatch.');
	if (code === 'malformed')
		return new McpRuntimeUnavailableError('MCP execution ledger record is invalid.');
	if (code === 'missing')
		return new McpRuntimeUnavailableError('MCP execution record is unavailable.');
	if (code === 'token')
		return new McpRuntimeUnavailableError('MCP execution lease token does not match.');
	if (code === 'lease-expired')
		return new McpRuntimeUnavailableError('MCP execution lease expired; outcome is uncertain.');
	if (code === 'uncertain')
		return new McpRuntimeUnavailableError('MCP execution record is already uncertain.');
	return new McpRuntimeUnavailableError('MCP execution ledger is unavailable.');
}

function parseBeginResult(result: unknown, key: McpExecutionKey): SharedExecutionBeginResult {
	if (!isStringArray(result)) throw unavailable('malformed');
	if (result[0] === 'started' && result.length === 3) {
		const leaseToken = result[1];
		const leaseExpiresAt = parseInteger(result[2], 1);
		if (!LEASE_TOKEN_PATTERN.test(leaseToken) || leaseExpiresAt === null)
			throw unavailable('malformed');
		return {
			status: 'started',
			key,
			executionRef: key.slice(0, 16),
			leaseToken,
			leaseExpiresAt
		};
	}
	if (result[0] === 'conflict' && result.length === 3) {
		const status = result[1];
		const recordedAt = parseInteger(result[2], 0);
		if (
			(status !== 'duplicate' && status !== 'conflict' && status !== 'uncertain') ||
			recordedAt === null
		)
			throw unavailable('malformed');
		return {
			status,
			key,
			executionRef: key.slice(0, 16),
			recordedAt
		};
	}
	if (result[0] === 'error' && result.length === 2) throw unavailable(result[1]);
	throw unavailable('malformed');
}

function assertOkResult(result: unknown): void {
	if (!isStringArray(result) || result[0] !== 'ok')
		throw unavailable(
			isStringArray(result) && result[0] === 'error' ? (result[1] ?? '') : 'malformed'
		);
}

function parseRecord(value: unknown, key: McpExecutionKey): SharedExecutionRecord | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw unavailable('malformed');
	const source = value as Record<string, unknown>;
	if (source.v !== 1 || source.key !== key) throw unavailable('malformed');
	const principalId = source.principalId;
	const connection = source.connection;
	const tool = source.tool;
	const status = source.status;
	const updatedAt = source.updatedAt;
	if (
		typeof principalId !== 'string' ||
		!principalId ||
		principalId.length > MAX_LABEL_LENGTH ||
		typeof connection !== 'string' ||
		!connection ||
		connection.length > MAX_LABEL_LENGTH ||
		typeof tool !== 'string' ||
		!tool ||
		tool.length > MAX_LABEL_LENGTH ||
		(status !== 'submitted' && status !== 'succeeded' && status !== 'uncertain') ||
		typeof updatedAt !== 'number' ||
		!Number.isSafeInteger(updatedAt) ||
		updatedAt < 0
	)
		throw unavailable('malformed');
	const reasonCode =
		typeof source.reasonCode === 'string' && REASON_CODE.test(source.reasonCode)
			? source.reasonCode
			: undefined;
	const leaseExpiresAt =
		typeof source.leaseExpiresAt === 'number' &&
		Number.isSafeInteger(source.leaseExpiresAt) &&
		source.leaseExpiresAt >= 0
			? source.leaseExpiresAt
			: undefined;
	return {
		key,
		principalId,
		connection,
		tool,
		status: status as McpExecutionStatus,
		updatedAt,
		...(reasonCode ? { reasonCode } : {}),
		...(leaseExpiresAt !== undefined ? { leaseExpiresAt } : {})
	};
}

/**
 * Shared MCP write ledger implemented with one Redis/Valkey key per execution digest.
 * Claiming is atomic; records carry identity fields for owner/tool separation, a lease
 * with token for finish consistency, and a bounded retention TTL. Crashed submissions
 * become uncertain after the lease expires and are never offered as a fresh start.
 */
export function createSharedExecutionLedger(config: SharedStoreConfig): SharedExecutionLedger {
	const client = createRedisRestClient(config);
	const prefix = `${config.prefix}:mcp:ledger:`;
	const keyFor = (key: McpExecutionKey) => `${prefix}${key}`;

	async function run(
		script: string,
		key: McpExecutionKey,
		args: readonly (string | number)[],
		label: string
	): Promise<unknown> {
		try {
			return await client.evalOneKey(script, keyFor(key), args);
		} catch (cause) {
			if (cause instanceof McpRuntimeUnavailableError) throw cause;
			throw new McpRuntimeUnavailableError(label);
		}
	}

	return {
		kind: SHARED_LEDGER_KIND,
		async begin(input: McpExecutionBeginInput): Promise<SharedExecutionBeginResult> {
			validateKey(input.key);
			validateLabel(input.principalId, 'principal');
			validateLabel(input.connection, 'connection');
			validateLabel(input.tool, 'tool');
			const leaseToken = randomBytes(16).toString('hex');
			let result: unknown;
			try {
				result = await client.evalOneKey(BEGIN_SCRIPT, keyFor(input.key), [
					config.leaseMs,
					config.executionRetentionMs,
					leaseToken,
					input.key,
					input.principalId,
					input.connection,
					input.tool
				]);
			} catch {
				throw unavailable('missing');
			}
			return parseBeginResult(result, input.key);
		},
		async complete(key: McpExecutionKey, options?: SharedFinishOptions): Promise<void> {
			validateKey(key);
			const token = requireLeaseToken(options);
			let result: unknown;
			try {
				result = await client.evalOneKey(COMPLETE_SCRIPT, keyFor(key), [
					config.executionRetentionMs,
					token,
					key
				]);
			} catch {
				throw unavailable('missing');
			}
			assertOkResult(result);
		},
		async markUncertain(
			key: McpExecutionKey,
			reasonCode: string,
			options?: SharedFinishOptions
		): Promise<void> {
			validateKey(key);
			validateReasonCode(reasonCode);
			const token = requireLeaseToken(options);
			let result: unknown;
			try {
				result = await client.evalOneKey(UNCERTAIN_SCRIPT, keyFor(key), [
					config.executionRetentionMs,
					token,
					key,
					reasonCode
				]);
			} catch {
				throw unavailable('missing');
			}
			assertOkResult(result);
		},
		async cancel(key: McpExecutionKey, options?: SharedFinishOptions): Promise<void> {
			validateKey(key);
			const token = requireLeaseToken(options);
			let result: unknown;
			try {
				result = await client.evalOneKey(CANCEL_SCRIPT, keyFor(key), [
					config.executionRetentionMs,
					token,
					key
				]);
			} catch {
				throw unavailable('missing');
			}
			assertOkResult(result);
		},
		async read(key: McpExecutionKey): Promise<SharedExecutionRecord | null> {
			validateKey(key);
			const result = await run(READ_SCRIPT, key, [], 'MCP execution ledger is unavailable.');
			if (!isStringArray(result)) throw unavailable('malformed');
			if (result[0] === 'none' && result.length === 1) return null;
			if (result[0] === 'error' && result.length === 2) throw unavailable(result[1]);
			if (result[0] === 'ok' && result.length === 2) {
				let decoded: unknown;
				try {
					decoded = JSON.parse(result[1]);
				} catch {
					throw unavailable('malformed');
				}
				return parseRecord(decoded, key);
			}
			throw unavailable('malformed');
		}
	};
}
