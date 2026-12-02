<script lang="ts">
	import { onMount } from 'svelte';
	import { notesList, type Note } from '$lib/backend';
	import { Button } from '$lib/components/ui/button';
	import * as Card from '$lib/components/ui/card';

	let notes = $state<Note[]>([]);
	let loading = $state(true);
	let loadFailed = $state(false);
	let signedOut = $state(false);

	async function refresh() {
		loading = true;
		loadFailed = false;
		try {
			const response = await fetch('/api/notes', { signal: AbortSignal.timeout(6000) });
			if (response.status === 401) {
				signedOut = true;
				notes = [];
				return;
			}
			if (!response.ok) throw new Error('Notes unavailable.');
			notes = notesList.parse(await response.json());
		} catch {
			loadFailed = true;
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		refresh().catch(() => undefined);
	});
	let body = $state('');
	let editing = $state<string | null>(null);
	let pending = $state(false);
	let failure = $state('');
	let message = $state('');
	let editor = $state<HTMLTextAreaElement>();

	function reset() {
		body = '';
		editing = null;
	}
	async function change(method: 'POST' | 'PATCH' | 'DELETE', id?: string) {
		const response = await fetch(id ? `/api/notes/${id}` : '/api/notes', {
			method,
			...(method !== 'DELETE'
				? { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ body }) }
				: {}),
			signal: AbortSignal.timeout(6000)
		});
		if (response.status === 401) {
			signedOut = true;
			notes = [];
		}
		if (response.status === 409)
			throw new Error('This example allows up to 100 notes per account.');
		if (!response.ok)
			throw new Error('The note could not be changed. Check your connection and try again.');
		await refresh();
	}
	async function save(event: SubmitEvent) {
		event.preventDefault();
		if (pending) return;
		pending = true;
		failure = '';
		message = '';
		try {
			await change(editing ? 'PATCH' : 'POST', editing ?? undefined);
			reset();
			message = 'Note saved.';
		} catch (cause) {
			failure = cause instanceof Error ? cause.message : 'The request failed.';
		} finally {
			pending = false;
		}
	}
	async function remove(id: string) {
		if (pending || !window.confirm('Delete this note? This cannot be undone.')) return;
		pending = true;
		failure = '';
		message = '';
		try {
			await change('DELETE', id);
			if (editing === id) reset();
			message = 'Note deleted.';
		} catch (cause) {
			failure = cause instanceof Error ? cause.message : 'The request failed.';
		} finally {
			pending = false;
		}
	}
</script>

{#if signedOut}
	<div class="space-y-3">
		<p role="alert" class="text-sm text-destructive">
			Your session expired or the backend could not verify it. Sign in again to open your notes.
		</p>
		<Button href="/auth/login" data-sveltekit-reload>Sign in again</Button>
	</div>
{:else}
	<Card.Root>
		<Card.Header
			><Card.Title>{editing ? 'Edit note' : 'New note'}</Card.Title><Card.Description
				>Up to 100 notes, with 2,000 characters each.</Card.Description
			></Card.Header
		>
		<Card.Content>
			<form class="space-y-3" onsubmit={save}>
				<label for="note-body" class="block text-sm font-medium">Note</label>
				<textarea
					bind:this={editor}
					bind:value={body}
					id="note-body"
					rows="5"
					maxlength="2000"
					required
					disabled={pending}
					class="w-full rounded-lg border bg-background px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
				></textarea>
				<div class="flex flex-wrap gap-2">
					<Button type="submit" disabled={pending || !body.trim()}
						>{pending ? 'Saving…' : editing ? 'Save changes' : 'Save note'}</Button
					>
					{#if editing}<Button type="button" variant="outline" disabled={pending} onclick={reset}
							>Cancel edit</Button
						>{/if}
				</div>
			</form>
			{#if failure}<p role="alert" class="mt-3 text-sm text-destructive">{failure}</p>{/if}
			<p role="status" class="mt-3 text-sm text-muted-foreground">{message}</p>
		</Card.Content>
	</Card.Root>
	{#if loading}
		<p role="status" class="text-sm text-muted-foreground">Loading your notes…</p>
	{:else if loadFailed}
		<p role="alert" class="text-sm text-destructive">
			Your notes could not be loaded. Check your connection and sign-in.
		</p>
	{:else if notes.length === 0}
		<p class="text-sm text-muted-foreground">You have no notes yet. Save your first draft above.</p>
	{:else}
		<ul class="space-y-3" aria-label="Your notes">
			{#each notes as note (note.id)}
				<li class="space-y-3 rounded-xl border bg-card p-4">
					<p class="text-sm wrap-anywhere whitespace-pre-wrap">{note.body}</p>
					<div class="flex gap-2">
						<Button
							type="button"
							variant="outline"
							disabled={pending}
							onclick={() => {
								editing = note.id;
								body = note.body;
								failure = '';
								message = '';
								editor?.focus();
							}}>Edit</Button
						>
						<Button
							type="button"
							variant="destructive"
							disabled={pending}
							onclick={() => remove(note.id)}>Delete</Button
						>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
{/if}
