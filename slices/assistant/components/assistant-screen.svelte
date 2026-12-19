<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { SignalBanner } from '#lib/components/app-ui/index.ts';
	import { getPwaGuard } from '#lib/pwa/context.ts';
	import {
		failureMessage,
		isNearBottom,
		parseChatChunk,
		shouldSubmitOnEnter
	} from '../chat-control';
	import type {
		AiProvider,
		AssistantSettings,
		ChatEvent,
		ChatMessage,
		ToolListing
	} from '../contracts';

	let generation = 0;
	let ready = $state(false);
	let settings = $state<AssistantSettings | null>(null);
	let loading = $state(false);
	let setupError = $state('');
	let accessToken = $state('');
	let provider = $state<AiProvider>('openai');
	let model = $state('');
	let apiKey = $state('');
	let prompt = $state('');
	let messages = $state<ChatMessage[]>([]);
	let chatBusy = $state(false);
	let chatError = $state('');
	let chatStatus = $state('');
	let canRetry = $state(false);
	let offline = $state(false);
	let composing = false;
	let submitting = false;
	let scrollRegion: HTMLElement | null = null;
	let stickToBottom = true;
	let alias = $state('');
	let mcpToken = $state('');
	let tools = $state<ToolListing[]>([]);
	let selectedTool = $state('');
	let argumentsText = $state('{}');
	let review = $state<{ alias: string; tool: string; arguments: Record<string, unknown> } | null>(
		null
	);
	let mcpBusy = $state(false);
	let mcpError = $state('');
	let toolOutput = $state('');
	let chatController: AbortController | undefined;
	let mcpController: AbortController | undefined;
	let setupController: AbortController | undefined;
	const pwaGuard = getPwaGuard();
	const busyHold = pwaGuard?.hold('busy') ?? null;
	const availableModels = $derived(
		settings?.ai.providers.find((item) => item.id === provider)?.models ?? []
	);
	const currentTool = $derived(tools.find((tool) => tool.name === selectedTool));
	const busy = $derived(chatBusy || mcpBusy || loading);
	const transcriptLength = $derived(
		messages.reduce((total, message) => total + message.content.length, 0)
	);
	const inputClass =
		'control-text min-h-11 w-full rounded-lg border border-input bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-ring disabled:opacity-50';

	$effect(() => {
		busyHold?.set(busy);
	});
	$effect(() => {
		const visibleLength = transcriptLength;
		const messageCount = messages.length;
		if (!visibleLength && !messageCount) return;
		if (!stickToBottom || !scrollRegion) return;
		scrollRegion.scrollTop = scrollRegion.scrollHeight;
	});

	function headers() {
		return {
			'Content-Type': 'application/json',
			...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {})
		};
	}
	function failure(status: number) {
		return failureMessage(status);
	}

	async function loadSettings() {
		resetSession();
		const session = generation;
		loading = true;
		setupError = '';
		setupController?.abort();
		setupController = new AbortController();
		try {
			const response = await fetch('/api/ai/config', {
				headers: headers(),
				signal: setupController.signal
			});
			if (!response.ok) throw new Error(failure(response.status));
			const config: AssistantSettings = await response.json();
			if (session !== generation) return;
			settings = config;
			provider = settings?.ai.providers[0]?.id ?? 'openai';
			model = settings?.ai.providers[0]?.models[0] ?? '';
			alias = settings?.mcp.servers[0]?.alias ?? '';
			tools = [];
			selectedTool = '';
			review = null;
		} catch (error) {
			if (session === generation && !setupController.signal.aborted)
				setupError = error instanceof Error ? error.message : 'Could not load setup.';
		} finally {
			if (session === generation) loading = false;
		}
	}

	function onPromptKeydown(event: KeyboardEvent) {
		if (event.key !== 'Enter') return;
		if (!shouldSubmitOnEnter(event, composing)) return;
		event.preventDefault();
		if (chatBusy || !ready) return;
		const form = (event.currentTarget as HTMLTextAreaElement).form;
		form?.requestSubmit();
	}

	function conversationExceeded(conversation: ChatMessage[]) {
		return (
			conversation.length > 16 ||
			conversation.reduce((size, message) => size + message.content.length, 0) > 32000
		);
	}

	async function send(event: SubmitEvent) {
		event.preventDefault();
		if (submitting || chatBusy || !ready) return;
		const text = prompt;
		if (!text.trim() || !apiKey || !model) return;
		const previous = messages;
		const conversation: ChatMessage[] = [...previous, { role: 'user', content: text }];
		if (conversationExceeded(conversation)) {
			chatStatus = '';
			chatError = 'Conversation limit reached. Clear the conversation to start another.';
			return;
		}
		if (offline || !navigator.onLine) {
			offline = true;
			chatStatus = '';
			chatError =
				'You are offline. Check your connection and try again. Your message is still in the composer.';
			return;
		}
		offline = false;
		stickToBottom = true;
		submitting = true;
		chatBusy = true;
		canRetry = false;
		chatError = '';
		chatStatus = 'Waiting for the model';
		prompt = '';
		const index = conversation.length;
		messages = [...conversation, { role: 'assistant', content: '' }];
		await runChat({
			conversation,
			index,
			previous,
			submittedPrompt: text,
			kind: 'new',
			session: generation
		});
	}

	async function retry() {
		if (submitting || chatBusy || !ready || !canRetry) return;
		let lastUser = -1;
		for (let i = messages.length - 1; i >= 0; i -= 1) {
			if (messages[i].role === 'user') {
				lastUser = i;
				break;
			}
		}
		if (lastUser < 0) return;
		const conversation: ChatMessage[] = messages
			.slice(0, lastUser + 1)
			.map((message) => ({ role: message.role, content: message.content }));
		if (conversationExceeded(conversation)) {
			chatStatus = '';
			chatError = 'Conversation limit reached. Clear the conversation to start another.';
			return;
		}
		if (offline || !navigator.onLine) {
			offline = true;
			chatStatus = '';
			chatError =
				'You are offline. Check your connection and try again. Your message is still in the conversation.';
			return;
		}
		offline = false;
		stickToBottom = true;
		submitting = true;
		chatBusy = true;
		canRetry = false;
		chatError = '';
		chatStatus = 'Waiting for the model';
		const index = conversation.length;
		messages = [...conversation, { role: 'assistant', content: '' }];
		await runChat({
			conversation,
			index,
			previous: conversation,
			kind: 'retry',
			session: generation
		});
	}

	async function runChat(input: {
		conversation: ChatMessage[];
		index: number;
		previous: ChatMessage[];
		submittedPrompt?: string;
		kind: 'new' | 'retry';
		session: number;
	}) {
		const { conversation, index, previous, submittedPrompt, kind, session } = input;
		const controller = new AbortController();
		chatController = controller;
		let receivedText = false;
		let complete = false;
		let errorMessage = '';
		const stoppedMessage = () =>
			receivedText
				? 'Generation stopped. Any partial response is retained.'
				: kind === 'new'
					? 'Generation stopped. Your message is back in the composer.'
					: 'Generation stopped. You can retry the message.';
		const applyEvents = (events: ChatEvent[]) => {
			for (const part of events) {
				if (part.type === 'error') {
					errorMessage =
						'Generation failed or exceeded its limits. Check model access and your key.';
					return false;
				}
				if (part.type === 'text') {
					if (!part.text) continue;
					const target = messages[index];
					if (!target) {
						errorMessage = 'The response could not be displayed.';
						return false;
					}
					target.content += part.text;
					receivedText = true;
					if (chatStatus !== 'Receiving response') chatStatus = 'Receiving response';
				}
				if (part.type === 'done') complete = true;
			}
			return true;
		};
		try {
			const response = await fetch('/api/ai/chat', {
				method: 'POST',
				headers: headers(),
				body: JSON.stringify({ provider, model, apiKey, messages: conversation }),
				signal: controller.signal
			});
			if (session !== generation) return;
			if (controller.signal.aborted) {
				errorMessage = stoppedMessage();
				return;
			}
			if (!response.ok) {
				errorMessage = failure(response.status);
			} else if (!response.body) {
				errorMessage = 'The response stream is unavailable.';
			} else {
				const reader = response.body.getReader();
				const decoder = new TextDecoder();
				let buffer = '';
				try {
					while (true) {
						const { done, value } = await reader.read();
						if (session !== generation) return;
						if (controller.signal.aborted) {
							errorMessage = stoppedMessage();
							return;
						}
						if (done) break;
						const textChunk = decoder.decode(value, { stream: true });
						let parsed: { events: ChatEvent[]; rest: string };
						try {
							parsed = parseChatChunk(buffer, textChunk);
						} catch {
							errorMessage = 'The response stream could not be read.';
							return;
						}
						buffer = parsed.rest;
						if (!applyEvents(parsed.events)) return;
					}
					const tail = decoder.decode();
					if (tail || buffer) {
						let parsed: { events: ChatEvent[]; rest: string };
						try {
							parsed = parseChatChunk(buffer, tail, true);
						} catch {
							errorMessage = 'The response stream could not be read.';
							return;
						}
						buffer = parsed.rest;
						if (!applyEvents(parsed.events)) return;
					}
					if (!complete) {
						errorMessage = receivedText
							? 'The response ended early. Your partial response is retained.'
							: 'The response ended early.';
					}
				} finally {
					await reader.cancel().catch(() => undefined);
					reader.releaseLock();
				}
			}
		} catch {
			if (session !== generation) return;
			if (controller.signal.aborted) {
				errorMessage = stoppedMessage();
			} else if (!errorMessage) {
				const isOffline = offline || !navigator.onLine;
				offline = isOffline;
				errorMessage = isOffline
					? 'You are offline. Check your connection and try again.'
					: 'The network request failed. Check your connection and try again.';
			}
		} finally {
			if (session === generation) {
				chatController = undefined;
				chatBusy = false;
				submitting = false;
				if (!errorMessage) {
					chatStatus = 'Response complete';
					canRetry = false;
					chatError = '';
				} else {
					chatStatus = '';
					if (receivedText) {
						canRetry = true;
						chatError = errorMessage.includes('retained')
							? errorMessage
							: `${errorMessage} Any partial response is retained.`;
					} else if (kind === 'new') {
						messages = previous;
						if (submittedPrompt !== undefined) prompt = submittedPrompt;
						canRetry = false;
						chatError = errorMessage.includes('composer')
							? errorMessage
							: `${errorMessage} Your message is still in the composer.`;
					} else {
						messages = [...previous];
						canRetry = true;
						chatError = errorMessage;
					}
				}
			}
		}
	}

	async function discover() {
		const session = generation;
		mcpBusy = true;
		mcpError = '';
		toolOutput = '';
		tools = [];
		selectedTool = '';
		review = null;
		mcpController = new AbortController();
		try {
			const response = await fetch('/api/mcp/tools', {
				method: 'POST',
				headers: headers(),
				body: JSON.stringify({ action: 'list', alias, token: mcpToken }),
				signal: mcpController.signal
			});
			if (!response.ok) throw new Error(failure(response.status));
			const discovered: ToolListing[] = await response.json();
			if (session !== generation || mcpController.signal.aborted)
				throw new Error('Discovery stopped');
			tools = discovered;
			selectedTool = tools[0]?.name ?? '';
			if (!tools.length) mcpError = 'This server advertised no tools allowed by the application.';
		} catch (error) {
			if (session !== generation) return;
			mcpError = mcpController.signal.aborted
				? 'Discovery stopped.'
				: error instanceof Error
					? error.message
					: 'Discovery failed.';
		} finally {
			if (session === generation) {
				mcpController.abort();
				mcpBusy = false;
			}
		}
	}

	function reviewCall() {
		mcpError = '';
		try {
			const args: unknown = JSON.parse(argumentsText);
			if (
				!args ||
				typeof args !== 'object' ||
				Array.isArray(args) ||
				argumentsText.length > 16000 ||
				!selectedTool
			)
				throw new Error();
			review = { alias, tool: selectedTool, arguments: args as Record<string, unknown> };
		} catch {
			mcpError = 'Select a tool and enter a JSON object of at most 16,000 characters.';
		}
	}

	async function execute() {
		const session = generation;
		if (!review || mcpBusy) return;
		const approved = review;
		review = null;
		mcpBusy = true;
		mcpError = '';
		toolOutput = '';
		mcpController = new AbortController();
		try {
			const response = await fetch('/api/mcp/tools', {
				method: 'POST',
				headers: headers(),
				body: JSON.stringify({ action: 'execute', ...approved, token: mcpToken, confirmed: true }),
				signal: mcpController.signal
			});
			if (!response.ok)
				throw new Error(
					`${failure(response.status)} A submitted action may already have completed; inspect its state before retrying.`
				);
			const output: unknown = await response.json();
			if (session !== generation || mcpController.signal.aborted)
				throw new Error('Tool request stopped');
			toolOutput = JSON.stringify(output, null, 2);
		} catch (error) {
			if (session !== generation) return;
			mcpError = mcpController.signal.aborted
				? 'Request stopped. The remote action may still have completed; inspect its state before retrying.'
				: error instanceof Error
					? error.message
					: 'Tool call failed.';
		} finally {
			if (session === generation) {
				mcpController.abort();
				mcpBusy = false;
			}
		}
	}

	function resetTranscript() {
		messages = [];
		prompt = '';
		chatError = '';
		chatStatus = '';
		canRetry = false;
	}
	function resetChat() {
		apiKey = '';
		resetTranscript();
	}
	function resetTool() {
		argumentsText = '{}';
		toolOutput = '';
		mcpError = '';
		review = null;
	}
	function resetServer() {
		mcpToken = '';
		tools = [];
		selectedTool = '';
		resetTool();
	}
	function resetSession() {
		generation++;
		chatController?.abort();
		mcpController?.abort();
		setupController?.abort();
		chatBusy = false;
		mcpBusy = false;
		submitting = false;
		loading = false;
		setupError = '';
		settings = null;
		resetChat();
		resetServer();
	}
	function clear() {
		accessToken = '';
		resetSession();
	}
	onMount(() => {
		ready = true;
		const updateOnline = () => {
			const offlineNow = !navigator.onLine;
			offline = offlineNow;
			if (!offlineNow && chatError.startsWith('You are offline')) chatError = '';
		};
		updateOnline();
		window.addEventListener('online', updateOnline);
		window.addEventListener('offline', updateOnline);
		const region =
			document.querySelector<HTMLElement>('[data-app-scroll]') ??
			(document.scrollingElement as HTMLElement | null);
		let lastScrollTop = region?.scrollTop ?? 0;
		const handleScroll = () => {
			if (!region) return;
			const current = region.scrollTop;
			const movedUp = current < lastScrollTop - 1;
			lastScrollTop = current;
			if (movedUp) stickToBottom = false;
			else if (isNearBottom(region.scrollHeight, current, region.clientHeight))
				stickToBottom = true;
		};
		if (region) {
			scrollRegion = region;
			// Start pinned to the bottom; only an upward reader scroll detaches it.
			region.addEventListener('scroll', handleScroll, { passive: true });
		}
		loadSettings().catch(() => {
			setupError = 'Could not load setup.';
		});
		return () => {
			window.removeEventListener('online', updateOnline);
			window.removeEventListener('offline', updateOnline);
			region?.removeEventListener('scroll', handleScroll);
			scrollRegion = null;
			generation++;
			submitting = false;
			chatController?.abort();
			mcpController?.abort();
			setupController?.abort();
		};
	});
	onDestroy(() => {
		busyHold?.release();
	});
