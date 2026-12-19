import type { QuotaLimiterBinding } from '../limits/registry.ts';
import type { McpRuntimeBinding } from '../mcp/runtime.ts';
import {
	createSharedStoreFromEnv,
	type SharedStoreAdapters,
	type SharedStoreEnv
} from './index.ts';

export type SharedStoreWiringResult = 'disabled' | 'configured' | 'invalid';

export interface SharedStoreWiringTargets {
	readonly configureQuota: (binding: QuotaLimiterBinding) => void;
	readonly configureMcp: (binding: McpRuntimeBinding) => void;
}

/**
 * Opt-in startup binding for the shared store. When SHARED_STORE_URL is absent the
 * local defaults stay untouched; an invalid configured endpoint stays unbound so
 * shared request modes fail closed instead of falling back to process-local state.
 */
export function configureSharedStoreFromEnv(
	env: SharedStoreEnv,
	targets: SharedStoreWiringTargets
): SharedStoreWiringResult {
	if (!env.SHARED_STORE_URL?.trim()) return 'disabled';
	let adapters: SharedStoreAdapters;
	try {
		adapters = createSharedStoreFromEnv(env);
	} catch {
		return 'invalid';
	}
	targets.configureQuota({ mode: 'shared', adapter: adapters.quota });
	targets.configureMcp({
		audit: { mode: 'shared', adapter: adapters.audit },
		ledger: { mode: 'shared', adapter: adapters.ledger }
	});
	return 'configured';
}

export type { SharedStoreAdapters };
