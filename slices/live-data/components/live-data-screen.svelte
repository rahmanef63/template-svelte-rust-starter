<script lang="ts">
	import { page } from '$app/state';
	import * as Card from '$lib/components/ui/card';
	import { Badge } from '$lib/components/ui/badge';
	import { FeatureGrid, SignalBanner, ViewportSnapSection } from '$lib/components/app-ui';
	import LiveStatus from './live-status.svelte';
	const configured = $derived(page.data.backend.configured);
</script>

<div class="space-y-5">
	{#if configured}
		<SignalBanner title="Rust API configured">
			Check the status below to confirm that your backend is reachable.
		</SignalBanner>
		<FeatureGrid density="comfortable">
			<LiveStatus />
			<Card.Root>
				<Card.Header
					><Card.Title>Runtime behavior</Card.Title><Card.Description
						>SQLite stores data on the Rust server.</Card.Description
					></Card.Header
				>
				<Card.Content class="text-sm leading-6 text-muted-foreground"
					>A fresh clone still builds without credentials. Once linked, the generated API types keep
					the client and backend in sync.</Card.Content
				>
			</Card.Root>
		</FeatureGrid>
	{:else}
		<SignalBanner title="Connect your backend">
			The frontend works without a backend connection. Follow the steps below when you need data
			from the Rust API.
		</SignalBanner>
		<ViewportSnapSection>
			<FeatureGrid density="comfortable">
				<Card.Root>
					<Card.Header>
						<Card.Title class="flex flex-wrap items-center gap-2"
							>Rust API is ready to connect <Badge variant="outline">Not configured</Badge
							></Card.Title
						>
						<Card.Description
							>The frontend builds before you start the Rust server.</Card.Description
						>
					</Card.Header>
					<Card.Content class="space-y-3 text-sm text-muted-foreground">
						<p>
							Run <code class="rounded bg-muted px-1.5 py-0.5">bun run dev:api</code>, then set
							<code>RUST_API_URL</code> on the SvelteKit server.
						</p>
						<p>Use a separate SQLite database for each environment.</p>
					</Card.Content>
				</Card.Root>
				<Card.Root>
					<Card.Header
						><Card.Title>After linking</Card.Title><Card.Description
							>Keep the data boundary typed and server-authorized.</Card.Description
						></Card.Header
					>
					<Card.Content class="text-sm leading-6 text-muted-foreground"
						>Update the shared response schemas when you change the Rust API.</Card.Content
					>
				</Card.Root>
			</FeatureGrid>
		</ViewportSnapSection>
	{/if}
</div>
