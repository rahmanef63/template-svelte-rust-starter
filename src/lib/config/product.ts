// Public, build-time product skeleton. Defaults come from appConfig and assets.config.ts;
// never put secrets, fake clients, statistics, testimonials or unreviewed links here.
import { appConfig } from './app';
import { assets } from '../../../assets.config';

export const DEFAULT_PRODUCT_ORIGIN_ENV = 'PUBLIC_SITE_URL';

export const PRODUCT_SECTION_SLOTS = ['hero', 'features', 'faq', 'cta'] as const;

export type ProductSectionSlot = (typeof PRODUCT_SECTION_SLOTS)[number];

export type ProductIdentity = {
	name: string;
	locale: string;
	description: string;
};

export type ProductOriginSource = {
	/** Public environment variable that remains the authoritative origin. */
	env: string;
};

export type ProductAuthor = {
	name: string;
	url?: string;
};

export type ProductSource = {
	label: string;
	url: string;
};

export type ProductLink = {
	label: string;
	url: string;
};

export type ProductSection = {
	eyebrow?: string;
	title: string;
	description?: string;
	action?: ProductLink;
};

export type ProductBrandAssetKey = keyof typeof assets;

export type ProductBrandAssets = Partial<Record<ProductBrandAssetKey, string>>;

export type ProductSections = Partial<Record<ProductSectionSlot, ProductSection>>;

export type ProductConfig = ProductIdentity & {
	publicOrigin: ProductOriginSource;
	author?: ProductAuthor;
	source?: ProductSource;
	lastUpdated?: string;
	brandAssets?: ProductBrandAssets;
	sections?: ProductSections;
};

export type ProductConfigInput = ProductIdentity & {
	publicOrigin?: ProductOriginSource;
	author?: ProductAuthor | null;
	source?: ProductSource | null;
	lastUpdated?: string | null;
	/** Omit for the asset catalog defaults; pass null or {} to omit references. */
	brandAssets?: ProductBrandAssets | null;
	sections?: Partial<Record<ProductSectionSlot, ProductSection | null | undefined>> | null;
};

const brandAssetKeys = Object.keys(assets) as ProductBrandAssetKey[];

const sampleNamePattern = /^(?:svelte rust starter|svelte rust|svelte-rust-starter)$/i;
const sampleDescriptionPattern =
	/^a sveltekit and bun starter with convex realtime data, a rust service, and guides for building your application\.?$/i;

function hasControlCharacter(value: string, includeSpace = false): boolean {
	for (let index = 0; index < value.length; index += 1) {
		const code = value.charCodeAt(index);
		if (code <= 0x1f || code === 0x7f || (includeSpace && code === 0x20)) return true;
	}
	return false;
}

function textValue(value: unknown, field: string, maxLength: number): string {
	if (typeof value !== 'string') throw new Error(`Product ${field} must be a string.`);
	const text = value.trim();
	if (!text) throw new Error(`Product ${field} must not be empty.`);
	if (text.length > maxLength)
		throw new Error(`Product ${field} must be at most ${maxLength} characters.`);
	if (hasControlCharacter(text))
		throw new Error(`Product ${field} must not contain control characters.`);
	if (/[<>]/.test(text)) throw new Error(`Product ${field} must be plain text without HTML.`);
	return text;
}

function optionalText(value: unknown, field: string, maxLength: number): string | undefined {
	if (value === undefined || value === null) return undefined;
	return textValue(value, field, maxLength);
}

function localeValue(value: unknown): string {
	const locale = textValue(value, 'locale', 35);
	if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(locale))
		throw new Error('Product locale must be a valid language tag.');
	return locale;
}

function originSourceValue(value: unknown): ProductOriginSource {
	if (value === undefined || value === null) return { env: DEFAULT_PRODUCT_ORIGIN_ENV };
	if (typeof value !== 'object' || Array.isArray(value))
		throw new Error('Product publicOrigin must be an object with an env source.');
	const env = (value as Record<string, unknown>).env;
	if (typeof env !== 'string' || !/^PUBLIC_[A-Z0-9_]+$/.test(env))
		throw new Error('Product publicOrigin.env must name a PUBLIC_* environment variable.');
	return { env };
}

function externalUrlValue(value: unknown, field: string): string {
	if (typeof value !== 'string') throw new Error(`Product ${field} must be a string URL.`);
	const raw = value.trim();
	if (!raw || raw.length > 2048 || hasControlCharacter(raw, true))
		throw new Error(
			`Product ${field} must be a valid URL without whitespace or control characters.`
		);
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`Product ${field} must be a valid URL.`);
	}
	if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
		throw new Error(`Product ${field} must be an HTTP(S) URL without credentials.`);
	if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
		throw new Error(`Product ${field} must use HTTPS outside local development.`);
	return url.href;
}

