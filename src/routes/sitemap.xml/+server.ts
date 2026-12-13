import * as env from '$app/env/public';
import { seoSettings, sitemapDocument } from '#lib/config/metadata.ts';

export function GET() {
	return new Response(sitemapDocument(seoSettings(env)), {
		headers: { 'Content-Type': 'application/xml; charset=utf-8' }
	});
}
