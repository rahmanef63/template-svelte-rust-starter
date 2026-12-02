import { describe, expect, it } from 'vitest';
import { createBlueprint, type BlueprintInput } from '../scripts/project-blueprint';

const base: BlueprintInput = {
	slug: 'sample',
	owner: 'example',
	productionOrigin: 'https://sample.example.com',
	stagingOrigin: 'https://staging.sample.example.com',
	auth: 'google-oidc',
	rust: true,
	storage: false,
	analytics: false
};

describe('project provisioning blueprint', () => {
	it('separates staging and production with exact callback paths', () => {
		const plan = createBlueprint(base);
		expect(plan.environments[1].redirectUri).toBe(
			'https://staging.sample.example.com/auth/callback'
		);
		expect(plan.environments[2].hosting).toBe('cloudflare');
		expect(plan.environments[1].rustService).not.toBe(plan.environments[2].rustService);
		expect(createBlueprint({ ...base, auth: 'better-auth' }).environments[2].redirectUri).toBe(
			'https://sample.example.com/api/auth/callback/google'
		);
	});
	it('does not include disabled capability tasks or guess provider URLs', () => {
		const plan = createBlueprint({ ...base, auth: 'none', rust: false });
		expect(plan.steps.map((step) => step.id)).not.toContain('google-oauth');
		expect(plan.steps.map((step) => step.id)).not.toContain('rust');
		expect(plan.environments[0].resourceOutputs).toEqual([]);
		expect(plan.googleBranding).toBeNull();
		expect(JSON.stringify(plan)).not.toContain('CLIENT_SECRET');
	});
	it('rejects unsafe origins and environment collisions', () => {
		expect(() => createBlueprint({ ...base, stagingOrigin: base.productionOrigin })).toThrow();
		expect(() =>
			createBlueprint({ ...base, productionOrigin: 'https://user:pass@example.com' })
		).toThrow();
		expect(() =>
			createBlueprint({ ...base, productionOrigin: 'https://example.com/path' })
		).toThrow();
	});
	it('allows staging QA before preparing production resources', () => {
		const plan = createBlueprint({ ...base, storage: true });
		const order = plan.steps.map((step) => step.id);
		const stagingQa = order.indexOf('staging-qa');
		expect(stagingQa).toBeGreaterThan(order.indexOf('environment-sync'));
		for (const step of [
			'cloudflare-production',
			'rust-production',
			'r2-production',
			'production-environment-sync',
			'release'
		]) {
			expect(order.indexOf(step)).toBeGreaterThan(stagingQa);
		}
		expect(plan.googleBranding?.scopes).toEqual(['openid', 'email']);
		expect(createBlueprint({ ...base, auth: 'better-auth' }).googleBranding?.scopes).toContain(
			'profile'
		);
	});

	it('emits a dependency-ordered graph with no missing steps', () => {
		for (const auth of ['none', 'google-oidc', 'better-auth'] as const) {
			for (const enabled of [false, true]) {
				const seen = new Set<string>();
				for (const step of createBlueprint({
					...base,
					auth,
					rust: enabled,
					storage: enabled,
					analytics: enabled
				}).steps) {
					expect(step.dependsOn.every((id) => seen.has(id))).toBe(true);
					expect(seen.has(step.id)).toBe(false);
					seen.add(step.id);
				}
			}
		}
	});
});
