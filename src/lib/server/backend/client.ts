import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';

const loopback = ['localhost', '127.0.0.1', '[::1]'];
const tokenFormat = /^[A-Za-z0-9_-]{43}$/;

export function backendAvailability() {
	return {
		configured: Boolean(env.RUST_API_URL),
		notes: Boolean(env.RUST_API_URL && tokenFormat.test(env.RUST_API_TOKEN ?? ''))
	};
}

function backendOrigin() {
	if (!env.RUST_API_URL) error(503, 'Set the Rust API origin before using this feature.');
	try {
		const url = new URL(env.RUST_API_URL);
		if (
			(url.protocol === 'https:' ||
				(url.protocol === 'http:' && loopback.includes(url.hostname))) &&
			!url.username &&
			!url.password &&
			url.pathname === '/' &&
			!url.search &&
			!url.hash
		)
			return url.origin;
	} catch {
		// Report a stable configuration error without exposing the URL.
	}
	error(503, 'The Rust API origin is invalid.');
}

export async function fetchBackend(
	path: '/health' | '/notes' | `/notes/${string}`,
	{ method = 'GET', identity, body }: { method?: string; identity?: string; body?: object } = {}
) {
	const url = backendOrigin() + path;
	const headers = new Headers({ accept: 'application/json' });
	if (identity) {
		const token = env.RUST_API_TOKEN;
		if (!token || !tokenFormat.test(token)) error(503, 'Private notes are not configured.');
		headers.set('authorization', 'Bearer ' + token);
		headers.set('x-starter-identity', Buffer.from(identity, 'utf8').toString('base64url'));
	}
	if (body) headers.set('content-type', 'application/json');
	try {
		return await fetch(url, {
			method,
			headers,
			body: body && JSON.stringify(body),
			redirect: 'error',
			credentials: 'omit',
			signal: AbortSignal.timeout(5000)
		});
	} catch {
		error(502, 'The Rust API could not be reached.');
	}
}
