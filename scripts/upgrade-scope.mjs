// Pure scope and path classification rules for the local upgrade helper.
// Mirrors scripts/scaffold.ts and scripts/profile-templates.ts conceptually without
// importing them or running generator side effects.

import { exampleEnvs } from './example-envs.mjs';

export const PROFILES = ['site', 'data', 'rust', 'demo'];

export function isExampleEnvName(name) {
	return exampleEnvs.has(name);
}

// Files scaffold.ts copies for every non-demo profile.
const COMMON = new Set([
	'LICENSE',
	'.gitignore',
	'.node-version',
	'src/app.html',
	'src/app.d.ts',
	'src/hooks.server.ts',
	'src/lib/version.ts',
	'src/lib/server/security-headers.ts',
	'src/lib/server/observability/index.ts',
	'src/routes/api/csp-report/+server.ts',
	'adapters.js',
	'tsconfig.json',
	'cloudflare.config.ts',
	'version.json'
]);

// Files scaffold.ts or profile-templates.ts writes for reduced profiles. Some also exist
// upstream; they are relevant so users see upstream changes, but they are product-generated.
const REDUCED_GENERATED = new Set([
	'src/hooks.server.ts',
	'src/routes/+page.server.ts',
	'package.json',
	'.env.example',
	'src/env.ts',
	'src/lib/config/app.ts',
	'src/lib/config/public-pages.ts',
	'src/lib/config/metadata.ts',
	'src/routes/+layout.svelte',
	'src/routes/+layout.server.ts',
	'src/routes/+error.svelte',
	'src/routes/+page.svelte',
	'src/routes/robots.txt/+server.ts',
	'src/routes/sitemap.xml/+server.ts',
	'scripts/profile-smoke.mjs',
	'vite.config.ts',
	'cloudflare.config.ts',
	'version.json',
	'README.md',
	'AGENTS.md',
	'docs/code-map.md',
	'.github/workflows/ci.yml'
]);

const RUST_PATHS =
	/^(backend\/|rust-toolchain\.toml|src\/lib\/(server\/backend\/|backend\.ts)|src\/routes\/api\/backend\/)/;

const LOCK_NAMES = new Set([
	'bun.lock',
	'bun.lockb',
	'Cargo.lock',
	'package-lock.json',
	'pnpm-lock.yaml',
	'yarn.lock'
]);

const BRAND_EXACT = new Set([
	'src/lib/config/app.ts',
	'src/lib/config/product.ts',
	'assets.config.ts',
	'README.md',
	'starter-origin.json',
	'.github/workflows/ci.yml'
]);

const TRANSLATION_DIRS = new Set([
	'locale',
	'locales',
	'i18n',
	'translation',
	'translations',
	'lang',
	'languages',
	'messages'
]);

export function isExcludedPath(path) {
	const segments = path.split('/');
	if (segments[0] === '.github') return true;
	if (segments.some((segment) => segment === '.mso' || segment === '.agent')) return true;
	if (
		segments
			.slice(0, -1)
			.some((segment) => segment.startsWith('.dev.vars') || segment.startsWith('.env'))
	)
		return true;
	const name = segments[segments.length - 1];
	if (isExampleEnvName(path)) return false;
	if (name.startsWith('.dev.vars')) return true;
	return name.startsWith('.env');
}

export function isLockfilePath(path) {
	const name = path.split('/').pop() ?? path;
	return LOCK_NAMES.has(name);
}

export function isReducedGeneratedPath(path) {
	return REDUCED_GENERATED.has(path);
}

export function isBrandPath(path) {
	if (BRAND_EXACT.has(path)) return true;
	if (path.startsWith('docs/') || path.startsWith('static/brand/')) return true;
	if (path.includes('/')) return false;
	if (path.toLowerCase().endsWith('.md')) return true;
	return isExampleEnvName(path);
}

export function isMigrationPath(path) {
	if (path === 'src/convex/schema.ts') return true;
	if (path.startsWith('src/convex/_generated/')) return true;
	if (/(^|\/)migrations?\//.test(path)) return true;
	if (/^backend\/(?:.*\/)?(?:schema|migrations?)\.[^/]+$/.test(path)) return true;
	return /^src\/convex\/.*migration[^/]*$/i.test(path);
}

export function isGeneratedTranslationPath(path) {
	const lower = path.toLowerCase();
	const segments = lower.split('/');
	const name = segments[segments.length - 1];
	if (/\.(po|pot|mo|xliff|xlf|arb|ftl)$/.test(name)) return true;
	if (segments.slice(0, -1).some((segment) => TRANSLATION_DIRS.has(segment))) return true;
	return (
		/(^|[.-])(locale|locales|i18n|translation|translations)([.-]|$)/.test(name) &&
		/\.(json|ya?ml|ts|js|mjs|cjs)$/.test(name)
	);
}

export function validateRepoPath(path) {
	if (typeof path !== 'string' || path.length === 0 || path.length > 4096)
		throw new Error('Invalid repository path.');
	for (const character of path) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || code === 0x7f || character === '\\')
			throw new Error(`Unsafe repository path: ${JSON.stringify(path)}`);
	}
	if (path.startsWith('/') || path.endsWith('/'))
		throw new Error(`Unsafe repository path: ${JSON.stringify(path)}`);
	if (path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..'))
		throw new Error(`Unsafe repository path: ${JSON.stringify(path)}`);
	return path;
}

