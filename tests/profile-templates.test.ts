import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import { addProfileTemplates } from '../scripts/profile-templates';
import * as repoMetadata from '../src/lib/config/metadata';
import * as repoPublicPages from '../src/lib/config/public-pages';

const REDUCED = ['site', 'data', 'rust'] as const;
type Reduced = (typeof REDUCED)[number];
type PageMeta = { title?: string; description?: string; indexable?: boolean };
type TestPage = string | { path: string; indexable?: boolean };
type SeoSettings = ReturnType<typeof repoMetadata.seoSettings>;
type GeneratedMetadata = {
	seoSettings(env: Readonly<Record<string, string | undefined>>): SeoSettings;
	pageCanonical(
		seo: SeoSettings,
		meta: PageMeta | undefined,
		status?: number,
		pathname?: string,
		pages?: readonly TestPage[]
	): string | undefined;
	pageMetadata(
		meta: PageMeta | undefined,
		pathname: string,
		origin?: string,
		pages?: readonly TestPage[]
	): { title: string; description: string; canonical?: string };
	pageIndexable(
		seo: SeoSettings,
		meta: PageMeta | undefined,
		status?: number,
		pathname?: string,
		pages?: readonly TestPage[]
	): boolean;
	robotsDocument(seo: SeoSettings): string;
	sitemapDocument(seo: SeoSettings, pages?: readonly TestPage[]): string;
};
type GeneratedPublicPages = typeof repoPublicPages;

const OVERLAY_FILES = [
	'AGENTS.md',
	'docs/code-map.md',
	'.env.example',
	'src/env.ts',
	'src/hooks.server.ts',
	'src/lib/config/app.ts',
	'src/lib/config/public-pages.ts',
	'src/lib/config/metadata.ts',
	'src/routes/+layout.svelte',
	'src/routes/+layout.server.ts',
	'src/routes/+error.svelte',
	'src/routes/+page.svelte',
	'src/routes/robots.txt/+server.ts',
	'src/routes/sitemap.xml/+server.ts',
	'scripts/profile-smoke.mjs'
];
const SMOKE_SOURCE = readFileSync(new URL('../scripts/profile-smoke.mjs', import.meta.url), 'utf8');
const ROOT_PACKAGE = JSON.parse(
	readFileSync(new URL('../package.json', import.meta.url), 'utf8')
) as {
	dependencies: Record<string, string>;
};
const tempDirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'profile-templates-'));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function baseFiles(profile: Reduced): Map<string, Buffer | string> {
	const files = new Map<string, Buffer | string>();
	files.set(
		'src/lib/config/app.ts',
		"export const appConfig = {locale:'en',name:'fixture'} as const;\n"
	);
	files.set(
		'src/env.ts',
		"import {defineEnvVars} from '@sveltejs/kit/env';\nexport const variables=defineEnvVars({});\n"
	);
	files.set(
		'src/routes/+page.svelte',
		`<script lang="ts">
	import { appConfig } from '#lib/config/app.ts';
</script>
<svelte:head><title>{appConfig.name}</title><meta name="robots" content="noindex,nofollow" /></svelte:head>
<main>{appConfig.name}</main>
`
	);
	const pkg = {
		name: 'fixture',
		private: true,
		type: 'module',
		version: '0.1.0',
		scripts: {
			dev: 'vite dev',
			build: 'vite build',
			prepare: 'svelte-kit sync',
			check:
				'svelte-kit sync && svelte-check --tsconfig ./tsconfig.json' +
				(profile === 'data' ? ' && tsc --noEmit -p src/convex' : ''),
			...(profile === 'data' ? { 'convex:dev': 'convex dev' } : {}),
			...(profile === 'rust'
				? {
						'dev:api': 'cargo run --locked --manifest-path backend/Cargo.toml',
						'test:api': 'cargo test --locked --manifest-path backend/Cargo.toml'
					}
				: {}),
			verify: 'bun run check && bun run build',
			'test:smoke': 'DEPLOY_TARGET=node bun run build && node scripts/profile-smoke.mjs'
		},
		dependencies:
			profile === 'data'
				? { convex: ROOT_PACKAGE.dependencies.convex }
				: profile === 'rust'
					? { zod: ROOT_PACKAGE.dependencies.zod }
					: {}
	};
	files.set('package.json', JSON.stringify(pkg, null, '\t') + '\n');
	if (profile === 'data')
		files.set('src/routes/+page.server.ts', '// synthetic data status loader\n');
	if (profile === 'rust')
		files.set('src/routes/api/backend/health/+server.ts', '// synthetic rust health proxy\n');
	return files;
}

