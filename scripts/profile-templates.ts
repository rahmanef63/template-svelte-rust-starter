import { readFileSync } from 'node:fs';

type ReducedProfile = 'site' | 'data' | 'rust';

function isReducedProfile(profile: string): profile is ReducedProfile {
	return profile === 'site' || profile === 'data' || profile === 'rust';
}

// Pure public-route helpers shared with the main template. Zero imports so reduced
// profiles can copy and evolve this file without the demo asset catalog.
const PUBLIC_PAGES_SOURCE = `// Pure public-route helpers with zero imports. Reduced profiles can copy this file as-is.

export interface PublicPage {
	readonly path: string;
	readonly indexable?: boolean;
}

export type PublicPageInput = string | PublicPage;

export interface ResolvedPublicPage {
	readonly path: string;
	readonly indexable: boolean;
}

// Add real public product pages here. Demo app routes, auth and API paths stay unlisted.
export const PUBLIC_PAGES: readonly PublicPage[] = Object.freeze([Object.freeze({ path: '/' })]);

const PRIVATE_PATH_PREFIXES = ['/api', '/auth', '/apps'] as const;
const ERROR_PATHS = new Set(['/error', '/404', '/500']);
const CRAWLER_DOCUMENT_PATHS = new Set(['/robots.txt', '/sitemap.xml']);
const SAFE_PATH_CHARACTER = /^[A-Za-z0-9\\-._~!$&'()*+,;=:@]$/;

function hasControlCharacter(value: string) {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

export function escapeXml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

export function normalizePublicPath(value: string): string {
	if (typeof value !== 'string' || value.length === 0)
		throw new Error('Public page path must be a non-empty string.');
	if (hasControlCharacter(value) || value.includes(' '))
		throw new Error('Public page path must not contain whitespace or control characters.');
	if (!value.startsWith('/'))
		throw new Error('Public page path must start with "/" and stay on this origin.');
	if (value.startsWith('//'))
		throw new Error('Public page path must not reference an external host.');
	if (value.includes('\\\\') || value.includes('://'))
		throw new Error('Public page path must not contain backslashes or an external host.');
	if (/[?#]/.test(value)) throw new Error('Public page path must not contain a query or fragment.');
	const segments: string[] = [];
	for (const raw of value.split('/').slice(1)) {
		if (!raw) continue;
		let decoded: string;
		try {
			decoded = decodeURIComponent(raw);
		} catch {
			throw new Error('Public page path contains invalid percent-encoding.');
		}
		if (decoded === '.' || decoded === '..')
			throw new Error('Public page path must not contain dot segments.');
		if (/[/\\\\]/.test(decoded) || hasControlCharacter(decoded))
			throw new Error('Public page path must not contain separators or control characters.');
		let encoded = '';
		for (const character of decoded) {
			if (SAFE_PATH_CHARACTER.test(character)) {
				encoded += character;
				continue;
			}
			try {
				encoded += encodeURIComponent(character);
			} catch {
				throw new Error('Public page path contains an invalid character.');
			}
		}
		segments.push(encoded);
	}
	return segments.length ? \`/\${segments.join('/')}\` : '/';
}

function isDeniedNormalizedPath(path: string) {
	if (ERROR_PATHS.has(path) || CRAWLER_DOCUMENT_PATHS.has(path)) return true;
	if (PRIVATE_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(\`\${prefix}/\`)))
		return true;
	return path
		.split('/')
		.slice(1)
		.some((segment) => segment.startsWith('_') || segment.startsWith('+'));
}

export function isDeniedPublicPath(pathname: string) {
	let path: string;
	try {
		path = normalizePublicPath(pathname);
	} catch {
		return true;
	}
	return isDeniedNormalizedPath(path);
}

export function resolvePublicPages(
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
): readonly ResolvedPublicPage[] {
	if (!Array.isArray(pages))
		throw new Error('Public pages must be an array of paths or page entries.');
	const seen = new Set<string>();
	const resolved: ResolvedPublicPage[] = [];
	for (const entry of pages) {
		const rawPath = typeof entry === 'string' ? entry : entry?.path;
		if (typeof rawPath !== 'string')
			throw new Error('Public page entries must be a path string or an object with a path.');
		const path = normalizePublicPath(rawPath);
		if (isDeniedNormalizedPath(path))
			throw new Error(\`Public page path cannot expose a private or error route: \${path}\`);
		if (seen.has(path)) continue;
		seen.add(path);
		const indexable = typeof entry === 'string' ? true : entry.indexable !== false;
		resolved.push(Object.freeze({ path, indexable }));
	}
	return Object.freeze(resolved);
}

export function publicPagePath(
	pathname: string,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
): string | undefined {
	if (isDeniedPublicPath(pathname)) return undefined;
	const path = normalizePublicPath(pathname);
	return resolvePublicPages(pages).find((page) => page.path === path && page.indexable)?.path;
}

export function isPublicPage(
	pathname: string,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
): boolean {
	return publicPagePath(pathname, pages) !== undefined;
}
`;

