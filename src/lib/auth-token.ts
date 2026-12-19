export interface ConvexTokenFetcherOptions {
	getExpectedTokenIdentifier: () => string | null | undefined;
	fetchImpl?: (input: string, init: RequestInit) => Promise<Response>;
	timeoutMs?: number;
}

function normalizeTokenIdentifier(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const trimmed = value.trim();
	return trimmed.length > 0 && trimmed.length <= 512 ? trimmed : null;
}

function isValidTokenPayload(
	value: unknown
): value is { idToken: string; tokenIdentifier: string } {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const record = value as { idToken?: unknown; tokenIdentifier?: unknown };
	return (
		typeof record.idToken === 'string' &&
		record.idToken.length > 0 &&
		normalizeTokenIdentifier(record.tokenIdentifier) !== null
	);
}

/**
 * Requests a Convex ID token bound to the tab's current expected session
 * identity. Mismatched, expired, logged-out, malformed or late responses fail
 * closed with null so a token for another account is never handed to Convex.
 */
export function createConvexTokenFetcher(
	options: ConvexTokenFetcherOptions
): (input?: { forceRefreshToken?: boolean }) => Promise<string | null> {
	const fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
	const timeoutMs = options.timeoutMs ?? 15_000;
	let sequence = 0;
	return async (input = {}) => {
		const expected = normalizeTokenIdentifier(options.getExpectedTokenIdentifier());
		if (!expected) return null;
		const requestId = ++sequence;
		const controller = new AbortController();
		const timer = timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : undefined;
		try {
			const response = await fetchImpl('/auth/token', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					forceRefreshToken: input.forceRefreshToken === true,
					expectedTokenIdentifier: expected
				}),
				signal: controller.signal
			});
			if (!response.ok) return null;
			const payload: unknown = await response.json();
			if (requestId !== sequence) return null;
			if (normalizeTokenIdentifier(options.getExpectedTokenIdentifier()) !== expected) return null;
			if (!isValidTokenPayload(payload)) return null;
			if (normalizeTokenIdentifier(payload.tokenIdentifier) !== expected) return null;
			return payload.idToken;
		} catch {
			return null;
		} finally {
			if (timer !== undefined) clearTimeout(timer);
		}
	};
}
