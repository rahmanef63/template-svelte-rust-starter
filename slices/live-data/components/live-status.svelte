<script lang="ts">
	import { onMount } from 'svelte';
	import { backendHealth } from '$lib/backend';
	import * as Card from '$lib/components/ui/card';
	import { Skeleton } from '$lib/components/ui/skeleton';

	let status = $state<{ stack: string; version: string } | null>(null);
	let loading = $state(true);
	async function refresh() {
		loading = true;
		status = null;
		try {
			const response = await fetch('/api/backend/health', { signal: AbortSignal.timeout(6000) });
			if (response.ok) status = backendHealth.parse(await response.json());
		} catch {
			// The status remains unavailable.
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		refresh().catch(() => undefined);
	});
</script>

<Card.Root>
	<Card.Header>
		<Card.Title>Rust connection</Card.Title>
		<Card.Description>Health and SQLite availability</Card.Description>
	</Card.Header>
	<Card.Content>
		{#if loading}
			<div class="space-y-2" role="status" aria-label="Loading backend status">
				<Skeleton class="h-5 w-52" /><Skeleton class="h-4 w-72 max-w-full" />
			</div>
		{:else if status}
			<p class="text-sm font-medium">{status.stack}</p>
			<p class="mt-1 text-xs text-muted-foreground">Backend version {status.version}</p>
		{:else}
			<p role="alert" class="text-sm text-destructive">The Rust API is unavailable.</p>
			<button type="button" class="mt-3 text-sm underline" onclick={refresh}>Retry</button>
		{/if}
	</Card.Content>
</Card.Root>
