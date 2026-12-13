import { defineConfig } from 'cf/config';

export default defineConfig({
	worker: {
		name: 'svelte-rust-starter',
		compatibilityDate: '2026-12-01',
		compatibilityFlags: ['nodejs_compat'],
		workersDev: false,
		previewUrls: false
	}
});
