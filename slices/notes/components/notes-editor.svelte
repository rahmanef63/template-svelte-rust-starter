<script lang="ts">
	import { beforeNavigate } from '$app/navigation';
	import { onDestroy, onMount } from 'svelte';
	import { useAuth, useConvexClient, useQuery } from 'convex-svelte';
	import { api } from '../../../src/convex/_generated/api';
	import type { Id } from '../../../src/convex/_generated/dataModel';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Card from '#lib/components/ui/card/index.ts';
	import { getPwaGuard } from '#lib/pwa/context.ts';
	import { NOTE_UNSAVED_WARNING, createNotesFlow, initialNotesState } from '../notes-flow';

	const client = useConvexClient();
	const auth = useAuth();
	const notes = useQuery(api.notes.list, () => (auth.isAuthenticated ? {} : 'skip'));
	const noteState = $state(initialNotesState());
	const flow = createNotesFlow({
		state: noteState,
		mutations: {
			create: (body) => client.mutation(api.notes.create, { body }),
			update: (id, body) => client.mutation(api.notes.update, { id: id as Id<'notes'>, body }),
			remove: (id) => client.mutation(api.notes.remove, { id: id as Id<'notes'> })
		},
		confirmDelete: () => window.confirm('Delete this note? This cannot be undone.')
	});
	let editor = $state<HTMLTextAreaElement>();
	const pwaGuard = getPwaGuard();
	const dirtyHold = pwaGuard?.hold('dirty') ?? null;

	$effect(() => {
		dirtyHold?.set(flow.shouldWarnBeforeLeave());
	});
	$effect(() => {
		if (!auth.isLoading && !auth.isAuthenticated) flow.invalidate();
	});
	beforeNavigate(({ cancel }) => {
		if (flow.shouldWarnBeforeLeave() && !window.confirm(NOTE_UNSAVED_WARNING)) cancel();
	});
	onMount(() => {
		const warn = (event: BeforeUnloadEvent) => {
			if (!flow.shouldWarnBeforeLeave()) return;
			event.preventDefault();
			event.returnValue = '';
		};
		window.addEventListener('beforeunload', warn);
		return () => window.removeEventListener('beforeunload', warn);
	});
	onDestroy(() => {
		dirtyHold?.release();
		flow.dispose();
	});

	async function save(event: SubmitEvent) {
		event.preventDefault();
		await flow.save();
	}
	async function removeNote(id: Id<'notes'>) {
		await flow.remove(id);
	}
	function edit(note: { _id: Id<'notes'>; body: string }) {
		if (
			flow.isDirty() &&
			(noteState.editing !== note._id || noteState.body !== note.body) &&
			!window.confirm(NOTE_UNSAVED_WARNING)
		)
			return;
		if (flow.startEdit(note._id, note.body)) editor?.focus();
	}
</script>

{#if auth.isLoading}
	<p role="status" class="text-sm text-muted-foreground">Checking your sign-in…</p>
{:else if !auth.isAuthenticated}
	<div class="space-y-3">
		<p role="alert" class="text-sm text-destructive">
			Your session expired or the backend could not verify it. Sign in again to open your notes.
		</p>
		<Button href="/auth/login" class="h-11 px-4" data-sveltekit-reload>Sign in again</Button>
	</div>
{:else}
	<Card.Root>
		<Card.Header>
			<Card.Title>{noteState.editing ? 'Edit note' : 'New note'}</Card.Title><Card.Description>
				Up to 100 notes, with 2,000 characters each.
			</Card.Description>
		</Card.Header>
		<Card.Content>
			<form class="space-y-3" onsubmit={save}>
				<label for="note-body" class="block text-sm font-medium">Note</label>
				<textarea
					bind:this={editor}
					bind:value={noteState.body}
					id="note-body"
					rows="5"
					maxlength="2000"
					required
					data-pwa-managed
					disabled={noteState.pending}
					class="control-text w-full rounded-lg border bg-background px-3 py-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50"
				></textarea>
				<div class="flex flex-wrap gap-2">
					<Button
						type="submit"
						class="h-11 px-4"
						disabled={noteState.pending || !noteState.body.trim()}
					>
						{noteState.pending ? 'Saving…' : noteState.editing ? 'Save changes' : 'Save note'}
					</Button>
					{#if noteState.editing}<Button
							type="button"
							variant="outline"
							class="h-11 px-4"
							disabled={noteState.pending}
							onclick={() => flow.cancelEdit()}
						>
							Cancel edit
						</Button>{/if}
				</div>
			</form>
			{#if noteState.failure}<p role="alert" class="mt-3 text-sm text-destructive">
					{noteState.failure}
				</p>{/if}
			<p role="status" class="mt-3 text-sm text-muted-foreground">{noteState.message}</p>
		</Card.Content>
	</Card.Root>
	{#if notes.isLoading}
		<p role="status" class="text-sm text-muted-foreground">Loading your notes…</p>
	{:else if notes.error}
		<p role="alert" class="text-sm text-destructive">
			Your notes could not be loaded. Check your connection and sign-in.
		</p>
	{:else if notes.data.length === 0}
		<p class="text-sm text-muted-foreground">You have no notes yet. Save your first draft above.</p>
	{:else}
		<ul class="space-y-3" aria-label="Your notes">
			{#each notes.data as note (note._id)}
				<li class="space-y-3 rounded-xl border bg-card p-4">
					<p class="text-sm wrap-anywhere whitespace-pre-wrap">{note.body}</p>
					<div class="flex flex-wrap gap-2">
						<Button
							type="button"
							variant="outline"
							class="h-11 px-4"
							disabled={noteState.pending}
							onclick={() => edit(note)}
						>
							Edit
						</Button>
						<Button
							type="button"
							variant="destructive"
							class="h-11 px-4"
							disabled={noteState.pending}
							onclick={() => removeNote(note._id)}
						>
							Delete
						</Button>
					</div>
				</li>
			{/each}
		</ul>
	{/if}
{/if}
