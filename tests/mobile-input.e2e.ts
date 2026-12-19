import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';

const EDITABLE_SELECTOR =
	'input:visible, textarea:visible, select:visible, [contenteditable]:not([contenteditable="false"]):visible';

const assistantSettings = {
	ai: {
		enabled: true,
		providers: [
			{ id: 'openai', label: 'OpenAI', models: ['fixture-model', 'alternate'] },
			{ id: 'google', label: 'Google', models: ['second'] }
		]
	},
	mcp: { enabled: true, servers: [{ alias: 'fixture-service' }, { alias: 'other' }] }
};

const mcpTools = [
	{
		name: 'fixture_tool',
		description: 'Fixture tool for mobile input checks',
		inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
	}
];

const MOBILE_VIEWPORTS = [
	{ name: '320px portrait', width: 320, height: 640 },
	{ name: '375px portrait', width: 375, height: 667 },
	{ name: '390px portrait', width: 390, height: 844 },
	{ name: 'landscape', width: 844, height: 390 }
] as const;

type ControlMetrics = {
	id: string;
	tag: string;
	fontSize: number;
	outlineStyle: string;
	outlineWidth: number;
	outlineColor: string;
	boxShadow: string;
	transform: string;
	left: number;
	right: number;
	width: number;
	height: number;
	viewportWidth: number;
};

function isMobileProject(testInfo: TestInfo) {
	return testInfo.project.name.includes('mobile');
}

async function measureControl(control: Locator): Promise<ControlMetrics> {
	return control.evaluate((node) => {
		const style = getComputedStyle(node);
		const rect = node.getBoundingClientRect();
		return {
			id: node.id,
			tag: node.tagName.toLowerCase(),
			fontSize: Number.parseFloat(style.fontSize),
			outlineStyle: style.outlineStyle,
			outlineWidth: Number.parseFloat(style.outlineWidth),
			outlineColor: style.outlineColor,
			boxShadow: style.boxShadow,
			transform: style.transform,
			left: rect.left,
			right: rect.right,
			width: rect.width,
			height: rect.height,
			viewportWidth: window.innerWidth
		};
	});
}

function hasVisibleFocus(metrics: ControlMetrics) {
	const outlineVisible =
		metrics.outlineStyle !== 'none' &&
		metrics.outlineWidth >= 2 &&
		metrics.outlineColor !== 'transparent' &&
		metrics.outlineColor !== 'rgba(0, 0, 0, 0)';

	const colorPattern = /(?:rgba?|oklch|oklab|hsla?|color)\([^)]*\)/g;
	const colors = metrics.boxShadow.match(colorPattern) ?? [];
	const visibleColor = colors.some(
		(color) => !/rgba?\(0, 0, 0, 0\)|(?:oklch|oklab)\([^)]*\/ 0(?:\.0+)?\)/.test(color)
	);
	const lengths = metrics.boxShadow.replace(colorPattern, '').match(/-?\d+(?:\.\d+)?px/g) ?? [];
	const visibleLength = lengths.some((length) => Number.parseFloat(length) !== 0);
	const shadowVisible = metrics.boxShadow !== 'none' && visibleColor && visibleLength;
	return outlineVisible || shadowVisible;
}

async function expectNoHorizontalOverflow(page: Page, label: string) {
	const geometry = await page.evaluate(() => ({
		scrollWidth: document.documentElement.scrollWidth,
		clientWidth: document.documentElement.clientWidth
	}));
	expect(
		geometry.scrollWidth,
		`${label}: document must not overflow horizontally`
	).toBeLessThanOrEqual(geometry.clientWidth + 1);
}

