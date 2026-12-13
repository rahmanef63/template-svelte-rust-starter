// Public, build-time branding only. Never put secrets or per-user state here.
export const appConfig = {
	name: 'Svelte Rust Starter',
	shortName: 'Svelte Rust',
	description:
		'A SvelteKit and Bun starter with Convex realtime data, a Rust service, and guides for building your application.',
	locale: 'en',
	themeColor: '#171717',
	backgroundColor: '#fafafa',
	tagline: 'Application starter',
	landing: {
		badge: 'Svelte + Convex + Rust + Bun',
		title: 'Build your Svelte app from here.',
		description: 'Explore the example screens, then connect Convex and the Rust service.',
		action: 'Open starter'
	}
} as const;