</script>

<div class="space-y-6">
	<SignalBanner title="Your keys, your session">
		Keys and conversation stay in this page's memory. Requests pass through this application server
		to the selected provider. Nothing is saved by this starter; your provider's own data policy
		still applies.
	</SignalBanner>
	<section aria-label="Assistant access" class="space-y-3 rounded-xl border p-4">
		<label for="assistant-access" class="text-sm font-medium">
			Application access token <span class="font-normal text-muted-foreground">
				(optional with an active sign-in)
			</span>
		</label>
		<Input
			id="assistant-access"
			class="min-h-11"
			type="password"
			autocomplete="off"
			bind:value={accessToken}
			oninput={resetSession}
			disabled={busy || !ready}
		/>
		<div class="flex flex-wrap gap-2">
			<Button class="min-h-11" variant="outline" onclick={loadSettings} disabled={busy || !ready}>
				{loading ? 'Checking setup…' : 'Check setup'}
			</Button><Button class="min-h-11" variant="ghost" onclick={clear} disabled={!ready}>
				Clear keys and conversation
			</Button>
		</div>
		{#if setupError}<p role="alert" class="text-sm text-destructive">{setupError}</p>{/if}
	</section>

	<section aria-labelledby="chat-heading" class="space-y-4">
		<h2 id="chat-heading" class="text-xl font-semibold">AI chat</h2>
		{#if !settings?.ai.enabled}
			<p class="text-sm text-muted-foreground">
				AI chat is disabled or setup has not been loaded. Enable <code>AI_ENABLED</code> and
				configure approved models on the server; see <code>docs/ai-mcp.md</code>.
			</p>
		{:else}
			<form onsubmit={send} class="space-y-3">
				<fieldset disabled={busy || !ready} class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1">
						<label for="chat-provider" class="text-sm font-medium">Provider</label><select
							id="chat-provider"
							class={inputClass}
							bind:value={provider}
							onchange={(event) => {
								resetChat();
								model =
									settings?.ai.providers.find((item) => item.id === event.currentTarget.value)
										?.models[0] ?? '';
							}}
						>
							{#each settings.ai.providers as item (item.id)}<option value={item.id}>
									{item.label}
								</option>{/each}
						</select>
					</div>
					<div class="space-y-1">
						<label for="chat-model" class="text-sm font-medium">Approved model</label><select
							id="chat-model"
							class={inputClass}
							bind:value={model}
							onchange={resetChat}
						>
							{#each availableModels as name (name)}<option value={name}>{name}</option>{/each}
						</select>
					</div>
					<div class="space-y-1 sm:col-span-2">
						<label for="chat-key" class="text-sm font-medium">Your provider API key</label><Input
							id="chat-key"
							class="min-h-11"
							type="password"
							autocomplete="off"
							bind:value={apiKey}
							oninput={resetTranscript}
							required
						/>
					</div>
				</fieldset>
				{#if messages.length}<ol aria-label="Conversation" class="space-y-3">
						{#each messages as message, index (index)}<li class="min-w-0 rounded-lg border p-3">
								<p class="mb-1 text-xs font-semibold text-muted-foreground">
									{message.role === 'user' ? 'You' : 'Assistant'}
								</p>
								<p class="text-sm wrap-anywhere whitespace-pre-wrap">
									{#if message.content}
										{message.content}
									{:else if message.role === 'assistant' && chatBusy && index === messages.length - 1}
										Waiting for response…
									{:else if message.role === 'assistant'}
										No text was returned.
									{/if}
								</p>
							</li>{/each}
					</ol>{/if}
				<div class="space-y-1">
					<label for="chat-prompt" class="text-sm font-medium">Message</label>
					<p id="chat-prompt-hint" class="text-xs text-muted-foreground">
						Press Enter to send. Use Shift+Enter for a new line.
					</p>
					<textarea
						id="chat-prompt"
						class={inputClass}
						rows="4"
						maxlength="8000"
						aria-describedby="chat-prompt-hint"
						bind:value={prompt}
						onkeydown={onPromptKeydown}
						oncompositionstart={() => (composing = true)}
						oncompositionend={() => (composing = false)}
						disabled={busy || !ready}
						required></textarea>
				</div>
				<div class="flex flex-wrap gap-2">
					<Button
						type="submit"
						class="min-h-11"
						disabled={busy || !ready || !apiKey || !model || !prompt.trim()}
					>
						Send message
					</Button>{#if chatBusy}<Button
							type="button"
							class="min-h-11"
							variant="outline"
							onclick={() => chatController?.abort()}
						>
							Stop generation
						</Button>{/if}{#if canRetry && !chatBusy}<Button
							type="button"
							class="min-h-11"
							variant="outline"
							onclick={() => {
								retry().catch(() => undefined);
							}}
						>
							Retry response
						</Button>{/if}
				</div>
				<p role="status" aria-live="polite" class="text-sm text-muted-foreground">
					{chatStatus}
				</p>
				{#if offline}<p role="status" class="text-sm text-muted-foreground">
						You are offline. Your draft stays here; check your connection before sending.
					</p>{/if}
				{#if chatError}<p role="alert" class="text-sm text-destructive">{chatError}</p>{/if}
			</form>
		{/if}
	</section>

	<section aria-labelledby="mcp-heading" class="space-y-4 border-t pt-6">
		<h2 id="mcp-heading" class="text-xl font-semibold">Remote tools</h2>
		<p class="text-sm text-muted-foreground">
			Discover approved tools on demand. The model has no tool access. Review the exact arguments
			before each manual execution.
		</p>
		{#if !settings?.mcp.enabled}
			<p class="text-sm text-muted-foreground">
				Remote tools are disabled or setup has not been loaded. Configure <code>
					MCP_CLIENT_ENABLED
				</code>
				and approved servers; see <code>docs/ai-mcp.md</code>.
			</p>
		{:else}
			<fieldset disabled={busy || !ready || review !== null} class="space-y-3">
				<div class="space-y-1">
					<label for="mcp-alias" class="text-sm font-medium">Configured server</label><select
						id="mcp-alias"
						class={inputClass}
						bind:value={alias}
						onchange={resetServer}
					>
						{#each settings.mcp.servers as server (server.alias)}<option value={server.alias}>
								{server.alias}
							</option>{/each}
					</select>
				</div>
				<div class="space-y-1">
					<label for="mcp-token" class="text-sm font-medium">
						Your server token or API key
					</label><Input
						id="mcp-token"
						class="min-h-11"
						type="password"
						autocomplete="off"
						bind:value={mcpToken}
						oninput={() => {
							tools = [];
							selectedTool = '';
							resetTool();
						}}
					/>
				</div>
				<Button
					class="min-h-11"
					variant="outline"
					onclick={discover}
					disabled={!alias || !mcpToken}
				>
					Discover tools
				</Button>
				{#if tools.length}
					<div class="space-y-1">
						<label for="mcp-tool" class="text-sm font-medium">Allowed tool</label><select
							id="mcp-tool"
							class={inputClass}
							bind:value={selectedTool}
							onchange={resetTool}
						>
							{#each tools as tool (tool.name)}<option value={tool.name}>{tool.name}</option>{/each}
						</select>
					</div>
					{#if currentTool}<details class="rounded-lg border p-3">
							<summary class="cursor-pointer text-sm font-medium">
								Tool description and argument schema
							</summary>
							<p class="mt-2 text-sm break-words whitespace-pre-wrap">{currentTool.description}</p>
							<pre
								class="mt-2 max-h-64 overflow-auto text-xs break-all whitespace-pre-wrap">{JSON.stringify(
									currentTool.inputSchema,
									null,
									2
								)}</pre>
						</details>{/if}
					<div class="space-y-1">
						<label for="mcp-arguments" class="text-sm font-medium">
							Arguments (JSON object)
						</label><textarea
							id="mcp-arguments"
							class={inputClass}
							rows="5"
							maxlength="16000"
							bind:value={argumentsText}></textarea>
					</div>
					<Button class="min-h-11" onclick={reviewCall} disabled={!selectedTool}>
						Review tool call
					</Button>
				{/if}
			</fieldset>
			{#if review}<div
					class="space-y-3 rounded-xl border p-4"
					role="region"
					aria-label="Confirm tool call"
				>
					<h3 class="font-semibold">Confirm this tool call</h3>
					<p class="text-sm break-words">Server: {review.alias} · Tool: {review.tool}</p>
					<pre class="max-h-64 overflow-auto text-xs break-all whitespace-pre-wrap">{JSON.stringify(
							review.arguments,
							null,
							2
						)}</pre>
					<p class="text-sm text-muted-foreground">
						This calls the remote service and may change external data. Approval applies to this
						call only.
					</p>
					<div class="flex flex-wrap gap-2">
						<Button class="min-h-11" onclick={execute}>Confirm and execute once</Button><Button
							class="min-h-11"
							variant="outline"
							onclick={() => (review = null)}
						>
							Cancel review
						</Button>
					</div>
				</div>{/if}
			{#if mcpBusy}<div class="flex flex-wrap items-center gap-3">
					<p role="status" class="text-sm">Waiting for the remote server…</p>
					<Button class="min-h-11" variant="outline" onclick={() => mcpController?.abort()}>
						Stop request
					</Button>
				</div>{/if}
			{#if mcpError}<p role="alert" class="text-sm text-destructive">{mcpError}</p>{/if}
			{#if toolOutput}<div class="space-y-2">
					<h3 class="font-medium">Tool result</h3>
					<p class="text-xs text-muted-foreground">
						Remote output is untrusted data. Review it before using it in another action.
					</p>
					<pre
						class="max-h-96 overflow-auto rounded-lg border p-3 text-xs break-all whitespace-pre-wrap">{toolOutput}</pre>
				</div>{/if}
		{/if}
	</section>
</div>
