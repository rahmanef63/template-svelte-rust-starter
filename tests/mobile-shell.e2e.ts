import { expect, test, type Page, type TestInfo } from '@playwright/test';

const dockName = 'Mobile app dock';
const dockLabels = ['Dashboard', 'Live data', 'Private notes', 'Assistant', 'Settings'];

type SyntheticViewportState = {
	height: number;
	width: number;
	offsetTop: number;
	offsetLeft: number;
	scale: number;
};

type SyntheticViewportProbe = {
	target: EventTarget;
	state: SyntheticViewportState;
	counts: { resize: number; scroll: number };
};

async function installSyntheticVisualViewport(page: Page) {
	await page.addInitScript(() => {
		const target = new EventTarget();
		const state = {
			height: window.innerHeight,
			width: window.innerWidth,
			offsetTop: 0,
			offsetLeft: 0,
			scale: 1
		};
		const counts = { resize: 0, scroll: 0 };
		const listeners = new Map<'resize' | 'scroll', Set<EventListener>>();
		const nativeAdd = target.addEventListener.bind(target);
		const nativeRemove = target.removeEventListener.bind(target);
		target.addEventListener = ((
			type: string,
			listener: EventListenerOrEventListenerObject | null,
			options?: AddEventListenerOptions | boolean
		) => {
			if ((type === 'resize' || type === 'scroll') && typeof listener === 'function') {
				const set = listeners.get(type) ?? new Set<EventListener>();
				set.add(listener as EventListener);
				listeners.set(type, set);
				counts[type] = set.size;
			}
			nativeAdd(type, listener, options);
		}) as typeof target.addEventListener;
		target.removeEventListener = ((
			type: string,
			listener: EventListenerOrEventListenerObject | null,
			options?: EventListenerOptions | boolean
		) => {
			if ((type === 'resize' || type === 'scroll') && typeof listener === 'function') {
				const set = listeners.get(type);
				if (set?.delete(listener as EventListener)) counts[type] = set.size;
			}
			nativeRemove(type, listener, options);
		}) as typeof target.removeEventListener;
		for (const key of ['height', 'width', 'offsetTop', 'offsetLeft', 'scale'] as const) {
			Object.defineProperty(target, key, { configurable: true, get: () => state[key] });
		}
		Object.defineProperty(window, 'visualViewport', { configurable: true, get: () => target });
		Object.defineProperty(window, '__q02Viewport', {
			configurable: true,
			value: { target, state, counts }
		});
	});
}

async function updateSyntheticViewport(
	page: Page,
	update: Partial<SyntheticViewportState>,
	event: 'resize' | 'scroll' | 'window-resize' | 'orientationchange' = 'resize'
) {
	await page.evaluate(
		({ update, event }) => {
			const probe = (window as unknown as { __q02Viewport: SyntheticViewportProbe }).__q02Viewport;
			Object.assign(probe.state, update);
			if (event === 'window-resize') window.dispatchEvent(new Event('resize'));
			else if (event === 'orientationchange') window.dispatchEvent(new Event('orientationchange'));
			else probe.target.dispatchEvent(new Event(event));
		},
		{ update, event }
	);
}

async function syntheticViewportCounts(page: Page) {
	return page.evaluate(() => {
		const probe = (window as unknown as { __q02Viewport?: SyntheticViewportProbe }).__q02Viewport;
		return probe ? { ...probe.counts } : null;
	});
}

async function shellGeometry(page: Page) {
	return page.evaluate(() => {
		const shell = document.querySelector<HTMLElement>('.app-shell');
		const dock = document.querySelector<HTMLElement>('nav[aria-label="Mobile app dock"]');
		const scroll = document.querySelector<HTMLElement>('[data-app-scroll]');
		const html = document.documentElement;
		if (!shell || !dock || !scroll) throw new Error('App shell regions are missing');
		const shellRect = shell.getBoundingClientRect();
		const dockRect = dock.getBoundingClientRect();
		const scrollRect = scroll.getBoundingClientRect();
		return {
			shellTop: shellRect.top,
			shellHeight: shellRect.height,
			shellInlineHeight: shell.style.height,
			shellTransform: shell.style.transform,
			dockTop: dockRect.top,
			dockBottom: dockRect.bottom,
			dockLeft: dockRect.left,
			dockRight: dockRect.right,
			scrollClientHeight: scroll.clientHeight,
			scrollBottom: scrollRect.bottom,
			scrollOverflowX: scroll.scrollWidth - scroll.clientWidth,
			innerWidth: window.innerWidth,
			innerHeight: window.innerHeight,
			documentHeight: html.scrollHeight,
			documentClientHeight: html.clientHeight,
			documentScrollWidth: html.scrollWidth,
			documentClientWidth: html.clientWidth
		};
	});
}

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

