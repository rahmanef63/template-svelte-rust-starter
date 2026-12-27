import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { appConfig } from '../src/lib/config/app';
import { guideContent } from '../src/lib/content/guide';

// Axe 4.14 tags covering WCAG 2.0/2.1 A+AA, WCAG 2.2 AA (target-size) and axe
// best-practice rules. target-size ships disabled in axe 4.14.1; enable it
// explicitly because WCAG 2.2 AA 2.5.8 is in scope. Scans fail only on
// serious/critical violations; other findings are attached for review.
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const AXE_OPTIONS = {
	runOnly: { type: 'tag' as const, values: [...AXE_TAGS] },
	rules: { 'target-size': { enabled: true } }
};
const FULL_AXE_PROJECTS = new Set(['desktop', 'narrow-mobile']);
const CORE_ROUTES = new Set(['home', 'guide', 'apps-dashboard', 'apps-settings']);

type AxeViolation = Awaited<ReturnType<AxeBuilder['analyze']>>['violations'][number];

const waitForShell = async (page: Page) => {
	await expect(page.getByRole('button', { name: /^Switch workspace:/ })).toBeEnabled();
};

const ROUTES = [
	{
		name: 'home',
		path: '/',
		title: appConfig.name,
		heading: undefined,
		ready: async (page: Page) => {
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
		}
	},
	{
		name: 'guide',
		path: '/guide',
		title: `${guideContent.meta.title} · ${appConfig.name}`,
		heading: undefined,
		ready: async (page: Page) => {
			await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
		}
	},
	{
		name: 'apps-dashboard',
		path: '/apps/dashboard',
		title: `Dashboard · ${appConfig.name}`,
		heading: 'Dashboard',
		ready: async (page: Page) => {
			await waitForShell(page);
			await expect(page.getByRole('button', { name: 'Architecture', exact: true })).toBeEnabled();
		}
	},
	{
		name: 'apps-live-data',
		path: '/apps/live-data',
		title: `Live data · ${appConfig.name}`,
		heading: 'Live data',
		ready: async (page: Page) => {
			await waitForShell(page);
			await expect(page.getByText('Convex is ready to link')).toBeVisible();
		}
	},
	{
		name: 'apps-notes',
		path: '/apps/notes',
		title: `Private notes · ${appConfig.name}`,
		heading: 'Private notes',
		ready: async (page: Page) => {
			await waitForShell(page);
			await expect(page.getByText('Sign-in is not configured.', { exact: false })).toBeVisible();
		}
	},
	{
		name: 'apps-assistant',
		path: '/apps/assistant',
		title: `Assistant · ${appConfig.name}`,
		heading: 'Assistant',
		ready: async (page: Page) => {
			await waitForShell(page);
			await expect(page.getByRole('button', { name: 'Check setup', exact: true })).toBeEnabled();
		}
	},
	{
		name: 'apps-settings',
		path: '/apps/settings',
		title: `Settings · ${appConfig.name}`,
		heading: 'Settings',
		ready: async (page: Page) => {
			await waitForShell(page);
			await expect(page.getByRole('button', { name: 'Interface', exact: true })).toBeEnabled();
		}
	}
] as const;

function isBlocking(impact: string | null | undefined): boolean {
	return impact === 'serious' || impact === 'critical';
}

function formatViolations(label: string, violations: AxeViolation[]): string {
	if (!violations.length) return `${label}: no serious or critical axe violations`;
	return [
		`${label}: ${violations.length} blocking axe violation(s)`,
		...violations.map((violation) => {
			const nodes = violation.nodes
				.map((node) => `    - ${node.target.join(' ')} :: ${node.failureSummary ?? node.html}`)
				.join('\n');
			return `  [${violation.impact}] ${violation.id}: ${violation.help} (${violation.helpUrl})\n${nodes}`;
		})
	].join('\n');
}

