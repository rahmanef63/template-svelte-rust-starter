import type { QuotaAdapter } from '../limits/quota';
import { createSharedAuditSink, type SharedAuditSink } from './audit';
import {
	resolveSharedStoreConfigFromEnv,
	type SharedStoreConfig,
	type SharedStoreEnv,
	type SharedStoreOptions
} from './config';
import { createSharedExecutionLedger, type SharedExecutionLedger } from './ledger';
import { createSharedQuotaAdapter } from './quota';

export * from './config';
export * from './redis-rest';
export * from './quota';
export * from './ledger';
export * from './audit';

export type SharedStoreAdapters = {
	readonly quota: QuotaAdapter;
	readonly ledger: SharedExecutionLedger;
	readonly audit: SharedAuditSink;
};

/** Create quota, MCP ledger and MCP audit adapters bound to one shared store config. */
export function createSharedStore(config: SharedStoreConfig): SharedStoreAdapters {
	return {
		quota: createSharedQuotaAdapter(config),
		ledger: createSharedExecutionLedger(config),
		audit: createSharedAuditSink(config)
	};
}

/** Resolve runtime environment values passed by the caller and create all adapters. */
export function createSharedStoreFromEnv(
	env: SharedStoreEnv,
	overrides: Partial<SharedStoreOptions> = {}
): SharedStoreAdapters {
	return createSharedStore(resolveSharedStoreConfigFromEnv(env, overrides));
}
