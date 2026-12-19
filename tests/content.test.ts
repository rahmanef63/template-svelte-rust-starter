import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from 'vitest';
import { pageIndexable, seoSettings, sitemapDocument } from '../src/lib/config/metadata';
import { defineProductConfig } from '../src/lib/config/product';
import {
	guideAttribution,
	guideContent,
	guideJsonLd,
	jsonLdScriptHtml,
	serializeJsonLd,
	type GuideContent,
	type GuideJsonLd
} from '../src/lib/content/guide';
import { load } from '../src/routes/guide/+page';

const baseProduct = {
	name: 'Atlas',
	locale: 'en',
	description: 'Inventory planning for small workshops.'
};

type GuideMeta = { title: string; description: string; indexable: boolean };

function factStrings(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap(factStrings);
	if (value && typeof value === 'object') {
		return Object.entries(value).flatMap(([key, entry]) =>
			key.startsWith('@') ? [] : factStrings(entry)
		);
	}
	return [];
}

function visibleGuideStrings(content: GuideContent, attribution = guideAttribution()): string[] {
	return [
		content.headline,
		content.answer,
		content.comparisonHeading,
		...Object.values(content.columns),
		...content.profiles.flatMap((profile) => [profile.id, profile.installed, profile.behavior]),
		content.stepsHeading,
		...content.steps.flatMap((step) => [step.title, step.detail]),
		content.referencesHeading,
		...content.references.flatMap((reference) => [reference.path, reference.description]),
		...(attribution.author
			? [attribution.author.name, ...(attribution.author.url ? [attribution.author.url] : [])]
			: []),
		...(attribution.dateModified ? [attribution.dateModified] : [])
	];
}

test('guide content compares the four profiles and references existing repository files', () => {
	expect(guideContent.profiles.map((profile) => profile.id)).toEqual([
		'site',
		'data',
		'rust',
		'demo'
	]);
	for (const profile of guideContent.profiles) {
		expect(profile.installed).not.toBe('');
		expect(profile.behavior).not.toBe('');
	}
	expect(guideContent.steps.length).toBeGreaterThan(0);
	for (const reference of guideContent.references) {
		expect(existsSync(resolve(process.cwd(), reference.path)), reference.path).toBe(true);
	}
});

test('guide route returns indexable metadata and uses public page registration fixtures', async () => {
	const result = await Promise.resolve(
		(load as unknown as (event: unknown) => { meta: GuideMeta })({})
	);
	expect(result.meta).toEqual({
		title: guideContent.meta.title,
		description: guideContent.meta.description,
		indexable: true
	});
	const seo = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'true'
	});
	const pages = [{ path: '/' }, { path: '/guide' }];
	expect(pageIndexable(seo, result.meta, 200, '/guide', pages)).toBe(true);
	expect(pageIndexable(seo, result.meta, 200, '/guide', [{ path: '/' }])).toBe(false);
	expect(pageIndexable(seo, result.meta, 404, '/guide', pages)).toBe(false);
	expect(sitemapDocument(seo, pages)).toContain('<loc>https://site.example/guide</loc>');
	const preview = seoSettings({
		PUBLIC_SITE_URL: 'https://site.example',
		PUBLIC_SEO_INDEXABLE: 'false'
	});
	expect(pageIndexable(preview, result.meta, 200, '/guide', pages)).toBe(false);
});

test('JSON-LD matches the visible guide facts and configured attribution', () => {
	const author = { name: 'Ada Example', url: 'https://example.com/ada' };
	const config = defineProductConfig({
		...baseProduct,
		author,
		lastUpdated: '2026-02-28'
	});
	const jsonLd = guideJsonLd(guideContent, config);
	expect(jsonLd).toMatchObject({
		'@context': 'https://schema.org',
		'@type': 'TechArticle',
		headline: guideContent.headline,
		description: guideContent.answer,
		author,
		dateModified: '2026-02-28'
	});
	expect(jsonLd.mainEntity).toEqual({
		'@type': 'ItemList',
		name: guideContent.comparisonHeading,
		itemListElement: guideContent.profiles.map((profile, index) => ({
			'@type': 'ListItem',
			position: index + 1,
			name: profile.id,
			description: profile.behavior
		}))
	});
	expect(jsonLd.hasPart).toEqual([
		{
			'@type': 'ItemList',
			name: guideContent.stepsHeading,
			itemListElement: guideContent.steps.map((step, index) => ({
				'@type': 'ListItem',
				position: index + 1,
				name: step.title,
				description: step.detail
			}))
		},
		{
			'@type': 'ItemList',
			name: guideContent.referencesHeading,
			itemListElement: guideContent.references.map((reference, index) => ({
				'@type': 'ListItem',
				position: index + 1,
				name: reference.path,
				description: reference.description
			}))
		}
	]);
	const parsed = JSON.parse(serializeJsonLd(jsonLd)) as GuideJsonLd;
	expect(parsed).toEqual(jsonLd);
	const visible = visibleGuideStrings(guideContent, guideAttribution(config));
	for (const fact of factStrings(parsed)) {
		expect(visible, fact).toContain(fact);
	}
	expect(serializeJsonLd(jsonLd)).not.toContain('undefined');
});

