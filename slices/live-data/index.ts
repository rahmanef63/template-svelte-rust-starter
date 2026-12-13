export const liveDataFeature = {
	slug: 'live-data',
	label: 'Live data',
	description: 'Check Convex realtime data and the Rust service connection.',
	icon: 'activity',
	loadScreen: () => import('./components/live-data-screen.svelte').then((module) => module.default)
} as const;
