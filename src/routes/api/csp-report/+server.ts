import { error } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Browsers post CSP violation reports here. Accept a bounded body, never log its
// contents, and acknowledge without storing user data.
export const POST: RequestHandler = async ({ request }) => {
	const length = request.headers.get('content-length');
	const maxBytes = 16_384;
	if (length && (!/^\d+$/.test(length) || Number(length) > maxBytes))
		error(413, 'The report is too large.');
	const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
	if (!type || !['application/csp-report', 'application/reports+json'].includes(type))
		error(415, 'Send a CSP report.');
	if (!request.body) error(400, 'A report body is required.');
	const reader = request.body.getReader();
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				error(413, 'The report is too large.');
			}
		}
	} finally {
		reader.releaseLock();
	}
	return new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
};