test('optional author and date stay absent unless configured', () => {
	const minimal = defineProductConfig(baseProduct);
	expect(guideAttribution(minimal)).toEqual({});
	const withoutAttribution = guideJsonLd(guideContent, minimal);
	expect('author' in withoutAttribution).toBe(false);
	expect('dateModified' in withoutAttribution).toBe(false);
	const serialized = serializeJsonLd(withoutAttribution);
	expect(serialized).not.toContain('"author"');
	expect(serialized).not.toContain('"dateModified"');
	expect(serialized).not.toContain('undefined');

	const onlyAuthor = defineProductConfig({
		...baseProduct,
		author: { name: 'Ada Example' }
	});
	expect(guideAttribution(onlyAuthor)).toEqual({ author: { name: 'Ada Example' } });
	expect('url' in (guideAttribution(onlyAuthor).author ?? {})).toBe(false);
	const authorJson = guideJsonLd(guideContent, onlyAuthor);
	expect(authorJson.author).toEqual({ name: 'Ada Example' });
	expect('dateModified' in authorJson).toBe(false);

	const onlyDate = defineProductConfig({ ...baseProduct, lastUpdated: '2026-02-28' });
	expect(guideAttribution(onlyDate)).toEqual({ dateModified: '2026-02-28' });
	const dateJson = guideJsonLd(guideContent, onlyDate);
	expect('author' in dateJson).toBe(false);
	expect(dateJson.dateModified).toBe('2026-02-28');
});

test('JSON-LD serialization escapes hostile plain text without script breakout', () => {
	const hostileText =
		'</script><script>alert("x")</script> & <img src=x onerror=alert(1)> \'single\' \u2028 \u2029';
	const hostile: GuideContent = {
		...guideContent,
		headline: `Headline ${hostileText}`,
		answer: `Answer ${hostileText}`,
		profiles: guideContent.profiles.map((profile, index) =>
			index === 0 ? { ...profile, behavior: hostileText } : profile
		),
		steps: guideContent.steps.map((step, index) =>
			index === 0 ? { ...step, detail: hostileText } : step
		),
		references: guideContent.references.map((reference, index) =>
			index === 0 ? { ...reference, description: hostileText } : reference
		)
	};
	const jsonLd = guideJsonLd(hostile, {
		author: { name: 'A </script> & B', url: 'https://example.com/?a=1&b=2' },
		lastUpdated: '2026-02-28'
	});
	expect(JSON.stringify(jsonLd)).toContain('</script>');
	const serialized = serializeJsonLd(jsonLd);
	expect(serialized).not.toMatch(/[&<>\u2028\u2029]/);
	expect(serialized).toContain('\\u003c/script\\u003e');
	expect(serialized).toContain('\\u003cimg');
	expect(serialized).toContain('\\u0026');
	expect(serialized).toContain('\\u2028');
	expect(serialized).toContain('\\u2029');
	const parsed = JSON.parse(serialized) as GuideJsonLd;
	expect(parsed).toEqual(jsonLd);
	expect(parsed.headline).toBe(hostile.headline);

	const opening = '<script type="application/ld+json">';
	const html = jsonLdScriptHtml(jsonLd);
	expect(html.startsWith(opening)).toBe(true);
	expect(html.endsWith('</script>')).toBe(true);
	expect(html.match(/<\/script/gi) ?? []).toHaveLength(1);
	const payload = html.slice(opening.length, -'</script>'.length);
	expect(payload).not.toMatch(/[<>]/);
	expect(JSON.parse(payload)).toEqual(jsonLd);

	expect(serializeJsonLd('</script><img onerror=1>')).toBe(
		'"\\u003c/script\\u003e\\u003cimg onerror=1\\u003e"'
	);
	expect(() => serializeJsonLd(undefined)).toThrow();
});
