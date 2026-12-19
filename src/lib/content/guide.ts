export interface GuideProfile {
	readonly id: 'site' | 'data' | 'rust' | 'demo';
	readonly installed: string;
	readonly behavior: string;
}

export interface GuideStep {
	readonly title: string;
	readonly detail: string;
}

export interface GuideReference {
	readonly path: string;
	readonly description: string;
}

export interface GuideContent {
	readonly meta: {
		readonly title: string;
		readonly description: string;
	};
	readonly headline: string;
	readonly answer: string;
	readonly comparisonHeading: string;
	readonly columns: {
		readonly profile: string;
		readonly installed: string;
		readonly behavior: string;
	};
	readonly profiles: readonly GuideProfile[];
	readonly stepsHeading: string;
	readonly steps: readonly GuideStep[];
	readonly referencesHeading: string;
	readonly references: readonly GuideReference[];
}

export interface GuideAttribution {
	readonly author?: {
		readonly name: string;
		readonly url?: string;
	};
	readonly dateModified?: string;
}

export type GuideAttributionSource = {
	readonly author?: { readonly name: string; readonly url?: string } | null;
	readonly lastUpdated?: string | null;
};

export interface GuideJsonLdListItem {
	readonly '@type': 'ListItem';
	readonly position: number;
	readonly name: string;
	readonly description: string;
}

export interface GuideJsonLdItemList {
	readonly '@type': 'ItemList';
	readonly name: string;
	readonly itemListElement: readonly GuideJsonLdListItem[];
}

export interface GuideJsonLd {
	readonly '@context': 'https://schema.org';
	readonly '@type': 'TechArticle';
	readonly headline: string;
	readonly description: string;
	readonly author?: { readonly name: string; readonly url?: string };
	readonly dateModified?: string;
	readonly mainEntity: GuideJsonLdItemList;
	readonly hasPart: readonly [GuideJsonLdItemList, GuideJsonLdItemList];
}

export const JSON_LD_SCRIPT_TYPE = 'application/ld+json';

export const guideContent = {
	meta: {
		title: 'Choose a starter profile',
		description:
			'Compare the site, data, rust and demo starter profiles and pick the one that fits your product.'
	},
	headline: 'Choose the starter profile that matches what you are building',
	answer:
		'Choose site for a SvelteKit public page with no service SDKs, data to add Convex, rust to add the Axum service, or demo to keep the full starter with every sample integration. Pick the smallest profile that covers your product; preview it before writing files.',
	comparisonHeading: 'Compare starter profiles',
	columns: {
		profile: 'Profile',
		installed: 'Installed',
		behavior: 'Local behavior'
	},
	profiles: [
		{
			id: 'site',
			installed: 'SvelteKit and hosting adapters',
			behavior: 'Public page without service SDKs'
		},
		{
			id: 'data',
			installed: 'Site and Convex',
			behavior:
				'Public build status when linked; the landing page stays 200 with a fixed message when unconfigured or unavailable; private functions require identity'
		},
		{
			id: 'rust',
			installed: 'Site and Axum',
			behavior:
				'Health proxy returns 503 until configured, validates the bounded three-field response and returns 502 when upstream fails'
		},
		{
			id: 'demo',
			installed: 'Starter source with all integrations',
			behavior: 'Original sample branding, integrations disabled until configured'
		}
	],
	stepsHeading: 'Choose in four steps',
	steps: [
		{
			title: 'Match the profile to the services you need',
			detail:
				'Use site for a public page without SDKs, data when Convex realtime data is required, rust when the Axum service is required, or demo to keep every sample integration.'
		},
		{
			title: 'Preview the scaffold before writing files',
			detail:
				'Run bun run scaffold site my-app ../my-app from the repository root to preview additions from committed HEAD. Add --write only after the brief matches, replacing site with your chosen profile.'
		},
		{
			title: 'Install and verify in the generated project',
			detail:
				'Run bun install and commit the lockfile in a reduced profile. bun run test:profiles checks profile metadata, preview and write parity, private-file exclusions, overwrite safety and reduced-profile builds in the starter repository.'
		},
		{
			title: 'Replace starter identity and configure discovery',
			detail:
				'Edit src/lib/config/app.ts for the product identity, then set PUBLIC_SITE_URL, PUBLIC_SEO_INDEXABLE and verification tokens as described in docs/environment.md and docs/discovery.md.'
		}
	],
	referencesHeading: 'Repository references',
	references: [
		{
			path: 'docs/project-blueprint.md',
			description: 'Profile table, generator behavior and upgrade workflow.'
		},
		{
			path: 'GUIDE.md',
			description: 'Quick start, shipped routes and customization checklist.'
		},
		{
			path: 'scripts/scaffold.ts',
			description: 'Scaffold command that previews or writes a profile from committed HEAD.'
		},
		{
			path: 'scripts/test-profiles.mjs',
			description: 'Profile checks for metadata, parity, exclusions and reduced builds.'
		},
		{
			path: 'docs/environment.md',
			description: 'Public origin, indexing and provider environment settings.'
		},
		{
			path: 'docs/discovery.md',
			description: 'Search Console, Bing Webmaster Tools and optional llms.txt guidance.'
		},
		{
			path: 'src/lib/config/app.ts',
			description: 'Product identity, copy and brand defaults.'
		}
	]
} as const satisfies GuideContent;

