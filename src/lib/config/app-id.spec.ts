import { expect, test } from 'vitest';
import { appConfig } from './app';
import { APP_ID } from './app-id';
import { defineProductConfig } from './product';
import { PWA_APP_ID, PWA_CHANNEL_NAME, PWA_FLAG_STORAGE_KEY } from '../pwa/environment';

test('the PWA namespace id is one stable pure constant independent of demo branding', () => {
	expect(APP_ID).toBe('svelte-rust-starter');
	expect(PWA_APP_ID).toBe(APP_ID);
	expect(PWA_CHANNEL_NAME).toBe(`${APP_ID}:pwa`);
	expect(PWA_FLAG_STORAGE_KEY).toBe(`${APP_ID}:pwa:flag`);
	const first = defineProductConfig({
		name: 'Alpha Workspace',
		locale: 'en',
		description: 'First product configuration.'
	});
	const second = defineProductConfig({
		name: 'Beta Workspace',
		locale: 'id-ID',
		description: 'Second product configuration.'
	});
	expect(first.name).not.toBe(second.name);
	expect(first.description).not.toBe(second.description);
	expect(APP_ID).toBe('svelte-rust-starter');
	expect(appConfig.name).toBe('Svelte Rust Starter');
	expect(PWA_APP_ID).not.toContain(first.name);
	expect(PWA_APP_ID).not.toContain(second.name);
});
