import {
	QuotaUnavailableError,
	validateQuotaInput,
	type QuotaAdapter,
	type QuotaConsumeInput,
	type QuotaDecision
} from '../limits/quota';
import type { SharedStoreConfig } from './config';
import { createRedisRestClient } from './redis-rest';

export const SHARED_QUOTA_KIND = 'shared-redis';

/**
 * Single-key atomic fixed-window check-and-increment. Uses Redis server TIME for the
 * window, stores `count:resetAt` in one string key and expires it at resetAt.
 */
const QUOTA_SCRIPT = `
local function fmt(n)
  return string.format('%.0f', n)
end
local t = redis.call('TIME')
local now = tonumber(t[1]) * 1000 + math.floor(tonumber(t[2]) / 1000)
local limit = tonumber(ARGV[1])
local windowMs = tonumber(ARGV[2])
local raw = redis.call('GET', KEYS[1])
local count = 0
local resetAt = now + windowMs
if raw then
  local c, r = string.match(raw, '^(%d+):(%d+)$')
  if not c or not r then
    return {'error', 'malformed'}
  end
  count = tonumber(c)
  resetAt = tonumber(r)
  if not count or not resetAt or count < 0 or resetAt ~= resetAt or resetAt == math.huge or resetAt <= 0 then
    return {'error', 'malformed'}
  end
  if resetAt <= now then
    count = 0
    resetAt = now + windowMs
  end
end
if count >= limit then
  local retry = math.ceil((resetAt - now) / 1000)
  if retry < 1 then
    retry = 1
  end
  return {'denied', fmt(resetAt), fmt(retry)}
end
count = count + 1
redis.call('SET', KEYS[1], fmt(count) .. ':' .. fmt(resetAt))
redis.call('PEXPIREAT', KEYS[1], fmt(resetAt))
return {'allowed', fmt(limit - count), fmt(resetAt)}
`;

function parseInteger(value: unknown, minimum: number): number | null {
	if (typeof value !== 'string' || !/^\d{1,16}$/.test(value)) return null;
	const parsed = Number(value);
	return Number.isSafeInteger(parsed) && parsed >= minimum ? parsed : null;
}

function parseDecision(result: unknown): QuotaDecision {
	if (!Array.isArray(result) || result.length !== 3 || typeof result[0] !== 'string')
		throw new QuotaUnavailableError('Shared quota store returned an invalid response.');
	if (result[0] === 'error')
		throw new QuotaUnavailableError('Shared quota store record is invalid.');
	if (result[0] === 'allowed') {
		const remaining = parseInteger(result[1], 0);
		const resetAt = parseInteger(result[2], 1);
		if (remaining === null || resetAt === null)
			throw new QuotaUnavailableError('Shared quota store returned an invalid response.');
		return { allowed: true, remaining, resetAt };
	}
	if (result[0] === 'denied') {
		const resetAt = parseInteger(result[1], 1);
		const retryAfterSeconds = parseInteger(result[2], 1);
		if (resetAt === null || retryAfterSeconds === null)
			throw new QuotaUnavailableError('Shared quota store returned an invalid response.');
		return { allowed: false, remaining: 0, resetAt, retryAfterSeconds };
	}
	throw new QuotaUnavailableError('Shared quota store returned an invalid response.');
}

/**
 * Shared fixed-window quota adapter backed by one Redis/Valkey key per hashed principal.
 * Store failures, malformed responses and timeouts throw QuotaUnavailableError; there is
 * no fallback to process-local counters.
 */
export function createSharedQuotaAdapter(config: SharedStoreConfig): QuotaAdapter {
	const client = createRedisRestClient(config);
	const prefix = `${config.prefix}:quota:`;
	return {
		kind: SHARED_QUOTA_KIND,
		async consume(input: QuotaConsumeInput): Promise<QuotaDecision> {
			validateQuotaInput(input);
			if (input.windowMs > config.maxQuotaWindowMs)
				throw new TypeError('Quota windowMs exceeds the shared adapter maximum.');
			try {
				const result = await client.evalOneKey(QUOTA_SCRIPT, `${prefix}${input.key}`, [
					input.limit,
					input.windowMs
				]);
				return parseDecision(result);
			} catch (cause) {
				if (cause instanceof QuotaUnavailableError) throw cause;
				throw new QuotaUnavailableError();
			}
		}
	};
}