export function guideAttribution(source: GuideAttributionSource = {}): GuideAttribution {
	const author = source.author
		? {
				name: source.author.name,
				...(source.author.url ? { url: source.author.url } : {})
			}
		: undefined;
	const dateModified = source.lastUpdated || undefined;
	return {
		...(author ? { author } : {}),
		...(dateModified ? { dateModified } : {})
	};
}

function itemList(
	heading: string,
	items: readonly { readonly name: string; readonly description: string }[]
): GuideJsonLdItemList {
	return {
		'@type': 'ItemList',
		name: heading,
		itemListElement: items.map((item, index) => ({
			'@type': 'ListItem',
			position: index + 1,
			name: item.name,
			description: item.description
		}))
	};
}

export function guideJsonLd(
	content: GuideContent,
	source: GuideAttributionSource = {}
): GuideJsonLd {
	const attribution = guideAttribution(source);
	return {
		'@context': 'https://schema.org',
		'@type': 'TechArticle',
		headline: content.headline,
		description: content.answer,
		...(attribution.author ? { author: attribution.author } : {}),
		...(attribution.dateModified ? { dateModified: attribution.dateModified } : {}),
		mainEntity: itemList(
			content.comparisonHeading,
			content.profiles.map((profile) => ({
				name: profile.id,
				description: profile.behavior
			}))
		),
		hasPart: [
			itemList(
				content.stepsHeading,
				content.steps.map((step) => ({
					name: step.title,
					description: step.detail
				}))
			),
			itemList(
				content.referencesHeading,
				content.references.map((reference) => ({
					name: reference.path,
					description: reference.description
				}))
			)
		]
	};
}

const JSON_LD_ESCAPE_PATTERN = /[&<>\u2028\u2029]/g;
const JSON_LD_ESCAPE_MAP: Readonly<Record<string, string>> = {
	'&': '\\u0026',
	'<': '\\u003c',
	'>': '\\u003e',
	'\u2028': '\\u2028',
	'\u2029': '\\u2029'
};

export function serializeJsonLd(value: unknown): string {
	const json = JSON.stringify(value);
	if (typeof json !== 'string') {
		throw new Error('JSON-LD value must serialize to a JSON string.');
	}
	return json.replace(
		JSON_LD_ESCAPE_PATTERN,
		(character) => JSON_LD_ESCAPE_MAP[character] ?? character
	);
}

export function jsonLdScriptHtml(value: unknown): string {
	return `<script type="${JSON_LD_SCRIPT_TYPE}">${serializeJsonLd(value)}</script>`;
}