async function auditEditableControls(page: Page, label: string) {
	const controls = page.locator(EDITABLE_SELECTOR);
	const count = await controls.count();
	expect(count, `${label}: at least one real editable control must exist`).toBeGreaterThan(0);

	const baseline = await controls.evaluateAll((nodes) =>
		nodes.map((node) => {
			const style = getComputedStyle(node);
			const rect = node.getBoundingClientRect();
			return {
				id: node.id,
				tag: node.tagName.toLowerCase(),
				fontSize: Number.parseFloat(style.fontSize),
				transform: style.transform,
				width: rect.width,
				height: rect.height
			};
		})
	);

	for (const item of baseline) {
		expect(item.id, `${label}: ${item.tag} needs an id for focus tracing`).not.toBe('');
		expect(
			item.fontSize,
			`${label}: ${item.tag}#${item.id} font size before focus`
		).toBeGreaterThanOrEqual(16);
		expect(item.transform, `${label}: ${item.tag}#${item.id} must not use transform`).toBe('none');
		expect(item.width, `${label}: ${item.tag}#${item.id} width`).toBeGreaterThan(0);
		expect(item.height, `${label}: ${item.tag}#${item.id} height`).toBeGreaterThan(0);
	}

	await page.evaluate(() => {
		if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
	});

	const remaining = new Map(baseline.map((item) => [item.id, item]));
	let tabs = 0;
	while (remaining.size > 0 && tabs < 180) {
		await page.keyboard.press('Tab');
		tabs++;
		const activeId = await page.evaluate(() =>
			document.activeElement instanceof HTMLElement ? document.activeElement.id : ''
		);
		const expected = remaining.get(activeId);
		if (!expected) continue;

		const focused = await measureControl(page.locator(`[id="${activeId}"]`));
		expect(
			focused.fontSize,
			`${label}: #${activeId} font size while focused`
		).toBeGreaterThanOrEqual(16);
		expect(focused.fontSize, `${label}: #${activeId} font size must be stable on focus`).toBe(
			expected.fontSize
		);
		expect(hasVisibleFocus(focused), `${label}: #${activeId} must show visible focus`).toBe(true);
		expect(focused.left, `${label}: #${activeId} left edge`).toBeGreaterThanOrEqual(-1);
		expect(focused.right, `${label}: #${activeId} right edge`).toBeLessThanOrEqual(
			focused.viewportWidth + 1
		);
		remaining.delete(activeId);
	}

	expect(
		[...remaining.keys()],
		`${label}: all editable controls must be reachable with Tab`
	).toEqual([]);
}

async function openAssistant(page: Page) {
	await page.route('**/api/ai/config', (route) => route.fulfill({ json: assistantSettings }));
	await page.route('**/api/mcp/tools', (route) => route.fulfill({ json: mcpTools }));
	await page.goto('/apps/assistant');
	await expect(page.getByLabel('Your provider API key', { exact: true })).toBeEnabled();
}

async function revealDynamicMcpControls(page: Page) {
	await page.locator('#mcp-token').fill('fixture-server-key');
	await page.getByRole('button', { name: 'Discover tools', exact: true }).click();
	await expect(page.locator('#mcp-tool')).toBeVisible();
	await expect(page.locator('#mcp-arguments')).toBeVisible();
}

async function imeType(page: Page, target: Locator, text: string) {
	await target.fill('');
	await expect(target).toHaveValue('');
	await target.focus();
	await expect(target).toBeFocused();
	const preview = text.slice(0, Math.max(1, text.length - 1));
	const browserName = page.context().browser()?.browserType().name();
	if (browserName === 'chromium') {
		const client = await page.context().newCDPSession(page);
		try {
			await client.send('Input.imeSetComposition', {
				text: preview,
				selectionStart: preview.length,
				selectionEnd: preview.length
			});
			await expect(target).toHaveValue(preview);
			await client.send('Input.insertText', { text });
		} finally {
			await client.detach();
		}
	} else {
		await page.keyboard.insertText(text);
	}
	await expect(target).toHaveValue(text);
}

