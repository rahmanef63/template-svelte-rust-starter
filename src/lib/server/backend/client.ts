import { error } from '@sveltejs/kit';
import { env } from '$env/dynamic/private';

const loopback = ['localhost', '127.0.0.1', '[::1]'];

function backendOrigin() {
	if (!env.RUST_API_URL) error(503, 'Set RUST_API_URL to connect the Rust service.');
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
		// Report an invalid setting without exposing the URL.
	}
	error(503, 'The Rust API origin is invalid.');
}

export async function fetchRustHealth() {
	const url = backendOrigin() + '/health';
	try {
		return await fetch(url, {
			headers: { accept: 'application/json' },
			redirect: 'error',
			credentials: 'omit',
			signal: AbortSignal.timeout(5000)
		});
	} catch {
		error(502, 'The Rust API could not be reached.');
	}
}
