import { describe, expect, it, vi } from 'vitest';
import { configureSharedStoreFromEnv } from '../src/lib/server/shared-store/wiring';

describe('shared store startup wiring', () => {
	it('keeps local defaults untouched when no shared URL is configured', () => {
		const configureQuota = vi.fn();
		const configureMcp = vi.fn();
		expect(
			configureSharedStoreFromEnv({ SHARED_STORE_URL: '' }, { configureQuota, configureMcp })
		).toBe('disabled');
		expect(configureQuota).not.toHaveBeenCalled();
		expect(configureMcp).not.toHaveBeenCalled();
	});

	it('binds quota, MCP audit and MCP ledger to one shared store configuration', () => {
		const configureQuota = vi.fn();
		const configureMcp = vi.fn();
		expect(
			configureSharedStoreFromEnv(
				{
					SHARED_STORE_URL: 'http://127.0.0.1:8791',
					SHARED_STORE_TOKEN: 'synthetic-token',
					SHARED_STORE_PREFIX: 'wiring-test'
				},
				{ configureQuota, configureMcp }
			)
		).toBe('configured');
		expect(configureQuota).toHaveBeenCalledWith(
			expect.objectContaining({
				mode: 'shared',
				adapter: expect.objectContaining({ kind: 'shared-redis' })
			})
		);
		expect(configureMcp).toHaveBeenCalledWith({
			audit: { mode: 'shared', adapter: expect.objectContaining({ kind: 'shared-redis' }) },
			ledger: { mode: 'shared', adapter: expect.objectContaining({ kind: 'shared-redis' }) }
		});
	});

	it('leaves invalid shared configuration unbound so shared modes fail closed', () => {
		const configureQuota = vi.fn();
		const configureMcp = vi.fn();
		expect(
			configureSharedStoreFromEnv(
				{ SHARED_STORE_URL: 'http://remote.example:8791', SHARED_STORE_PREFIX: 'bad prefix!' },
				{ configureQuota, configureMcp }
			)
		).toBe('invalid');
		expect(configureQuota).not.toHaveBeenCalled();
		expect(configureMcp).not.toHaveBeenCalled();
	});
});
