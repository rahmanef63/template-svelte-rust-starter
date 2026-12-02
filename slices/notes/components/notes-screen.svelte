<script lang="ts">
	import { page } from '$app/state';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';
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
					Sign-in is not configured. Enable Google sign-in and configure the Rust API to use this
					example.
				</p>
			{:else if !page.data.auth.session}
				<p class="text-sm text-muted-foreground">Sign in with Google to open your notes.</p>
				<Button href="/auth/login" data-sveltekit-reload>Sign in with Google</Button>
			{:else}
				<p class="text-sm text-muted-foreground">
					Signed in{page.data.auth.session.email ? ` as ${page.data.auth.session.email}` : ''}.
				</p>
				<form action="/auth/logout" method="POST">
					<Button type="submit" variant="outline">Sign out</Button>
				</form>
				{#if !page.data.backend.notes}
					<p class="text-sm text-muted-foreground">
						Configure the Rust API and its service token before saving notes.
					</p>
				{/if}
			{/if}
		</Card.Content>
	</Card.Root>
	{#if page.data.auth.session && page.data.backend.notes}
		<NotesEditor />
	{/if}
</div>
