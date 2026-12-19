import { expect, test, type Page } from '@playwright/test';

const settings = {
	ai: {
		enabled: true,
		providers: [
			{ id: 'openai', label: 'OpenAI', models: ['fixture-model', 'alternate'] },
			{ id: 'google', label: 'Google', models: ['second'] }
		]
	},
	mcp: { enabled: true, servers: [{ alias: 'fixture-service' }, { alias: 'other' }] }
};
const providerKey = 'fixture-provider-key';
const serverKey = 'fixture-server-key';

type ChatMessageBody = { role: string; content: string };
type ChatRequestBody = {
	provider: string;
	model: string;
	apiKey: string;
	messages: ChatMessageBody[];
};

async function openAssistant(page: Page) {
	await page.route('**/api/ai/config', (route) => route.fulfill({ json: settings }));
	await page.goto('/apps/assistant');
	await expect(page.getByLabel('Your provider API key', { exact: true })).toBeEnabled();
}

async function installControlledChat(page: Page) {
	await page.addInitScript(() => {
		const originalFetch = window.fetch.bind(window);
		const state = window as unknown as {
			__chatStreams: ReadableStreamDefaultController<Uint8Array>[];
			__chatBodies: unknown[];
			__chatCount: number;
		};
		state.__chatStreams = [];
		state.__chatBodies = [];
		state.__chatCount = 0;
		window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (!url.endsWith('/api/ai/chat')) return originalFetch(input, init);
			state.__chatCount += 1;
			state.__chatBodies.push(init?.body ? JSON.parse(String(init.body)) : null);
			const stream = new ReadableStream<Uint8Array>({
				start(controller) {
					state.__chatStreams.push(controller);
					const abort = () => {
						try {
							controller.error(new DOMException('Aborted', 'AbortError'));
						} catch {
							// The stream already closed.
						}
					};
					if (init?.signal?.aborted) abort();
					else init?.signal?.addEventListener('abort', abort, { once: true });
				}
			});
			return Promise.resolve(
				new Response(stream, {
					status: 200,
					headers: { 'Content-Type': 'application/x-ndjson' }
				})
			);
		};
	});
}

async function pushChatEvent(page: Page, event: unknown) {
	await page.evaluate((payload) => {
		const state = window as unknown as {
			__chatStreams: ReadableStreamDefaultController<Uint8Array>[];
		};
		const controller = state.__chatStreams.at(-1);
		if (!controller) throw new Error('No controlled chat stream is open');
		controller.enqueue(new TextEncoder().encode(`${JSON.stringify(payload)}\n`));
	}, event);
}

async function closeChatStream(page: Page) {
	await page.evaluate(() => {
		const state = window as unknown as {
			__chatStreams: ReadableStreamDefaultController<Uint8Array>[];
		};
		const controller = state.__chatStreams.at(-1);
		try {
			controller?.close();
		} catch {
			// The application already cancelled the stream.
		}
	});
}

async function controlledChat(page: Page) {
	return page.evaluate(() => {
		const state = window as unknown as {
			__chatCount: number;
			__chatBodies: ChatRequestBody[];
			__chatStreams: ReadableStreamDefaultController<Uint8Array>[];
		};
		return {
			count: state.__chatCount,
			bodies: state.__chatBodies,
			streams: state.__chatStreams.length
		};
	});
}

test('enabled assistant sends BYOK chat, displays streamed text and clears sensitive page state', async ({
	page
}) => {
	const submitted: unknown[] = [];
	await page.route('**/api/ai/chat', async (route) => {
		submitted.push(route.request().postDataJSON());
		await route.fulfill({
			contentType: 'application/x-ndjson',
			body:
				[
					{ type: 'text', text: 'A streamed ' },
					{ type: 'text', text: 'fixture reply.' },
					{ type: 'done' }
				]
					.map((event) => JSON.stringify(event))
					.join('\n') + '\n'
		});
	});
	await openAssistant(page);
	await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
	await page.getByLabel('Message', { exact: true }).fill('A fixture question');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(page.getByText('A streamed fixture reply.', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('Response complete');
	expect(submitted).toEqual([
		{
			provider: 'openai',
			model: 'fixture-model',
			apiKey: providerKey,
			messages: [{ role: 'user', content: 'A fixture question' }]
		}
	]);
	const storage = await page.evaluate(() =>
		JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])
	);
	expect(storage).not.toContain(providerKey);
	expect(storage).not.toContain('A fixture question');
	await page.locator('#chat-provider').selectOption('google');
	await expect(page.locator('#chat-model')).toHaveValue('second');
	await expect(page.locator('#chat-key')).toHaveValue('');
	await expect(page.getByRole('list', { name: 'Conversation' })).toHaveCount(0);
	await page.getByRole('button', { name: 'Clear keys and conversation' }).click();
	await expect(page.locator('#chat-key')).toHaveCount(0);
	await expect(page.getByRole('list', { name: 'Conversation' })).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
});

