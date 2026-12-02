import { handleNotes } from '$lib/server/backend/notes';
import type { RequestHandler } from './$types';

export const PATCH: RequestHandler = (event) => handleNotes(event, event.params.id);
export const DELETE: RequestHandler = (event) => handleNotes(event, event.params.id);
