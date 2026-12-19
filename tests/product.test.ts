import { expect, test } from 'vitest';
import { assets } from '../assets.config';
import { appConfig } from '../src/lib/config/app';
import {
	DEFAULT_PRODUCT_ORIGIN_ENV,
	PRODUCT_SECTION_SLOTS,
	assertProductionProductConfig,
	defineProductConfig,
	isSampleProductConfig,
	productConfig,
	productIdentity,
	resolveProductOrigin
} from '../src/lib/config/product';

const base = {
	name: 'Atlas',
	locale: 'en',
	description: 'Inventory planning for small workshops.'
};
const defineRaw = (input: unknown) =>
	defineProductConfig(input as Parameters<typeof defineProductConfig>[0]);

test('defaults derive from appConfig and the asset catalog while omitting unset optionals', () => {
	expect(DEFAULT_PRODUCT_ORIGIN_ENV).toBe('PUBLIC_SITE_URL');
	expect(productConfig).toMatchObject({
		name: appConfig.name,
		locale: appConfig.locale,
		description: appConfig.description,
		publicOrigin: { env: DEFAULT_PRODUCT_ORIGIN_ENV }
	});
	for (const key of Object.keys(assets) as (keyof typeof assets)[]) {
		expect(productConfig.brandAssets?.[key]).toBe(assets[key].path);
	}
	expect('author' in productConfig).toBe(false);
	expect('source' in productConfig).toBe(false);
	expect('lastUpdated' in productConfig).toBe(false);
	expect('sections' in productConfig).toBe(false);
	expect(productIdentity(productConfig)).toEqual({
		name: appConfig.name,
		locale: appConfig.locale,
		description: appConfig.description
	});
	expect(defineProductConfig(appConfig)).toEqual(productConfig);
	expect(isSampleProductConfig(productConfig)).toBe(true);
	expect(resolveProductOrigin()).toBeUndefined();
	expect(resolveProductOrigin({ PUBLIC_SITE_URL: 'https://example.com/' })).toBe(
		'https://example.com'
	);
	expect(PRODUCT_SECTION_SLOTS).toEqual(['hero', 'features', 'faq', 'cta']);
});

test('custom config validates and normalizes real product fields', () => {
	const custom = defineProductConfig({
		name: '  Acme Atlas  ',
		locale: 'id-ID',
		description: '  Inventory planning for small workshops.  ',
		publicOrigin: { env: 'PUBLIC_ACME_SITE_URL' },
		author: { name: ' Acme Team ', url: 'https://acme.example/profile' },
		source: { label: ' Source repository ', url: 'https://github.com/acme/atlas' },
		lastUpdated: '2026-02-28',
		brandAssets: { logo: '/brand/logo.svg', socialImage: '/brand/social-preview.png' },
		sections: {
			hero: {
				eyebrow: ' Planning ',
				title: ' Know what to build next. ',
				description: ' One workspace. ',
				action: { label: ' Read the guide ', url: '/guide' }
			},
			faq: {
				title: ' Questions ',
				action: { label: ' Contact ', url: 'https://acme.example/contact' }
			}
		}
	});
	expect(custom).toMatchObject({
		name: 'Acme Atlas',
		locale: 'id-ID',
		description: 'Inventory planning for small workshops.',
		publicOrigin: { env: 'PUBLIC_ACME_SITE_URL' },
		author: { name: 'Acme Team', url: 'https://acme.example/profile' },
		source: { label: 'Source repository', url: 'https://github.com/acme/atlas' },
		lastUpdated: '2026-02-28',
		brandAssets: { logo: '/brand/logo.svg', socialImage: '/brand/social-preview.png' },
		sections: {
			hero: {
				eyebrow: 'Planning',
				title: 'Know what to build next.',
				description: 'One workspace.',
				action: { label: 'Read the guide', url: '/guide' }
			},
			faq: {
				title: 'Questions',
				action: { label: 'Contact', url: 'https://acme.example/contact' }
			}
		}
	});
	expect(Object.keys(custom.brandAssets ?? {})).toEqual(['logo', 'socialImage']);
	expect(custom.brandAssets).not.toHaveProperty('favicon');
	expect(custom.sections?.faq).not.toHaveProperty('eyebrow');
	expect(custom.sections?.faq).not.toHaveProperty('description');
	expect(defineProductConfig(custom)).toEqual(custom);
	expect(resolveProductOrigin({ PUBLIC_ACME_SITE_URL: 'https://acme.example/' }, custom)).toBe(
		'https://acme.example'
	);
	expect(
		resolveProductOrigin({ PUBLIC_SITE_URL: 'https://other.example' }, custom)
	).toBeUndefined();
	expect(isSampleProductConfig(custom)).toBe(false);
	expect(() => assertProductionProductConfig(custom)).not.toThrow();
});

test('absent optional values are omitted rather than fabricated', () => {
	const minimal = defineProductConfig({
		...base,
		author: null,
		source: null,
		lastUpdated: null,
		brandAssets: {},
		sections: { hero: { title: 'Welcome' }, features: undefined, faq: null }
	});
	expect(Object.keys(minimal).sort()).toEqual([
		'description',
		'locale',
		'name',
		'publicOrigin',
		'sections'
	]);
	expect('author' in minimal).toBe(false);
	expect('source' in minimal).toBe(false);
	expect('lastUpdated' in minimal).toBe(false);
	expect('brandAssets' in minimal).toBe(false);
	expect(Object.keys(minimal.sections ?? {})).toEqual(['hero']);
	expect(Object.keys(minimal.sections?.hero ?? {})).toEqual(['title']);

	const emptySections = defineProductConfig({ ...base, sections: {}, brandAssets: null });
	expect('sections' in emptySections).toBe(false);
	expect('brandAssets' in emptySections).toBe(false);

	const optionalAuthor = defineProductConfig({ ...base, author: { name: 'Real Author' } });
	expect(optionalAuthor.author).toEqual({ name: 'Real Author' });
	expect('url' in (optionalAuthor.author ?? {})).toBe(false);
});