function envSource(profile: ReducedProfile): string {
	const lines = [
		"import { defineEnvVars } from '@sveltejs/kit/env';",
		'',
		'// Missing optional settings are allowed; SEO values validate in config/metadata.ts.',
		'const schema = (value: string | undefined) => value;',
		'',
		'export const variables = defineEnvVars({',
		'\tPUBLIC_SITE_URL: { public: true, schema },',
		'\tPUBLIC_SEO_INDEXABLE: { public: true, schema },',
		'\tPUBLIC_GOOGLE_SITE_VERIFICATION: { public: true, schema },',
		'\tPUBLIC_BING_SITE_VERIFICATION: { public: true, schema },',
		'\tPUBLIC_TWITTER_SITE: { public: true, schema },',
		'\tPUBLIC_SEO_OAI_SEARCHBOT: { public: true, schema },',
		'\tPUBLIC_SEO_GPTBOT_TRAINING: { public: true, schema },',
		'\tSECURITY_CSP_MODE: { schema },',
		'\tSECURITY_CSP_REPORT_URI: { schema },',
		'\tSECURITY_CSP_CONNECT_SRC: { schema },',
		'\tSECURITY_HSTS_MAX_AGE: { schema },',
		'\tSECURITY_HSTS_INCLUDE_SUBDOMAINS: { schema }'
	];
	const last = lines.length - 1;
	lines[last] += ',';
	if (profile === 'data') lines.push('\tPUBLIC_CONVEX_URL: { schema }');
	if (profile === 'rust') lines.push('\tRUST_API_URL: { schema }');
	lines.push('});', '');
	return lines.join('\n');
}

