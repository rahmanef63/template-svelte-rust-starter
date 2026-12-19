import { expect, test } from '@playwright/test';

test('default-off RUM does not load optional performance chunks or send vitals', async ({
	page
}) => {
	const vitalsRequests: string[] = [];
	const performanceChunks: string[] = [];
	const scriptBodies: Promise<void>[] = [];
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('request', (request) => {
		if (request.url().includes('/api/vitals')) vitalsRequests.push(request.url());
	});
	page.on('response', (response) => {
		if (response.request().resourceType() !== 'script') return;
		if (!response.url().includes('/_app/immutable/')) return;
		scriptBodies.push(
			response
				.text()
				.then((body) => {
					if (
						body.includes('starter:vital') ||
						body.includes('starter:vitals:optout') ||
						body.includes('largest-contentful-paint')
					)
						performanceChunks.push(response.url());
				})
				.catch(() => undefined)
		);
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
	await page.waitForTimeout(250);
	await Promise.all(scriptBodies);
	expect(
		await page.evaluate(
			() => (window as unknown as { __starterVitalEvents?: number }).__starterVitalEvents
		)
	).toBe(0);
	expect(vitalsRequests).toEqual([]);
	expect(performanceChunks).toEqual([]);
	expect(errors).toEqual([]);
});