function addToFiles(profile: Reduced, slug = 'fixture') {
	const files = baseFiles(profile);
	const before = new Map(files);
	addProfileTemplates(files, profile, slug);
	const overlay = new Map<string, string>();
	for (const [path, value] of files) {
		if (typeof value !== 'string') throw new Error(`Expected string template content for ${path}`);
		if (before.get(path) !== value) overlay.set(path, value);
	}
	return { files, before, overlay };
}

function appOverlay(profile: Reduced): Map<string, string> {
	const { overlay } = addToFiles(profile);
	return new Map([...overlay].filter(([path]) => path.startsWith('src/')));
}

function transpile(source: string, fileName: string): string {
	return transpileModule(source, {
		fileName,
		compilerOptions: {
			module: ModuleKind.ESNext,
			target: ScriptTarget.ES2022
		}
	}).outputText;
}

async function loadRuntime(profile: Reduced) {
	const { files } = addToFiles(profile);
	const dir = makeTempDir();
	writeFileSync(
		join(dir, 'app.mjs'),
		transpile(String(files.get('src/lib/config/app.ts')), 'app.ts')
	);
	writeFileSync(
		join(dir, 'public-pages.mjs'),
		transpile(String(files.get('src/lib/config/public-pages.ts')), 'public-pages.ts')
	);
	const metadataSource = transpile(String(files.get('src/lib/config/metadata.ts')), 'metadata.ts')
		.replace(/from '\.\/app'/g, "from './app.mjs'")
		.replace(/from '\.\/public-pages'/g, "from './public-pages.mjs'");
	writeFileSync(join(dir, 'metadata.mjs'), metadataSource);
	const metadata = (await import(
		/* @vite-ignore */ pathToFileURL(join(dir, 'metadata.mjs')).href
	)) as GeneratedMetadata;
	const publicPages = (await import(
		/* @vite-ignore */ pathToFileURL(join(dir, 'public-pages.mjs')).href
	)) as GeneratedPublicPages;
	return { metadata, publicPages };
}

function outcome(fn: () => unknown) {
	try {
		return { ok: true, value: fn() };
	} catch {
		return { ok: false };
	}
}

