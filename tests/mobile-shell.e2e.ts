import { expect, test, type Page, type TestInfo } from '@playwright/test';

const dockName = 'Mobile app dock';
const dockLabels = ['Dashboard', 'Live data', 'Private notes', 'Assistant', 'Settings'];

function isMobileProject(testInfo: TestInfo) {
	return testInfo.project.name.includes('mobile');
}

function durationSeconds(value: string) {
	return value
		.split(',')
		.map((part) => part.trim())
		.map((part) => {
			if (part.endsWith('ms')) return Number.parseFloat(part) / 1000;
			if (part.endsWith('s')) return Number.parseFloat(part);
			return 0;
		});
}

async function gotoApp(page: Page, path: string) {
	await page.goto(path);
	await expect(page.getByRole('button', { name: /Switch workspace:/ })).toBeEnabled();
}

test('shell keeps one dvh-aware scroll region with overscroll containment and reduced motion', async ({
	page
}, testInfo) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await gotoApp(page, '/apps/dashboard');

	const shell = await page.locator('.app-shell').evaluate((node) => {
		const rect = node.getBoundingClientRect();
		return {
			height: rect.height,
			viewportHeight: window.innerHeight,
			documentHeight: document.documentElement.scrollHeight,
			documentClientHeight: document.documentElement.clientHeight,
			scrollWidth: document.documentElement.scrollWidth,
			clientWidth: document.documentElement.clientWidth
		};
	});
	expect(shell.height).toBeLessThanOrEqual(shell.viewportHeight + 1);
	expect(shell.documentHeight).toBeLessThanOrEqual(shell.documentClientHeight + 1);
	expect(shell.scrollWidth).toBe(shell.clientWidth);

	const scroll = page.locator('[data-app-scroll]');
	await expect(scroll).toHaveAttribute('tabindex', '0');
	const scrollStyles = await scroll.evaluate((node) => {
		const style = getComputedStyle(node);
		return {
			overflowY: style.overflowY,
			overscrollBehaviorX: style.overscrollBehaviorX,
			overscrollBehaviorY: style.overscrollBehaviorY,
			scrollBehavior: style.scrollBehavior
		};
	});
	expect(['auto', 'scroll']).toContain(scrollStyles.overflowY);
	expect(scrollStyles.overscrollBehaviorX).toBe('contain');
	expect(scrollStyles.overscrollBehaviorY).toBe('contain');
	expect(scrollStyles.scrollBehavior).toBe('auto');

	const trigger = page.getByRole('button', { name: /Switch workspace:/ });
	const triggerMotion = await trigger.evaluate((node) => {
		const style = getComputedStyle(node);
		return {
			animationDuration: style.animationDuration,
			transitionDuration: style.transitionDuration
		};
	});
	for (const duration of [
		...durationSeconds(triggerMotion.animationDuration),
		...durationSeconds(triggerMotion.transitionDuration)
	]) {
		expect(duration).toBeLessThanOrEqual(0.001);
	}

	await trigger.click();
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	const menuMotion = await menu.evaluate((node) => {
		const style = getComputedStyle(node);
		return {
			animationDuration: style.animationDuration,
			transitionDuration: style.transitionDuration
		};
	});
	for (const duration of [
		...durationSeconds(menuMotion.animationDuration),
		...durationSeconds(menuMotion.transitionDuration)
	]) {
		expect(duration).toBeLessThanOrEqual(0.001);
	}
	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();

	const dock = page.getByRole('navigation', { name: dockName });
	if (isMobileProject(testInfo)) {
		await expect(dock).toBeVisible();
		await expect(page.getByRole('navigation', { name: 'Apps', exact: true })).toBeHidden();
		const dockMetrics = await dock.evaluate((node) => {
			const rect = node.getBoundingClientRect();
			const style = getComputedStyle(node);
			return {
				height: rect.height,
				overscrollBehaviorX: style.overscrollBehaviorX,
				overscrollBehaviorY: style.overscrollBehaviorY
			};
		});
		expect(dockMetrics.overscrollBehaviorX).toBe('contain');
		expect(dockMetrics.overscrollBehaviorY).toBe('contain');
		const clearance = await scroll.evaluate((node) =>
			Number.parseFloat(getComputedStyle(node).paddingBottom)
		);
		expect(clearance).toBeGreaterThanOrEqual(dockMetrics.height);

		const firstDockLink = dock.getByRole('link', { name: 'Dashboard', exact: true });
		const linkMotion = await firstDockLink.evaluate((node) => {
			const style = getComputedStyle(node);
			return {
				animationDuration: style.animationDuration,
				transitionDuration: style.transitionDuration
			};
		});
		for (const duration of [
			...durationSeconds(linkMotion.animationDuration),
			...durationSeconds(linkMotion.transitionDuration)
		]) {
			expect(duration).toBeLessThanOrEqual(0.001);
		}
	} else {
		await expect(dock).toBeHidden();
		await expect(page.getByRole('navigation', { name: 'Apps', exact: true })).toBeVisible();
	}
});