test('unsafe text, locale, dates, assets and section structures are rejected', () => {
	for (const input of [
		{ ...base, name: '' },
		{ ...base, name: '   ' },
		{ ...base, name: '<script>alert(1)</script>' },
		{ ...base, description: 'Line\nbreak' },
		{ ...base, description: 'x'.repeat(321) },
		{ ...base, locale: 'not a locale' },
		{ ...base, locale: 'e' },
		{ ...base, lastUpdated: '2026-02-30' },
		{ ...base, lastUpdated: '2026-2-3' },
		{ ...base, publicOrigin: { env: 'SITE_URL' } },
		{ ...base, publicOrigin: { env: 'PUBLIC SITE' } },
		{ ...base, author: { name: '<b>Author</b>' } },
		{ ...base, source: { label: '   ', url: 'https://example.com/source' } },
		{ ...base, brandAssets: { unknown: '/brand/logo.svg' } },
		{ ...base, brandAssets: { favicon: 'javascript:alert(1)' } },
		{ ...base, brandAssets: { favicon: '//cdn.example/logo.svg' } },
		{ ...base, brandAssets: { favicon: 'https://cdn.example/logo.svg' } },
		{ ...base, brandAssets: { logo: '/brand/../secret.svg' } },
		{ ...base, sections: { pricing: { title: 'Plans' } } },
		{ ...base, sections: { hero: { title: '' } } },
		{ ...base, sections: { hero: { title: 'Welcome', eyebrow: '<b>Hi</b>' } } },
		{ ...base, sections: { hero: { title: 'Welcome', action: { label: '', url: '/start' } } } }
	]) {
		expect(() => defineRaw(input)).toThrow();
	}
	expect(() => defineRaw(null)).toThrow();
});

test('unsafe links and origins are rejected while local paths and loopback remain usable', () => {
	for (const url of [
		'javascript:alert(1)',
		'data:text/html,hi',
		'https://user:secret@example.com/path',
		'http://example.com/path',
		'//evil.example/path',
		'/\\evil.example/path',
		'/a/../b',
		'/%2e%2e/b',
		'https://example.com/a b',
		'mailto:hi@example.com'
	]) {
		expect(() => defineProductConfig({ ...base, author: { name: 'Real Author', url } })).toThrow();
		expect(() => defineProductConfig({ ...base, source: { label: 'Real Source', url } })).toThrow();
		expect(() =>
			defineProductConfig({
				...base,
				sections: { cta: { title: 'Start', action: { label: 'Go', url } } }
			})
		).toThrow();
	}
	expect(
		defineProductConfig({
			...base,
			author: { name: 'Real Author', url: 'http://localhost:4173/profile' },
			sections: {
				cta: { title: 'Start', action: { label: 'Go', url: '/apps/dashboard?tab=1#top' } }
			}
		})
	).toMatchObject({
		author: { url: 'http://localhost:4173/profile' },
		sections: { cta: { action: { url: '/apps/dashboard?tab=1#top' } } }
	});
	for (const origin of [
		'javascript:alert(1)',
		'https://user:secret@example.com',
		'https://example.com/path',
		'https://example.com/?x=1',
		'https://example.com/#top',
		'http://example.com',
		'not a url',
		'https://exa mple.com'
	]) {
		expect(() => resolveProductOrigin({ PUBLIC_SITE_URL: origin })).toThrow();
	}
	expect(resolveProductOrigin({ PUBLIC_SITE_URL: 'http://localhost:5173/' })).toBe(
		'http://localhost:5173'
	);
	expect(resolveProductOrigin({ PUBLIC_SITE_URL: '   ' })).toBeUndefined();
});

test('production validation detects sample identity only when explicitly requested', () => {
	expect(isSampleProductConfig(productConfig)).toBe(true);
	expect(isSampleProductConfig({ name: 'Svelte Rust Starter', description: 'Custom copy.' })).toBe(
		true
	);
	expect(isSampleProductConfig({ name: 'Atlas', description: appConfig.description })).toBe(true);
	expect(isSampleProductConfig({ name: 'Atlas', description: 'Real product copy.' })).toBe(false);
	expect(() => assertProductionProductConfig()).toThrow('Replace the sample product identity');
	expect(() => assertProductionProductConfig(productConfig)).toThrow(
		'Replace the sample product identity'
	);
	expect(() =>
		assertProductionProductConfig(productConfig, { PUBLIC_SITE_URL: 'https://x.test' })
	).toThrow('Replace the sample product identity');
	expect(isSampleProductConfig(productConfig)).toBe(true);

	const custom = defineProductConfig(base);
	expect(() => assertProductionProductConfig(custom)).not.toThrow();
	expect(() =>
		assertProductionProductConfig(custom, { PUBLIC_SITE_URL: 'https://atlas.example/' })
	).not.toThrow();
	expect(() => assertProductionProductConfig(custom, {})).toThrow('PUBLIC_SITE_URL is required');
	expect(() =>
		assertProductionProductConfig(custom, { PUBLIC_SITE_URL: 'http://atlas.example' })
	).toThrow();
});