async function expectNoBlockingAxe(page: Page, testInfo: TestInfo, label: string) {
	const results = await new AxeBuilder({ page }).options(AXE_OPTIONS).analyze();
	const blocking = results.violations.filter((violation) => isBlocking(violation.impact));
	const nonBlocking = results.violations.filter((violation) => !isBlocking(violation.impact));
	const reviewIncomplete = results.incomplete.filter((violation) => isBlocking(violation.impact));

	if (nonBlocking.length) {
		testInfo.annotations.push({
			type: 'axe non-blocking',
			description: nonBlocking.map((item) => `${item.id} (${item.impact ?? 'unknown'})`).join(', ')
		});
	}
	if (reviewIncomplete.length) {
		testInfo.annotations.push({
			type: 'axe incomplete needs manual review',
			description: reviewIncomplete
				.map((item) => `${item.id} (${item.impact ?? 'unknown'})`)
				.join(', ')
		});
	}
	await testInfo.attach(`axe-${label}.json`, {
		body: JSON.stringify(
			{ url: page.url(), violations: results.violations, incomplete: results.incomplete },
			null,
			2
		),
		contentType: 'application/json'
	});
	expect(blocking, formatViolations(label, blocking)).toEqual([]);
}

for (const route of ROUTES) {
	test(`${route.name}: semantics, reflow and axe (${route.path})`, async ({ page }, testInfo) => {
		test.skip(
			!FULL_AXE_PROJECTS.has(testInfo.project.name) && !CORE_ROUTES.has(route.name),
			`Full-route axe runs in desktop and narrow-mobile; ${testInfo.project.name} checks the core routes only (docs/accessibility.md).`
		);

		const response = await page.goto(route.path);
		expect(response?.status()).toBe(200);
		await route.ready(page);

		await expect(page.locator('html')).toHaveAttribute('lang', appConfig.locale);
		await expect(page).toHaveTitle(route.title);

		const heading = page.getByRole('heading', { level: 1 });
		await expect(heading).toHaveCount(1);
		await expect(heading).toBeVisible();
		if (route.heading) await expect(heading).toHaveAccessibleName(route.heading);
		expect((await heading.innerText()).trim().length).toBeGreaterThan(0);

		const main = page.getByRole('main');
		await expect(main).toHaveCount(1);
		await expect(main).toBeVisible();

		const geometry = await page.evaluate(() => ({
			scrollWidth: document.documentElement.scrollWidth,
			clientWidth: document.documentElement.clientWidth
		}));
		expect(
			geometry.scrollWidth,
			`${route.path} must not overflow horizontally at ${testInfo.project.name} width`
		).toBeLessThanOrEqual(geometry.clientWidth + 1);

		await expectNoBlockingAxe(page, testInfo, route.name);
	});
}

test('axe: open workspace menu state', async ({ page }, testInfo) => {
	test.skip(
		!FULL_AXE_PROJECTS.has(testInfo.project.name),
		`Open-menu axe scan runs in desktop and narrow-mobile; ${testInfo.project.name} relies on the keyboard menu check and docs/accessibility.md manual review.`
	);
	await page.goto('/apps/dashboard');
	await waitForShell(page);
	await page.getByRole('button', { name: 'Switch workspace: Starter workspace' }).click();
	await expect(page.getByRole('menu')).toBeVisible();
	await expectNoBlockingAxe(page, testInfo, 'workspace-menu');
});

test('keyboard: skip link, workspace menu Escape restores focus and selection updates context', async ({
	page
}) => {
	await page.goto('/apps/dashboard');
	const trigger = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
	await expect(trigger).toBeEnabled();

	const skip = page.getByRole('link', { name: 'Skip to content', exact: true });
	await page.keyboard.press('Tab');
	await expect(skip).toBeFocused();
	const skipBox = await skip.boundingBox();
	expect(skipBox).not.toBeNull();
	const viewportHeight = await page.evaluate(() => window.innerHeight);
	expect(skipBox!.y).toBeGreaterThanOrEqual(0);
	expect(skipBox!.y + skipBox!.height).toBeLessThanOrEqual(viewportHeight + 1);
	const skipOutline = await skip.evaluate((node) => {
		const style = getComputedStyle(node);
		return { style: style.outlineStyle, width: Number.parseFloat(style.outlineWidth) };
	});
	expect(skipOutline.style).not.toBe('none');
	expect(skipOutline.width).toBeGreaterThanOrEqual(2);

	await page.keyboard.press('Enter');
	const scroll = page.locator('[data-app-scroll]');
	await expect(scroll).toBeFocused();

	await trigger.focus();
	await page.keyboard.press('Enter');
	const menu = page.getByRole('menu');
	await expect(menu).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Starter workspace' })).toBeVisible();
	await expect(page.getByRole('menuitem', { name: 'Preview workspace' })).toBeVisible();

	await page.keyboard.press('Escape');
	await expect(menu).toBeHidden();
	await expect(trigger).toBeFocused();

	await page.keyboard.press('Enter');
	await expect(menu).toBeVisible();
	await page.getByRole('menuitem', { name: 'Preview workspace' }).click();
	await expect(menu).toBeHidden();
	await expect(
		page.getByRole('button', { name: 'Switch workspace: Preview workspace' })
	).toBeVisible();
	await expect(page.getByRole('navigation', { name: 'Feature breadcrumb' })).toContainText(
		'Preview workspace'
	);
});