function linkUrlValue(value: unknown, field: string): string {
	if (typeof value !== 'string') throw new Error(`Product ${field} must be a string URL.`);
	const raw = value.trim();
	if (!raw || raw.length > 2048 || hasControlCharacter(raw, true))
		throw new Error(
			`Product ${field} must be a valid URL without whitespace or control characters.`
		);
	if (!raw.startsWith('/')) return externalUrlValue(raw, field);
	if (raw.startsWith('//'))
		throw new Error(`Product ${field} must not be a protocol-relative URL.`);
	let decodedPath: string;
	try {
		decodedPath = decodeURIComponent(raw.split(/[?#]/, 1)[0]);
	} catch {
		throw new Error(`Product ${field} contains an invalid percent encoding.`);
	}
	if (decodedPath.split('/').some((segment) => segment === '..' || segment === '.'))
		throw new Error(`Product ${field} must not contain relative path segments.`);
	let url: URL;
	try {
		url = new URL(raw, 'https://product.invalid');
	} catch {
		throw new Error(`Product ${field} must be a valid URL.`);
	}
	if (url.origin !== 'https://product.invalid')
		throw new Error(`Product ${field} must stay on this site or use HTTPS.`);
	return raw;
}

function assetPathValue(value: unknown, field: string): string {
	if (typeof value !== 'string') throw new Error(`Product ${field} must be a string path.`);
	const raw = value.trim();
	if (
		!raw ||
		raw.length > 512 ||
		!raw.startsWith('/') ||
		raw.startsWith('//') ||
		hasControlCharacter(raw, true) ||
		/[\\<>"']/.test(raw) ||
		!/^\/[A-Za-z0-9._~\-/]+$/.test(raw) ||
		raw.split('/').some((segment) => segment === '..' || segment === '.')
	)
		throw new Error(`Product ${field} must be a local root-relative asset path.`);
	return raw;
}

function dateValue(value: unknown): string {
	if (typeof value !== 'string') throw new Error('Product lastUpdated must be a YYYY-MM-DD date.');
	const raw = value.trim();
	if (!/^\d{4}-\d{2}-\d{2}$/.test(raw))
		throw new Error('Product lastUpdated must be a YYYY-MM-DD date.');
	const date = new Date(`${raw}T00:00:00.000Z`);
	if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== raw)
		throw new Error('Product lastUpdated must be a real calendar date.');
	return raw;
}

function authorValue(value: unknown): ProductAuthor | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'object' || Array.isArray(value))
		throw new Error('Product author must be an object with a real name.');
	const record = value as Record<string, unknown>;
	const author: ProductAuthor = { name: textValue(record.name, 'author.name', 120) };
	const url = optionalUrl(record.url, 'author.url');
	if (url) author.url = url;
	return author;
}

function optionalUrl(value: unknown, field: string): string | undefined {
	if (value === undefined || value === null) return undefined;
	return externalUrlValue(value, field);
}

function sourceValue(value: unknown): ProductSource | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'object' || Array.isArray(value))
		throw new Error('Product source must be an object with a label and URL.');
	const record = value as Record<string, unknown>;
	return {
		label: textValue(record.label, 'source.label', 120),
		url: externalUrlValue(record.url, 'source.url')
	};
}

function linkValue(value: unknown, field: string): ProductLink {
	if (typeof value !== 'object' || value === null || Array.isArray(value))
		throw new Error(`Product ${field} must be an object with a label and URL.`);
	const record = value as Record<string, unknown>;
	return {
		label: textValue(record.label, `${field}.label`, 80),
		url: linkUrlValue(record.url, `${field}.url`)
	};
}

function brandAssetsValue(value: unknown): ProductBrandAssets | undefined {
	if (value === undefined) {
		const defaults: ProductBrandAssets = {};
		for (const key of brandAssetKeys) defaults[key] = assets[key].path;
		return defaults;
	}
	if (value === null) return undefined;
	if (typeof value !== 'object' || Array.isArray(value))
		throw new Error('Product brandAssets must be an object of local asset paths.');
	const record = value as Record<string, unknown>;
	const result: ProductBrandAssets = {};
	for (const [key, reference] of Object.entries(record)) {
		if (!brandAssetKeys.includes(key as ProductBrandAssetKey))
			throw new Error(`Unknown product brand asset reference: ${key}.`);
		if (reference === undefined || reference === null) continue;
		result[key as ProductBrandAssetKey] = assetPathValue(reference, `brandAssets.${key}`);
	}
	return Object.keys(result).length ? result : undefined;
}