test('shell follows keyboard-like visual viewport shrink and restores dvh', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installSyntheticVisualViewport(page);
	await gotoApp(page, '/apps/dashboard');
	const shell = page.locator('.app-shell');
	const dock = page.getByRole('navigation', { name: dockName });

	const initial = await shellGeometry(page);
	expect(initial.shellInlineHeight).toBe('');
	expect(initial.shellHeight).toBeLessThanOrEqual(initial.innerHeight + 1);
	expect(initial.dockBottom).toBeLessThanOrEqual(initial.innerHeight + 1);

	await updateSyntheticViewport(page, { height: 420 });
	await expect.poll(() => shell.evaluate((node) => node.getBoundingClientRect().height)).toBe(420);
	const shrunk = await shellGeometry(page);
	expect(shrunk.shellInlineHeight).toBe('420px');
	expect(shrunk.scrollClientHeight).toBeLessThan(initial.scrollClientHeight);
	expect(shrunk.dockBottom).toBeLessThanOrEqual(421);
	expect(shrunk.scrollBottom).toBeLessThanOrEqual(421);
	await expect(dock).toBeVisible();

	const clearance = await page.evaluate(() => {
		const scroll = document.querySelector<HTMLElement>('[data-app-scroll]');
		const dock = document.querySelector<HTMLElement>('nav[aria-label="Mobile app dock"]');
		if (!scroll || !dock) throw new Error('App shell regions are missing');
		scroll.scrollTop = scroll.scrollHeight;
		const content = scroll.querySelector<HTMLElement>(':scope > div:not([hidden])');
		return {
			scrollTop: scroll.scrollTop,
			contentBottom: content?.getBoundingClientRect().bottom ?? null,
			dockTop: dock.getBoundingClientRect().top
		};
	});
	expect(clearance.scrollTop).toBeGreaterThan(0);
	expect(clearance.contentBottom).not.toBeNull();
	expect(clearance.contentBottom!).toBeLessThanOrEqual(clearance.dockTop + 1);

	await updateSyntheticViewport(page, { height: 300, scale: 2 });
	await expect.poll(() => shell.evaluate((node) => (node as HTMLElement).style.height)).toBe('');
	const zoomed = await shellGeometry(page);
	expect(zoomed.shellHeight).toBeLessThanOrEqual(zoomed.innerHeight + 1);
	expect(zoomed.shellTransform).toBe('');
	expect(zoomed.dockBottom).toBeLessThanOrEqual(zoomed.innerHeight + 1);

	await updateSyntheticViewport(page, { height: 420, scale: 1 });
	await expect.poll(() => shell.evaluate((node) => node.getBoundingClientRect().height)).toBe(420);

	await updateSyntheticViewport(page, { offsetTop: 48 }, 'scroll');
	await expect.poll(() => shell.evaluate((node) => node.getBoundingClientRect().top)).toBe(48);
	const shifted = await shellGeometry(page);
	expect(shifted.shellHeight).toBe(420);
	expect(shifted.dockBottom).toBeLessThanOrEqual(48 + 420 + 1);

	await updateSyntheticViewport(page, { height: 844, offsetTop: 0, scale: 1 });
	await expect.poll(() => shell.evaluate((node) => (node as HTMLElement).style.height)).toBe('');
	const restored = await shellGeometry(page);
	expect(restored.shellTop).toBe(0);
	expect(restored.shellHeight).toBeLessThanOrEqual(restored.innerHeight + 1);
	expect(restored.dockBottom).toBeLessThanOrEqual(restored.innerHeight + 1);
	expect(restored.scrollOverflowX).toBeLessThanOrEqual(1);
});

