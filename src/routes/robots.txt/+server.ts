import * as env from '$app/env/public';
import { robotsDocument, seoSettings } from '#lib/config/metadata.ts';

export function GET() {
	return new Response(robotsDocument(seoSettings(env)), {
		headers: { 'Content-Type': 'text/plain; charset=utf-8' }
	});
}