test('viewport allows pinch zoom and text scaling', async ({ page }) => {
	await page.goto('/apps/settings');
	await expect(page.locator('#workspace-name')).toBeVisible();
	await expect(page.locator('meta[name="viewport"]')).toHaveCount(1);
	await expect(page.locator('meta[name="text-scale"]')).toHaveAttribute('content', 'scale');

	const policy = await page.evaluate(() => {
		const viewport =
			document.querySelector<HTMLMetaElement>('meta[name="viewport"]')?.content ?? '';
		const htmlStyle = getComputedStyle(document.documentElement);
		const bodyStyle = getComputedStyle(document.body);
		const controlStyle = getComputedStyle(document.querySelector('#workspace-name')!);
		return {
			viewport,
			htmlTextSizeAdjust:
				htmlStyle.getPropertyValue('-webkit-text-size-adjust') ||
				htmlStyle.getPropertyValue('text-size-adjust'),
			bodyTextSizeAdjust:
				bodyStyle.getPropertyValue('-webkit-text-size-adjust') ||
				bodyStyle.getPropertyValue('text-size-adjust'),
			controlTransform: controlStyle.transform
		};
	});

	expect(policy.viewport).toContain('width=device-width');
	expect(policy.viewport).toMatch(/initial-scale\s*=\s*1(?:\.0+)?/i);
	expect(policy.viewport).not.toMatch(/user-scalable\s*=\s*(?:no|0)/i);
	expect(policy.viewport).not.toMatch(/maximum-scale/i);
	expect(policy.viewport).not.toMatch(/minimum-scale/i);
	expect(policy.htmlTextSizeAdjust).not.toBe('none');
	expect(policy.bodyTextSizeAdjust).not.toBe('none');
	expect(policy.controlTransform).toBe('none');
});

test('desktop keeps the existing compact input sizing outside mobile and coarse-pointer viewports', async ({
	page
}, testInfo) => {
	test.skip(
		isMobileProject(testInfo),
		'Desktop density is checked in fine-pointer projects; mobile projects run the coarse-pointer checks.'
	);
	await page.setViewportSize({ width: 1280, height: 800 });
	expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false);

	await page.goto('/apps/settings');
	const settingsInput = page.locator('#workspace-name');
	await expect(settingsInput).toBeVisible();
	expect((await measureControl(settingsInput)).fontSize).toBe(14);

	await openAssistant(page);
	for (const id of [
		'assistant-access',
		'chat-provider',
		'chat-model',
		'chat-key',
		'chat-prompt',
		'mcp-alias',
		'mcp-token'
	]) {
		const metrics = await measureControl(page.locator(`#${id}`));
		expect(metrics.fontSize, `desktop #${id} keeps its existing font size`).toBe(14);
	}
});

for (const viewport of MOBILE_VIEWPORTS) {
	test(`mobile inputs stay at least 16px, focused and overflow-free at ${viewport.name}`, async ({
		page
	}, testInfo) => {
		test.skip(
			!isMobileProject(testInfo),
			'Phone viewport checks run in the mobile projects; desktop keeps its existing density.'
		);
		await page.setViewportSize({ width: viewport.width, height: viewport.height });
		expect(
			await page.evaluate(() => matchMedia('(pointer: coarse)').matches),
			'emulated touch viewport reports a coarse pointer'
		).toBe(true);

		await page.goto('/apps/settings');
		await expect(page.locator('#workspace-name')).toBeVisible();
		await auditEditableControls(page, `settings @ ${viewport.name}`);
		await expectNoHorizontalOverflow(page, `settings @ ${viewport.name}`);

		await openAssistant(page);
		await auditEditableControls(page, `assistant base @ ${viewport.name}`);
		await expectNoHorizontalOverflow(page, `assistant base @ ${viewport.name}`);

		await revealDynamicMcpControls(page);
		await auditEditableControls(page, `assistant dynamic @ ${viewport.name}`);
		await expectNoHorizontalOverflow(page, `assistant dynamic @ ${viewport.name}`);
	});
}

