import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { createBlueprint } from './project-blueprint';

const profiles = ['site', 'data', 'rust', 'demo'];
const [profile, slug, destination, flag, ...extra] = process.argv.slice(2);
if (
	!profiles.includes(profile) ||
	!slug ||
	!destination ||
	(flag && flag !== '--write') ||
	extra.length
)
	throw new Error('Usage: bun run scaffold site|data|rust|demo slug new-directory [--write]');
const demo = profile === 'demo';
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
const git = (...args: string[]) => execFileSync('git', args, { maxBuffer: 32 * 1024 * 1024 });
const source = git('rev-parse', 'HEAD').toString().trim();
const files = new Map<string, Buffer | string>();
const paths = git('ls-tree', '-rz', '--name-only', source).toString().split('\0').filter(Boolean);
const common = [
	'LICENSE',
	'.gitignore',
	'.node-version',
	'src/app.html',
	'src/app.d.ts',
	'src/hooks.server.ts',
	'adapters.js',
	'tsconfig.json',
	'cloudflare.config.ts',
	'version.json'
];
for (const path of paths) {
	if (
		demo
			? !/^(\.github\/|\.mso\/|\.agent\/|\.dev\.vars|\.env(?!.*\.example$))/.test(path)
			: common.includes(path) ||
				(plan.capabilities.convex && (path.startsWith('src/convex/') || path === 'convex.json')) ||
				(plan.capabilities.rust &&
					/^(backend\/|rust-toolchain.toml|src\/lib\/(server\/backend\/|backend.ts)|src\/routes\/api\/backend\/)/.test(
						path
					))
	) {
		files.set(path, git('show', source + ':' + path));
	}
}
const json = (value: unknown) => JSON.stringify(value, null, '\t') + '\n';
const pkg = JSON.parse(git('show', source + ':package.json').toString());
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
					: {})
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
		"import {deploymentAdapter} from './adapters.js';\nimport { sveltekit } from '@sveltejs/kit/vite';\nimport { defineConfig } from 'vite';\nexport default defineConfig({ plugins: [sveltekit({adapter:deploymentAdapter()})] });\n"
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
import { api } from '../convex/_generated/api';
import * as env from '$app/env/public';
export async function load(){
 const url=env.PUBLIC_CONVEX_URL;
 if(!url)return {stack:'Data service not configured'};
 const { stack }=await new ConvexHttpClient(url).query(api.starter.status,{});
 return {stack};
}
`
		);
	files.set(
		'README.md',
		'# ' +
			slug +
			'\n\nRun bun install, commit bun.lock, then bun run check and bun run dev. Set DEPLOY_TARGET to vercel, node or cloudflare before building. Review worker configuration before use.\n' +
			(data
				? 'Set PUBLIC_CONVEX_URL for public status. Private notes require verified identity.\n'
				: '') +
			(plan.capabilities.rust
				? 'Run bun run dev:api and set RUST_API_URL=http://127.0.0.1:8788.\n'
				: '')
	);
}
files.set(
	'cloudflare.config.ts',
	demo
		? String(files.get('cloudflare.config.ts')).replace('svelte-rust-starter', slug)
		: "import { defineConfig } from 'cf/config';\nexport default defineConfig({worker:{name:" +
				JSON.stringify(slug) +
				",compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],workersDev:false,previewUrls:false}});\n"
);
files.set(
	'starter-origin.json',
	json({
		source,
		starterVersion: pkg.version,
		generator: 1,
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