test('rotation keeps shell, dock and scroll region inside the new viewport', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installSyntheticVisualViewport(page);
	await gotoApp(page, '/apps/dashboard');
	const shell = page.locator('.app-shell');
	const scroll = page.locator('[data-app-scroll]');

	await page.setViewportSize({ width: 844, height: 390 });
	await updateSyntheticViewport(page, { width: 844, height: 390 }, 'window-resize');
	await expect.poll(() => shell.evaluate((node) => node.getBoundingClientRect().height)).toBe(390);
	const landscape = await shellGeometry(page);
	expect(landscape.shellHeight).toBeLessThanOrEqual(landscape.innerHeight + 1);
	expect(landscape.dockLeft).toBeGreaterThanOrEqual(-1);
	expect(landscape.dockRight).toBeLessThanOrEqual(landscape.innerWidth + 1);
	expect(landscape.dockBottom).toBeLessThanOrEqual(landscape.innerHeight + 1);
	expect(landscape.documentScrollWidth).toBe(landscape.documentClientWidth);
	expect(landscape.scrollOverflowX).toBeLessThanOrEqual(1);

	await updateSyntheticViewport(page, { height: 240 }, 'orientationchange');
	await expect.poll(() => shell.evaluate((node) => node.getBoundingClientRect().height)).toBe(240);
	const compact = await shellGeometry(page);
	expect(compact.shellInlineHeight).toBe('240px');
	expect(compact.dockBottom).toBeLessThanOrEqual(241);
	const dimensions = await scroll.evaluate((node) => ({
		clientHeight: node.clientHeight,
		scrollHeight: node.scrollHeight
	}));
	expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
	await scroll.focus();
	await expect(scroll).toBeFocused();
	await page.keyboard.press('PageDown');
	await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

	await page.setViewportSize({ width: 390, height: 844 });
	await updateSyntheticViewport(page, { width: 390, height: 844, offsetTop: 0 }, 'resize');
	await expect.poll(() => shell.evaluate((node) => (node as HTMLElement).style.height)).toBe('');
	const portrait = await shellGeometry(page);
	expect(portrait.shellHeight).toBeLessThanOrEqual(portrait.innerHeight + 1);
	expect(portrait.dockBottom).toBeLessThanOrEqual(portrait.innerHeight + 1);
	expect(portrait.documentHeight).toBeLessThanOrEqual(portrait.documentClientHeight + 1);
});

test('unmounting the shell removes visual viewport listeners', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 844 });
	await installSyntheticVisualViewport(page);
	await gotoApp(page, '/apps/dashboard');
	expect(await syntheticViewportCounts(page)).toEqual({ resize: 1, scroll: 1 });

	await page.evaluate(() => {
		const markerWindow = window as unknown as { __q02Marker?: boolean };
		markerWindow.__q02Marker = true;
		const link = document.querySelector<HTMLAnchorElement>('.app-sidebar a[href="/"]');
		if (!link) throw new Error('Brand link is missing');
		link.click();
	});
	await expect(page).toHaveURL(/\/$/);
	await expect(page.locator('.app-shell')).toHaveCount(0);
	expect(
		await page.evaluate(() => (window as unknown as { __q02Marker?: boolean }).__q02Marker === true)
	).toBe(true);
	expect(await syntheticViewportCounts(page)).toEqual({ resize: 0, scroll: 0 });
});