function reducedEnvExampleSource(profile: ReducedProfile): string {
	const lines = [
		`# Optional local settings for the ${profile} profile. Copy to .env.local if needed.`,
		'# A clean clone runs without credentials; leave optional values empty/off.',
		'# Hosted builds set the same public/private names in their own environment settings.',
		'',
		'# Example PUBLIC_SITE_URL=https://app.example.com (HTTPS origin, no path; local loopback HTTP allowed).',
		'# Used for canonical and og:url metadata. Leave empty on previews.',
		'PUBLIC_SITE_URL=',
		'# Enable only on the public production site with an explicit origin.',
		'PUBLIC_SEO_INDEXABLE=false',
		'# Verification metadata is opaque with no fixed prefix; copy only the meta-tag content, not the tag.',
		'# Google Search Console production property only: https://search.google.com/search-console',
		'# Synthetic invalid example: google-verification-example',
		'PUBLIC_GOOGLE_SITE_VERIFICATION=',
		'# Bing Webmaster Tools production property only: https://www.bing.com/webmasters',
		'# Synthetic invalid example: bing-verification-example',
		'PUBLIC_BING_SITE_VERIFICATION=',
		'# Example PUBLIC_TWITTER_SITE=@example',
		'PUBLIC_TWITTER_SITE=',
		'PUBLIC_SEO_OAI_SEARCHBOT=inherit',
		'PUBLIC_SEO_GPTBOT_TRAINING=inherit',
		'',
		'SECURITY_CSP_MODE=report-only',
		'SECURITY_CSP_REPORT_URI=/api/csp-report',
		'SECURITY_CSP_CONNECT_SRC=',
		'SECURITY_HSTS_MAX_AGE=',
		'SECURITY_HSTS_INCLUDE_SUBDOMAINS=false'
	];
	if (profile === 'data') {
		lines.splice(
			lines.length,
			0,
			'',
			'# Despite its PUBLIC_ prefix, this profile reads PUBLIC_CONVEX_URL only on the server.',
			'# Example PUBLIC_CONVEX_URL=https://deployment.convex.invalid',
			'# The example cannot connect. Leave blank for the built-in status fallback.',
			'# Copy the deployment URL from https://dashboard.convex.dev/ > deployment > Settings.',
			'PUBLIC_CONVEX_URL='
		);
	}
	if (profile === 'rust') {
		lines.splice(
			lines.length,
			0,
			'',
			'# Private Axum origin used by the server-side health proxy.',
			'# Run bun run dev:api in a second terminal. RUST_BIND configures Axum separately.',
			'# Example RUST_API_URL=http://127.0.0.1:8788',
			'# Use HTTPS outside loopback. Omit credentials, paths, queries and fragments.',
			'# GET /api/backend/health appends /health to this origin. An absent or invalid',
			'# origin gives 503. An unreachable or invalid upstream response gives 502.',
			'RUST_API_URL='
		);
	}
	lines.push('');
	return lines.join('\n');
}

function appSource(slug: string): string {
	const name = JSON.stringify(slug);
	const description = JSON.stringify(`Public website for ${slug}.`);
	return `// Public, build-time branding only. Never put secrets or per-user state here.
export const appConfig = {
	name: ${name},
	locale: 'en',
	description: ${description},
	themeColor: '#171717'
} as const;
`;
}

