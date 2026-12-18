import { expect, test } from 'vitest';
import {
	pageCanonical,
	pageMetadata,
	siteOrigin,
	seoSettings,
	pageIndexable,
	robotsDocument,
	sitemapDocument,
	PUBLIC_PAGES,
	escapeXml
} from './metadata';
import {
	isDeniedPublicPath,
	isPublicPage,
	normalizePublicPath,
	publicPagePath,
	resolvePublicPages
} from './public-pages';
import { appConfig } from './app';

test('metadata uses explicit origins, route labels and one brand configuration', () => {
	expect(siteOrigin()).toBeUndefined();
	expect(siteOrigin('https://example.com/')).toBe('https://example.com');
	for (const unsafe of [
		'javascript:alert(1)',
		'https://user:secret@example.com',
		'https://example.com/path',
		'https://example.com/?x=1',
		'http://example.com'
	]) {
		expect(() => siteOrigin(unsafe)).toThrow();
	}
	expect(pageMetadata(undefined, '/').canonical).toBeUndefined();
	const meta = pageMetadata(
		{ title: 'Guide', description: 'Choose a profile' },
		'/guide',
		siteOrigin('https://example.com')
	);
	expect(meta).toMatchObject({
		title: `Guide · ${appConfig.name}`,
		description: 'Choose a profile',
		canonical: 'https://example.com/guide',
		image: 'https://example.com/brand/social-preview.png'
	});
	for (const nonPublic of ['/account', '/apps/dashboard', '/guide?x=1', '/guide#top', '/404']) {
		expect(
			pageMetadata({ title: 'Private' }, nonPublic, 'https://example.com').canonical,
			nonPublic
		).toBeUndefined();
	}
});

test('SEO is opt-in and optional verification settings validate before rendering', () => {
	const preview = seoSettings({ PUBLIC_SITE_URL: 'https://preview.example' });
	expect(pageIndexable(preview, undefined)).toBe(false);
	expect(sitemapDocument(preview)).not.toContain('<url>');
	expect(robotsDocument(preview)).toContain('Allow: /');
	expect(robotsDocument(preview)).not.toContain('Sitemap:');
	const live = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'true',
		PUBLIC_GOOGLE_SITE_VERIFICATION: 'abc_123',
		PUBLIC_BING_SITE_VERIFICATION: '123ABC',
		PUBLIC_TWITTER_SITE: '@example'
	});
	expect(live).toMatchObject({
		googleVerification: 'abc_123',
		bingVerification: '123ABC',
		twitterSite: '@example'
	});
	expect(pageIndexable(live, undefined)).toBe(true);
	expect(pageIndexable(live, { indexable: false })).toBe(false);
	expect(pageIndexable(live, undefined, 404)).toBe(false);
	expect(sitemapDocument(live)).toContain('<loc>https://site.example/</loc>');
	expect(sitemapDocument(live)).not.toContain('/apps/');
	expect(robotsDocument(live)).toContain('Sitemap: https://site.example/sitemap.xml');
	for (const env of [
		{ PUBLIC_SEO_INDEXABLE: 'true' },
		{ PUBLIC_SEO_INDEXABLE: 'yes' },
		{ PUBLIC_GOOGLE_SITE_VERIFICATION: '<meta name="google-site-verification" content="x">' },
		{ PUBLIC_BING_SITE_VERIFICATION: 'invalid token' },
		{ PUBLIC_TWITTER_SITE: 'https://x.com/example' }
	])
		expect(() => seoSettings(env)).toThrow();
});

