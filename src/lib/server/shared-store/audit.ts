import {
	McpRuntimeUnavailableError,
	type McpAuditEvent,
	type McpAuditEventSink
} from '../mcp/contracts';
import { sanitizeMcpAuditEvent } from '../mcp/audit';
import type { SharedStoreConfig } from './config';
import { createRedisRestClient } from './redis-rest';

export const SHARED_AUDIT_KIND = 'shared-redis';
const MAX_EVENT_BYTES = 8_192;

const RECORD_SCRIPT = `
redis.call('RPUSH', KEYS[1], ARGV[3])
redis.call('LTRIM', KEYS[1], -tonumber(ARGV[2]), -1)
redis.call('PEXPIRE', KEYS[1], tonumber(ARGV[1]))
return {'ok'}
`;

const SNAPSHOT_SCRIPT = `
local items = redis.call('LRANGE', KEYS[1], 0, tonumber(ARGV[1]) - 1)
return items
`;

export type SharedAuditSink = McpAuditEventSink & {
	/** Read bounded allowlisted events (oldest first) for diagnostics and contract tests. */
	snapshot(limit?: number): Promise<readonly McpAuditEvent[]>;
};

/**
 * Shared bounded audit sink backed by one Redis/Valkey list key. Events are sanitized
 * through the existing allowlist before encoding; only the allowlisted record is sent.
 */
export function createSharedAuditSink(config: SharedStoreConfig): SharedAuditSink {
	const client = createRedisRestClient(config);
	const key = `${config.prefix}:mcp:audit`;

	return {
		kind: SHARED_AUDIT_KIND,
		async record(event: McpAuditEvent): Promise<void> {
			const clean = sanitizeMcpAuditEvent(event);
			if (!clean) throw new TypeError('MCP audit event is invalid.');
			const payload = JSON.stringify(clean);
			if (new TextEncoder().encode(payload).byteLength > MAX_EVENT_BYTES)
				throw new TypeError('MCP audit event is too large.');
			let result: unknown;
			try {
				result = await client.evalOneKey(RECORD_SCRIPT, key, [
					config.auditRetentionMs,
					config.maxAuditEvents,
					payload
				]);
			} catch {
				throw new McpRuntimeUnavailableError('MCP audit sink is unavailable.');
			}
			if (!Array.isArray(result) || result.length !== 1 || result[0] !== 'ok')
				throw new McpRuntimeUnavailableError('MCP audit sink is unavailable.');
		},
		async snapshot(limit = config.maxAuditEvents): Promise<readonly McpAuditEvent[]> {
			if (!Number.isSafeInteger(limit) || limit < 1)
				throw new TypeError('MCP audit snapshot limit must be a positive safe integer.');
			const bounded = Math.min(limit, config.maxAuditEvents);
			let result: unknown;
			try {
				result = await client.evalOneKey(SNAPSHOT_SCRIPT, key, [bounded]);
			} catch {
				throw new McpRuntimeUnavailableError('MCP audit sink is unavailable.');
			}
			if (!Array.isArray(result) || result.some((item) => typeof item !== 'string'))
				throw new McpRuntimeUnavailableError('MCP audit sink is unavailable.');
			const events: McpAuditEvent[] = [];
			for (const item of result) {
				let decoded: unknown;
				try {
					decoded = JSON.parse(item);
				} catch {
					throw new McpRuntimeUnavailableError('MCP audit sink contains an invalid event.');
				}
				const clean = sanitizeMcpAuditEvent(decoded);
				if (!clean)
					throw new McpRuntimeUnavailableError('MCP audit sink contains an invalid event.');
				events.push(clean);
			}
			return events;
		}
	};
}