test('generation can be stopped before the first chunk and the draft returns to the composer', async ({
	page
}) => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let count = 0;
	await page.route('**/api/ai/chat', async (route) => {
		count += 1;
		await gate;
		await route
			.fulfill({ contentType: 'application/x-ndjson', body: '{"type":"done"}\n' })
			.catch(() => undefined);
	});
	try {
		await openAssistant(page);
		await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
		await page.getByLabel('Message', { exact: true }).fill('Stop this fixture');
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await page.getByRole('button', { name: 'Stop generation', exact: true }).click();
		await expect(page.getByRole('alert')).toContainText('Generation stopped');
		await expect(page.getByLabel('Message', { exact: true })).toHaveValue('Stop this fixture');
		await expect(page.getByRole('list', { name: 'Conversation' })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Retry response', exact: true })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Stop generation', exact: true })).toHaveCount(0);
		await expect(page.getByText('Waiting for response…', { exact: true })).toHaveCount(0);
		expect(count).toBe(1);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'wait' });
	}
});

test('MCP discovery and review never execute a tool until the exact call is confirmed', async ({
	page
}) => {
	const executions: unknown[] = [];
	await page.route('**/api/mcp/tools', async (route) => {
		const input = route.request().postDataJSON();
		if (input.action === 'list') {
			await route.fulfill({
				json: [
					{
						name: 'fixture_tool',
						description: 'Untrusted service description',
						inputSchema: { type: 'object', properties: { text: { type: 'string' } } }
					}
				]
			});
		} else {
			executions.push(input);
			await route.fulfill({ json: { content: [{ type: 'text', text: 'Fixture tool result' }] } });
		}
	});
	await openAssistant(page);
	await page.getByLabel('Your server token or API key', { exact: true }).fill(serverKey);
	await page.getByRole('button', { name: 'Discover tools', exact: true }).click();
	await expect(page.getByLabel('Allowed tool', { exact: true })).toHaveValue('fixture_tool');
	expect(executions).toHaveLength(0);
	const argumentsInput = page.getByLabel('Arguments (JSON object)', { exact: true });
	await argumentsInput.fill('{"text":"Approved fixture"}');
	await page.getByRole('button', { name: 'Review tool call', exact: true }).click();
	await expect(page.getByRole('region', { name: 'Confirm tool call' })).toContainText(
		'Approved fixture'
	);
	await expect(argumentsInput).toBeDisabled();
	expect(executions).toHaveLength(0);
	await page.getByRole('button', { name: 'Cancel review', exact: true }).click();
	await expect(argumentsInput).toBeEnabled();
	expect(executions).toHaveLength(0);
	await page.getByRole('button', { name: 'Review tool call', exact: true }).click();
	await page.getByRole('button', { name: 'Confirm and execute once', exact: true }).click();
	await expect(page.getByText('Fixture tool result', { exact: false })).toBeVisible();
	expect(executions).toEqual([
		{
			action: 'execute',
			alias: 'fixture-service',
			tool: 'fixture_tool',
			arguments: { text: 'Approved fixture' },
			token: serverKey,
			confirmed: true
		}
	]);
	await expect(page.getByRole('region', { name: 'Confirm tool call' })).toHaveCount(0);
	await page.locator('#mcp-alias').selectOption('other');
	await expect(page.locator('#mcp-token')).toHaveValue('');
	await expect(page.getByText('Fixture tool result', { exact: false })).toHaveCount(0);
	await page.locator('#mcp-token').fill('second-token');
	await page.getByRole('button', { name: 'Discover tools' }).click();
	await expect(argumentsInput).toHaveValue('{}');
	await page.getByRole('button', { name: 'Check setup' }).click();
	await expect(page.locator('#mcp-token')).toHaveValue('');
	await page.getByRole('button', { name: 'Clear keys and conversation' }).click();
	await expect(page.locator('#mcp-token')).toHaveCount(0);
	await expect(page.getByText('Fixture tool result', { exact: false })).toHaveCount(0);
	expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
		true
	);
});

