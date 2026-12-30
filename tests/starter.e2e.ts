import { expect, test } from '@playwright/test';
import { assets, assetMimeType } from '../assets.config';
import { appConfig } from '../src/lib/config/app';

test('optional features explain setup and expose no credentials in a clean clone', async ({
	page,
	request
}) => {
	await page.goto('/apps/notes');
	await expect(page.getByText('Sign-in is not configured.', { exact: false })).toBeVisible();
	// The setup message is server-rendered. Let the shell hydrate before leaving
	// Notes so WebKit cannot race the next navigation against startup.
	const workspace = page.getByRole('button', { name: /^Switch workspace:/ });
	await expect(workspace).toBeEnabled();
	const response = await request.get('/api/ai/config');
	expect(response.status()).toBe(200);
	expect(response.headers()['cache-control']).toBe('no-store');
	expect(response.headers()['x-request-id']).toMatch(/^[a-f0-9-]{36}$/);
	expect(await response.json()).toEqual({
		ai: { enabled: false, providers: [] },
		mcp: { enabled: false, servers: [] }
	});
	expect((await request.get('/auth/login')).status()).toBe(404);
	expect((await request.post('/api/mcp/server', { data: {} })).status()).toBe(404);
	expect((await request.post('/api/mcp/tools', { data: {} })).status()).toBe(404);
	expect((await request.post('/api/ai/chat', { data: {} })).status()).toBe(404);
	await page.goto('/apps/assistant');
	await expect(workspace).toBeEnabled();
	await expect(page.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
	await expect(page.getByText('AI chat is disabled', { exact: false })).toBeVisible();
});

test('navigation loads feature code on demand and announces the pending screen', async ({
	page
}, testInfo) => {
	await page.goto('/apps/dashboard');
	await expect(page.getByRole('button', { name: 'Interaction kit' })).toBeEnabled();
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let requested = 0;
	await page.route('**/_app/immutable/chunks/*.js', async (route) => {
		requested++;
		await gate;
		await route.continue();
	});
	const nav = page.getByRole('navigation', {
		name: !testInfo.project.name.includes('mobile') ? 'Apps' : 'Mobile app dock'
	});
	try {
		const navigation = nav.getByRole('link', { name: 'Assistant', exact: true }).click();
		await expect(page.getByRole('status')).toContainText('Loading Assistant');
		await expect.poll(() => requested, { timeout: 5000 }).toBeGreaterThan(0);
		release();
		await navigation;
		await expect(page.getByRole('heading', { name: 'Assistant', exact: true })).toBeVisible();
	} finally {
		release();
		await page.unrouteAll({ behavior: 'wait' });
	}
});

test('branding, sharing metadata and asset files agree across navigation', async ({
	page,
	request
}) => {
	await page.goto('/');
	await expect(page.locator('html')).toHaveAttribute('lang', appConfig.locale);
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index,follow');
	await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
		'href',
		'https://starter.example/'
	);
	await expect(page.locator('meta[property="og:url"]')).toHaveCount(1);
	await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
		'content',
		'https://starter.example/'
	);
	await expect(page.locator('link[rel="icon"]')).toHaveAttribute(
		'type',
		assetMimeType(assets.favicon.path)
	);
	await expect(page.locator('meta[property="og:image"]')).toHaveAttribute(
		'content',
		`https://starter.example${assets.socialImage.path}`
	);
	for (const asset of Object.values(assets)) {
		const response = await request.get(asset.path);
		expect(response.status()).toBe(200);
		expect(response.headers()['content-type']).toContain(assetMimeType(asset.path));
	}
	const manifest = await (await request.get('/site.webmanifest')).json();
	expect(manifest.name).toBe(appConfig.name);
	await expect(page.locator('meta[name="google-site-verification"]')).toHaveAttribute(
		'content',
		'google-test-token'
	);
	await expect(page.locator('meta[name="msvalidate.01"]')).toHaveAttribute(
		'content',
		'BING_TEST_TOKEN'
	);
	await expect(page.locator('meta[name="twitter:site"]')).toHaveAttribute('content', '@starter');
	const robots = await request.get('/robots.txt');
	expect(robots.status()).toBe(200);
	expect(await robots.text()).toContain('Sitemap: https://starter.example/sitemap.xml');
	const sitemap = await request.get('/sitemap.xml');
	expect(sitemap.headers()['content-type']).toContain('application/xml');
	expect(await sitemap.text()).toContain('<loc>https://starter.example/</loc>');
	expect(await sitemap.text()).not.toContain('/apps/');
	expect(manifest.icons[0]).toMatchObject({
		src: assets.appIcon.path,
		sizes: `${assets.appIcon.width}x${assets.appIcon.height}`
	});
	await page.getByRole('link', { name: appConfig.landing.action }).click();
	await expect(page.locator('meta[property="og:title"]')).toHaveAttribute(
		'content',
		`Dashboard · ${appConfig.name}`
	);
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex,nofollow');
	await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
	await expect(page.locator('meta[property="og:url"]')).toHaveCount(0);

	await page.goto('/guide');
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'index,follow');
	await expect(page.locator('link[rel="canonical"]')).toHaveCount(1);
	await expect(page.locator('link[rel="canonical"]')).toHaveAttribute(
		'href',
		'https://starter.example/guide'
	);
	await expect(page.locator('meta[property="og:url"]')).toHaveCount(1);
	await expect(page.locator('meta[property="og:url"]')).toHaveAttribute(
		'content',
		'https://starter.example/guide'
	);

	const missing = await page.goto('/missing-route?utm_source=test#section');
	expect(missing?.status()).toBe(404);
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex,nofollow');
	await expect(page.locator('link[rel="canonical"]')).toHaveCount(0);
	await expect(page.locator('meta[property="og:url"]')).toHaveCount(0);
});

