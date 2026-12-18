import { describe, expect, it } from 'vitest';
import { appConfig } from '#lib/config/app.ts';
import { defineProductConfig, productConfig } from '#lib/config/product.ts';
import {
	DEFAULT_FEATURES_SECTION,
	buildStarterLandingModel,
	formatLastUpdated,
	hasStarterMeta,
	isExternalLink
} from './landing-model.ts';

describe('starter landing model', () => {
	it('derives the default landing from appConfig, product defaults and brand assets', () => {
		const model = buildStarterLandingModel(productConfig, appConfig.landing);
		expect(model.brand).toMatchObject({
			name: appConfig.name,
			description: appConfig.description,
			logo: '/brand/logo.svg',
			heroImage: '/brand/hero.svg'
		});
		expect(model.hero).toEqual({
			eyebrow: appConfig.landing.badge,
			title: appConfig.landing.title,
			description: appConfig.landing.description,
			primaryActionLabel: appConfig.landing.action,
			configuredAction: null
		});
		expect(model.features).toEqual({
			...DEFAULT_FEATURES_SECTION,
			configured: false
		});
		expect(model.faq).toBeNull();
		expect(model.cta).toBeNull();
		expect(model.meta).toEqual({ author: null, source: null, lastUpdated: null });
		expect(hasStarterMeta(model.meta)).toBe(false);
	});

	it('uses configured sections, brand assets and meta only when present', () => {
		const product = defineProductConfig({
			name: 'Atlas Workshop',
			locale: 'en',
			description: 'Inventory planning for small workshops.',
			author: { name: 'Atlas Team' },
			source: { label: 'Source repository', url: 'https://github.com/example/atlas' },
			lastUpdated: '2026-02-28',
			brandAssets: { logo: '/brand/logo.svg' },
			sections: {
				hero: {
					eyebrow: 'Inventory planning',
					title: 'Know what to build next.',
					description: 'Track parts and orders in one workspace.',
					action: { label: 'Read the guide', url: '/guide' }
				},
				features: {
					eyebrow: 'Screens',
					title: 'What is included',
					description: 'A short product tour.',
					action: { label: 'External docs', url: 'https://example.com/docs' }
				},
				faq: {
					title: 'Common questions',
					description: 'Setup notes for the first run.'
				},
				cta: {
					title: 'Start planning',
					action: { label: 'Open planning', url: '/apps/dashboard' }
				}
			}
		});
		const model = buildStarterLandingModel(product, appConfig.landing);
		expect(model.brand).toEqual({
			name: 'Atlas Workshop',
			description: 'Inventory planning for small workshops.',
			logo: '/brand/logo.svg',
			heroImage: null
		});
		expect(model.hero).toEqual({
			eyebrow: 'Inventory planning',
			title: 'Know what to build next.',
			description: 'Track parts and orders in one workspace.',
			primaryActionLabel: appConfig.landing.action,
			configuredAction: { label: 'Read the guide', url: '/guide' }
		});
		expect(model.features).toEqual({
			eyebrow: 'Screens',
			title: 'What is included',
			description: 'A short product tour.',
			action: { label: 'External docs', url: 'https://example.com/docs' },
			configured: true
		});
		expect(model.faq).toEqual({
			title: 'Common questions',
			description: 'Setup notes for the first run.'
		});
		expect(model.cta).toEqual({
			title: 'Start planning',
			action: { label: 'Open planning', url: '/apps/dashboard' }
		});
		expect(model.meta).toEqual({
			author: { name: 'Atlas Team' },
			source: { label: 'Source repository', url: 'https://github.com/example/atlas' },
			lastUpdated: { iso: '2026-02-28', label: 'February 28, 2026' }
		});
		expect(hasStarterMeta(model.meta)).toBe(true);
	});

	it('omits brand assets and optional sections when the product config omits them', () => {
		const product = defineProductConfig({
			name: 'Quiet Product',
			locale: 'en',
			description: 'A small focused tool.',
			brandAssets: null
		});
		const model = buildStarterLandingModel(product, appConfig.landing);
		expect(model.brand.logo).toBeNull();
		expect(model.brand.heroImage).toBeNull();
		expect(model.hero.eyebrow).toBe(appConfig.landing.badge);
		expect(model.features.configured).toBe(false);
		expect(model.faq).toBeNull();
		expect(model.cta).toBeNull();
		expect(Object.values(model.meta).every((value) => value === null)).toBe(true);
	});

	it('formats valid dates deterministically and leaves unexpected values unchanged', () => {
		expect(formatLastUpdated('2026-02-28')).toBe('February 28, 2026');
		expect(formatLastUpdated('2024-12-01')).toBe('December 1, 2024');
		expect(formatLastUpdated('2026-13-01')).toBe('2026-13-01');
		expect(formatLastUpdated('2026-02-30')).toBe('2026-02-30');
		expect(formatLastUpdated('not-a-date')).toBe('not-a-date');
	});

	it('classifies http(s) links as external and local paths as internal', () => {
		expect(isExternalLink('https://example.com/docs')).toBe(true);
		expect(isExternalLink('http://localhost:4173/guide')).toBe(true);
		expect(isExternalLink('/apps/dashboard')).toBe(false);
	});
});
