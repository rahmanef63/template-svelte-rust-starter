import { appConfig } from './app';
import { assets } from '../../../assets.config';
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
	return path && seo.origin ? `${seo.origin}${path}` : undefined;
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
		title: meta?.title ? `${meta.title} · ${appConfig.name}` : appConfig.name,
		description: meta?.description ?? appConfig.description,
		// Never infer the canonical host from an incoming Host header.
		canonical: origin && canonicalPath ? `${origin}${canonicalPath}` : undefined,
		image: origin ? `${origin}${assets.socialImage.path}` : assets.socialImage.path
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
			throw new Error(`${key} must contain only the verification token, not an HTML tag.`);
		return value;
	};
	const twitterSite = env.PUBLIC_TWITTER_SITE?.trim() || undefined;
	if (twitterSite && !/^@[A-Za-z0-9_]{1,15}$/.test(twitterSite))
		throw new Error('PUBLIC_TWITTER_SITE must be an @username.');
	const botPolicy = (key: string): BotPolicy => {
		const value = env[key]?.trim() || 'inherit';
		if (value !== 'allow' && value !== 'disallow' && value !== 'inherit')
			throw new Error(`${key} must be allow, disallow or inherit.`);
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
	return `User-agent: ${agent}\n${policy === 'allow' ? 'Allow: /' : 'Disallow: /'}\n`;
}

export function robotsDocument(seo: ReturnType<typeof seoSettings>) {
	// Crawlers must be able to read noindex. robots.txt is not an access-control mechanism.
	return `User-agent: *\nAllow: /\n${botDirective('OAI-SearchBot', seo.oaiSearchBot)}${botDirective('GPTBot', seo.gptBotTraining)}${seo.indexable ? `Sitemap: ${seo.origin}/sitemap.xml\n` : ''}`;
}

export function sitemapDocument(
	seo: ReturnType<typeof seoSettings>,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
) {
	const resolved = resolvePublicPages(pages);
	const location =
		seo.indexable && seo.origin
			? resolved
					.filter((page) => page.indexable)
					.map((page) => `<url><loc>${escapeXml(`${seo.origin}${page.path}`)}</loc></url>`)
					.join('')
			: '';
	return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${location}</urlset>\n`;
}
