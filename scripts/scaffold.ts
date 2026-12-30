import { generatorInputs } from './generator-inputs.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { readBlobs } from './git-blobs.mjs';
import { exampleEnvs } from './example-envs.mjs';
import { createBlueprint } from './project-blueprint';
import { profileCi } from './profile-ci';
import { addProfileTemplates } from './profile-templates';

const profiles = ['site', 'data', 'rust', 'demo'] as const;
const isProfile = (value: string | undefined): value is (typeof profiles)[number] =>
	value !== undefined && (profiles as readonly string[]).includes(value);
const [profile, slug, destination, flag, ...extra] = process.argv.slice(2);
if (!isProfile(profile) || !slug || !destination || (flag && flag !== '--write') || extra.length)
	throw new Error('Usage: bun run scaffold site|data|rust|demo slug new-directory [--write]');
const demo = profile === 'demo';
const git = (...args: string[]) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });
const repoRoot = git('rev-parse', '--show-toplevel').toString().trim();
const repoGit = (...args: string[]) => git('-C', repoRoot, ...args);
const source = repoGit('rev-parse', 'HEAD').toString().trim();
const changedInputs = repoGit('diff', '--name-only', source, '--', ...generatorInputs)
	.toString()
	.split('\n')
	.filter(Boolean);
if (changedInputs.length)
	throw new Error(
		`Generator inputs differ from HEAD (${source}): ${changedInputs.join(', ')}. Commit or restore these files so starter-origin.json matches the generated output, then rerun the scaffold.`
	);
const plan = createBlueprint({
	slug,
	owner: 'local',
	productionOrigin: 'https://' + slug + '.example',
	stagingOrigin: 'https://staging.' + slug + '.example',
	auth: 'none',
	analytics: demo,
	storage: false,
	demo,
	convex: demo || profile === 'data',
	rust: demo || profile === 'rust'
});
const files = new Map<string, Buffer | string>();
// Resolve paths from one immutable tree, then stream only selected blobs in bounded
// batches. Git object IDs keep unusual filenames out of the cat-file protocol.
type SourceBlob = { path: string; oid: string; size: number };
const tree = repoGit('ls-tree', '-rzl', source)
	.toString()
	.split('\0')
	.filter(Boolean)
	.map((record): SourceBlob => {
		const separator = record.indexOf('\t');
		const [, type, oid, length] = record.slice(0, separator).trim().split(/\s+/);
		const size = Number(length);
		return { path: record.slice(separator + 1), oid, size: type === 'blob' ? size : NaN };
	});
function excludedPath(path: string) {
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
	if (exampleEnvs.has(path)) return false;
	if (name.startsWith('.dev.vars')) return true;
	return name.startsWith('.env');
}
const common = [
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
];
const selected: SourceBlob[] = [];
for (const blob of tree) {
	const { path } = blob;
	if (excludedPath(path)) continue;
	if (
		demo ||
		common.includes(path) ||
		((plan.capabilities.convex || plan.capabilities.rust) &&
			path === 'src/lib/server/bounded-response.ts') ||
		(plan.capabilities.convex && (path.startsWith('src/convex/') || path === 'convex.json')) ||
		(plan.capabilities.rust &&
			/^(backend\/|rust-toolchain.toml|src\/lib\/(server\/backend\/|backend.ts)|src\/routes\/api\/backend\/)/.test(
				path
			))
	) {
		selected.push(blob);
	}
}
for (const [blob, bytes] of readBlobs(
	selected,
	(input) =>
		execFileSync('git', ['-C', repoRoot, 'cat-file', '--batch'], {
			input,
			maxBuffer: 32 * 1024 * 1024
		}),
	(blob) => repoGit('show', source + ':' + blob.path)
))
	files.set(blob.path, bytes);
