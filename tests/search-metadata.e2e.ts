import { expect, test } from '@playwright/test';
import { assets } from '../assets.config';

// Crawlers and link previews may only see the server-rendered document.
test.use({ javaScriptEnabled: false });

test('search and share URLs omit campaign parameters before hydration', async ({ page }) => {
	await page.goto('/?utm_source=preview');
	const canonical = 'https://starter.example/';
	const head = page.locator('head');
	await expect(head.locator('link[rel="canonical"]')).toHaveAttribute('href', canonical);
	await expect(head.locator('meta[property="og:url"]')).toHaveAttribute('content', canonical);
	await expect(head.locator('meta[name="robots"]')).toHaveAttribute('content', 'index,follow');

	const title = await page.title();
	const summary = head.locator('meta[name="description"]');
	const description = (await summary.getAttribute('content')) ?? '';
	expect(title.trim()).toBeTruthy();
	expect(description.trim()).toBeTruthy();
	const image = new URL(assets.socialImage.path, canonical).href;
	for (const [key, value] of Object.entries({ title, description, image })) {
		await expect(head.locator(`meta[property="og:${key}"]`)).toHaveAttribute('content', value);
		await expect(head.locator(`meta[name="twitter:${key}"]`)).toHaveAttribute('content', value);
	}
});

test('the sitemap lists only canonical pages that permit indexing', async ({ page, request }) => {
	const response = await request.get('/sitemap.xml');
	expect(response.ok()).toBeTruthy();
	const xml = await response.text();
	const locations = await page.evaluate((source) => {
		const doc = new DOMParser().parseFromString(source, 'application/xml');
		return Array.from(doc.querySelectorAll('urlset > url > loc'), (node) => node.textContent);
	}, xml);
	expect(locations).toEqual(['https://starter.example/', 'https://starter.example/guide']);

	await page.goto('/apps/dashboard?from=preview');
	await expect(page.locator('head meta[name="robots"]')).toHaveAttribute(
		'content',
		'noindex,nofollow'
	);
});
