import { createLocalQuotaAdapter } from './local';
import { QuotaUnavailableError, type QuotaAdapter } from './quota';

/** Resolve a shared adapter during request handling, or return undefined when unconfigured. */
export type QuotaAdapterProvider = () =>
	QuotaAdapter | undefined | Promise<QuotaAdapter | undefined>;

/**
 * Process-wide quota binding. Products inject a ready shared adapter (or a provider
 * that returns one) at server startup; the starter ships no production shared adapter.
 */
export type QuotaLimiterBinding =
	| { readonly mode: 'local' }
	| { readonly mode: 'shared'; readonly adapter: QuotaAdapter }
	| { readonly mode: 'shared'; readonly provider: QuotaAdapterProvider };

let localAdapter = createLocalQuotaAdapter();
let binding: QuotaLimiterBinding | undefined;

export function configureQuotaLimiter(next: QuotaLimiterBinding | undefined): void {
	binding = next;
}

/** Clear the injected binding and reset process-local counters; intended for tests. */
export function resetQuotaLimiter(): void {
	binding = undefined;
	localAdapter = createLocalQuotaAdapter();
}

function isQuotaAdapter(value: unknown): value is QuotaAdapter {
	return (
		typeof value === 'object' &&
		value !== null &&
		typeof (value as { consume?: unknown }).consume === 'function'
	);
}

async function resolveSharedAdapter(
	current: QuotaLimiterBinding | undefined
): Promise<QuotaAdapter> {
	if (!current || current.mode !== 'shared')
		throw new QuotaUnavailableError('Shared quota limiter is not configured.');
	let candidate: unknown;
	if ('adapter' in current) candidate = current.adapter;
	else if (typeof current.provider === 'function') {
		try {
			candidate = await current.provider();
		} catch {
			throw new QuotaUnavailableError('Shared quota limiter provider failed.');
		}
	}
	if (!isQuotaAdapter(candidate))
		throw new QuotaUnavailableError('Shared quota limiter is not configured.');
	return candidate;
}

/**
 * Resolve the active adapter for an optional requested mode. Shared mode never falls back
 * to local: a missing, failing or invalid shared configuration throws QuotaUnavailableError.
 */
export async function resolveQuotaAdapter(requestedMode?: string): Promise<QuotaAdapter> {
	const mode = requestedMode?.trim();
	if (mode && mode !== 'local' && mode !== 'shared')
		throw new QuotaUnavailableError('Quota limiter mode is invalid.');
	const effective = mode || binding?.mode || 'local';
	if (effective === 'shared') return resolveSharedAdapter(binding);
	return localAdapter;
}