test('model, access and setup changes discard private input', async ({ page }) => {
	await openAssistant(page);
	const key = page.locator('#chat-key');
	await key.fill(providerKey);
	await page.getByLabel('Message', { exact: true }).fill('unsent');
	await page.locator('#chat-model').selectOption('alternate');
	await expect(key).toHaveValue('');
	await expect(page.getByLabel('Message', { exact: true })).toHaveValue('');
	await key.fill(providerKey);
	await page.locator('#assistant-access').fill('other-user');
	await expect(key).toHaveCount(0);
	await page.getByRole('button', { name: 'Check setup' }).click();
	await expect(key).toHaveValue('');
});

test('clear drops pending chat and a new setup can send again', async ({ page }) => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let count = 0;
	await page.route('**/api/ai/chat', async (route) => {
		const first = ++count === 1;
		if (first) await gate;
		await route
			.fulfill({
				contentType: 'application/x-ndjson',
				body:
					JSON.stringify({ type: 'text', text: first ? 'old response' : 'new response' }) +
					'\n{"type":"done"}\n'
			})
			.catch(() => undefined);
	});
	await openAssistant(page);
	async function send() {
		await page.locator('#chat-key').fill(providerKey);
		await page.getByLabel('Message', { exact: true }).fill('test');
		await page.getByRole('button', { name: 'Send message' }).click();
	}
	try {
		await send();
		await expect.poll(() => count).toBe(1);
		await page.getByRole('button', { name: 'Clear keys and conversation' }).click();
		await page.getByRole('button', { name: 'Check setup' }).click();
		await send();
		await expect(page.getByText('new response', { exact: true })).toBeVisible();
	} finally {
		release();
		await page.unrouteAll({ behavior: 'wait' });
	}
	await expect(page.getByText('old response', { exact: true })).toHaveCount(0);
	await expect(page.getByText('new response', { exact: true })).toBeVisible();
	await expect(page.getByRole('list', { name: 'Conversation' }).getByRole('listitem')).toHaveCount(
		2
	);
	expect(count).toBe(2);
});

