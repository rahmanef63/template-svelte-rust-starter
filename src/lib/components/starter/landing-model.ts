// Pure view-model helpers for the landing shell. Product identity and optional
// sections come from productConfig; landing copy comes from appConfig.landing.
import type {
	ProductAuthor,
	ProductConfig,
	ProductLink,
	ProductSection,
	ProductSource
} from '#lib/config/product.ts';

export type StarterLandingCopy = {
	badge: string;
	title: string;
	description: string;
	action: string;
};

export type StarterHeroModel = {
	eyebrow: string;
	title: string;
	description: string;
	primaryActionLabel: string;
	configuredAction: ProductLink | null;
};

export type StarterFeaturesModel = {
	eyebrow?: string;
	title: string;
	description?: string;
	action?: ProductLink;
	configured: boolean;
};

export type StarterBrandModel = {
	name: string;
	description: string;
	logo: string | null;
	heroImage: string | null;
};

export type StarterLastUpdatedModel = {
	iso: string;
	label: string;
};

export type StarterMetaModel = {
	author: ProductAuthor | null;
	source: ProductSource | null;
	lastUpdated: StarterLastUpdatedModel | null;
};

export type StarterLandingModel = {
	brand: StarterBrandModel;
	hero: StarterHeroModel;
	features: StarterFeaturesModel;
	faq: ProductSection | null;
	cta: ProductSection | null;
	meta: StarterMetaModel;
};

export const DEFAULT_FEATURES_SECTION = {
	title: 'Included screens',
	description:
		'Open any screen to inspect the starter. Each route loads its own feature code on demand.'
} as const;

const MONTH_NAMES = [
	'January',
	'February',
	'March',
	'April',
	'May',
	'June',
	'July',
	'August',
	'September',
	'October',
	'November',
	'December'
] as const;

/** Format a validated YYYY-MM-DD date without timezone or locale drift. */
export function formatLastUpdated(date: string): string {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
	if (!match) return date;
	const parsed = new Date(`${date}T00:00:00.000Z`);
	if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return date;
	const monthName = MONTH_NAMES[Number(match[2]) - 1];
	if (!monthName) return date;
	return `${monthName} ${Number(match[3])}, ${match[1]}`;
}

export function isExternalLink(url: string): boolean {
	return /^https?:\/\//i.test(url);
}

export function hasStarterMeta(meta: StarterMetaModel): boolean {
	return Boolean(meta.author || meta.source || meta.lastUpdated);
}

/**
 * Build landing content from validated product config and landing copy.
 * Configured optional sections override the defaults; absent slots stay absent.
 */
export function buildStarterLandingModel(
	product: ProductConfig,
	copy: StarterLandingCopy
): StarterLandingModel {
	const heroSection = product.sections?.hero;
	const featuresSection = product.sections?.features;
	return {
		brand: {
			name: product.name,
			description: product.description,
			logo: product.brandAssets?.logo ?? null,
			heroImage: product.brandAssets?.hero ?? null
		},
		hero: {
			eyebrow: heroSection?.eyebrow ?? copy.badge,
			title: heroSection?.title ?? copy.title,
			description: heroSection?.description ?? copy.description,
			primaryActionLabel: copy.action,
			configuredAction: heroSection?.action ?? null
		},
		features: featuresSection
			? { ...featuresSection, configured: true }
			: { ...DEFAULT_FEATURES_SECTION, configured: false },
		faq: product.sections?.faq ?? null,
		cta: product.sections?.cta ?? null,
		meta: {
			author: product.author ?? null,
			source: product.source ?? null,
			lastUpdated: product.lastUpdated
				? { iso: product.lastUpdated, label: formatLastUpdated(product.lastUpdated) }
				: null
		}
	};
}