test('segmented controls separate focus and activation, mirror RTL and respect reduced motion', async ({
	page
}) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await page.goto('/apps/settings');
	const group = page.getByRole('group', { name: 'Settings section' });
	const first = group.getByRole('button', { name: 'Workspace', exact: true });
	const last = group.getByRole('button', { name: 'Interface', exact: true });
	await expect(first).toBeEnabled();
	await first.focus();
	await page.keyboard.press('ArrowRight');
	await expect(last).toBeFocused();
	await expect(last).toHaveAttribute('aria-pressed', 'false');
	await expect(first).toHaveAttribute('aria-pressed', 'true');
	await expect(last).toHaveCSS('outline-style', 'solid');
	expect(
		await last.evaluate((button) => parseFloat(getComputedStyle(button).transitionDuration))
	).toBeLessThanOrEqual(0.001);
	await page.keyboard.press('Home');
	await expect(first).toBeFocused();
	await page.keyboard.press('Shift+ArrowRight');
	await expect(first).toBeFocused();
	await page.keyboard.press('End');
	await expect(last).toBeFocused();
	await page.keyboard.press('ArrowRight');
	await expect(first).toBeFocused();
	// With two items, both arrow directions wrap to the same neighbor.
	await group.evaluate((el) => {
		el.setAttribute('dir', 'rtl');
		const third = document.createElement('button');
		third.type = 'button';
		third.textContent = 'RTL test';
		el.append(third);
	});
	await page.keyboard.press('ArrowRight');
	await expect(group.getByRole('button', { name: 'RTL test' })).toBeFocused();
	await first.focus();
	await page.keyboard.press('ArrowLeft');
	await expect(last).toBeFocused();
	await group.evaluate((el) => el.lastElementChild?.remove());
	await page.keyboard.press('Enter');
	await expect(last).toHaveAttribute('aria-pressed', 'true');
	await expect(page.getByText('App-first mobile', { exact: true })).toBeVisible();
	for (const button of [first, last]) {
		const box = await button.boundingBox();
		expect(box?.width).toBeGreaterThanOrEqual(44);
		expect(box?.height).toBeGreaterThanOrEqual(44);
	}
});

