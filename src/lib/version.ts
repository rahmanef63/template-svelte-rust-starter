import pkg from '../../package.json';
import manifest from '../../version.json';

const dependencies = pkg.dependencies as Record<string, string | undefined>;
const devDependencies = pkg.devDependencies as Record<string, string | undefined>;
export const templateVersion = manifest.version;
export const bunVersion = pkg.packageManager.slice('bun@'.length);
export const stackVersions = [
	{ label: 'Svelte', value: devDependencies.svelte ?? 'Not installed', hint: 'Runes mode' },
	{
		label: 'SvelteKit',
		value: devDependencies['@sveltejs/kit'] ?? 'Not installed',
		hint: 'Server rendering'
	},
	{ label: 'Convex', value: dependencies.convex ?? 'Not installed', hint: 'Optional until linked' },
	{ label: 'Rust', value: 'Axum', hint: 'Separate native service' },
	{ label: 'Bun', value: bunVersion, hint: 'Package manager' }
] as const;