test('skip link moves focus to content and workspace menu restores keyboard focus', async ({
	page
}) => {
	await gotoApp(page, '/apps/dashboard');
	const skip = page.getByRole('link', { name: 'Skip to content', exact: true });
	await page.keyboard.press('Tab');
	await expect(skip).toBeFocused();
	const skipBox = await skip.boundingBox();
	expect(skipBox).not.toBeNull();
	expect(skipBox!.y).toBeGreaterThanOrEqual(0);
	expect(skipBox!.y + skipBox!.height).toBeLessThanOrEqual(
		(await page.evaluate(() => window.innerHeight)) + 1
	);

	await page.keyboard.press('Enter');
	const scroll = page.locator('[data-app-scroll]');
	await expect(scroll).toBeFocused();

	const trigger = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
	await trigger.focus();
	await page.keyboard.press('Enter');
	await expect(page.getByRole('menu')).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('menu')).toBeHidden();
	await expect(trigger).toBeFocused();
});

test('project navigation follows keyboard activation and exposes active state', async ({
	page
}, testInfo) => {
	await gotoApp(page, '/apps/dashboard');
	const mobile = isMobileProject(testInfo);
	const nav = page.getByRole('navigation', { name: mobile ? dockName : 'Apps' });
	await expect(nav).toBeVisible();
	await expect(page.getByRole('navigation', { name: mobile ? 'Apps' : dockName })).toBeHidden();
	const settingsLink = nav.getByRole('link', { name: 'Settings', exact: true });
	await settingsLink.focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/apps\/settings$/);
	await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
	await expect(settingsLink).toHaveAttribute('aria-current', 'page');
});

test('focused scroll region scrolls with the keyboard', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 640 });
	await gotoApp(page, '/apps/dashboard');
	const scroll = page.locator('[data-app-scroll]');
	const dimensions = await scroll.evaluate((node) => ({
		clientHeight: node.clientHeight,
		scrollHeight: node.scrollHeight
	}));
	expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
	await scroll.focus();
	await expect(scroll).toBeFocused();
	await page.keyboard.press('PageDown');
	await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});