export function validateOrigin(raw) {
	if (!raw || typeof raw !== 'object' || Array.isArray(raw))
		throw new Error('starter-origin.json must contain a JSON object.');
	if (typeof raw.source !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(raw.source))
		throw new Error('starter-origin.json source must be a hexadecimal commit SHA.');
	if (!PROFILES.includes(raw.profile))
		throw new Error('starter-origin.json profile must be site, data, rust or demo.');
	if (typeof raw.slug !== 'string' || raw.slug.trim().length === 0)
		throw new Error('starter-origin.json slug must be a non-empty string.');
	if (raw.starterVersion !== undefined && typeof raw.starterVersion !== 'string')
		throw new Error('starter-origin.json starterVersion must be a string when present.');
	if (
		raw.generator !== undefined &&
		(typeof raw.generator !== 'number' || !Number.isInteger(raw.generator) || raw.generator < 0)
	)
		throw new Error('starter-origin.json generator must be a non-negative integer when present.');
	const installed = raw.installed;
	if (installed !== undefined) {
		if (!installed || typeof installed !== 'object' || Array.isArray(installed))
			throw new Error('starter-origin.json installed must be an object when present.');
		for (const key of ['convex', 'storage', 'analytics', 'rust', 'demo'])
			if (installed[key] !== undefined && typeof installed[key] !== 'boolean')
				throw new Error(`starter-origin.json installed.${key} must be a boolean when present.`);
	}
	const lastMigration = raw.lastMigration;
	if (
		lastMigration !== undefined &&
		lastMigration !== null &&
		typeof lastMigration !== 'string' &&
		typeof lastMigration !== 'object'
	)
		throw new Error(
			'starter-origin.json lastMigration must be null, a string or an object when present.'
		);
	const normalizedInstalled = {
		convex: installed?.convex === true,
		storage: installed?.storage === true,
		analytics: installed?.analytics === true,
		rust: installed?.rust === true,
		demo: installed?.demo === true
	};
	return {
		source: raw.source.toLowerCase(),
		starterVersion: raw.starterVersion ?? null,
		generator: raw.generator ?? null,
		profile: raw.profile,
		slug: raw.slug,
		installed: normalizedInstalled,
		lastMigration: lastMigration ?? null
	};
}

export function scopeForOrigin(origin) {
	const full = origin.profile === 'demo' || origin.installed.demo === true;
	const convex = full || origin.profile === 'data' || origin.installed.convex === true;
	const rust = full || origin.profile === 'rust' || origin.installed.rust === true;
	return {
		profile: origin.profile,
		full,
		mode: full ? 'full' : 'reduced',
		convex,
		rust
	};
}

function lockfileRelevant(path, scope) {
	const name = path.split('/').pop() ?? path;
	if (name === 'bun.lock' || name === 'bun.lockb') return true;
	if (name === 'Cargo.lock') return scope.rust;
	return name === 'package-lock.json' || name === 'pnpm-lock.yaml' || name === 'yarn.lock';
}

export function isPathRelevant(path, scope) {
	if (path === '.github/workflows/ci.yml') return true;
	if (isExcludedPath(path)) return false;
	if (isLockfilePath(path)) return lockfileRelevant(path, scope);
	if (path === 'starter-origin.json') return true;
	if (scope.full) return true;
	if (COMMON.has(path)) return true;
	if (scope.convex && (path.startsWith('src/convex/') || path === 'convex.json')) return true;
	if (scope.rust && RUST_PATHS.test(path)) return true;
	if (path === 'src/routes/+page.server.ts') return scope.convex;
	if (path === 'src/lib/server/bounded-response.ts') return scope.convex || scope.rust;
	return REDUCED_GENERATED.has(path);
}

export function pathCategory(path) {
	if (isLockfilePath(path)) return 'lockfile';
	if (isBrandPath(path)) return 'custom';
	if (isMigrationPath(path)) return 'migration';
	if (isGeneratedTranslationPath(path)) return 'generated';
	return null;
}