// Reduced metadata mirrors src/lib/config/metadata.ts without assets.config.ts or demo
// components. Public pages, canonical URLs and crawler documents share these rules.
const METADATA_SOURCE = `import { appConfig } from './app';
import {
	PUBLIC_PAGES,
	escapeXml,
	normalizePublicPath,
	publicPagePath,
	resolvePublicPages,
	type PublicPageInput
} from './public-pages';

export * from './public-pages';

export type BotPolicy = 'allow' | 'disallow' | 'inherit';

export function siteOrigin(value = '') {
	if (!value) return undefined;
	const url = new URL(value);
	if (
		!['https:', 'http:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.pathname !== '/' ||
		url.search ||
		url.hash
	) {
		throw new Error(
			'PUBLIC_SITE_URL must be an HTTP(S) origin without credentials, path, query or fragment.'
		);
	}
	if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
		throw new Error('PUBLIC_SITE_URL must use HTTPS outside local development.');
	}
	return url.origin;
}

export function pageCanonical(
	seo: ReturnType<typeof seoSettings>,
	meta: App.PageData['meta'],
	status = 200,
	pathname = '/',
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
) {
	if (!pageIndexable(seo, meta, status, pathname, pages)) return undefined;
	const path = publicPagePath(pathname, pages);
	return path && seo.origin ? seo.origin + path : undefined;
}

export function pageMetadata(
	meta: App.PageData['meta'],
	pathname: string,
	origin?: string,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
) {
	let path: string | undefined;
	try {
		path = normalizePublicPath(pathname);
	} catch {
		path = undefined;
	}
	const canonicalPath = path && publicPagePath(path, pages) !== undefined ? path : undefined;
	return {
		title: meta?.title ? meta.title + ' · ' + appConfig.name : appConfig.name,
		description: meta?.description ?? appConfig.description,
		// Never infer the canonical host from an incoming Host header.
		canonical: origin && canonicalPath ? origin + canonicalPath : undefined
	};
}

// Public values only. Never pass a private integration config to this browser module.
export function seoSettings(env: Readonly<Record<string, string | undefined>>) {
	const origin = siteOrigin(env.PUBLIC_SITE_URL);
	const setting = env.PUBLIC_SEO_INDEXABLE || 'false';
	if (!['true', 'false'].includes(setting))
		throw new Error('PUBLIC_SEO_INDEXABLE must be true or false.');
	if (setting === 'true' && !origin)
		throw new Error('PUBLIC_SITE_URL is required before enabling indexing.');
	const token = (key: string) => {
		const value = env[key]?.trim() || undefined;
		if (value && !/^[A-Za-z0-9_-]{1,256}$/.test(value))
			throw new Error(key + ' must contain only the verification token, not an HTML tag.');
		return value;
	};
	const twitterSite = env.PUBLIC_TWITTER_SITE?.trim() || undefined;
	if (twitterSite && !/^@[A-Za-z0-9_]{1,15}$/.test(twitterSite))
		throw new Error('PUBLIC_TWITTER_SITE must be an @username.');
	const botPolicy = (key: string): BotPolicy => {
		const value = env[key]?.trim() || 'inherit';
		if (value !== 'allow' && value !== 'disallow' && value !== 'inherit')
			throw new Error(key + ' must be allow, disallow or inherit.');
		return value;
	};
	return {
		origin,
		indexable: setting === 'true',
		googleVerification: token('PUBLIC_GOOGLE_SITE_VERIFICATION'),
		bingVerification: token('PUBLIC_BING_SITE_VERIFICATION'),
		twitterSite,
		// Unset/inherit keeps the existing wildcard policy; training is never blocked by default.
		oaiSearchBot: botPolicy('PUBLIC_SEO_OAI_SEARCHBOT'),
		gptBotTraining: botPolicy('PUBLIC_SEO_GPTBOT_TRAINING')
	};
}

export function pageIndexable(
	seo: ReturnType<typeof seoSettings>,
	meta: App.PageData['meta'],
	status = 200,
	pathname = '/',
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
) {
	return (
		seo.indexable &&
		status >= 200 &&
		status < 300 &&
		meta?.indexable !== false &&
		publicPagePath(pathname, pages) !== undefined
	);
}

function botDirective(agent: string, policy: BotPolicy | undefined) {
	if (!policy || policy === 'inherit') return '';
	return (
		'User-agent: ' + agent + '\\n' + (policy === 'allow' ? 'Allow: /' : 'Disallow: /') + '\\n'
	);
}

export function robotsDocument(seo: ReturnType<typeof seoSettings>) {
	// Crawlers must be able to read noindex. robots.txt is not an access-control mechanism.
	return (
		'User-agent: *\\nAllow: /\\n' +
		botDirective('OAI-SearchBot', seo.oaiSearchBot) +
		botDirective('GPTBot', seo.gptBotTraining) +
		(seo.indexable ? 'Sitemap: ' + seo.origin + '/sitemap.xml\\n' : '')
	);
}

export function sitemapDocument(
	seo: ReturnType<typeof seoSettings>,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
) {
	const resolved = resolvePublicPages(pages);
	const origin = seo.indexable && seo.origin ? seo.origin : undefined;
	const location = origin
		? resolved
				.filter((page) => page.indexable)
				.map((page) => '<url><loc>' + escapeXml(origin + page.path) + '</loc></url>')
				.join('')
		: '';
	return (
		'<?xml version="1.0" encoding="UTF-8"?>\\n' +
		'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
		location +
		'</urlset>\\n'
	);
}
`;

