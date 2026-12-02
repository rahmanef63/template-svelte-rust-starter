import { error, json, type RequestEvent } from '@sveltejs/kit';
import { env } from '$env/dynamic/public';
import { noteId, noteInput, notesList } from '$lib/backend';
import { readJsonBody, requireAppOrigin } from '$lib/server/access';
import { requireSession } from '$lib/server/auth/session';
import { fetchBackend } from './client';

export async function handleNotes(event: RequestEvent, id?: string) {
	const method = event.request.method;
	if (method !== 'GET') requireAppOrigin(event.request, env.PUBLIC_SITE_URL);
	const identity = (await requireSession(event)).tokenIdentifier;
	if (id !== undefined && !noteId.safeParse(id).success) error(404, 'Note not found.');
	let body;
	if (method === 'POST' || method === 'PATCH') {
		const input = noteInput.safeParse(await readJsonBody(event.request, 16_384));
		if (!input.success) error(422, 'A note must contain between 1 and 2,000 characters.');
		body = input.data;
	}
	const response = await fetchBackend(id === undefined ? '/notes' : `/notes/${id}`, {
		method,
		identity,
		body
	});
	if (method === 'GET' && response.ok) {
		const notes = notesList.safeParse(await response.json().catch(() => null));
		if (notes.success) return json(notes.data);
		error(502, 'Invalid notes response.');
	}
	await response.body?.cancel();
	if (response.ok) return new Response(null, { status: 204 });
	if (response.status === 404) error(404, 'Note not found.');
	if (response.status === 409) error(409, 'This example allows up to 100 notes per account.');
	error(502, 'The Rust API could not complete the request.');
}
