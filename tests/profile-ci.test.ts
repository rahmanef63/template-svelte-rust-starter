import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { profileCi } from '../scripts/profile-ci';

const profiles = ['site', 'data', 'rust', 'demo'] as const;

function repoFile(relative: string): string {
	return readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8');
}

const packageScripts = (JSON.parse(repoFile('package.json')) as { scripts: Record<string, string> })
	.scripts;
const sourceCi = repoFile('.github/workflows/ci.yml');
const nodeVersion = repoFile('.node-version').trim();

function pinnedUse(action: string): string {
	const match = sourceCi.match(new RegExp(`${action}@[0-9a-f]{40}(?: # v[0-9.]+)?`));
	if (!match) throw new Error(`ci.yml is missing a pinned ${action} reference`);
	return match[0];
}

function bunRunScripts(yaml: string): string[] {
	return [...yaml.matchAll(/^\s*-\s+run:\s+bun run (\S+)\s*$/gm)].map((match) => match[1]);
}

function assertWorkflowShape(yaml: string): void {
	expect(yaml.endsWith('\n')).toBe(true);
	expect(yaml).not.toMatch(/\t/);
	expect(yaml).not.toMatch(/[ \t]+$/m);
	const lines = yaml.trimEnd().split('\n');
	for (const line of lines) {
		if (!line) continue;
		const indent = line.length - line.trimStart().length;
		expect(indent % 2).toBe(0);
	}
	expect(lines[0]).toBe('name: CI');
	const topLevel = lines.filter((line) => /^\S/.test(line)).map((line) => line.split(':')[0]);
	expect(topLevel).toEqual(['name', 'on', 'permissions', 'concurrency', 'jobs']);
	expect(yaml).toMatch(
		/^on:\n {2}push:\n {4}branches: \[main\]\n {2}pull_request:\n {2}workflow_dispatch:\n/m
	);
	const permissions = yaml.match(/^permissions:\n((?: {2}\S.*\n)+)/m);
	expect(permissions?.[1]).toBe('  contents: read\n');
	expect(yaml.match(/^permissions:/gm)).toHaveLength(1);
	expect(yaml).toMatch(
		/^ {2}verify:\n {4}runs-on: ubuntu-latest\n {4}timeout-minutes: \d+\n {4}steps:\n/m
	);
}

