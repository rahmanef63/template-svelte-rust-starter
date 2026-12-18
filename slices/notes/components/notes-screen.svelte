<script lang="ts">
	import { page } from '$app/state';
	import * as env from '$app/env/public';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Card from '#lib/components/ui/card/index.ts';
	import NotesEditor from './notes-editor.svelte';
</script>

<div class="space-y-5">
	<Card.Root>
		<Card.Header>
			<Card.Title>Private notes</Card.Title>
			<Card.Description>Save a draft, revise it, or remove it from your account.</Card.Description>
		</Card.Header>
		<Card.Content class="space-y-3">
			{#if !page.data.auth.enabled}
				<p class="text-sm text-muted-foreground">
					Sign-in is not configured. Enable sign-in and connect Convex to use this example.
				</p>
			{:else if !page.data.auth.session}
				<p class="text-sm text-muted-foreground">Sign in to open your notes.</p>
				<Button href="/auth/login" class="h-11 px-4" data-sveltekit-reload>Sign in</Button>
			{:else}
				<p class="text-sm text-muted-foreground">
					Signed in{page.data.auth.session.email ? ` as ${page.data.auth.session.email}` : ''}.
				</p>
				<form action="/auth/logout" method="POST">
					<Button type="submit" variant="outline" class="h-11 px-4">Sign out</Button>
				</form>
				{#if !env.PUBLIC_CONVEX_URL}
					<p class="text-sm text-muted-foreground">
						Connect a Convex deployment before saving notes.
					</p>
				{/if}
			{/if}
		</Card.Content>
	</Card.Root>
	{#if page.data.auth.session && env.PUBLIC_CONVEX_URL}
		<NotesEditor />
	{/if}
</div>
