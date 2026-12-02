export const liveDataFeature = {
	slug: 'live-data',
	label: 'Live data',
	description: 'Check the status of the Rust API and SQLite.',
	icon: 'activity',
	loadScreen: () => import('./components/live-data-screen.svelte').then((module) => module.default)
} as const;