test('fresh clone boots, opens live-data and preserves keyboard navigation', async ({
	page
}, testInfo) => {
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	page.on('response', (response) => {
		if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`);
	});
	const response = await page.goto('/');
	expect(response?.status()).toBe(200);
	await expect(page).toHaveTitle('Svelte Rust Starter');
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
	expect(response?.headers()['x-content-type-options']).toBe('nosniff');
	await page.getByRole('link', { name: 'Open starter' }).click();
	const modes = page.getByRole('group', { name: 'Dashboard reference mode' });
	await expect(modes.getByRole('button', { name: 'Architecture' })).toBeEnabled();
	await modes.getByRole('button', { name: 'Architecture' }).focus();
	await page.keyboard.press('Tab');
	await page.keyboard.press('Enter');
	await expect(modes.getByRole('button', { name: 'Interaction kit' })).toHaveAttribute(
		'aria-pressed',
		'true'
	);
	const nav = page.getByRole('navigation', {
		name: !testInfo.project.name.includes('mobile') ? 'Apps' : 'Mobile app dock'
	});
	await nav.getByRole('link', { name: 'Live data' }).click();
	await expect(page.getByText('Convex is ready to link')).toBeVisible();
	await expect(page.getByText('Rust service', { exact: true })).toBeVisible();
	await expect(page).toHaveTitle('Live data · Svelte Rust Starter');
	await page.getByRole('button', { name: 'Switch workspace: Starter workspace' }).click();
	await expect(page.getByRole('menu')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu')).toBeHidden();
	await expect(
		page.getByRole('button', { name: 'Switch workspace: Starter workspace' })
	).toBeFocused();
	expect(errors).toEqual([]);
});

test('client controls wait for hydration', async ({ page }) => {
	let resumeScripts!: () => void;
	const scriptsReady = new Promise<void>((resolve) => (resumeScripts = resolve));
	await page.route('**/*', async (route) => {
		if (route.request().resourceType() === 'script') await scriptsReady;
		await route.continue();
	});
	try {
		await page.goto('/apps/settings', { waitUntil: 'commit' });
		const menu = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
		const mode = page.getByRole('button', { name: 'Interface', exact: true });
		await expect(menu).toBeDisabled();
		await expect(mode).toBeDisabled();
		await page.getByLabel('Workspace name').fill('Typed before hydration');
		await page.getByText('Advanced template rules', { exact: true }).click();
		await expect(page.locator('details')).toHaveAttribute('open', '');
		resumeScripts();
		await expect(menu).toBeEnabled();
		await expect(page.getByLabel('Workspace name')).toHaveValue('Typed before hydration');
		await expect(page.getByText('Typed before hydration', { exact: true })).toBeVisible();
		await expect(page.locator('details')).toHaveAttribute('open', '');
		await mode.click();
		await expect(mode).toHaveAttribute('aria-pressed', 'true');
		await menu.click();
		await expect(page.getByRole('menu')).toBeVisible();
	} finally {
		resumeScripts();
	}
});

test('dynamic app shell stays responsive and semantic', async ({ page }, testInfo) => {
	await page.goto('/apps/dashboard');
	await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();

	const geometry = await page.evaluate(() => ({
		scrollWidth: document.documentElement.scrollWidth,
		clientWidth: document.documentElement.clientWidth
	}));
	expect(geometry.scrollWidth).toBe(geometry.clientWidth);

	const breadcrumb = page.getByRole('navigation', { name: 'Feature breadcrumb' });
	await expect(breadcrumb).toBeVisible();
	expect(await breadcrumb.locator('button, select').count()).toBe(0);
	await expect(page.getByRole('button', { name: /Switch workspace:/ })).toBeVisible();

	const stackRail = page.getByRole('region', { name: 'Stack versions' });
	await expect(stackRail).toBeVisible();
	const rail = await stackRail.evaluate((node) => ({
		client: node.clientWidth,
		scroll: node.scrollWidth
	}));

	if (testInfo.project.name.includes('mobile')) {
		await expect(page.getByRole('navigation', { name: 'Mobile app dock' })).toBeVisible();
		await expect(page.getByRole('navigation', { name: 'Apps' })).toBeHidden();
		expect(rail.scroll).toBeGreaterThan(rail.client);
	} else {
		await expect(page.getByRole('navigation', { name: 'Apps' })).toBeVisible();
		await expect(page.getByRole('navigation', { name: 'Mobile app dock' })).toBeHidden();
		expect(rail.scroll).toBeLessThanOrEqual(rail.client + 1);
	}

	await page.getByRole('button', { name: 'Interaction kit' }).click();
	await expect(page.getByText('Adaptive grid', { exact: true })).toBeVisible();
	const interactionGrid = page.locator('.app-feature-grid').first();
	const columns = await interactionGrid.evaluate(
		(node) => getComputedStyle(node).gridTemplateColumns.split(' ').filter(Boolean).length
	);
	if (testInfo.project.name.includes('mobile')) expect(columns).toBe(1);
	else expect(columns).toBeGreaterThan(1);
});

test('workspace utility is separate from breadcrumb state', async ({ page }) => {
	await page.goto('/apps/dashboard');
	await page.getByRole('button', { name: 'Switch workspace: Starter workspace' }).click();
	await page.getByRole('menuitem', { name: 'Preview workspace' }).click();
	await expect(page.getByRole('navigation', { name: 'Feature breadcrumb' })).toContainText(
		'Preview workspace'
	);
	await expect(
		page.getByRole('button', { name: 'Switch workspace: Preview workspace' })
	).toBeVisible();
});

test('settings use local modes and progressive disclosure', async ({ page }) => {
	await page.goto('/apps/settings');
	await page.getByRole('button', { name: 'Interface' }).click();
	await expect(page.getByText('App-first mobile', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Workspace', exact: true }).click();
	await page.getByText('Advanced template rules').click();
	await expect(page.getByText(/Keep user customization in data\/config/)).toBeVisible();
});

test('invalid registry slug is a real 404', async ({ page }) => {
	const response = await page.goto('/apps/not-real');
	expect(response?.status()).toBe(404);
	await expect(page.getByRole('heading', { name: 'App not found' })).toBeVisible();
	await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex,nofollow');
});

test('all default dock targets fit a 320px screen', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 620 });
	await page.goto('/apps/dashboard');
	const dock = page.getByRole('navigation', { name: 'Mobile app dock' });
	await expect(dock).toBeVisible();
	expect(await dock.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
	const sizes = await dock
		.getByRole('link')
		.evaluateAll((links) => links.map((link) => link.getBoundingClientRect().width));
	expect(sizes.length).toBeGreaterThan(0);
	expect(Math.min(...sizes)).toBeGreaterThanOrEqual(44);
});