// Reduced profiles have no MCP/limits/shared-store modules; keep hooks self-contained.
const REDUCED_HOOKS_SERVER_SOURCE = `import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { appConfig } from '#lib/config/app.ts';
import * as privateEnv from '$app/env/private';
import * as publicEnv from '$app/env/public';
import {
	applySecurityHeaders,
	resolveSecurityHeadersConfig
} from '#lib/server/security-headers.ts';
import {
	createConsoleEventSink,
	createObservabilityDispatcher
} from '#lib/server/observability/index.ts';
import { templateVersion } from '#lib/version.ts';

if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(appConfig.locale)) {
	throw new Error('Set a valid language tag in appConfig.locale.');
}

const requestEvents = createObservabilityDispatcher({
	sink: createConsoleEventSink(),
	timeoutMs: 250,
	maxInFlight: 16
});

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.requestId = crypto.randomUUID();
	const startedAt = performance.now();
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%app.locale%', appConfig.locale)
	});
	applySecurityHeaders(response.headers, {
		pathname: event.url.pathname,
		protocol: event.url.protocol,
		hostname: event.url.hostname,
		requestId: event.locals.requestId,
		config: resolveSecurityHeadersConfig({ ...privateEnv, ...publicEnv })
	});
	requestEvents.record({
		routeId: event.route.id,
		buildId: templateVersion,
		durationMs: performance.now() - startedAt,
		status: response.status,
		requestId: event.locals.requestId,
		method: event.request.method
	});
	return response;
};

export const handleError: HandleServerError = ({ event, kind }) => {
	if (kind !== 'unknown') return;
	const status = 500;
	const id = event.locals.requestId ?? crypto.randomUUID();
	// Provider exceptions may contain credentials or request payloads. Log only correlation data.
	console.error('request_failed', {
		id,
		status,
		method: event.request.method,
		route: event.route.id
	});
	return { message: 'Something went wrong. Please try again.', id };
};
`;

const LAYOUT_SERVER_SOURCE = `import { isPublicPage } from '#lib/config/public-pages.ts';
import type { LayoutServerLoad } from './$types';

// Public pages never read sessions or private config. Cache headers stay explicit.
export const load: LayoutServerLoad = ({ url, setHeaders }) => {
	if (isPublicPage(url.pathname)) {
		setHeaders({ 'cache-control': 'public, max-age=0, must-revalidate' });
	} else {
		setHeaders({ 'cache-control': 'private, no-store' });
	}
	return {};
};
`;

const LAYOUT_SOURCE = `<script lang="ts">
	import { page } from '$app/state';
	import * as env from '$app/env/public';
	import { appConfig } from '#lib/config/app.ts';
	import {
		pageCanonical,
		pageIndexable,
		pageMetadata,
		seoSettings
	} from '#lib/config/metadata.ts';
	import type { LayoutProps } from './$types';

	let { children }: LayoutProps = $props();
	const seo = seoSettings(env);
	const pageMeta = $derived(page.error ? { title: String(page.status) } : page.data.meta);
	const indexable = $derived(pageIndexable(seo, pageMeta, page.status, page.url.pathname));
	const canonical = $derived(pageCanonical(seo, pageMeta, page.status, page.url.pathname));
	const metadata = $derived(pageMetadata(pageMeta, page.url.pathname, seo.origin));
</script>

<svelte:head>
	<title>{metadata.title}</title>
	<meta name="description" content={metadata.description} />
	<meta name="theme-color" content={appConfig.themeColor} />
	<meta name="robots" content={indexable ? 'index,follow' : 'noindex,nofollow'} />
	{#if canonical}<link rel="canonical" href={canonical} /><meta property="og:url" content={canonical} />{/if}
	{#if seo.twitterSite}<meta name="twitter:site" content={seo.twitterSite} />{/if}
	{#if seo.googleVerification}<meta
			name="google-site-verification"
			content={seo.googleVerification}
		/>{/if}
	{#if seo.bingVerification}<meta name="msvalidate.01" content={seo.bingVerification} />{/if}
</svelte:head>
{@render children()}

<style>
	:global(body) {
		margin: 0;
		font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
		line-height: 1.5;
		color: #171717;
		background: #fafafa;
	}
	:global(main) {
		max-width: 42rem;
		margin: 0 auto;
		padding: 4rem 1.5rem;
	}
	:global(a) {
		color: #171717;
	}
</style>
`;