describe('addProfileTemplates file contract', () => {
	it('adds the reduced public-site overlay for site, data and rust', () => {
		for (const profile of REDUCED) {
			const { files, overlay } = addToFiles(profile);
			for (const path of OVERLAY_FILES) {
				expect(files.has(path), `${profile}: ${path}`).toBe(true);
				expect(typeof files.get(path), `${profile}: ${path}`).toBe('string');
				expect(overlay.has(path), `${profile} overlays ${path}`).toBe(true);
			}
			expect(files.has('README.md')).toBe(false);
		}
	});

	it('reduced hooks server omits full-starter MCP, limits and shared-store imports', () => {
		for (const profile of REDUCED) {
			const { files } = addToFiles(profile);
			const hooks = String(files.get('src/hooks.server.ts'));
			expect(hooks).toContain('applySecurityHeaders');
			expect(hooks).not.toMatch(/server\/(mcp|limits|shared-store)/);
		}
	});

	it('ships a profile-sized .env.example matching generated env declarations', () => {
		for (const profile of REDUCED) {
			const { files } = addToFiles(profile);
			const env = String(files.get('src/env.ts'));
			const example = String(files.get('.env.example'));
			const declared = [...env.matchAll(/^\t([A-Z0-9_]+):/gm)].map((match) => match[1]).sort();
			const keys = [...example.matchAll(/^([A-Z0-9_]+)=/gm)].map((match) => match[1]).sort();
			expect(keys, profile).toEqual(declared);
			const defaults = Object.fromEntries(
				[...example.matchAll(/^([A-Z0-9_]+)=(.*)$/gm)].map(([, key, value]) => [key, value])
			);
			expect(defaults, profile).toMatchObject({
				PUBLIC_SITE_URL: '',
				PUBLIC_SEO_INDEXABLE: 'false',
				SECURITY_CSP_MODE: 'report-only',
				SECURITY_HSTS_MAX_AGE: '',
				SECURITY_HSTS_INCLUDE_SUBDOMAINS: 'false'
			});
			expect(example).not.toContain('auth origin');
			expect(example).toContain('https://search.google.com/search-console');
			expect(example).not.toMatch(/SECRET|API_KEY|TOKEN|CLIENT_SECRET|PUBLIC_PWA_ENABLED/);
			if (profile === 'data') {
				expect(defaults.PUBLIC_CONVEX_URL).toBe('');
				expect(example).toContain('https://dashboard.convex.dev/');
				expect(example).not.toContain('.convex.cloud');
			} else expect(example).not.toContain('PUBLIC_CONVEX_URL');
			if (profile === 'rust') {
				expect(defaults.RUST_API_URL).toBe('');
				expect(example).toContain('# Example RUST_API_URL=http://127.0.0.1:8788');
			} else expect(example).not.toContain('RUST_API_URL');
		}
	});

	it('leaves demo and unknown profiles untouched', () => {
		for (const profile of ['demo', 'unknown']) {
			const files = new Map<string, Buffer | string>([
				['src/routes/+page.svelte', 'sentinel'],
				['scripts/profile-smoke.mjs', 'keep']
			]);
			const snapshot = [...files.entries()];
			addProfileTemplates(files, profile, 'fixture');
			expect([...files.entries()]).toEqual(snapshot);
		}
	});

	it('preserves the data SSR loader, rust health route and parent package scripts', () => {
		for (const profile of REDUCED) {
			const files = baseFiles(profile);
			const pkgBefore = files.get('package.json');
			const dataLoader = files.get('src/routes/+page.server.ts');
			const rustHealth = files.get('src/routes/api/backend/health/+server.ts');
			addProfileTemplates(files, profile, 'fixture');
			expect(files.get('package.json')).toBe(pkgBefore);
			expect(files.get('src/routes/+page.server.ts')).toBe(dataLoader);
			expect(files.get('src/routes/api/backend/health/+server.ts')).toBe(rustHealth);
			const pkg = JSON.parse(String(files.get('package.json'))) as {
				scripts: Record<string, string>;
				dependencies: Record<string, string>;
			};
			expect(pkg.scripts.verify).toBe('bun run check && bun run build');
			expect(pkg.scripts['test:smoke']).toBe(
				'DEPLOY_TARGET=node bun run build && node scripts/profile-smoke.mjs'
			);
			expect(pkg.dependencies).toEqual(
				profile === 'data'
					? { convex: ROOT_PACKAGE.dependencies.convex }
					: profile === 'rust'
						? { zod: ROOT_PACKAGE.dependencies.zod }
						: {}
			);
		}
	});
});

