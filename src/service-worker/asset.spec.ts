import { afterEach, expect, test, vi } from 'vitest';
import { loadAsset } from './asset';

const origin = 'https://example.test';
const pathname = '/_app/immutable/chunks/a.js';
const url = origin + pathname;
const asset = { action: 'asset', pathname, url, store: true } as const;
const request = new Request(url);
const run = (match: () => Promise<Response | undefined>) =>
	loadAsset(request, asset, match, 'current', origin);
afterEach(() => {
	vi.unstubAllGlobals();
});

test('an existing immutable hit needs no network', async () => {
	const cached = new Response('cached');
	const fetcher = vi.fn();
	vi.stubGlobal('fetch', fetcher);
	expect(await run(async () => cached)).toBe(cached);
	expect(fetcher).not.toHaveBeenCalled();
});

test.each(['read', 'open', 'quota', 'no-store'])(
	'serves the original online asset when cache storage fails or is skipped (%s)',
	async (mode) => {
		const response = new Response('online', {
			headers: {
				'Content-Type': 'text/javascript',
				'Cache-Control': mode === 'no-store' ? 'no-store' : 'public'
			}
		});
		Object.defineProperties(response, { url: { value: url }, type: { value: 'basic' } });
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
		const put = vi.fn(async () => {
			if (mode === 'quota') throw new DOMException('quota', 'QuotaExceededError');
		});
		const open = vi.fn(async () => {
			if (mode === 'open') throw new Error('disabled');
			return { put };
		});
		vi.stubGlobal('caches', { open });
		const delivered = await run(async () => {
			if (mode === 'read') throw new Error('unavailable');
			return undefined;
		});
		expect(delivered).toBe(response);
		expect(await delivered.text()).toBe('online');
		expect(open).toHaveBeenCalledTimes(mode === 'no-store' ? 0 : 1);
		expect(put).toHaveBeenCalledTimes(mode === 'quota' || mode === 'read' ? 1 : 0);
	}
);

test('a real network failure remains visible after a cache miss', async () => {
	vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
	await expect(run(async () => undefined)).rejects.toThrow('offline');
});