test('Enter sends, Shift+Enter adds a line and IME composition never submits', async ({ page }) => {
	const submitted: ChatRequestBody[] = [];
	await openAssistant(page);
	await page.route('**/api/ai/chat', async (route) => {
		submitted.push(route.request().postDataJSON() as ChatRequestBody);
		await route.fulfill({
			contentType: 'application/x-ndjson',
			body: '{"type":"text","text":"Keyboard reply"}\n{"type":"done"}\n'
		});
	});
	await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
	const textarea = page.getByLabel('Message', { exact: true });
	await textarea.fill('line one');
	await textarea.press('Shift+Enter');
	await page.keyboard.type('line two');
	await expect(textarea).toHaveValue('line one\nline two');
	await textarea.evaluate((node) => {
		node.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
		node.dispatchEvent(
			new KeyboardEvent('keydown', {
				key: 'Enter',
				bubbles: true,
				cancelable: true,
				isComposing: true
			})
		);
		node.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
	});
	await expect(textarea).toHaveValue('line one\nline two');
	await expect.poll(() => submitted.length).toBe(0);
	await textarea.press('Enter');
	await expect(page.getByText('Keyboard reply', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('Response complete');
	expect(submitted).toHaveLength(1);
	expect(submitted[0].messages).toEqual([{ role: 'user', content: 'line one\nline two' }]);
});

test('double submit sends once, 429 keeps the draft and resending does not duplicate user messages', async ({
	page
}) => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	const bodies: ChatRequestBody[] = [];
	let mode: 'gate' | 'rate' | 'ok' = 'gate';
	await openAssistant(page);
	await page.route('**/api/ai/chat', async (route) => {
		bodies.push(route.request().postDataJSON() as ChatRequestBody);
		if (mode === 'gate') {
			await gate;
			await route.fulfill({
				contentType: 'application/x-ndjson',
				body: '{"type":"text","text":"Single reply"}\n{"type":"done"}\n'
			});
			return;
		}
		if (mode === 'rate') {
			await route.fulfill({ status: 429, json: { message: 'Too many requests.' } });
			return;
		}
		await route.fulfill({
			contentType: 'application/x-ndjson',
			body: '{"type":"text","text":"Rate limit recovered"}\n{"type":"done"}\n'
		});
	});
	try {
		await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
		const textarea = page.getByLabel('Message', { exact: true });
		await textarea.fill('Double submit fixture');
		await page
			.locator('form')
			.first()
			.evaluate((form) => {
				const element = form as HTMLFormElement;
				element.requestSubmit();
				element.requestSubmit();
			});
		await expect.poll(() => bodies.length).toBe(1);
		release();
		await expect(page.getByText('Single reply', { exact: true })).toBeVisible();
		await expect(page.getByRole('status')).toHaveText('Response complete');
		expect(bodies).toHaveLength(1);
		expect(bodies[0].messages).toEqual([{ role: 'user', content: 'Double submit fixture' }]);

		mode = 'rate';
		await textarea.fill('Rate limited draft');
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByRole('alert')).toContainText('Too many requests');
		await expect(textarea).toHaveValue('Rate limited draft');
		await expect(page.getByRole('list', { name: 'Conversation' })).not.toContainText(
			'Rate limited draft'
		);
		expect(bodies).toHaveLength(2);
		expect(bodies[1].messages).toEqual([
			{ role: 'user', content: 'Double submit fixture' },
			{ role: 'assistant', content: 'Single reply' },
			{ role: 'user', content: 'Rate limited draft' }
		]);

		mode = 'ok';
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByText('Rate limit recovered', { exact: true })).toBeVisible();
		await expect(page.getByRole('alert')).toHaveCount(0);
		expect(bodies).toHaveLength(3);
		expect(bodies[2].messages).toEqual([
			{ role: 'user', content: 'Double submit fixture' },
			{ role: 'assistant', content: 'Single reply' },
			{ role: 'user', content: 'Rate limited draft' }
		]);
		const conversation = page.getByRole('list', { name: 'Conversation' });
		await expect(conversation.getByRole('listitem')).toHaveCount(4);
		await expect(conversation.getByText('Rate limited draft', { exact: true })).toHaveCount(1);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'wait' });
	}
});

test('timeout and offline keep the draft without auto-send and recover on resend', async ({
	page,
	context
}) => {
	const bodies: ChatRequestBody[] = [];
	let mode: 'timeout' | 'ok' = 'timeout';
	await openAssistant(page);
	await page.route('**/api/ai/chat', async (route) => {
		bodies.push(route.request().postDataJSON() as ChatRequestBody);
		if (mode === 'timeout') {
			await route.abort('timedout');
			return;
		}
		await route.fulfill({
			contentType: 'application/x-ndjson',
			body: `${JSON.stringify({ type: 'text', text: `Recovered reply ${bodies.length}` })}\n{"type":"done"}\n`
		});
	});
	try {
		await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
		const textarea = page.getByLabel('Message', { exact: true });
		await textarea.fill('Timeout draft');
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByRole('alert')).toContainText('network request failed');
		await expect(textarea).toHaveValue('Timeout draft');
		await expect(page.getByRole('list', { name: 'Conversation' })).toHaveCount(0);
		expect(bodies).toHaveLength(1);

		mode = 'ok';
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByText('Recovered reply 2', { exact: true })).toBeVisible();
		await expect(textarea).toHaveValue('');
		expect(bodies).toHaveLength(2);
		expect(bodies[1].messages).toEqual([{ role: 'user', content: 'Timeout draft' }]);

		const offlineNotice = page.getByText(
			'You are offline. Your draft stays here; check your connection before sending.',
			{ exact: true }
		);
		await textarea.fill('Offline draft');
		await context.setOffline(true);
		await page.evaluate(() => window.dispatchEvent(new Event('offline')));
		await expect(offlineNotice).toBeVisible();
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByRole('alert')).toContainText('You are offline');
		await expect(textarea).toHaveValue('Offline draft');
		expect(bodies).toHaveLength(2);

		await context.setOffline(false);
		await page.evaluate(() => window.dispatchEvent(new Event('online')));
		await expect(offlineNotice).toHaveCount(0);
		await expect(page.getByRole('alert')).toHaveCount(0);
		await expect(textarea).toHaveValue('Offline draft');
		expect(bodies).toHaveLength(2);

		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByText('Recovered reply 3', { exact: true })).toBeVisible();
		expect(bodies).toHaveLength(3);
		expect(bodies[2].messages).toEqual([
			{ role: 'user', content: 'Timeout draft' },
			{ role: 'assistant', content: 'Recovered reply 2' },
			{ role: 'user', content: 'Offline draft' }
		]);
		const storage = await page.evaluate(() =>
			JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage)])
		);
		expect(storage).not.toContain(providerKey);
		expect(storage).not.toContain('Timeout draft');
		expect(storage).not.toContain('Offline draft');
	} finally {
		await context.setOffline(false);
		await page.unrouteAll({ behavior: 'wait' });
	}
});