const ERROR_SOURCE = `<script lang="ts">
	import { page } from '$app/state';
</script>

<main>
	<p>{page.status}</p>
	<h1>{page.error?.message ?? 'Something went wrong'}</h1>
	{#if page.error?.id}<p>Reference: {page.error.id}</p>{/if}
	<p><a href="/">Back to home</a></p>
</main>
`;

function pageSource(profile: ReducedProfile): string {
	const script =
		profile === 'data'
			? `<script lang="ts">
	import { appConfig } from '#lib/config/app.ts';
	import type { PageProps } from './$types';

	let { data }: PageProps = $props();
</script>

<main>
	<h1>{appConfig.name}</h1>
	<p>{data.stack}</p>
</main>
`
			: profile === 'rust'
				? `<script lang="ts">
	import { appConfig } from '#lib/config/app.ts';
</script>

<main>
	<h1>{appConfig.name}</h1>
	<p>{appConfig.description}</p>
	<p><a href="/api/backend/health">API health</a></p>
</main>
`
				: `<script lang="ts">
	import { appConfig } from '#lib/config/app.ts';
</script>

<main>
	<h1>{appConfig.name}</h1>
	<p>{appConfig.description}</p>
</main>
`;
	return script;
}

const ROBOTS_SERVER_SOURCE = `import * as env from '$app/env/public';
import { robotsDocument, seoSettings } from '#lib/config/metadata.ts';

export function GET() {
	return new Response(robotsDocument(seoSettings(env)), {
		headers: {
			'Content-Type': 'text/plain; charset=utf-8',
			'Cache-Control': 'public, max-age=0, must-revalidate'
		}
	});
}
`;

const SITEMAP_SERVER_SOURCE = `import * as env from '$app/env/public';
import { seoSettings, sitemapDocument } from '#lib/config/metadata.ts';

export function GET() {
	return new Response(sitemapDocument(seoSettings(env)), {
		headers: {
			'Content-Type': 'application/xml; charset=utf-8',
			'Cache-Control': 'public, max-age=0, must-revalidate'
		}
	});
}
`;

function smokeScriptSource(): string {
	return readFileSync(new URL('./profile-smoke.mjs', import.meta.url), 'utf8');
}

const reducedSetup = [
	'- If there is no lockfile, run `bun install`, then review and commit `bun.lock`.',
	'- With the lockfile committed, run `bun install --frozen-lockfile` as CI does.',
	'- `bun run verify` checks the project and builds with `DEPLOY_TARGET` (default `vercel`).'
];

function reducedAgentsSource(profile: ReducedProfile): string {
	return [
		'# Agent entry point',
		'',
		'Read [docs/code-map.md](docs/code-map.md) first for profile entrypoints, commands,',
		'ownership and pitfalls. This generated project uses the "' + profile + '" profile.',
		'Its source starter commit and installed capabilities are recorded in',
		'[starter-origin.json](starter-origin.json); do not edit that record by hand.',
		'',
		'## Before editing',
		'',
		...reducedSetup,
		'- `bun run test:smoke` builds Node and checks the real SSR 404, preview, production',
		'  canonical/robots/sitemap and profile behavior on loopback.',
		'- Keep secrets in private env only; never copy `.env*`, `.dev.vars*`, `.mso` or `.agent` state.',
		'- This profile has no demo docs directory beyond this map, no app shell, and no',
		'  AI, MCP, auth, PWA or analytics modules. Do not assume those files exist.',
		'- Generated files (`.github/workflows/ci.yml`, `starter-origin.json`) are written by',
		'  the generator; change the source template and regenerate or use its upgrade CLI.',
		'',
		'## Verify before finishing',
		'',
		'Run `bun run verify` and `bun run test:smoke` from the project root.',
		...(profile === 'rust'
			? ['Run `bun run test:api` for locked Rust tests when Cargo is installed.']
			: []),
		...(profile === 'data'
			? ['Only run `bun run convex:dev` when authorized to link a development deployment.']
			: []),
		'Update docs and tests when changing public routes or SEO behavior.',
		''
	].join('\n');
}