test('public pages normalize, dedupe and accept an injected fixture', () => {
	expect(PUBLIC_PAGES).toEqual([{ path: '/' }, { path: '/guide' }]);
	const fixture = resolvePublicPages([
		'/',
		'/guide/',
		{ path: '/guide' },
		'/pricing',
		{ path: '/internal', indexable: false },
		'/docs//start',
		'/caf%C3%A9'
	]);
	expect(fixture).toEqual([
		{ path: '/', indexable: true },
		{ path: '/guide', indexable: true },
		{ path: '/pricing', indexable: true },
		{ path: '/internal', indexable: false },
		{ path: '/docs/start', indexable: true },
		{ path: '/caf%C3%A9', indexable: true }
	]);
	expect(publicPagePath('/guide/', fixture)).toBe('/guide');
	expect(publicPagePath('/internal', fixture)).toBeUndefined();
	expect(isPublicPage('/pricing', fixture)).toBe(true);
	expect(isPublicPage('/guide', fixture)).toBe(true);
	expect(isPublicPage('/guide')).toBe(true);
	expect(isPublicPage('/pricing')).toBe(false);
	expect(isPublicPage('/guide/extra', fixture)).toBe(false);
	const live = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'true'
	});
	expect(pageIndexable(live, undefined, 200, '/pricing/', fixture)).toBe(true);
	expect(pageIndexable(live, undefined, 200, '/internal', fixture)).toBe(false);
	expect(pageIndexable(live, undefined, 200, '/pricing')).toBe(false);
	expect(pageIndexable(live, undefined, 200, '/guide')).toBe(true);
	const sitemap = sitemapDocument(live, fixture);
	expect(sitemap).toContain(
		'<url><loc>https://site.example/guide</loc></url><url><loc>https://site.example/pricing</loc></url>'
	);
	expect(sitemap).not.toContain('/internal');
	expect(sitemap.match(/<loc>https:\/\/site\.example\/guide<\/loc>/g) ?? []).toHaveLength(1);
	expect(pageMetadata(undefined, '/guide/', live.origin, fixture).canonical).toBe(
		'https://site.example/guide'
	);
	expect(pageMetadata(undefined, '/internal', live.origin, fixture).canonical).toBeUndefined();
	expect(pageMetadata(undefined, '/guide', live.origin).canonical).toBe(
		'https://site.example/guide'
	);
	expect(pageMetadata(undefined, '/apps/dashboard', live.origin).canonical).toBeUndefined();
	expect(pageCanonical(live, undefined, 200, '/')).toBe('https://site.example/');
	expect(pageCanonical(live, undefined, 200, '/guide/')).toBe('https://site.example/guide');
	expect(pageCanonical(live, undefined, 404, '/')).toBeUndefined();
	expect(pageCanonical(live, undefined, 200, '/apps/dashboard')).toBeUndefined();
	expect(pageCanonical(live, { indexable: false }, 200, '/')).toBeUndefined();
	expect(
		pageCanonical(
			seoSettings({ PUBLIC_SITE_URL: 'https://preview.example', PUBLIC_SEO_INDEXABLE: 'false' }),
			undefined,
			200,
			'/'
		)
	).toBeUndefined();
	expect(pageCanonical(seoSettings({}), undefined, 200, '/')).toBeUndefined();
	expect(pageCanonical(live, undefined, 200, '/?utm=1')).toBeUndefined();
});

test('public paths reject external hosts, traversal and private or error routes', () => {
	for (const invalid of [
		'',
		'guide',
		'https://evil.example/guide',
		'http://evil.example',
		'//evil.example/guide',
		'/\\evil.example',
		'/redirect://evil.example',
		'/guide?x=1',
		'/guide#section',
		'/a/../b',
		'/a/./b',
		'/a%2fb',
		'/a%5cb',
		'/a/%2e%2e/b',
		'/a b',
		'/bad%zz',
		'/a%00b'
	]) {
		expect(() => normalizePublicPath(invalid), invalid).toThrow();
	}
	for (const denied of [
		'/api/ai/config',
		'/auth/login',
		'/apps/dashboard',
		'/apps',
		'/robots.txt',
		'/sitemap.xml',
		'/error',
		'/404',
		'/500',
		'/_app/chunk',
		'/+page'
	]) {
		expect(isDeniedPublicPath(denied), denied).toBe(true);
		expect(() => resolvePublicPages([denied]), denied).toThrow();
	}
	expect(() => resolvePublicPages([{ path: '' }])).toThrow();
	expect(() => resolvePublicPages([{ indexable: true } as unknown as { path: string }])).toThrow();
	const live = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'true'
	});
	expect(pageIndexable(live, undefined)).toBe(true);
	for (const pathname of [
		'/apps/dashboard',
		'/apps',
		'/auth/login',
		'/api/ai/config',
		'/pricing'
	]) {
		expect(pageIndexable(live, undefined, 200, pathname), pathname).toBe(false);
	}
	expect(pageIndexable(live, undefined, 404, '/')).toBe(false);
	expect(pageIndexable(live, { title: 'Not found' }, 404, '/')).toBe(false);
	expect(pageIndexable(live, undefined, 500, '/')).toBe(false);
	expect(pageIndexable(live, { title: 'Missing' }, 200, 'https://evil.example/')).toBe(false);
	expect(pageIndexable(live, { title: 'Guide' }, 200, '/guide', ['/guide'])).toBe(true);
});

