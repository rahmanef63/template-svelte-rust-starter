<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { backendHealth } from '#lib/backend.ts';
	import * as Card from '#lib/components/ui/card/index.ts';
	import { Skeleton } from '#lib/components/ui/skeleton/index.ts';

	let status = $state<{ stack: string; version: string } | null>(null);
	let loading = $state(true);
	async function refresh() {
		loading = true;
		status = null;
		try {
			const response = await fetch('/api/backend/health', { signal: AbortSignal.timeout(6000) });
			if (response.ok) status = backendHealth.parse(await response.json());
		} catch {
			// The Rust service remains unavailable.
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		if (page.data.rustConfigured) refresh().catch(() => undefined);
	});
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Rust service</Card.Title>
	</Card.Header>
	<Card.Content>
		{#if !page.data.rustConfigured}
			<p class="text-sm text-muted-foreground">
				Run <code>bun run dev:api</code> and set <code>RUST_API_URL</code> in the SvelteKit server environment
				to connect Axum.
			</p>
		{:else if loading}
			<div class="space-y-2" role="status" aria-label="Loading Rust status">
				<Skeleton class="h-5 w-52" /><Skeleton class="h-4 w-72 max-w-full" />
			</div>
		{:else if status}
			<p class="text-sm font-medium">{status.stack}</p>
			<p class="mt-1 text-xs text-muted-foreground">Service version {status.version}</p>
		{:else}
			<p role="alert" class="text-sm text-destructive">The Rust API is unavailable.</p>
			<button
				type="button"
				class="mt-3 inline-flex min-h-11 items-center rounded-md px-2 text-sm underline underline-offset-4 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
				onclick={refresh}
			>
				Retry
			</button>
		{/if}
	</Card.Content>
</Card.Root>
