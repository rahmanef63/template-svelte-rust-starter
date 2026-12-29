import { shouldStoreAssetResponse, type RequestClassification } from './policy';

// Runtime caching is best effort. The install step still requires a complete, verified precache.
export async function loadAsset(
	request: Request,
	asset: Extract<RequestClassification, { action: 'asset' }>,
	match: (url: string) => Promise<Response | undefined>,
	cacheName: string,
	origin: string
): Promise<Response> {
	const cached = await match(asset.url).catch(() => undefined);
	if (cached) return cached;
	const response = await fetch(request);
	if (shouldStoreAssetResponse(asset, response, { origin })) {
		try {
			const cache = await caches.open(cacheName);
			await cache.put(asset.url, response.clone());
		} catch {
			// Storage may be disabled or full. Deliver the online response unchanged.
		}
	}
	return response;
}
