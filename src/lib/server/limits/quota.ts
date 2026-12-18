import { createHash } from 'node:crypto';

export const DEFAULT_QUOTA_LIMIT = 20;
export const DEFAULT_QUOTA_WINDOW_MS = 60_000;
export const DEFAULT_QUOTA_CAPACITY = 1024;
export const HASHED_QUOTA_KEY_PATTERN = /^[0-9a-f]{64}$/;

/** SHA-256 hex digest of a scope and principal. Raw credentials and emails never enter adapters. */
export type HashedQuotaKey = string & { readonly __brand: 'HashedQuotaKey' };

export type QuotaConsumeInput = {
	readonly key: HashedQuotaKey;
	/** Maximum allowed consumes per fixed window. Positive safe integer. */
	readonly limit: number;
	/** Fixed window length in milliseconds. Positive safe integer. */
	readonly windowMs: number;
};

export type QuotaAllowed = {
	readonly allowed: true;
	readonly remaining: number;
	/** Unix milliseconds when the current window resets. */
	readonly resetAt: number;
};

export type QuotaDenied = {
	readonly allowed: false;
	readonly remaining: 0;
	/** Unix milliseconds when the current window resets. */
	readonly resetAt: number;
	/** Whole seconds to wait before retrying; at least one. */
	readonly retryAfterSeconds: number;
};

export type QuotaDecision = QuotaAllowed | QuotaDenied;

export interface QuotaAdapter {
	/** Diagnostic label only; never include credentials or principal data. */
	readonly kind: string;
	/**
	 * Atomically check the hashed key against the fixed window and, when allowed,
	 * increment its counter. Shared adapters must implement this in the external store.
	 */
	consume(input: QuotaConsumeInput): Promise<QuotaDecision>;
}

export class QuotaUnavailableError extends Error {
	constructor(message = 'The rate limiter is unavailable.') {
		super(message);
		this.name = 'QuotaUnavailableError';
	}
}

export function isHashedQuotaKey(value: string): value is HashedQuotaKey {
	return HASHED_QUOTA_KEY_PATTERN.test(value);
}

/**
 * Derive the storage key for a scope and principal. Scopes keep operator tokens,
 * sessions and MCP server tokens in separate buckets even when values collide.
 */
export function hashQuotaKey(scope: string, principal: string): HashedQuotaKey {
	if (!/^[a-z0-9][a-z0-9:_-]{0,63}$/.test(scope))
		throw new TypeError('Quota scope must be a short lowercase identifier.');
	if (!principal || principal.length > 8192)
		throw new TypeError('Quota principal must be a bounded non-empty value.');
	return createHash('sha256')
		.update('starter-quota:v1\0')
		.update(scope)
		.update('\0')
		.update(principal)
		.digest('hex') as HashedQuotaKey;
}

export function validateQuotaInput(input: QuotaConsumeInput): void {
	if (!isHashedQuotaKey(input.key))
		throw new TypeError('Quota keys must be SHA-256 hex hashes of scoped principals.');
	if (!Number.isSafeInteger(input.limit) || input.limit < 1)
		throw new TypeError('Quota limit must be a positive safe integer.');
	if (!Number.isSafeInteger(input.windowMs) || input.windowMs < 1)
		throw new TypeError('Quota windowMs must be a positive safe integer.');
}

export type QuotaBucket = { count: number; resetAt: number };

/**
 * Fixed-window check-and-increment over a map. Callers must serialize or otherwise
 * make this operation atomic when the map is shared between processes.
 */
export function consumeFixedWindow(
	buckets: Map<string, QuotaBucket>,
	input: QuotaConsumeInput,
	now: number,
	maxBuckets: number
): QuotaDecision {
	validateQuotaInput(input);
	for (const [id, bucket] of buckets) if (bucket.resetAt <= now) buckets.delete(id);
	const bucket = buckets.get(input.key);
	if (bucket) {
		if (bucket.count >= input.limit)
			return {
				allowed: false,
				remaining: 0,
				resetAt: bucket.resetAt,
				retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))
			};
		bucket.count++;
		return { allowed: true, remaining: input.limit - bucket.count, resetAt: bucket.resetAt };
	}
	if (buckets.size >= maxBuckets)
		throw new QuotaUnavailableError('The quota store is at capacity.');
	const resetAt = now + input.windowMs;
	buckets.set(input.key, { count: 1, resetAt });
	return { allowed: true, remaining: input.limit - 1, resetAt };
}
