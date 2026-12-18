import {
	DEFAULT_QUOTA_CAPACITY,
	consumeFixedWindow,
	type QuotaAdapter,
	type QuotaBucket,
	type QuotaConsumeInput,
	type QuotaDecision
} from './quota';

export type LocalQuotaAdapterOptions = {
	/** Maximum active buckets before failing closed as unavailable. */
	maxBuckets?: number;
	/** Clock in Unix milliseconds; injectable for deterministic tests. */
	now?: () => number;
};

/**
 * Process-local fixed-window adapter. Counters live only in this process, are lost on
 * restart and are not shared across replicas. Use a bound shared adapter when scaling.
 */
export function createLocalQuotaAdapter(options: LocalQuotaAdapterOptions = {}): QuotaAdapter {
	const maxBuckets = options.maxBuckets ?? DEFAULT_QUOTA_CAPACITY;
	if (!Number.isSafeInteger(maxBuckets) || maxBuckets < 1)
		throw new TypeError('Local quota capacity must be a positive safe integer.');
	const now = options.now ?? Date.now;
	const buckets = new Map<string, QuotaBucket>();
	return {
		kind: 'local',
		async consume(input: QuotaConsumeInput): Promise<QuotaDecision> {
			return consumeFixedWindow(buckets, input, now(), maxBuckets);
		}
	};
}
