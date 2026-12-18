<script lang="ts">
	import type { Snippet } from 'svelte';
	import LoaderCircle from '@lucide/svelte/icons/loader-circle';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Skeleton } from '#lib/components/ui/skeleton/index.ts';
	import {
		DEFAULT_RETRY_LABEL,
		resolveSkeletonMinHeight,
		skeletonPanelBusy,
		skeletonRowIndexes,
		skeletonStatusLabel,
		type SkeletonPanelState
	} from './skeleton-panel.ts';

	type Props = {
		/** Controlled by the caller. Keep a visible loading/empty/error/success state. */
		state?: SkeletonPanelState;
		/** Accessible live-region label announced while loading. */
		label?: string;
		/** Reserved CSS min-height that prevents layout shift between states. */
		minHeight?: string;
		rows?: number;
		title?: string;
		description?: string;
		retryLabel?: string;
		/** Runs when the retry button is pressed. The caller owns the next state. */
		onRetry?: () => void | Promise<void>;
		loading?: Snippet;
		empty?: Snippet;
		error?: Snippet;
		success?: Snippet;
		children?: Snippet;
	};

	let {
		state: panelState = 'loading',
		label,
		minHeight,
		rows,
		title,
		description,
		retryLabel = DEFAULT_RETRY_LABEL,
		onRetry,
		loading,
		empty,
		error,
		success,
		children
	}: Props = $props();

	let retrying = $state(false);
	const busy = $derived(skeletonPanelBusy(panelState));
	const minHeightCss = $derived(resolveSkeletonMinHeight(minHeight));
	const rowIndexes = $derived(skeletonRowIndexes(rows));
	const statusLabel = $derived(skeletonStatusLabel(label));

	async function runRetry(): Promise<void> {
		if (!onRetry || retrying) return;
		retrying = true;
		try {
			await onRetry();
		} catch {
			// The caller owns error state; a rejected retry keeps the panel actionable.
		} finally {
			retrying = false;
		}
	}

	function handleRetry() {
		runRetry().catch(() => {
			// runRetry already contains failures; guard unexpected rejections.
		});
	}
</script>

<div
	class="starter-skeleton-panel rounded-xl border border-border bg-card p-4 sm:p-5"
	style:min-height={minHeightCss}
	data-slot="starter-skeleton-panel"
	data-state={panelState}
	aria-busy={busy}
>
	{#if panelState === 'loading'}
		<div role="status" aria-live="polite" class="space-y-4">
			<span class="sr-only">{statusLabel}</span>
			{#if loading}
				{@render loading()}
			{:else}
				<div aria-hidden="true" class="space-y-4">
					<Skeleton class="h-5 w-1/3" />
					{#each rowIndexes as index (index)}
						<div class="space-y-2 border-b border-border pb-4 last:border-b-0 last:pb-0">
							<Skeleton class="h-4 w-2/3" />
							<Skeleton class="h-4 w-full" />
						</div>
					{/each}
				</div>
			{/if}
		</div>
	{:else if panelState === 'empty'}
		{#if empty}
			{@render empty()}
		{:else}
			<div class="space-y-1.5">
				{#if title}<p class="text-sm font-semibold break-words">{title}</p>{/if}
				{#if description}
					<p class="text-sm leading-relaxed text-pretty break-words text-muted-foreground">
						{description}
					</p>
				{/if}
			</div>
		{/if}
	{:else if panelState === 'error'}
		<div role="alert" class="flex flex-col items-start gap-3">
			{#if error}
				{@render error()}
			{:else}
				<div class="space-y-1.5">
					{#if title}<p class="text-sm font-semibold break-words">{title}</p>{/if}
					{#if description}
						<p class="text-sm leading-relaxed text-pretty break-words text-muted-foreground">
							{description}
						</p>
					{/if}
				</div>
				{#if onRetry}
					<Button
						type="button"
						variant="outline"
						size="lg"
						class="h-11"
						disabled={retrying}
						onclick={handleRetry}
					>
						{#if retrying}
							<LoaderCircle
								class="size-4 motion-safe:animate-spin motion-reduce:animate-none"
								aria-hidden="true"
							/>
						{/if}
						{retryLabel}
					</Button>
				{/if}
			{/if}
		</div>
	{:else if success}
		{@render success()}
	{:else if children}
		{@render children()}
	{:else}
		<div class="space-y-1.5">
			{#if title}<p class="text-sm font-semibold break-words">{title}</p>{/if}
			{#if description}
				<p class="text-sm leading-relaxed text-pretty break-words text-muted-foreground">
					{description}
				</p>
			{/if}
		</div>
	{/if}
</div>

<style>
	.starter-skeleton-panel {
		width: 100%;
		min-width: 0;
	}

	@media (prefers-reduced-motion: reduce) {
		.starter-skeleton-panel :global([data-slot='skeleton']) {
			animation: none;
		}
	}
</style>