test('large text keeps the workspace menu inside the viewport and restores focus after selection', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await gotoApp(page, '/apps/dashboard');
	await page.evaluate(() => {
		document.documentElement.style.fontSize = '200%';
	});

	const geometry = await page.evaluate(() => {
		const html = document.documentElement;
		const dock = document.querySelector<HTMLElement>('nav[aria-label="Mobile app dock"]');
		if (!dock) throw new Error('App shell regions are missing');
		return {
			scrollWidth: html.scrollWidth,
			clientWidth: html.clientWidth,
			dockOverflow: dock.scrollWidth - dock.clientWidth
		};
	});
	expect(geometry.scrollWidth).toBe(geometry.clientWidth);
	expect(geometry.dockOverflow).toBeLessThanOrEqual(1);

	const dock = page.getByRole('navigation', { name: dockName });
	await expect(dock).toBeVisible();
	const dockMetrics = await dock.evaluate((node) => {
		const rect = node.getBoundingClientRect();
		return { left: rect.left, right: rect.right, bottom: rect.bottom };
	});
	expect(dockMetrics.left).toBeGreaterThanOrEqual(-1);
	expect(dockMetrics.right).toBeLessThanOrEqual(321);
	expect(dockMetrics.bottom).toBeLessThanOrEqual(641);

	const trigger = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
	await trigger.focus();
	await page.keyboard.press('Enter');
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	const menuBox = await menu.boundingBox();
	const viewport = page.viewportSize();
	expect(menuBox).not.toBeNull();
	expect(viewport).not.toBeNull();
	expect(menuBox!.x).toBeGreaterThanOrEqual(-1);
	expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(viewport!.width + 1);
	expect(menuBox!.y).toBeGreaterThanOrEqual(-1);
	expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(viewport!.height + 1);
	await expect(page.getByRole('menuitem', { name: 'Starter workspace' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Preview workspace' })).toBeVisible();

	await page.keyboard.press('ArrowDown');
	await page.keyboard.press('Enter');
	await expect(menu).toBeHidden();
	const updated = page.getByRole('button', { name: 'Switch workspace: Preview workspace' });
	await expect(updated).toBeVisible();
	await expect(updated).toBeFocused();
	await expect(page.getByRole('navigation', { name: 'Feature breadcrumb' })).toContainText(
		'Preview workspace'
	);
});

test('rapid dock navigation settles on the last route and resets scroll', async ({ page }) => {
	await page.setViewportSize({ width: 390, height: 640 });
	await gotoApp(page, '/apps/dashboard');
	const scroll = page.locator('[data-app-scroll]');
	await scroll.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);

	const dock = page.getByRole('navigation', { name: dockName });
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let requested = 0;
	await page.route(/\/(?:_app\/immutable|slices)\/.+\.(?:js|svelte)(?:\?.*)?$/, async (route) => {
		requested++;
		await gate;
		await route.continue();
	});
	try {
		await dock.getByRole('link', { name: 'Private notes', exact: true }).click();
		await expect(page.getByRole('status')).toContainText('Loading Private notes');
		await dock.getByRole('link', { name: 'Settings', exact: true }).click();
		await expect(page.getByRole('status')).toContainText('Loading Settings');
		await expect.poll(() => requested).toBeGreaterThan(0);
		release();
		await expect(page).toHaveURL(/\/apps\/settings$/);
		await expect(page.getByRole('heading', { name: 'Settings', exact: true })).toBeVisible();
		await expect(dock.locator('[aria-current="page"]')).toHaveCount(1);
		await expect(dock.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await expect(page.getByRole('status')).toHaveCount(0);
		await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBe(0);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'wait' });
	}
});

