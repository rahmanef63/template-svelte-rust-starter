import {
	DEFAULT_QUOTA_CAPACITY,
	consumeFixedWindow,
	type QuotaAdapter,
	type QuotaBucket,
	type QuotaConsumeInput,
	type QuotaDecision
} from './quota';

export type SharedQuotaMockOptions = {
	/** Clock in Unix milliseconds; injectable to test expiry deterministically. */
	now?: () => number;
	/** Maximum active buckets before failing closed. */
	maxBuckets?: number;
};

export type SharedQuotaMockEntry = {
	/** Always a SHA-256 hex key, never a raw credential or principal. */
	readonly key: string;
	readonly count: number;
	readonly resetAt: number;
};

export type SharedQuotaMock = {
	/** Inspect stored keys and counters for test assertions. */
	readonly store: {
		snapshot(): SharedQuotaMockEntry[];
	};
	/** Create another adapter bound to the same fake store, simulating one app instance. */
	instance(kind?: string): QuotaAdapter;
};

/**
 * Test-only in-memory stand-in for a shared atomic quota store. Operations are serialized
 * through a promise queue so multiple instance adapters observe atomic check-and-increment.
 * This is not a production shared service and must not be wired into a deployment.
 */
export function createSharedQuotaMock(options: SharedQuotaMockOptions = {}): SharedQuotaMock {
	const maxBuckets = options.maxBuckets ?? DEFAULT_QUOTA_CAPACITY;
	if (!Number.isSafeInteger(maxBuckets) || maxBuckets < 1)
		throw new TypeError('Shared quota mock capacity must be a positive safe integer.');
	const now = options.now ?? Date.now;
	const buckets = new Map<string, QuotaBucket>();
	let queue: Promise<void> = Promise.resolve();

	function enqueue<T>(operation: () => T | Promise<T>): Promise<T> {
		const result = queue.then(operation);
		queue = result.then(
			() => undefined,
			() => undefined
		);
		return result;
	}

	function consume(input: QuotaConsumeInput): Promise<QuotaDecision> {
		return enqueue(() => consumeFixedWindow(buckets, input, now(), maxBuckets));
	}

	return {
		store: {
			snapshot: () =>
				[...buckets.entries()].map(([key, bucket]) => ({
					key,
					count: bucket.count,
					resetAt: bucket.resetAt
				}))
		},
		instance: (kind = 'shared-mock') => ({ kind, consume })
	};
}