function sectionsValue(value: unknown): ProductSections | undefined {
	if (value === undefined || value === null) return undefined;
	if (typeof value !== 'object' || Array.isArray(value))
		throw new Error('Product sections must be an object keyed by section slot.');
	const record = value as Record<string, unknown>;
	const result: ProductSections = {};
	for (const [slot, raw] of Object.entries(record)) {
		if (!PRODUCT_SECTION_SLOTS.includes(slot as ProductSectionSlot))
			throw new Error(`Unknown product section slot: ${slot}.`);
		if (raw === undefined || raw === null) continue;
		if (typeof raw !== 'object' || Array.isArray(raw))
			throw new Error(`Product section ${slot} must be an object.`);
		const sectionRecord = raw as Record<string, unknown>;
		const section: ProductSection = {
			title: textValue(sectionRecord.title, `sections.${slot}.title`, 120)
		};
		const eyebrow = optionalText(sectionRecord.eyebrow, `sections.${slot}.eyebrow`, 80);
		if (eyebrow) section.eyebrow = eyebrow;
		const description = optionalText(
			sectionRecord.description,
			`sections.${slot}.description`,
			500
		);
		if (description) section.description = description;
		if (sectionRecord.action !== undefined && sectionRecord.action !== null)
			section.action = linkValue(sectionRecord.action, `sections.${slot}.action`);
		result[slot as ProductSectionSlot] = section;
	}
	return Object.keys(result).length ? result : undefined;
}

/** Validate and normalize product defaults. Absent optional keys stay absent. */
export function defineProductConfig(input: ProductConfigInput): ProductConfig {
	if (!input || typeof input !== 'object' || Array.isArray(input))
		throw new Error('Product configuration must be an object.');
	const name = textValue(input.name, 'name', 80);
	const locale = localeValue(input.locale);
	const description = textValue(input.description, 'description', 320);
	const config: ProductConfig = {
		name,
		locale,
		description,
		publicOrigin: originSourceValue(input.publicOrigin)
	};
	const author = authorValue(input.author);
	if (author) config.author = author;
	const source = sourceValue(input.source);
	if (source) config.source = source;
	if (input.lastUpdated !== undefined && input.lastUpdated !== null)
		config.lastUpdated = dateValue(input.lastUpdated);
	const brandAssets = brandAssetsValue(input.brandAssets);
	if (brandAssets) config.brandAssets = brandAssets;
	const sections = sectionsValue(input.sections);
	if (sections) config.sections = sections;
	return config;
}

/** Canonical product identity fields, compatible with appConfig's name/locale/description. */
export function productIdentity(config: ProductConfig = productConfig): ProductIdentity {
	return { name: config.name, locale: config.locale, description: config.description };
}

/**
 * Resolve the public origin from environment values. The named environment variable
 * is authoritative; the product config only declares which variable to read.
 */
export function resolveProductOrigin(
	env: Readonly<Record<string, string | undefined>> = {},
	config: Pick<ProductConfig, 'publicOrigin'> = productConfig
): string | undefined {
	const envName = config.publicOrigin.env;
	const raw = env[envName]?.trim();
	if (!raw) return undefined;
	if (hasControlCharacter(raw, true))
		throw new Error(`${envName} must be an origin without whitespace or control characters.`);
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		throw new Error(`${envName} must be a valid URL.`);
	}
	if (
		!['https:', 'http:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.pathname !== '/' ||
		url.search ||
		url.hash
	)
		throw new Error(
			`${envName} must be an HTTP(S) origin without credentials, path, query or fragment.`
		);
	if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
		throw new Error(`${envName} must use HTTPS outside local development.`);
	return url.origin;
}

/**
 * Detect an unedited starter identity. These markers are detection-only and are not
 * used for branding, so validation keeps working when appConfig derives its values
 * from the product config.
 */
export function isSampleProductConfig(
	config: Pick<ProductConfig, 'name' | 'description'> = productConfig
): boolean {
	return (
		sampleNamePattern.test(config.name.trim()) ||
		sampleDescriptionPattern.test(config.description.trim())
	);
}

/**
 * Explicit production check: reject sample identity, and when env is supplied require
 * the authoritative public origin. Absent optional fields (author/source/date/sections)
 * are allowed and never fabricated.
 */
export function assertProductionProductConfig(
	config: ProductConfig = productConfig,
	env?: Readonly<Record<string, string | undefined>>
): void {
	if (isSampleProductConfig(config))
		throw new Error('Replace the sample product identity before enabling production validation.');
	if (env !== undefined && !resolveProductOrigin(env, config))
		throw new Error(
			`${config.publicOrigin.env} is required before enabling production validation.`
		);
}

export const productConfig: ProductConfig = defineProductConfig(appConfig);