// Keep historical visual hashes as inert test data only. A new app never inherits
// the upstream approval path or its workflow.
if (demo && tree.some(({ path }) => path === '.github/visual-approvals.json')) {
	files.set(
		'tests/fixtures/upstream-visual-approvals.json',
		repoGit('show', source + ':.github/visual-approvals.json')
	);
}
const json = (value: unknown) => JSON.stringify(value, null, '\t') + '\n';
const pkg = JSON.parse(repoGit('show', source + ':package.json').toString());
if (!demo) {
	const pick = (deps: Record<string, string>, keys: string[]) =>
		Object.fromEntries(keys.map((key) => [key, deps[key]]));
	const data = plan.capabilities.convex;
	files.set(
		'package.json',
		json({
			name: slug,
			private: true,
			type: 'module',
			version: '0.1.0',
			packageManager: pkg.packageManager,
			engines: pkg.engines,
			overrides: pkg.overrides,
			imports: { '#lib/*': pkg.imports['#lib/*'] },
			scripts: {
				dev: 'vite dev',
				build: 'vite build',
				prepare: 'svelte-kit sync',
				check:
					'svelte-kit sync && svelte-check --tsconfig ./tsconfig.json' +
					(data ? ' && tsc --noEmit -p src/convex' : ''),
				...(data ? { 'convex:dev': 'convex dev' } : {}),
				...(plan.capabilities.rust
					? { 'dev:api': pkg.scripts['dev:api'], 'test:api': pkg.scripts['test:api'] }
					: {}),
				verify: 'bun run check && bun run build',
				'test:smoke': 'DEPLOY_TARGET=node bun run build && node scripts/profile-smoke.mjs'
			},
			devDependencies: pick(pkg.devDependencies, [
				'@sveltejs/kit',
				'@sveltejs/vite-plugin-svelte',
				'@sveltejs/adapter-vercel',
				'@sveltejs/adapter-node',
				'@sveltejs/adapter-cloudflare',
				'cf',
				'@types/node',
				'typescript',
				'svelte',
				'svelte-check',
				'vite'
			]),
			dependencies: pick(
				pkg.dependencies,
				data ? ['convex'] : plan.capabilities.rust ? ['zod'] : []
			)
		})
	);
	files.set(
		'src/env.ts',
		"import {defineEnvVars} from '@sveltejs/kit/env';\nexport const variables=defineEnvVars(" +
			(data
				? '{PUBLIC_CONVEX_URL:{public:true,schema:(value)=>value}}'
				: plan.capabilities.rust
					? '{RUST_API_URL:{schema:(value)=>value}}'
					: '{}') +
			');\n'
	);
	files.set('version.json', json({ version: '0.1.0' }));
	files.set(
		'src/lib/config/app.ts',
		"export const appConfig = {locale:'en',name:" + JSON.stringify(slug) + '} as const;\n'
	);
	files.set(
		'vite.config.ts',
		"import {deploymentAdapter} from './adapters.js';\nimport { sveltekit } from '@sveltejs/kit/vite';\nimport { loadEnv } from 'vite';\nimport { defineConfig } from 'vite';\nimport { nativeCspConfig } from './src/lib/server/security-headers.ts';\nexport default defineConfig(({ mode }) => {\n\tconst env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };\n\tconst csp = nativeCspConfig(env, { dev: mode === 'development' });\n\treturn { plugins: [sveltekit({ adapter: deploymentAdapter(), ...(csp ? { csp } : {}) })] };\n});\n"
	);
	files.set(
		'src/routes/+page.svelte',
		`<script lang="ts">
 import { appConfig } from '#lib/config/app.ts';
 ${data ? "import type { PageProps } from './$types'; let { data }:PageProps = $props();" : ''}
</script>
<svelte:head><title>{appConfig.name}</title><meta name="robots" content="noindex,nofollow" /></svelte:head>
<main><h1>{appConfig.name}</h1>${data ? '<p>{data.stack}</p>' : ''}${plan.capabilities.rust ? '<a href="/api/backend/health">API health</a>' : ''}</main>
`
	);
	if (data)
		files.set(
			'src/routes/+page.server.ts',
			`import { ConvexHttpClient } from 'convex/browser';
import { readBounded, cancelBody } from '#lib/server/bounded-response.ts';
import { api } from '../convex/_generated/api';
import * as env from '$app/env/private';

const REQUEST_TIMEOUT_MS = 3000;
const UNAVAILABLE = 'Data service temporarily unavailable';

export async function load() {
	const url = env.PUBLIC_CONVEX_URL?.trim();
	if (!url) return { stack: 'Data service not configured' };
	try {
		const client = new ConvexHttpClient(url, {
			logger: false,
			fetch: async (input, init) => {
				const response = await fetch(input, {
					...init,
					redirect: 'error',
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
				});
				if (!response.ok) {
					await cancelBody(response.body);
					throw new Error(UNAVAILABLE);
				}
				const bytes = await readBounded(response, 16 * 1024);
				if (!bytes) throw new Error(UNAVAILABLE);
				return new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'application/json' } });
			}
		});
		const status = await client.query(api.starter.status, {});
		if (!status || status.ok !== true || typeof status.stack !== 'string' || status.stack.length > 256 || !status.stack.trim())
			return { stack: UNAVAILABLE };
		return { stack: status.stack };
	} catch {
		return { stack: UNAVAILABLE };
	}
}
`
		);
	files.set(
		'README.md',
		[
			'# ' + slug,
			'',
			'The `' +
				profile +
				'` profile starts without credentials. Copy `.env.example` to `.env.local` only if needed.',
			'',
			'1. Run `bun install` once. Review and commit `bun.lock` before CI uses `bun install --frozen-lockfile`.',
			'2. Run `bun run check` and `bun run dev` to start locally. Stop the dev server before the build checks.',
			'3. Run `bun run verify` for the default Vercel build. Set `DEPLOY_TARGET` explicitly for other adapters. Run `DEPLOY_TARGET=cloudflare CLOUDFLARE_VITE_FORCE_LOCAL=true bun run build` to check Workers locally.',
			'4. Run `bun run test:smoke` to build for Node and check the app on loopback.',
			'',
			...(data
				? [
						'The server reads `PUBLIC_CONVEX_URL` for optional status data. Leave it empty to use the fallback.',
						''
					]
				: []),
			...(plan.capabilities.rust
				? [
						'For local health checks, run `bun run dev:api` in a second terminal, set `RUST_API_URL=http://127.0.0.1:8788` in `.env.local`, then restart the web app and open `/api/backend/health`.',
						''
					]
				: []),
			'Review `cloudflare.config.ts`, set a unique Worker name and record the current version before rollout. Use [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/) for private bindings and [rollbacks](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) only with compatible data. See the [code map](docs/code-map.md) and [profile record](starter-origin.json).',
			''
		].join('\n')
	);
}
function demoWorkerConfig(config: string, name: string) {
	// Only transform the template's literal Worker name. Never silently reuse the
	// source app's deployment target if its configuration has been customized.
	const field = /^([ \t]*worker:\s*\{\s*name:\s*)(['"])[a-z0-9-]+\2(?=\s*,)/gm;
	if (config.match(field)?.length !== 1)
		throw new Error('Expected one literal worker.name in cloudflare.config.ts');
	return config.replace(field, (_, prefix: string) => `${prefix}'${name}'`);
}
files.set(
	'cloudflare.config.ts',
	demo
		? demoWorkerConfig(String(files.get('cloudflare.config.ts')), slug)
		: "import { defineConfig } from 'cf/config';\nexport default defineConfig({worker:{name:" +
				JSON.stringify(slug) +
				",compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'" +
				(plan.capabilities.rust || plan.capabilities.convex ? ",'fetch_redirect_error'" : '') +
				'],workersDev:false,previewUrls:false}});\n'
);
addProfileTemplates(files, profile, slug);
files.set('.github/workflows/ci.yml', profileCi(profile));
files.set(
	'starter-origin.json',
	json({
		source,
		starterVersion: pkg.version,
		generator: 3,
		profile,
		slug,
		installed: plan.capabilities,
		lastMigration: null
	})
);
const root = resolve(destination);
console.log(
	[...files.keys()]
		.sort()
		.map((path) => '+ ' + path)
		.join('\n')
);
if (flag === '--write') {
	mkdirSync(root);
	for (const [path, bytes] of files) {
		const target = join(root, path);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, bytes, { flag: 'wx' });
	}
}
