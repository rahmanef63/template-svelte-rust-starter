import { z } from 'zod';

export const backendHealth = z.object({
	ok: z.literal(true),
	stack: z.string(),
	version: z.string()
});

export const noteId = z.string().regex(/^[1-9]\d{0,18}$/);
export const noteInput = z.strictObject({
	body: z
		.string()
		.trim()
		.min(1)
		.max(2000)
		.refine((body) => !body.includes('\0'))
});
export const notesList = z.array(z.object({ id: noteId, body: z.string().max(2000) })).max(100);
export type Note = z.infer<typeof notesList>[number];