describe('reduced overlay isolation and head metadata', () => {
	it('contains no demo imports, SDKs, assets config or unescaped HTML', () => {
		const allowed = new Set([
			'@sveltejs/kit/env',
			'@sveltejs/kit/hooks',
			'#lib/config/app.ts',
			'#lib/config/metadata.ts',
			'#lib/config/public-pages.ts',
			'#lib/server/observability/index.ts',
			'#lib/server/security-headers.ts',
			'#lib/version.ts',
			'$app/state',
			'$app/env/private',
			'$app/env/public',
			'./$types',
			'./app',
			'./public-pages'
		]);
		for (const profile of REDUCED) {
			const { overlay } = addToFiles(profile);
			for (const [path, source] of overlay) {
				expect(source, `${profile}:${path}`).not.toMatch(
					/assets\.config|#lib\/components|#lib\/analytics|slices\/|convex-svelte|@lucide\/svelte|posthog|afterNavigate|capturePageview/
				);
				expect(source, `${profile}:${path}`).not.toContain('@html');
				const specifiers = [...source.matchAll(/(?:from\s+|import\s*)['"]([^'"]+)['"]/g)].map(
					(match) => match[1]
				);
				for (const specifier of specifiers) {
					if (specifier.startsWith('node:')) {
						expect(path, `${profile}:${path} uses a Node built-in`).toBe(
							'scripts/profile-smoke.mjs'
						);
						continue;
					}
					expect(allowed.has(specifier), `${profile}:${path} imports ${specifier}`).toBe(true);
				}
			}
		}
	});

	it('keeps services out of profiles that do not install them', () => {
		for (const profile of REDUCED) {
			const merged = [...appOverlay(profile)]
				.map(([path, source]) => `${path}\n${source}`)
				.join('\n');
			const env = String(appOverlay(profile).get('src/env.ts'));
			expect(env).toContain("from '@sveltejs/kit/env'");
			expect(env).toContain('PUBLIC_SITE_URL: { public: true, schema }');
			expect(env).toContain('PUBLIC_SEO_INDEXABLE: { public: true, schema }');
			if (profile !== 'data') {
				expect(merged).not.toMatch(/PUBLIC_CONVEX_URL|convex/i);
				expect(env).not.toContain('PUBLIC_CONVEX_URL');
			}
			if (profile !== 'rust') {
				expect(merged).not.toMatch(/RUST_API_URL|backend\//i);
				expect(env).not.toContain('RUST_API_URL');
			}
			if (profile === 'data') {
				expect(env).toContain('PUBLIC_CONVEX_URL: { schema }');
				expect(env).not.toContain('RUST_API_URL');
			}
			if (profile === 'rust') {
				expect(env).toContain('RUST_API_URL: { schema }');
				expect(env).not.toContain('PUBLIC_CONVEX_URL');
			}
		}
	});

	it('keeps public pages session-free, renders robots/canonical once and keeps data/rust behavior', async () => {
		for (const profile of REDUCED) {
			const { files } = addToFiles(profile);
			const server = String(files.get('src/routes/+layout.server.ts'));
			expect(server).toContain('isPublicPage(url.pathname)');
			expect(server).not.toMatch(/\$app\/env\/private|#lib\/server|readSession/);
			const layout = String(files.get('src/routes/+layout.svelte'));
			expect(layout).toContain('seoSettings(env)');
			expect(layout).toContain('pageCanonical');
			expect(layout).toContain("content={indexable ? 'index,follow' : 'noindex,nofollow'}");
			expect(layout).toContain('{#if canonical}');
			expect(layout).toContain('<link rel="canonical" href={canonical} />');
			expect(layout).toContain('<meta property="og:url" content={canonical} />');
			expect(layout).not.toMatch(/@html|convex-svelte|assets\.config|localStorage|afterNavigate/);
			const page = String(files.get('src/routes/+page.svelte'));
			expect(page).not.toContain('noindex');
			if (profile === 'data') {
				expect(page).toContain('{data.stack}');
				expect(page).toContain("from './$types'");
			} else {
				expect(page).not.toContain('data.stack');
			}
			if (profile === 'rust') expect(page).toContain('/api/backend/health');

			const dir = makeTempDir();
			writeFileSync(
				join(dir, 'public-pages.mjs'),
				transpile(String(files.get('src/lib/config/public-pages.ts')), 'public-pages.ts')
			);
			writeFileSync(
				join(dir, 'layout-server.mjs'),
				transpile(server, 'layout-server.ts').replace(
					/from '#lib\/config\/public-pages\.ts'/g,
					"from './public-pages.mjs'"
				)
			);
			const mod = (await import(
				/* @vite-ignore */ pathToFileURL(join(dir, 'layout-server.mjs')).href
			)) as {
				load(event: { url: URL; setHeaders(headers: Record<string, string>): void }): unknown;
			};
			const publicHeaders: Record<string, string> = {};
			const result = mod.load({
				url: new URL('https://fixture.example/'),
				setHeaders: (headers) => Object.assign(publicHeaders, headers)
			});
			expect(result).toEqual({});
			expect(publicHeaders).toEqual({ 'cache-control': 'public, max-age=0, must-revalidate' });
			const privateHeaders: Record<string, string> = {};
			mod.load({
				url: new URL('https://fixture.example/missing-profile-smoke-page'),
				setHeaders: (headers) => Object.assign(privateHeaders, headers)
			});
			expect(privateHeaders).toEqual({ 'cache-control': 'private, no-store' });
		}
	});
});

describe('reduced public-pages and metadata rules', () => {
	it('matches the shared public-pages normalization and denial rules', async () => {
		const { publicPages } = await loadRuntime('site');
		expect(publicPages.PUBLIC_PAGES).toEqual([{ path: '/' }]);
		expect(publicPages.escapeXml(`"'<>&`)).toBe(repoPublicPages.escapeXml(`"'<>&`));
		const fixturePages: TestPage[] = ['/', '/guide/'];
		expect(publicPages.isPublicPage('/')).toBe(true);
		expect(publicPages.isPublicPage('/guide')).toBe(false);
		const values = [
			'/',
			'/guide/',
			'/docs//start',
			'/caf%C3%A9',
			'/internal',
			'/api/ai/config',
			'/apps/dashboard',
			'/auth/login',
			'/robots.txt',
			'/sitemap.xml',
			'/error',
			'/404',
			'/500',
			'/_app/chunk',
			'/+page',
			'/a&b/',
			'/a/../b',
			'https://evil.example/guide',
			'//evil.example/guide',
			'/a b',
			'/bad%zz',
			''
		];
		for (const value of values) {
			expect(
				outcome(() => publicPages.normalizePublicPath(value)),
				value
			).toEqual(outcome(() => repoPublicPages.normalizePublicPath(value)));
			expect(publicPages.isDeniedPublicPath(value), value).toBe(
				repoPublicPages.isDeniedPublicPath(value)
			);
			expect(publicPages.isPublicPage(value, fixturePages), value).toBe(
				repoPublicPages.isPublicPage(value, fixturePages)
			);
		}
		const pages: TestPage[] = ['/', '/guide/', { path: '/internal', indexable: false }, '/pricing'];
		expect(publicPages.resolvePublicPages(pages)).toEqual(
			repoPublicPages.resolvePublicPages(pages)
		);
		expect(publicPages.publicPagePath('/guide/', pages)).toBe(
			repoPublicPages.publicPagePath('/guide/', pages)
		);
		expect(outcome(() => publicPages.resolvePublicPages(['/api/secret']))).toEqual(
			outcome(() => repoPublicPages.resolvePublicPages(['/api/secret']))
		);
	});

	it('defaults to noindex and enables indexing only with an explicit origin in production', async () => {
		const { metadata } = await loadRuntime('site');
		const defaults = metadata.seoSettings({});
		expect(defaults.indexable).toBe(false);
		expect(defaults.origin).toBeUndefined();
		expect(metadata.pageIndexable(defaults, undefined, 200, '/')).toBe(false);
		expect(metadata.robotsDocument(defaults)).toBe('User-agent: *\nAllow: /\n');
		expect(metadata.sitemapDocument(defaults)).not.toContain('<loc>');

		const preview = metadata.seoSettings({
			PUBLIC_SITE_URL: 'https://preview.example',
			PUBLIC_SEO_INDEXABLE: 'false'
		});
		expect(preview.indexable).toBe(false);
		expect(metadata.pageIndexable(preview, undefined, 200, '/')).toBe(false);
		expect(metadata.robotsDocument(preview)).not.toContain('Sitemap:');
		expect(metadata.sitemapDocument(preview)).not.toContain('<loc>');
		expect(metadata.pageCanonical(preview, undefined, 200, '/')).toBeUndefined();
		expect(metadata.pageMetadata(undefined, '/', preview.origin).canonical).toBe(
			'https://preview.example/'
		);

		const production = metadata.seoSettings({
			PUBLIC_SITE_URL: 'https://prod.example',
			PUBLIC_SEO_INDEXABLE: 'true'
		});
		expect(production.indexable).toBe(true);
		expect(production.origin).toBe('https://prod.example');
		expect(metadata.pageIndexable(production, undefined, 200, '/')).toBe(true);
		expect(metadata.pageIndexable(production, { indexable: false }, 200, '/')).toBe(false);
		expect(metadata.pageIndexable(production, undefined, 404, '/')).toBe(false);
		for (const pathname of [
			'/api/backend/health',
			'/api/ai/config',
			'/apps/dashboard',
			'/auth/login',
			'/robots.txt',
			'/sitemap.xml',
			'/missing'
		])
			expect(metadata.pageIndexable(production, undefined, 200, pathname), pathname).toBe(false);
		expect(metadata.robotsDocument(production)).toBe(
			'User-agent: *\nAllow: /\nSitemap: https://prod.example/sitemap.xml\n'
		);
		const sitemap = metadata.sitemapDocument(production);
		expect(sitemap).toBe(
			'<?xml version="1.0" encoding="UTF-8"?>\n' +
				'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
				'<url><loc>https://prod.example/</loc></url>' +
				'</urlset>\n'
		);
		expect(sitemap).not.toContain('http://127.0.0.1');
		expect(sitemap).not.toContain('/api/');
		const meta = metadata.pageMetadata({ title: 'Home' }, '/', production.origin);
		expect(meta).toMatchObject({ title: 'Home · fixture', canonical: 'https://prod.example/' });
		expect(metadata.pageMetadata(undefined, '/', production.origin)).toMatchObject({
			title: 'fixture',
			description: 'Public website for fixture.',
			canonical: 'https://prod.example/'
		});
		expect(metadata.pageMetadata(undefined, '/', undefined).canonical).toBeUndefined();
		expect(metadata.pageCanonical(production, undefined, 200, '/')).toBe('https://prod.example/');
		expect(metadata.pageCanonical(production, undefined, 404, '/')).toBeUndefined();
		expect(metadata.pageCanonical(production, undefined, 200, '/apps/dashboard')).toBeUndefined();
		expect(metadata.pageCanonical(production, { indexable: false }, 200, '/')).toBeUndefined();
		expect(
			metadata.pageMetadata(undefined, '/missing', production.origin, ['/']).canonical
		).toBeUndefined();
		const fixturePages: TestPage[] = ['/', { path: '/private', indexable: false }];
		expect(
			metadata.pageMetadata(undefined, '/', 'https://prod.example', fixturePages).canonical
		).toBe('https://prod.example/');
		expect(
			metadata.pageMetadata(undefined, '/private', 'https://prod.example', fixturePages).canonical
		).toBeUndefined();

		for (const env of [
			{ PUBLIC_SEO_INDEXABLE: 'true' },
			{ PUBLIC_SEO_INDEXABLE: 'yes' },
			{ PUBLIC_SITE_URL: 'https://prod.example/path', PUBLIC_SEO_INDEXABLE: 'true' },
			{ PUBLIC_SITE_URL: 'http://prod.example', PUBLIC_SEO_INDEXABLE: 'true' },
			{ PUBLIC_GOOGLE_SITE_VERIFICATION: '<meta name="x" content="y">' },
			{ PUBLIC_TWITTER_SITE: 'https://x.com/example' },
			{ PUBLIC_SEO_OAI_SEARCHBOT: 'sometimes' }
		])
			expect(() => metadata.seoSettings(env), JSON.stringify(env)).toThrow();

		const sharedPages: TestPage[] = ['/', '/guide/', { path: '/internal', indexable: false }];
		for (const env of [
			{},
			{ PUBLIC_SITE_URL: 'https://preview.example', PUBLIC_SEO_INDEXABLE: 'false' },
			{ PUBLIC_SITE_URL: 'https://prod.example', PUBLIC_SEO_INDEXABLE: 'true' },
			{
				PUBLIC_SITE_URL: 'https://prod.example',
				PUBLIC_SEO_INDEXABLE: 'true',
				PUBLIC_SEO_OAI_SEARCHBOT: 'allow',
				PUBLIC_SEO_GPTBOT_TRAINING: 'disallow'
			}
		]) {
			const generatedSeo = metadata.seoSettings(env);
			const sharedSeo = repoMetadata.seoSettings(env);
			expect(generatedSeo).toEqual(sharedSeo);
			expect(metadata.robotsDocument(generatedSeo)).toBe(repoMetadata.robotsDocument(sharedSeo));
			expect(metadata.sitemapDocument(generatedSeo, sharedPages)).toBe(
				repoMetadata.sitemapDocument(sharedSeo, sharedPages)
			);
		}

		const metadataCases: Array<
			[PageMeta | undefined, string, string | undefined, readonly TestPage[] | undefined]
		> = [
			[undefined, '/', 'https://prod.example', undefined],
			[{ title: 'Home' }, '/', 'https://prod.example', undefined],
			[undefined, '/missing', 'https://prod.example', undefined],
			[undefined, '/', undefined, undefined],
			[undefined, '/guide', 'https://prod.example', sharedPages],
			[undefined, '/internal', 'https://prod.example', sharedPages],
			[{ title: 'Home' }, '/missing', 'https://prod.example', sharedPages]
		];
		for (const [metaInput, pathname, origin, pages] of metadataCases) {
			expect(metadata.pageMetadata(metaInput, pathname, origin, pages).canonical).toBe(
				repoMetadata.pageMetadata(metaInput, pathname, origin, pages).canonical
			);
		}
	});
});

describe('generated reduced agent navigation', () => {
	it('ships AGENTS.md pointing to a profile map whose links and commands exist in the generated project', () => {
		for (const profile of REDUCED) {
			const { files } = addToFiles(profile, 'fixture');
			const agents = String(files.get('AGENTS.md'));
			const map = String(files.get('docs/code-map.md'));
			expect(agents).toContain('[docs/code-map.md](docs/code-map.md)');
			expect(agents).toContain(profile);
			expect(map).toContain(`# Code map (${profile} profile)`);
			expect(map).not.toContain('product.ts');
			expect(map).not.toContain('/home/');
			const scaffoldCommon = new Set([
				'src/hooks.server.ts',
				'src/lib/version.ts',
				'src/lib/server/security-headers.ts',
				'src/lib/server/observability/index.ts',
				'src/routes/api/csp-report/+server.ts',
				'starter-origin.json',
				'.github/workflows/ci.yml',
				...(profile === 'data' ? ['src/convex/starter.ts', 'convex.json'] : []),
				...(profile === 'rust'
					? [
							'src/lib/backend.ts',
							'src/lib/server/backend/client.ts',
							'src/routes/api/backend/health/+server.ts',
							'backend/Cargo.toml'
						]
					: [])
			]);
			for (const match of map.matchAll(/`([^`]+)`/g)) {
				const token = match[1];
				if (
					!token.includes('/') ||
					token.endsWith('/') ||
					token.startsWith('bun run') ||
					token.startsWith('PUBLIC_')
				)
					continue;
				if (
					token.startsWith('src/') ||
					token.startsWith('docs/') ||
					token === 'starter-origin.json'
				) {
					expect(
						files.has(token) || scaffoldCommon.has(token),
						`${profile}: missing linked path ${token}`
					).toBe(true);
				}
			}
			const pkg = JSON.parse(String(files.get('package.json'))) as {
				scripts: Record<string, string>;
			};
			for (const match of map.matchAll(/`bun run ([a-z0-9:-]+)`/g)) {
				expect(pkg.scripts[match[1]], `${profile}: missing command ${match[1]}`).toBeDefined();
			}
		}
	});
});

describe('copyable profile smoke CLI', () => {
	it('is copied verbatim, uses only Node built-ins and covers all profile checks', () => {
		for (const profile of REDUCED) {
			const { files } = addToFiles(profile);
			const generated = String(files.get('scripts/profile-smoke.mjs'));
			expect(generated).toBe(SMOKE_SOURCE);
			expect(generated).not.toMatch(/#lib|slices\//);
			const specifiers = [...generated.matchAll(/from\s+['"]([^'"]+)['"]/g)].map(
				(match) => match[1]
			);
			expect(specifiers.length).toBeGreaterThan(0);
			for (const specifier of specifiers)
				expect(specifier.startsWith('node:'), specifier).toBe(true);
			for (const marker of [
				'Data service not configured',
				'/api/backend/health',
				'RUST_API_URL',
				'PUBLIC_SEO_INDEXABLE',
				'PUBLIC_SITE_URL',
				'Sitemap:',
				'noindex',
				'502',
				'503'
			])
				expect(generated).toContain(marker);
		}
	});

	it('syntax-checks and explains help/errors without a build or server', () => {
		const { files } = addToFiles('site');
		const dir = makeTempDir();
		const scripts = join(dir, 'scripts');
		mkdirSync(scripts, { recursive: true });
		const scriptPath = join(scripts, 'profile-smoke.mjs');
		writeFileSync(scriptPath, String(files.get('scripts/profile-smoke.mjs')));

		const syntax = spawnSync(process.execPath, ['--check', scriptPath], {
			encoding: 'utf8',
			timeout: 10_000
		});
		expect(syntax.status).toBe(0);

		const help = spawnSync(process.execPath, [scriptPath, '--help'], {
			encoding: 'utf8',
			timeout: 10_000
		});
		expect(help.status).toBe(0);
		expect(help.stdout).toContain(
			'Usage: node scripts/profile-smoke.mjs [--profile site|data|rust]'
		);
		expect(help.stdout).toContain('DEPLOY_TARGET=node bun run build');

		const invalid = spawnSync(process.execPath, [scriptPath, '--profile', 'demo'], {
			encoding: 'utf8',
			timeout: 10_000
		});
		expect(invalid.status).not.toBe(0);
		expect(invalid.stderr).toMatch(/site, data or rust/);

		const originFile = join(dir, 'starter-origin.json');
		writeFileSync(originFile, JSON.stringify({ profile: 'demo', slug: 'fixture' }));
		const demo = spawnSync(process.execPath, [scriptPath], {
			encoding: 'utf8',
			timeout: 10_000
		});
		expect(demo.status).not.toBe(0);
		expect(demo.stderr).toMatch(/only site, data and rust/);

		writeFileSync(originFile, JSON.stringify({ profile: 'site', slug: 'fixture' }));
		const missingBuild = spawnSync(process.execPath, [scriptPath], {
			encoding: 'utf8',
			timeout: 10_000
		});
		expect(missingBuild.status).not.toBe(0);
		expect(missingBuild.stderr).toContain('DEPLOY_TARGET=node bun run build');
	});
});