test('320px active header keeps the full Private notes title before secondary workspace truncation', async ({
	page
}) => {
	await page.setViewportSize({ width: 320, height: 640 });
	await gotoApp(page, '/apps/notes');

	const trigger = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
	await expect(trigger).toBeVisible();
	const breadcrumb = page.getByRole('navigation', { name: 'Feature breadcrumb' });
	const title = breadcrumb.getByRole('heading', { level: 1 });
	await expect(title).toHaveText('Private notes');

	const snapshot = () =>
		page.evaluate(() => {
			const nav = document.querySelector<HTMLElement>('nav[aria-label="Feature breadcrumb"]');
			const list = nav?.querySelector<HTMLElement>('ol');
			const heading = nav?.querySelector<HTMLElement>('h1');
			const workspace = list?.querySelector<HTMLElement>('li:first-child');
			const chevron = list?.querySelector<HTMLElement>('li[aria-hidden="true"]');
			const switcher = document.querySelector<HTMLElement>('.app-workspace-trigger');
			const scroll = document.querySelector<HTMLElement>('[data-app-scroll]');
			const rect = (element: HTMLElement | null | undefined) => {
				if (!element) throw new Error('Expected app-shell header element');
				const box = element.getBoundingClientRect();
				return {
					left: box.left,
					right: box.right,
					top: box.top,
					bottom: box.bottom,
					width: box.width,
					height: box.height
				};
			};
			const text = (element: HTMLElement) => ({
				text: element.textContent?.trim() ?? '',
				clientWidth: element.clientWidth,
				scrollWidth: element.scrollWidth,
				overflowX: getComputedStyle(element).overflowX,
				textOverflow: getComputedStyle(element).textOverflow,
				rect: rect(element)
			});
			return {
				html: {
					clientWidth: document.documentElement.clientWidth,
					scrollWidth: document.documentElement.scrollWidth
				},
				scrollOverflow: scroll ? scroll.scrollWidth - scroll.clientWidth : null,
				breadcrumb: rect(nav),
				workspace: text(workspace as HTMLElement),
				chevron: rect(chevron),
				title: text(heading as HTMLElement),
				trigger: text(switcher as HTMLElement)
			};
		});

	const normal = await snapshot();
	expect(normal.html.scrollWidth).toBe(normal.html.clientWidth);
	expect(normal.scrollOverflow).toBeLessThanOrEqual(1);
	expect(normal.title.text).toBe('Private notes');
	expect(normal.title.scrollWidth - normal.title.clientWidth).toBeLessThanOrEqual(1);
	expect(normal.workspace.rect.right).toBeLessThanOrEqual(normal.chevron.left);
	expect(normal.chevron.right).toBeLessThanOrEqual(normal.title.rect.left);
	expect(normal.breadcrumb.right).toBeLessThanOrEqual(normal.trigger.rect.left);
	expect(normal.trigger.rect.width).toBeGreaterThanOrEqual(44);
	expect(normal.trigger.rect.height).toBeGreaterThanOrEqual(44);
	expect(normal.trigger.rect.right).toBeLessThanOrEqual(normal.html.clientWidth);

	await page.evaluate(() => {
		document.documentElement.style.fontSize = '200%';
	});
	const large = await snapshot();
	expect(large.html.scrollWidth).toBe(large.html.clientWidth);
	expect(large.scrollOverflow).toBeLessThanOrEqual(1);
	expect(large.breadcrumb.right).toBeLessThanOrEqual(large.trigger.rect.left);
	expect(large.trigger.rect.width).toBeGreaterThanOrEqual(44);
	expect(large.trigger.rect.height).toBeGreaterThanOrEqual(44);
	expect(large.title.overflowX).toBe('hidden');
	expect(large.title.textOverflow).toBe('ellipsis');
	expect(large.title.rect.right).toBeLessThanOrEqual(large.breadcrumb.right + 1);

	const longTitle = 'Private notes with a deliberately long dynamic page title';
	await page.evaluate(
		({ longTitle }) => {
			document.documentElement.style.fontSize = '';
			const nav = document.querySelector('nav[aria-label="Feature breadcrumb"]');
			const heading = nav?.querySelector('h1');
			const workspace = nav?.querySelector('ol > li:first-child');
			if (heading) heading.textContent = longTitle;
			if (workspace)
				workspace.textContent = 'Starter workspace with an intentionally long secondary name';
		},
		{ longTitle }
	);
	const long = await snapshot();
	expect(long.html.scrollWidth).toBe(long.html.clientWidth);
	expect(long.scrollOverflow).toBeLessThanOrEqual(1);
	await expect(page.getByRole('heading', { level: 1, name: longTitle, exact: true })).toBeVisible();
	expect(long.title.text).toBe(longTitle);
	expect(long.title.overflowX).toBe('hidden');
	expect(long.title.textOverflow).toBe('ellipsis');
	expect(long.title.scrollWidth).toBeGreaterThan(long.title.clientWidth);
	expect(long.workspace.overflowX).toBe('hidden');
	expect(long.workspace.textOverflow).toBe('ellipsis');
	expect(long.breadcrumb.right).toBeLessThanOrEqual(long.trigger.rect.left);
	expect(long.trigger.rect.width).toBeGreaterThanOrEqual(44);
	expect(long.trigger.rect.height).toBeGreaterThanOrEqual(44);

	await gotoApp(page, '/apps/dashboard');
	const otherRoute = await snapshot();
	expect(otherRoute.html.scrollWidth).toBe(otherRoute.html.clientWidth);
	expect(otherRoute.title.text).toBe('Dashboard');
	expect(otherRoute.title.scrollWidth - otherRoute.title.clientWidth).toBeLessThanOrEqual(1);
	expect(otherRoute.trigger.rect.width).toBeGreaterThanOrEqual(44);
	expect(otherRoute.trigger.rect.height).toBeGreaterThanOrEqual(44);

	await page.setViewportSize({ width: 1280, height: 800 });
	await gotoApp(page, '/apps/notes');
	const desktop = await snapshot();
	expect(desktop.html.scrollWidth).toBe(desktop.html.clientWidth);
	expect(desktop.title.text).toBe('Private notes');
	expect(desktop.title.scrollWidth - desktop.title.clientWidth).toBeLessThanOrEqual(1);
	expect(desktop.workspace.scrollWidth - desktop.workspace.clientWidth).toBeLessThanOrEqual(1);
	expect(desktop.breadcrumb.right).toBeLessThanOrEqual(desktop.trigger.rect.left);
	expect(desktop.trigger.rect.width).toBeGreaterThanOrEqual(44);
	expect(desktop.trigger.rect.height).toBeGreaterThanOrEqual(44);
});