function reducedCodeMapSource(profile: ReducedProfile): string {
	const rows = [
		'| Change | Entrypoint(s) | Owner / contract | Minimal test | Danger / pitfalls |',
		'| --- | --- | --- | --- | --- |',
		'| Brand / product identity | `src/lib/config/app.ts` | `docs/code-map.md`; public name/locale/description/theme | `bun run verify`; edit copy then rerun | Static brand only; no secrets, fake clients, stats or links. |',
		'| Public pages / SEO | `src/lib/config/public-pages.ts`, `src/lib/config/metadata.ts`, `src/routes/+layout.svelte`, `src/routes/robots.txt/+server.ts`, `src/routes/sitemap.xml/+server.ts` | One public route list feeds canonical/`og:url`, robots and sitemap | `bun run verify`; `bun run test:smoke` (preview, production, 404) | Indexing is off by default; canonical/`og:url` only for public indexable production routes; 404/preview omit both. |',
		'| Environment / security | `.env.example`, `src/env.ts`, `src/lib/server/security-headers.ts`, `src/hooks.server.ts`, `src/routes/api/csp-report/+server.ts` | Private `SECURITY_*` settings; public SEO keys; CSP report-only default | `bun run verify`; `bun run test:smoke` | Copy `.env.example` to `.env.local` only when configuring; never expose private env or commit populated files; HSTS only non-local HTTPS; no secrets in examples. |',
		'| Landing / layout | `src/routes/+layout.svelte`, `src/routes/+layout.server.ts`, `src/routes/+page.svelte`, `src/routes/+error.svelte` | Public `/` cacheable, no session reads; private/404 no-store | `bun run test:smoke` | Keep public pages session-free; do not import demo-only modules. |',
		'| Build / adapters / observability | `vite.config.ts`, `adapters.js`, `cloudflare.config.ts`, `src/lib/version.ts`, `src/lib/server/observability/index.ts` | Native CSP config; Node/Vercel/Cloudflare adapters; structured request events | `DEPLOY_TARGET=node bun run build`; `bun run test:smoke` | Cloudflare name is generated; keep `.github` workflow generated; do not log secrets. |',
		'| Smoke / CI / upgrade | `scripts/profile-smoke.mjs`, `.github/workflows/ci.yml`, `starter-origin.json` | Generated CI runs frozen install, `verify`, `test:smoke` | `bun run test:smoke` | Generated files should not be hand-edited; upstream changes come from the source template upgrade CLI. |'
	];
	if (profile === 'data') {
		rows.push(
			'| Convex data | `src/routes/+page.server.ts`, `src/routes/+page.svelte`, `src/convex/starter.ts`, `convex.json` | `PUBLIC_CONVEX_URL` is server-only in this profile; SSR stays HTTP 200 with fixed fallback copy | `bun run verify`; `bun run test:smoke`; `bun run convex:dev` | Never move `PUBLIC_CONVEX_URL` to client env; do not leak provider errors or payloads into HTML. |'
		);
	}
	if (profile === 'rust') {
		rows.push(
			'| Rust API proxy | `backend/`, `rust-toolchain.toml`, `src/lib/backend.ts`, `src/lib/server/backend/client.ts`, `src/routes/api/backend/health/+server.ts` | Private `RUST_API_URL`; bounded health payload; 503 unconfigured, 502 upstream invalid | `bun run test:api`; `bun run verify`; `bun run test:smoke`; `bun run dev:api` | Keep Cargo lockfile; proxy cancels/limits responses and never leaks upstream bodies. |'
		);
	}
	return [
		'# Code map (' + profile + ' profile)',
		'',
		'Fast navigation for agents in this generated reduced profile. Read',
		'[AGENTS.md](../AGENTS.md) first. Relative links resolve from this file; all',
		'commands run from the project root. This profile ships only this map and AGENTS.md',
		'as docs; demo guides, app shell, tooling and sample integrations are intentionally',
		'not included.',
		'',
		...rows,
		'',
		'## Commands and workflow',
		'',
		...reducedSetup,
		'- `bun run test:smoke` builds Node and exercises loopback SSR behavior.',
		'- `bun run check`, `bun run build`, `bun run dev` are the focused primitives.',
		profile === 'data'
			? '- `bun run convex:dev` links/watch a Convex deployment when you own credentials.'
			: profile === 'rust'
				? '- `bun run dev:api` runs Axum; `bun run test:api` runs locked Rust tests.'
				: '- No extra service SDK is installed; keep the public profile dependency-free.',
		'',
		'## Add a feature safely',
		'',
		'1. Add public routes to `src/lib/config/public-pages.ts` before expecting canonical, sitemap or indexing.',
		'2. Keep route server loads independent of sessions for public pages; private/data routes stay private, no-store.',
		'3. Update `src/env.ts`, docs and a focused check; run `bun run verify` and `bun run test:smoke`.',
		'4. Never copy demo-only source trees, private environment files or generated CI from another project.',
		'',
		'## Pitfalls',
		'',
		'- Generated: `starter-origin.json`, `.github/workflows/ci.yml`, `package.json` scripts/deps baseline, `cloudflare.config.ts` name.',
		'- Production indexing requires explicit `PUBLIC_SITE_URL` and `PUBLIC_SEO_INDEXABLE=true`; preview and 404 stay noindex without canonical/`og:url`.',
		'- Private environment values and `.env*`/`.dev.vars*`/`.mso`/`.agent` state must never be committed.',
		''
	].join('\n');
}