test('generation can be stopped mid-stream with partial text retained', async ({ page }) => {
	await installControlledChat(page);
	await openAssistant(page);
	await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
	const textarea = page.getByLabel('Message', { exact: true });
	await textarea.fill('Stop mid stream fixture');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect.poll(async () => (await controlledChat(page)).streams).toBe(1);
	await pushChatEvent(page, { type: 'text', text: 'Partial stopped' });
	await expect(page.getByText('Partial stopped', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('Receiving response');
	await page.getByRole('button', { name: 'Stop generation', exact: true }).click();
	await expect(page.getByRole('alert')).toContainText('Generation stopped');
	await expect(page.getByRole('alert')).toContainText('Any partial response is retained');
	await expect(page.getByText('Partial stopped', { exact: true })).toBeVisible();
	await expect(textarea).toHaveValue('');
	await expect(page.getByRole('button', { name: 'Retry response', exact: true })).toBeVisible();
	const conversation = page.getByRole('list', { name: 'Conversation' });
	await expect(conversation.getByRole('listitem')).toHaveCount(2);

	await page.getByRole('button', { name: 'Retry response', exact: true }).click();
	await expect.poll(async () => (await controlledChat(page)).count).toBe(2);
	const afterRetry = await controlledChat(page);
	expect(afterRetry.streams).toBe(2);
	expect(afterRetry.bodies[0].messages).toEqual([
		{ role: 'user', content: 'Stop mid stream fixture' }
	]);
	expect(afterRetry.bodies[1].messages).toEqual(afterRetry.bodies[0].messages);
	await expect(page.getByText('Waiting for response…', { exact: true })).toBeVisible();
	await expect(page.getByText('Partial stopped', { exact: true })).toHaveCount(0);
	await pushChatEvent(page, { type: 'text', text: 'Recovered after stop' });
	await pushChatEvent(page, { type: 'done' });
	await closeChatStream(page);
	await expect(page.getByText('Recovered after stop', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('Response complete');
	await expect(page.getByRole('button', { name: 'Retry response', exact: true })).toHaveCount(0);
	await expect(conversation.getByRole('listitem')).toHaveCount(2);
});

test('partial stream error keeps partial text and retry reuses the same user turn', async ({
	page
}) => {
	await installControlledChat(page);
	await openAssistant(page);
	await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
	await page.getByLabel('Message', { exact: true }).fill('Partial error fixture');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect.poll(async () => (await controlledChat(page)).streams).toBe(1);
	await pushChatEvent(page, { type: 'text', text: 'Partial ' });
	await pushChatEvent(page, { type: 'text', text: 'answer' });
	await expect(page.getByText('Partial answer', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('Receiving response');
	const liveNodes = await page.locator('[role="status"], [aria-live]').evaluateAll((nodes) =>
		nodes.map((node) => ({
			text: node.textContent ?? '',
			containsConversation: Boolean(node.querySelector('[aria-label="Conversation"]'))
		}))
	);
	expect(liveNodes.some((node) => node.containsConversation)).toBe(false);
	expect(liveNodes.some((node) => node.text.includes('Partial answer'))).toBe(false);

	await pushChatEvent(page, { type: 'error', message: 'fixture failure' });
	await closeChatStream(page);
	await expect(page.getByRole('alert')).toContainText('Generation failed');
	await expect(page.getByRole('alert')).toContainText('Any partial response is retained');
	await expect(page.getByText('Partial answer', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Retry response', exact: true })).toBeVisible();
	const conversation = page.getByRole('list', { name: 'Conversation' });
	await expect(conversation.getByRole('listitem')).toHaveCount(2);

	await page.getByRole('button', { name: 'Retry response', exact: true }).click();
	await expect.poll(async () => (await controlledChat(page)).count).toBe(2);
	const afterRetry = await controlledChat(page);
	expect(afterRetry.streams).toBe(2);
	expect(afterRetry.bodies[0].messages).toEqual([
		{ role: 'user', content: 'Partial error fixture' }
	]);
	expect(afterRetry.bodies[1].messages).toEqual(afterRetry.bodies[0].messages);
	await expect(page.getByText('Waiting for response…', { exact: true })).toBeVisible();
	await expect(page.getByText('Partial answer', { exact: true })).toHaveCount(0);

	await pushChatEvent(page, { type: 'text', text: 'Complete retry answer' });
	await pushChatEvent(page, { type: 'done' });
	await closeChatStream(page);
	await expect(page.getByText('Complete retry answer', { exact: true })).toBeVisible();
	await expect(page.getByRole('status')).toHaveText('Response complete');
	await expect(page.getByRole('button', { name: 'Retry response', exact: true })).toHaveCount(0);
	await expect(page.getByRole('alert')).toHaveCount(0);
	await expect(conversation.getByRole('listitem')).toHaveCount(2);
	await expect(conversation.getByText('Partial error fixture', { exact: true })).toHaveCount(1);
});

test('streamed chunks follow the bottom until the reader scrolls up', async ({ page }) => {
	await installControlledChat(page);
	await openAssistant(page);
	await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
	await page.getByLabel('Message', { exact: true }).fill('Scroll fixture');
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect.poll(async () => (await controlledChat(page)).streams).toBe(1);
	const firstChunk =
		Array.from({ length: 120 }, (_, index) => `line ${index}`).join('\n') + '\nFIRST-MARKER';
	await pushChatEvent(page, { type: 'text', text: firstChunk });
	const conversation = page.getByRole('list', { name: 'Conversation' });
	await expect(conversation).toContainText('FIRST-MARKER');
	const metrics = () =>
		page.evaluate(() => {
			const region = document.querySelector<HTMLElement>('[data-app-scroll]');
			if (!region) throw new Error('Scroll region missing');
			return {
				scrollTop: region.scrollTop,
				scrollHeight: region.scrollHeight,
				clientHeight: region.clientHeight
			};
		});
	const distanceToBottom = async () => {
		const value = await metrics();
		return value.scrollHeight - value.scrollTop - value.clientHeight;
	};
	await expect.poll(distanceToBottom).toBeLessThanOrEqual(48);
	const before = await metrics();
	expect(before.scrollHeight).toBeGreaterThan(before.clientHeight);

	await page.evaluate(() => {
		const region = document.querySelector<HTMLElement>('[data-app-scroll]');
		if (!region) throw new Error('Scroll region missing');
		region.scrollTop = 0;
		region.dispatchEvent(new Event('scroll'));
	});
	await expect.poll(async () => (await metrics()).scrollTop).toBe(0);
	const secondChunk =
		Array.from({ length: 80 }, (_, index) => `more ${index}`).join('\n') + '\nSECOND-MARKER';
	await pushChatEvent(page, { type: 'text', text: `\n${secondChunk}` });
	await expect(conversation).toContainText('SECOND-MARKER');
	const afterManualScroll = await metrics();
	expect(afterManualScroll.scrollHeight).toBeGreaterThan(before.scrollHeight);
	expect(afterManualScroll.scrollTop).toBe(0);

	await page.evaluate(() => {
		const region = document.querySelector<HTMLElement>('[data-app-scroll]');
		if (!region) throw new Error('Scroll region missing');
		region.scrollTop = region.scrollHeight;
		region.dispatchEvent(new Event('scroll'));
	});
	await pushChatEvent(page, { type: 'text', text: '\nTHIRD-MARKER' });
	await expect(conversation).toContainText('THIRD-MARKER');
	await expect.poll(distanceToBottom).toBeLessThanOrEqual(48);
	await pushChatEvent(page, { type: 'done' });
	await closeChatStream(page);
	await expect(page.getByRole('status')).toHaveText('Response complete');
});

test('long code and link messages wrap without horizontal overflow at 320px', async ({ page }) => {
	const longLink = `https://example.test/${'a'.repeat(1200)}`;
	const longCode = `const token = "${'b'.repeat(1000)}";`;
	await page.setViewportSize({ width: 320, height: 640 });
	await openAssistant(page);
	await page.route('**/api/ai/chat', async (route) => {
		await route.fulfill({
			contentType: 'application/x-ndjson',
			body: `${JSON.stringify({ type: 'text', text: `${longLink}\n${longCode}` })}\n{"type":"done"}\n`
		});
	});
	await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
	await page.getByLabel('Message', { exact: true }).fill(`${longLink}\n${longCode}`);
	await page.getByRole('button', { name: 'Send message', exact: true }).click();
	await expect(page.getByRole('status')).toHaveText('Response complete');
	const conversation = page.getByRole('list', { name: 'Conversation' });
	const text = await conversation.textContent();
	expect(text).toContain(longLink);
	expect(text).toContain(longCode);
	const overflow = await page.evaluate(() => {
		const region = document.querySelector<HTMLElement>('[data-app-scroll]');
		return {
			documentOverflow: document.documentElement.scrollWidth - window.innerWidth,
			regionOverflow: region ? region.scrollWidth - region.clientWidth : 0
		};
	});
	expect(overflow.documentOverflow).toBeLessThanOrEqual(0);
	expect(overflow.regionOverflow).toBeLessThanOrEqual(1);
	const paragraphs = conversation.locator('p.wrap-anywhere');
	await expect(paragraphs).toHaveCount(2);
	const paragraphWidths = await paragraphs.evaluateAll((nodes) =>
		nodes.map((node) => ({ scrollWidth: node.scrollWidth, clientWidth: node.clientWidth }))
	);
	for (const width of paragraphWidths) {
		expect(width.scrollWidth).toBeLessThanOrEqual(width.clientWidth + 1);
	}
});

test('browser back and forward stay usable during streaming and never auto-send', async ({
	page
}) => {
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	let count = 0;
	await page.route('**/api/ai/config', (route) => route.fulfill({ json: settings }));
	await page.route('**/api/ai/chat', async (route) => {
		const request = ++count;
		if (request === 2) await gate;
		await route
			.fulfill({
				contentType: 'application/x-ndjson',
				body:
					JSON.stringify({
						type: 'text',
						text: request === 2 ? 'late navigated reply' : 'first reply'
					}) + '\n{"type":"done"}\n'
			})
			.catch(() => undefined);
	});
	try {
		await page.goto('/apps/dashboard');
		await page.locator('a[href="/apps/assistant"]:visible').click();
		await expect(page.getByLabel('Your provider API key', { exact: true })).toBeEnabled();
		await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
		await page.getByLabel('Message', { exact: true }).fill('First history fixture');
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect(page.getByText('first reply', { exact: true })).toBeVisible();
		expect(count).toBe(1);

		await page.goBack();
		await expect(page).toHaveURL(/\/apps\/dashboard$/);
		await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
		expect(count).toBe(1);
		await page.goForward();
		await expect(page).toHaveURL(/\/apps\/assistant$/);
		await expect(page.getByLabel('Your provider API key', { exact: true })).toBeEnabled();
		await expect(page.getByRole('list', { name: 'Conversation' })).toHaveCount(0);
		expect(count).toBe(1);

		await page.getByLabel('Your provider API key', { exact: true }).fill(providerKey);
		await page.getByLabel('Message', { exact: true }).fill('Pending navigation fixture');
		await page.getByRole('button', { name: 'Send message', exact: true }).click();
		await expect.poll(() => count).toBe(2);
		await page.goBack();
		await expect(page).toHaveURL(/\/apps\/dashboard$/);
		await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
		release();
		await page.goForward();
		await expect(page).toHaveURL(/\/apps\/assistant$/);
		await expect(page.getByLabel('Your provider API key', { exact: true })).toBeEnabled();
		await expect(page.getByRole('heading', { name: 'AI chat', exact: true })).toBeVisible();
		await expect(page.getByRole('list', { name: 'Conversation' })).toHaveCount(0);
		await expect(page.getByText('late navigated reply', { exact: false })).toHaveCount(0);
		expect(count).toBe(2);
	} finally {
		release();
		await page.unrouteAll({ behavior: 'wait' });
	}
});
