import { expect, test, vi } from 'vitest';
import { createConvexTokenFetcher } from '../src/lib/auth-token.ts';

test('uses the matching identity token and supports same-user refresh', async () => {
	const expected = 'https://accounts.google.com|alice';
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const fetcher = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => expected,
		fetchImpl: async (url, init) => {
			calls.push({ url, init });
			const body = JSON.parse(String(init.body)) as { forceRefreshToken: boolean };
			return new Response(
				JSON.stringify({
					idToken: body.forceRefreshToken ? 'alice-refreshed' : 'alice-token',
					tokenIdentifier: expected
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}
	});
	expect(await fetcher()).toBe('alice-token');
	expect(await fetcher({ forceRefreshToken: true })).toBe('alice-refreshed');
	expect(calls).toHaveLength(2);
	expect(calls[0]?.url).toBe('/auth/token');
	expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
		forceRefreshToken: false,
		expectedTokenIdentifier: expected
	});
	expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
		forceRefreshToken: true,
		expectedTokenIdentifier: expected
	});
});

test('A to B account swaps, mismatched snapshots and logout fail closed', async () => {
	let expected: string | null = 'https://accounts.google.com|alice';
	const fetchImpl = vi.fn(
		async () =>
			new Response(
				JSON.stringify({
					idToken: 'bob-token',
					tokenIdentifier: 'https://accounts.google.com|bob'
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			)
	);
	const fetcher = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => expected,
		fetchImpl
	});
	expect(await fetcher()).toBeNull();
	expected = 'https://accounts.google.com|bob';
	fetchImpl.mockImplementationOnce(
		async () => new Response(JSON.stringify({ error: 'session-mismatch' }), { status: 409 })
	);
	expect(await fetcher()).toBeNull();
	expected = null;
	const before = fetchImpl.mock.calls.length;
	expect(await fetcher()).toBeNull();
	expect(fetchImpl.mock.calls.length).toBe(before);
});

test('late stale responses and older concurrent requests never install a token', async () => {
	let expected: string | null = 'https://accounts.google.com|alice';
	let resolveFirst!: (response: Response) => void;
	let resolveSecond!: (response: Response) => void;
	let request = 0;
	const fetcher = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => expected,
		fetchImpl: () => {
			request += 1;
			return new Promise<Response>((resolve) => {
				if (request === 1) resolveFirst = resolve;
				else resolveSecond = resolve;
			});
		}
	});
	const first = fetcher();
	expected = 'https://accounts.google.com|bob';
	const second = fetcher();
	resolveFirst(
		new Response(
			JSON.stringify({
				idToken: 'alice-token',
				tokenIdentifier: 'https://accounts.google.com|alice'
			}),
			{ status: 200 }
		)
	);
	expect(await first).toBeNull();
	resolveSecond(
		new Response(
			JSON.stringify({
				idToken: 'bob-token',
				tokenIdentifier: 'https://accounts.google.com|bob'
			}),
			{ status: 200 }
		)
	);
	expect(await second).toBe('bob-token');

	let resolveLogout!: (response: Response) => void;
	expected = 'https://accounts.google.com|alice';
	const logoutFetcher = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => expected,
		fetchImpl: () =>
			new Promise<Response>((resolve) => {
				resolveLogout = resolve;
			})
	});
	const pending = logoutFetcher();
	expected = null;
	resolveLogout(
		new Response(
			JSON.stringify({
				idToken: 'alice-token',
				tokenIdentifier: 'https://accounts.google.com|alice'
			}),
			{ status: 200 }
		)
	);
	expect(await pending).toBeNull();
});

test('expired, malformed and failed responses fail closed without logging tokens', async () => {
	const expected = 'https://accounts.google.com|alice';
	const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
	const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
	try {
		const expired = createConvexTokenFetcher({
			getExpectedTokenIdentifier: () => expected,
			fetchImpl: () =>
				Promise.resolve(
					new Response(JSON.stringify({ idToken: null, tokenIdentifier: null }), {
						status: 200
					})
				)
		});
		expect(await expired()).toBeNull();
		const malformed = createConvexTokenFetcher({
			getExpectedTokenIdentifier: () => expected,
			fetchImpl: () => Promise.resolve(new Response('not json', { status: 200 }))
		});
		expect(await malformed()).toBeNull();
		const missingIdentity = createConvexTokenFetcher({
			getExpectedTokenIdentifier: () => expected,
			fetchImpl: () =>
				Promise.resolve(new Response(JSON.stringify({ idToken: 'alice-token' }), { status: 200 }))
		});
		expect(await missingIdentity()).toBeNull();
		const emptyToken = createConvexTokenFetcher({
			getExpectedTokenIdentifier: () => expected,
			fetchImpl: () =>
				Promise.resolve(
					new Response(JSON.stringify({ idToken: '', tokenIdentifier: expected }), {
						status: 200
					})
				)
		});
		expect(await emptyToken()).toBeNull();
		expect(log).not.toHaveBeenCalled();
		expect(warn).not.toHaveBeenCalled();
		expect(error).not.toHaveBeenCalled();
	} finally {
		log.mockRestore();
		warn.mockRestore();
		error.mockRestore();
	}
});

test('network errors and timeout aborts return null', async () => {
	const expected = 'https://accounts.google.com|alice';
	const network = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => expected,
		fetchImpl: () => Promise.reject(new Error('offline'))
	});
	expect(await network()).toBeNull();
	const slow = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => expected,
		timeoutMs: 5,
		fetchImpl: (_url, init) =>
			new Promise<Response>((_resolve, reject) => {
				init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
			})
	});
	expect(await slow()).toBeNull();
});