test('fresh desktop dashboard opens at the top below the sticky header without grid snap drift', async ({
	page
}) => {
	await page.setViewportSize({ width: 1280, height: 800 });
	await page.goto('/apps/dashboard');
	await expect(
		page.getByRole('button', { name: 'Switch workspace: Starter workspace' })
	).toBeEnabled();
	await page.evaluate(async () => {
		if (document.fonts?.ready) await document.fonts.ready;
		await new Promise<void>((resolve) =>
			requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
		);
	});
	await page.waitForTimeout(100);

	const state = await page.evaluate(() => {
		const scroll = document.querySelector<HTMLElement>('[data-app-scroll]');
		const header = document.querySelector<HTMLElement>('.app-topbar');
		const heading = [...document.querySelectorAll<HTMLElement>('h2')].find(
			(element) => element.textContent?.trim() === 'App-first and content-aware by default'
		);
		const rail = document.querySelector<HTMLElement>(
			'.app-horizontal-rail[data-desktop-grid="true"]'
		);
		if (!scroll || !header || !heading || !rail)
			throw new Error('Expected dashboard shell, heading and desktop grid rail');
		const headingRect = heading.getBoundingClientRect();
		const headerRect = header.getBoundingClientRect();
		return {
			scrollTop: scroll.scrollTop,
			scrollMax: scroll.scrollHeight - scroll.clientHeight,
			scrollSnapType: getComputedStyle(scroll).scrollSnapType,
			headerBottom: headerRect.bottom,
			headingTop: headingRect.top,
			headingHeight: headingRect.height,
			headingVisible: headingRect.bottom > headerRect.bottom,
			railDisplay: getComputedStyle(rail).display,
			railSnapAligns: [...rail.children].map((child) => getComputedStyle(child).scrollSnapAlign)
		};
	});
	expect(state.scrollTop).toBe(0);
	expect(state.headingTop).toBeGreaterThanOrEqual(state.headerBottom - 1);
	expect(state.headingHeight).toBeGreaterThan(0);
	expect(state.headingVisible).toBe(true);
	expect(state.railDisplay).toBe('grid');
	expect(state.railSnapAligns.every((value) => value === 'none')).toBe(true);
	expect(state.scrollSnapType).toContain('y');

	const scroll = page.locator('[data-app-scroll]');
	await scroll.evaluate((node) => {
		node.scrollTop = node.scrollHeight;
	});
	await expect.poll(() => scroll.evaluate((node) => node.scrollTop)).toBeGreaterThan(0);
});
