import { expect, test } from '@playwright/test';

test('a clean landing page skips optional modules and sends no vitals', async ({ page }) => {
	const vitalsRequests: string[] = [];
	const scripts = new Set<string>();
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('request', (request) => {
		const url = new URL(request.url());
		if (url.pathname === '/api/vitals') vitalsRequests.push(request.url());
		if (url.pathname.startsWith('/_app/immutable/') && url.pathname.endsWith('.js')) {
			scripts.add(url.pathname);
		}
	});
	await page.addInitScript(() => {
		Object.assign(window, { __starterVitalEvents: 0 });
		window.addEventListener('starter:vital', () => {
			const target = window as unknown as { __starterVitalEvents?: number };
			target.__starterVitalEvents = (target.__starterVitalEvents ?? 0) + 1;
		});
	});
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	// The announcer mounts after SvelteKit finishes the first client navigation.
	await expect(page.locator('#svelte-announcer')).toBeAttached();
	expect(scripts.size).toBeGreaterThan(0);
	// Read the exact immutable scripts from the test server, including module preloads.
	for (const path of scripts) {
		const response = await page.request.get(path);
		expect(response.ok(), path).toBe(true);
		const body = await response.text();
		for (const marker of [
			'starter:vital',
			'starter:vitals:optout',
			'largest-contentful-paint',
			'pwa-reload-button',
			'starter_metadata',
			'No ConvexClient was found'
		]) {
			expect(body.includes(marker), `Unexpected ${marker} in ${path}`).toBe(false);
		}
	}
	expect(
		await page.evaluate(
			() => (window as unknown as { __starterVitalEvents?: number }).__starterVitalEvents
		)
	).toBe(0);
	expect(vitalsRequests).toEqual([]);
	expect(errors).toEqual([]);
});
