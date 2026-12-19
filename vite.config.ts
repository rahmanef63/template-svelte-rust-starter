import { deploymentAdapter } from './adapters.js';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'vitest/config';
import { sveltekit } from '@sveltejs/kit/vite';
import { loadEnv } from 'vite';
import { nativeCspConfig } from './src/lib/server/security-headers.ts';

export default defineConfig(({ mode }) => {
	const env = { ...loadEnv(mode, process.cwd(), ''), ...process.env };
	const csp = nativeCspConfig(env, { dev: mode === 'development' });
	return {
		plugins: [
			tailwindcss(),
			sveltekit({
				adapter: deploymentAdapter(),
				// Registration is opt-in through the PWA controls when PUBLIC_PWA_ENABLED=true.
				serviceWorker: { register: false },
				...(csp ? { csp } : {}),
				compilerOptions: {
					runes: ({ filename }) => (filename?.includes('node_modules') ? undefined : true)
				}
			})
		],
		// SvelteKit merges its own allowlist; root feature slices also need client dev access.
		server: { fs: { allow: ['slices'] } },
		test: {
			expect: { requireAssertions: true },
			projects: [
				{
					extends: './vite.config.ts',
					test: {
						name: 'server',
						environment: 'node',
						include: [
							'src/**/*.{test,spec}.{js,ts}',
							'tests/**/*.test.ts',
							'slices/**/*.{test,spec}.{js,ts}'
						],
						exclude: ['**/*.svelte.{test,spec}.{js,ts}']
					}
				}
			]
		}
	};
});