test('mobile input floor respects intentionally larger text and root text scaling', async ({
	page
}, testInfo) => {
	test.skip(
		!isMobileProject(testInfo),
		'Mobile text floor behavior is checked in the mobile projects.'
	);
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/apps/settings');
	const input = page.locator('#workspace-name');
	await expect(input).toBeVisible();
	expect((await measureControl(input)).fontSize).toBe(16);

	const enlarged = await input.evaluate((node) => {
		const original = node.getAttribute('class') ?? '';
		const sizes: Record<string, number> = {};
		for (const utility of ['text-2xl', 'text-[22px]']) {
			node.setAttribute('class', original);
			node.classList.add(utility);
			sizes[utility] = Number.parseFloat(getComputedStyle(node).fontSize);
		}
		node.setAttribute('class', original);
		const style = document.createElement('style');
		style.textContent = '.custom-large-input { font-size: 22px; }';
		document.head.append(style);
		node.classList.add('custom-large-input');
		sizes.custom = Number.parseFloat(getComputedStyle(node).fontSize);
		node.classList.remove('custom-large-input');
		style.remove();
		return sizes;
	});
	expect(enlarged).toEqual({ 'text-2xl': 24, 'text-[22px]': 22, custom: 22 });

	const scaled = await input.evaluate((node) => {
		const readAtRoot = (size: string) => {
			document.documentElement.style.fontSize = size;
			const fontSize = Number.parseFloat(getComputedStyle(node).fontSize);
			const geometry = {
				scrollWidth: document.documentElement.scrollWidth,
				clientWidth: document.documentElement.clientWidth
			};
			document.documentElement.style.removeProperty('font-size');
			return { fontSize, ...geometry };
		};
		const smallRoot = readAtRoot('14px');
		const largeRoot = readAtRoot('20px');
		return { smallRoot, largeRoot, restored: Number.parseFloat(getComputedStyle(node).fontSize) };
	});
	expect(scaled.smallRoot.fontSize).toBe(16);
	expect(scaled.largeRoot.fontSize).toBe(20);
	expect(scaled.restored).toBe(16);
	expect(scaled.smallRoot.scrollWidth).toBeLessThanOrEqual(scaled.smallRoot.clientWidth + 1);
	expect(scaled.largeRoot.scrollWidth).toBeLessThanOrEqual(scaled.largeRoot.clientWidth + 1);
});

test('IME composition commits into the real input and textarea without shifting their font size', async ({
	page
}, testInfo) => {
	if (isMobileProject(testInfo)) await page.setViewportSize({ width: 390, height: 844 });

	await page.goto('/apps/settings');
	const input = page.locator('#workspace-name');
	await expect(input).toBeVisible();
	const inputFontBefore = (await measureControl(input)).fontSize;
	await imeType(page, input, '設定テスト');
	expect((await measureControl(input)).fontSize).toBe(inputFontBefore);
	if (isMobileProject(testInfo)) expect(inputFontBefore).toBeGreaterThanOrEqual(16);

	await openAssistant(page);
	const textarea = page.locator('#chat-prompt');
	await expect(textarea).toBeVisible();
	const textareaFontBefore = (await measureControl(textarea)).fontSize;
	await imeType(page, textarea, '質問入力テスト');
	expect((await measureControl(textarea)).fontSize).toBe(textareaFontBefore);
	if (isMobileProject(testInfo)) expect(textareaFontBefore).toBeGreaterThanOrEqual(16);
});

test('an in-progress edit keeps its selection when the phone rotates', async ({
	page
}, testInfo) => {
	test.skip(!isMobileProject(testInfo), 'Requires touch emulation.');
	await page.setViewportSize({ width: 390, height: 844 });
	await page.goto('/apps/settings');
	await expect(page.getByRole('button', { name: 'Interface', exact: true })).toBeEnabled();
	const input = page.locator('#workspace-name');
	await input.fill('Studio West');
	await input.evaluate((node: HTMLInputElement) => node.setSelectionRange(7, 11));
	await page.setViewportSize({ width: 844, height: 390 });
	await expect(input).toBeFocused();
	await expect(input).toHaveValue('Studio West');
	await expect(input).toHaveJSProperty('selectionStart', 7);
	await expect(input).toHaveJSProperty('selectionEnd', 11);
	await page.keyboard.insertText('East');
	await expect(input).toHaveValue('Studio East');
	await expectNoHorizontalOverflow(page, 'editing after rotation');
});