test('mobile dock navigates, resets scroll and keeps content clear of the dock', async ({
	page
}, testInfo) => {
	test.skip(!isMobileProject(testInfo), 'Mobile app dock is hidden at desktop project widths');
	await gotoApp(page, '/apps/dashboard');
	const dock = page.getByRole('navigation', { name: dockName });
	await expect(dock).toBeVisible();
	for (const label of dockLabels) {
		await expect(dock.getByRole('link', { name: label, exact: true })).toBeVisible();
	}
	const active = dock.locator('[aria-current="page"]');
	await expect(active).toHaveCount(1);
	await expect(active).toHaveAccessibleName('Dashboard');

	const layout = await page.evaluate(() => {
		const scroll = document.querySelector<HTMLElement>('[data-app-scroll]');
		const nav = document.querySelector<HTMLElement>('nav[aria-label="Mobile app dock"]');
		if (!scroll || !nav) throw new Error('App shell regions are missing');
		scroll.scrollTop = scroll.scrollHeight;
		const content = scroll.querySelector<HTMLElement>(':scope > div:not([hidden])');
		const navRect = nav.getBoundingClientRect();
		const contentRect = content?.getBoundingClientRect();
		const style = getComputedStyle(scroll);
		const html = document.documentElement;
		return {
			scrollTop: scroll.scrollTop,
			scrollPaddingBottom: Number.parseFloat(style.scrollPaddingBottom),
			paddingBottom: Number.parseFloat(style.paddingBottom),
			dockHeight: navRect.height,
			dockTop: navRect.top,
			contentBottom: contentRect?.bottom ?? null,
			documentHeight: html.scrollHeight,
			documentClientHeight: html.clientHeight
		};
	});
	expect(layout.scrollTop).toBeGreaterThan(0);
	expect(layout.paddingBottom).toBeGreaterThanOrEqual(layout.dockHeight);
	expect(layout.scrollPaddingBottom).toBeGreaterThanOrEqual(layout.dockHeight);
	expect(layout.contentBottom).not.toBeNull();
	expect(layout.contentBottom!).toBeLessThanOrEqual(layout.dockTop + 1);
	expect(layout.documentHeight).toBeLessThanOrEqual(layout.documentClientHeight + 1);

	const scroll = page.locator('[data-app-scroll]');
	const settingsLink = dock.getByRole('link', { name: 'Settings', exact: true });
	await settingsLink.focus();
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/\/apps\/settings$/);
	await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
	await expect(settingsLink).toHaveAttribute('aria-current', 'page');
	await expect(dock.locator('[aria-current="page"]')).toHaveCount(1);
	await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(0);

	await page.goBack();
	await expect(page).toHaveURL(/\/apps\/dashboard$/);
	await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
	await expect(dock.getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(0);
});

test('320px shell has no horizontal overflow and keeps touch targets usable', async ({ page }) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await gotoApp(page, '/apps/dashboard');

	const geometry = await page.evaluate(() => ({
		scrollWidth: document.documentElement.scrollWidth,
		clientWidth: document.documentElement.clientWidth
	}));
	expect(geometry.scrollWidth).toBe(geometry.clientWidth);

	const scroll = page.locator('[data-app-scroll]');
	expect(await scroll.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(
		1
	);

	const dock = page.getByRole('navigation', { name: dockName });
	await expect(dock).toBeVisible();
	const dockMetrics = await dock.evaluate((node) => {
		const rect = node.getBoundingClientRect();
		return {
			left: rect.left,
			right: rect.right,
			bottom: rect.bottom,
			viewportWidth: window.innerWidth,
			viewportHeight: window.innerHeight,
			scrollOverflow: node.scrollWidth - node.clientWidth
		};
	});
	expect(dockMetrics.left).toBeGreaterThanOrEqual(-1);
	expect(dockMetrics.right).toBeLessThanOrEqual(dockMetrics.viewportWidth + 1);
	expect(dockMetrics.bottom).toBeLessThanOrEqual(dockMetrics.viewportHeight + 1);
	expect(dockMetrics.scrollOverflow).toBeLessThanOrEqual(1);

	const linkSizes = await dock.getByRole('link').evaluateAll((links) =>
		links.map((link) => {
			const rect = link.getBoundingClientRect();
			return {
				width: rect.width,
				height: rect.height,
				name: link.textContent?.trim() ?? ''
			};
		})
	);
	expect(linkSizes.map((link) => link.name)).toEqual(dockLabels);
	for (const link of linkSizes) {
		expect(link.width).toBeGreaterThanOrEqual(44);
		expect(link.height).toBeGreaterThanOrEqual(44);
	}

	const trigger = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
	await expect(trigger).toBeVisible();
	const triggerBox = await trigger.boundingBox();
	expect(triggerBox).not.toBeNull();
	expect(triggerBox!.width).toBeGreaterThanOrEqual(44);
	expect(triggerBox!.height).toBeGreaterThanOrEqual(44);
	await expect(page.getByRole('navigation', { name: 'Feature breadcrumb' })).toBeVisible();
});