function assertPinnedSetup(yaml: string, rust: boolean): void {
	const uses = yaml.split('\n').filter((line) => /^\s*-\s+uses:/.test(line));
	expect(uses).toHaveLength(rust ? 4 : 3);
	if (rust) {
		expect(yaml).toContain(pinnedUse('taiki-e/install-action'));
		expect(yaml).toContain('tool: cargo-audit@0.23.0');
		expect(yaml).toContain('cargo audit --file backend/Cargo.lock');
	}
	expect(yaml).toContain('      - run: bun audit');
	expect(yaml).toContain(
		"DEPLOY_TARGET: cloudflare\n          CLOUDFLARE_VITE_FORCE_LOCAL: 'true'"
	);
	expect(yaml).not.toContain('continue-on-error');
	for (const line of uses) {
		expect(line).toMatch(/^\s*-\s+uses: [\w.-]+\/[\w.-]+@[0-9a-f]{40}(?: # v\d+\.\d+\.\d+)?$/);
	}
	expect(yaml).toContain(`- uses: ${pinnedUse('actions/checkout')}`);
	expect(yaml).toContain(`- uses: ${pinnedUse('actions/setup-node')}`);
	expect(yaml).toContain(`- uses: ${pinnedUse('oven-sh/setup-bun')}`);
	expect(nodeVersion).toMatch(/^\d+\.\d+\.\d+$/);
	expect(yaml).toContain('node-version-file: .node-version');
	expect(yaml).not.toMatch(/^\s+node-version:/m);
	expect(yaml).not.toContain('24.24.0');
	expect(yaml).toContain('bun-version-file: package.json');
	expect(yaml).toContain('      - run: bun install --frozen-lockfile');
	expect(yaml.match(/bun install/g)).toHaveLength(1);
	const checkout = yaml.indexOf('actions/checkout@');
	const node = yaml.indexOf('actions/setup-node@');
	const bun = yaml.indexOf('oven-sh/setup-bun@');
	const install = yaml.indexOf('bun install --frozen-lockfile');
	expect(checkout).toBeLessThan(node);
	expect(node).toBeLessThan(bun);
	expect(bun).toBeLessThan(install);
	expect(install).toBeLessThan(yaml.indexOf('bun run verify'));
}

function assertMinimalSafeWorkflow(yaml: string): void {
	expect(yaml).not.toMatch(/\bsecrets\b/i);
	expect(yaml).not.toMatch(/\bGH_TOKEN\b/);
	expect(yaml).not.toMatch(/\b(?:deploy|deployment|publish|release-review)\b/i);
	expect(yaml).not.toMatch(/\b(?:gitleaks|git log|git rev-list|docker|sudo)\b/i);
	expect(yaml).not.toMatch(/pull_request_target/);
	expect(yaml).not.toMatch(/\bwrite\b/);
	expect(yaml).not.toMatch(/^permissions:\n\s+actions:/m);
}

function assertReferencedScripts(profile: (typeof profiles)[number], yaml: string): void {
	const declared = new Set(Object.keys(packageScripts));
	// The parent contract adds test:smoke to site/data/rust package scripts.
	if (profile !== 'demo') declared.add('test:smoke');
	const scripts = bunRunScripts(yaml);
	expect(scripts.length).toBeGreaterThan(0);
	for (const script of scripts) expect(declared.has(script), script).toBe(true);
}

describe('profileCi', () => {
	for (const profile of profiles) {
		it(`emits a minimal standalone GitHub Actions workflow for ${profile}`, () => {
			const yaml = profileCi(profile);
			assertWorkflowShape(yaml);
			assertPinnedSetup(yaml, profile === 'rust' || profile === 'demo');
			assertMinimalSafeWorkflow(yaml);
			assertReferencedScripts(profile, yaml);
		});
	}

	it('runs verify and test:smoke without backend or browser steps for site and data', () => {
		for (const profile of ['site', 'data'] as const) {
			const yaml = profileCi(profile);
			expect(bunRunScripts(yaml)).toEqual(['verify', 'build', 'test:smoke']);
			expect(yaml.indexOf('bun run verify')).toBeLessThan(yaml.indexOf('bun run test:smoke'));
			expect(yaml).not.toMatch(/cargo|test:api|playwright|test:e2e|test:dev/);
		}
		expect(bunRunScripts(profileCi('site'))).toEqual(bunRunScripts(profileCi('data')));
	});

	it('runs locked Rust checks only for rust and demo', () => {
		for (const profile of ['rust', 'demo'] as const) {
			const yaml = profileCi(profile);
			expect(yaml).toContain('cargo fmt --check --manifest-path backend/Cargo.toml');
			expect(yaml).toContain(
				'cargo clippy --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings'
			);
			expect(yaml).toContain('bun run test:api');
			expect(yaml.indexOf('cargo fmt --check')).toBeLessThan(yaml.indexOf('cargo clippy'));
			expect(yaml.indexOf('cargo clippy')).toBeLessThan(yaml.indexOf('bun run test:api'));
			expect(yaml.indexOf('bun run test:api')).toBeLessThan(yaml.indexOf('bun run verify'));
		}
		expect(bunRunScripts(profileCi('rust'))).toEqual(['test:api', 'verify', 'build', 'test:smoke']);
	});

	it('runs demo browser suites with installed Playwright browsers and skips test:smoke', () => {
		const yaml = profileCi('demo');
		expect(bunRunScripts(yaml)).toEqual([
			'test:api',
			'verify',
			'build',
			'test:e2e',
			'test:dev',
			'test:pwa'
		]);
		expect(yaml).not.toContain('test:smoke');
		const install = yaml.indexOf('bunx playwright install --with-deps chromium firefox webkit');
		expect(install).toBeGreaterThan(yaml.indexOf('bun run verify'));
		expect(install).toBeLessThan(yaml.indexOf('bun run test:e2e'));
		expect(yaml.indexOf('bun run test:e2e')).toBeLessThan(yaml.indexOf('bun run test:dev'));
		for (const profile of ['site', 'data', 'rust'] as const) {
			const reduced = profileCi(profile);
			expect(reduced).not.toContain('playwright');
			expect(reduced).not.toContain('test:e2e');
			expect(reduced).not.toContain('test:dev');
		}
	});

	it('rejects unknown profiles at runtime', () => {
		expect(() => profileCi('unknown' as never)).toThrow(/Unsupported CI profile/);
	});
});