test('keyboard: mode buttons and disclosure activate with Enter and Space', async ({ page }) => {
	await page.goto('/apps/settings');
	const workspaceMode = page.getByRole('button', { name: 'Workspace', exact: true });
	const interfaceMode = page.getByRole('button', { name: 'Interface', exact: true });
	await expect(interfaceMode).toBeEnabled();
	await expect(page.getByRole('group', { name: 'Settings section' })).toBeVisible();
	await expect(workspaceMode).toHaveAttribute('aria-pressed', 'true');
	await expect(interfaceMode).toHaveAttribute('aria-pressed', 'false');

	await workspaceMode.focus();
	await page.keyboard.press('Tab');
	await expect(interfaceMode).toBeFocused();
	await page.keyboard.press('Enter');
	await expect(interfaceMode).toHaveAttribute('aria-pressed', 'true');
	await expect(workspaceMode).toHaveAttribute('aria-pressed', 'false');
	await expect(page.getByText('App-first mobile', { exact: true })).toBeVisible();

	await page.keyboard.press('Shift+Tab');
	await expect(workspaceMode).toBeFocused();
	await page.keyboard.press('Space');
	await expect(workspaceMode).toHaveAttribute('aria-pressed', 'true');
	await expect(interfaceMode).toHaveAttribute('aria-pressed', 'false');
	await expect(page.getByLabel('Workspace name')).toBeVisible();

	const summary = page.locator('details summary');
	await expect(summary).toHaveCount(1);
	await expect(summary).toContainText('Advanced template rules');
	await summary.focus();
	await page.keyboard.press('Enter');
	await expect(page.locator('details')).toHaveAttribute('open', '');
	await page.keyboard.press('Enter');
	await expect(page.locator('details')).not.toHaveAttribute('open', '');

	await page.goto('/apps/dashboard');
	const architecture = page.getByRole('button', { name: 'Architecture', exact: true });
	const interaction = page.getByRole('button', { name: 'Interaction kit', exact: true });
	await expect(architecture).toBeEnabled();
	await expect(page.getByRole('group', { name: 'Dashboard reference mode' })).toBeVisible();
	await expect(architecture).toHaveAttribute('aria-pressed', 'true');
	await expect(interaction).toHaveAttribute('aria-pressed', 'false');

	await architecture.focus();
	await page.keyboard.press('Tab');
	await expect(interaction).toBeFocused();
	await page.keyboard.press('Space');
	await expect(interaction).toHaveAttribute('aria-pressed', 'true');
	await expect(architecture).toHaveAttribute('aria-pressed', 'false');
	await expect(page.getByText('Adaptive grid', { exact: true })).toBeVisible();
});

test('hydration: controls stay disabled with accessible names until scripts resume', async ({
	page
}) => {
	let resumeScripts!: () => void;
	const scriptsReady = new Promise<void>((resolve) => {
		resumeScripts = resolve;
	});
	await page.route('**/*', async (route) => {
		if (route.request().resourceType() === 'script') await scriptsReady;
		await route.continue();
	});
	try {
		await page.goto('/apps/settings', { waitUntil: 'commit' });
		const menu = page.getByRole('button', { name: 'Switch workspace: Starter workspace' });
		const workspaceMode = page.getByRole('button', { name: 'Workspace', exact: true });
		const interfaceMode = page.getByRole('button', { name: 'Interface', exact: true });
		await expect(menu).toBeDisabled();
		await expect(workspaceMode).toBeDisabled();
		await expect(interfaceMode).toBeDisabled();
		await expect(menu).toHaveAccessibleName('Switch workspace: Starter workspace');
		await expect(workspaceMode).toHaveAccessibleName('Workspace');
		await expect(page.getByLabel('Workspace name')).toBeEditable();

		resumeScripts();
		await expect(menu).toBeEnabled();
		await expect(interfaceMode).toBeEnabled();
		await interfaceMode.focus();
		await page.keyboard.press('Enter');
		await expect(interfaceMode).toHaveAttribute('aria-pressed', 'true');
		await expect(page.getByText('App-first mobile', { exact: true })).toBeVisible();
	} finally {
		resumeScripts();
		await page.unrouteAll({ behavior: 'wait' });
	}
});

test('offline: default build ships no service worker or PWA offline controls', async ({
	page,
	context
}) => {
	await page.goto('/apps/dashboard');
	await waitForShell(page);
	await expect(page.locator('[data-testid="pwa-controls"]')).toHaveCount(0);
	const registrations = await page.evaluate(async () => {
		if (!('serviceWorker' in navigator)) return 0;
		return (await navigator.serviceWorker.getRegistrations()).length;
	});
	expect(registrations).toBe(0);

	await context.setOffline(true);
	try {
		await page.evaluate(() => window.dispatchEvent(new Event('offline')));
		await expect(page.getByRole('status', { name: /offline/i })).toHaveCount(0);
		await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
		await page.getByRole('button', { name: 'Switch workspace: Starter workspace' }).click();
		await expect(page.getByRole('menu')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByRole('menu')).toBeHidden();
	} finally {
		await context.setOffline(false);
	}
});