/**
 * Adds or overlays minimal public-site templates for reduced profiles.
 * Demo keeps the full starter source; reduced profiles drop demo UI and SDKs.
 */
export function addProfileTemplates(
	files: Map<string, Buffer | string>,
	profile: string,
	slug: string
): void {
	if (!isReducedProfile(profile)) return;
	files.set('src/env.ts', envSource(profile));
	files.set('.env.example', reducedEnvExampleSource(profile));
	files.set('src/lib/config/app.ts', appSource(slug));
	files.set('src/lib/config/public-pages.ts', PUBLIC_PAGES_SOURCE);
	files.set('src/lib/config/metadata.ts', METADATA_SOURCE);
	files.set('src/routes/+layout.svelte', LAYOUT_SOURCE);
	files.set('src/routes/+layout.server.ts', LAYOUT_SERVER_SOURCE);
	files.set('src/hooks.server.ts', REDUCED_HOOKS_SERVER_SOURCE);
	files.set('src/routes/+error.svelte', ERROR_SOURCE);
	files.set('src/routes/+page.svelte', pageSource(profile));
	files.set('src/routes/robots.txt/+server.ts', ROBOTS_SERVER_SOURCE);
	files.set('src/routes/sitemap.xml/+server.ts', SITEMAP_SERVER_SOURCE);
	files.set('scripts/profile-smoke.mjs', smokeScriptSource());
	files.set('AGENTS.md', reducedAgentsSource(profile));
	files.set('docs/code-map.md', reducedCodeMapSource(profile));
}
