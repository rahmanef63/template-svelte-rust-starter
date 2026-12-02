import { handleNotes } from '$lib/server/backend/notes';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = (event) => handleNotes(event);
export const POST: RequestHandler = (event) => handleNotes(event);