test('robots and sitemap honor live, preview, escaping, duplicates and bot policy', () => {
	const preview = seoSettings({ PUBLIC_SITE_URL: 'https://preview.example' });
	const live = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'true',
		PUBLIC_SEO_OAI_SEARCHBOT: 'allow',
		PUBLIC_SEO_GPTBOT_TRAINING: 'disallow'
	});
	expect(preview.indexable).toBe(false);
	expect(live.indexable).toBe(true);
	expect(live.oaiSearchBot).toBe('allow');
	expect(live.gptBotTraining).toBe('disallow');
	const previewRobots = robotsDocument(preview);
	expect(previewRobots).toContain('Allow: /');
	expect(previewRobots).not.toContain('Sitemap:');
	expect(sitemapDocument(preview, ['/', '/guide'])).not.toContain('<url>');
	expect(sitemapDocument(preview, ['/guide/'])).not.toContain('/guide');

	const liveSitemap = sitemapDocument(live, [
		'/',
		'/a&b/',
		'/guide/',
		'/a&b',
		'/guide',
		'/caf%C3%A9'
	]);
	expect(liveSitemap).toBe(
		'<?xml version="1.0" encoding="UTF-8"?>\n' +
			'<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">' +
			'<url><loc>https://site.example/</loc></url>' +
			'<url><loc>https://site.example/a&amp;b</loc></url>' +
			'<url><loc>https://site.example/guide</loc></url>' +
			'<url><loc>https://site.example/caf%C3%A9</loc></url>' +
			'</urlset>\n'
	);
	expect((liveSitemap.match(/<url>/g) ?? []).length).toBe(4);
	expect(liveSitemap).not.toContain('/apps/');
	expect(escapeXml(`"'<>&`)).toBe('&quot;&apos;&lt;&gt;&amp;');

	const robots = robotsDocument(live);
	expect(robots).toContain('User-agent: *\nAllow: /\n');
	expect(robots).toContain('User-agent: OAI-SearchBot\nAllow: /\n');
	expect(robots).toContain('User-agent: GPTBot\nDisallow: /\n');
	expect(robots.indexOf('OAI-SearchBot')).toBeLessThan(robots.indexOf('GPTBot'));
	expect(robots).toContain('Sitemap: https://site.example/sitemap.xml\n');
});

test('bot policy defaults preserve the wildcard without a training change', () => {
	const defaults = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'true'
	});
	expect(defaults.oaiSearchBot).toBe('inherit');
	expect(defaults.gptBotTraining).toBe('inherit');
	expect(robotsDocument(defaults)).toBe(
		'User-agent: *\nAllow: /\nSitemap: https://site.example/sitemap.xml\n'
	);
	const previewDefault = seoSettings({ PUBLIC_SITE_URL: 'https://preview.example' });
	expect(robotsDocument(previewDefault)).toBe('User-agent: *\nAllow: /\n');
	expect(robotsDocument(previewDefault)).not.toContain('GPTBot');

	const reversed = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_OAI_SEARCHBOT: 'disallow',
		PUBLIC_SEO_GPTBOT_TRAINING: 'allow'
	});
	const robots = robotsDocument(reversed);
	expect(robots).toContain('User-agent: OAI-SearchBot\nDisallow: /\n');
	expect(robots).toContain('User-agent: GPTBot\nAllow: /\n');
	expect(robots).not.toContain('Sitemap:');

	const inherited = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_OAI_SEARCHBOT: 'inherit',
		PUBLIC_SEO_GPTBOT_TRAINING: 'inherit'
	});
	expect(robotsDocument(inherited)).toBe('User-agent: *\nAllow: /\n');

	for (const env of [
		{ PUBLIC_SEO_OAI_SEARCHBOT: 'yes' },
		{ PUBLIC_SEO_GPTBOT_TRAINING: 'true' },
		{ PUBLIC_SEO_OAI_SEARCHBOT: 'block' }
	])
		expect(() => seoSettings(env)).toThrow();
});
