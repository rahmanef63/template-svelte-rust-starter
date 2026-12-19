import { gzipSync } from 'node:zlib';
import { readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';

const client = 'build/client/_app/immutable';
const compressed = readdirSync(client, { recursive: true })
	.filter((path) => path.endsWith('.js'))
	.reduce((sum, path) => sum + gzipSync(readFileSync(join(client, path))).length, 0);
assert.ok(
	compressed > 0 && compressed <= 1024 * 1024,
	'Compressed JS across all routes exceeds 1 MiB: ' + compressed
);
console.log('All client JS (gzip bytes)', compressed);

const tagAttribute = (tag, name) => tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i'))?.[1];
const canonicalHrefs = (html) =>
	[...html.matchAll(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi)].map((match) =>
		tagAttribute(match[0], 'href')
	);
const ogUrlContents = (html) =>
	[...html.matchAll(/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/gi)].map((match) =>
		tagAttribute(match[0], 'content')
	);
const robotsMeta = (html) => {
	const tag = html.match(/<meta\b[^>]*\bname=["']robots["'][^>]*>/i)?.[0];
	assert.ok(tag, 'Missing robots meta tag');
	const content = tagAttribute(tag, 'content');
	assert.ok(content !== undefined, 'Missing robots meta content');
	return content;
};
const assertNoCanonical = (html, label) => {
	assert.deepEqual(canonicalHrefs(html), [], `${label} must not emit a canonical link`);
	assert.deepEqual(ogUrlContents(html), [], `${label} must not emit og:url`);
};
const assertSingleCanonical = (html, expected, label) => {
	assert.equal(expected.includes('?'), false, `${label}: canonical must not contain a query`);
	assert.equal(expected.includes('#'), false, `${label}: canonical must not contain a hash`);
	assert.deepEqual(canonicalHrefs(html), [expected], `${label}: exactly one canonical`);
	assert.deepEqual(ogUrlContents(html), [expected], `${label}: exactly one og:url`);
};

async function pickPort() {
	const server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	await new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	assert.ok(port > 0, 'Could not allocate a loopback port');
	return port;
}

async function withServer({ port, origin, siteUrl, indexable }, callback) {
	const child = spawn(process.execPath, ['build'], {
		stdio: ['ignore', 'inherit', 'inherit'],
		env: {
			...process.env,
			HOST: '127.0.0.1',
			PORT: String(port),
			ORIGIN: origin,
			PUBLIC_SITE_URL: siteUrl,
			PUBLIC_SEO_INDEXABLE: indexable ? 'true' : 'false',
			PUBLIC_CONVEX_URL: '',
			RUST_API_URL: '',
			AUTH_ENABLED: 'false',
			AI_ENABLED: 'false',
			MCP_CLIENT_ENABLED: 'false',
			MCP_SERVER_ENABLED: 'false'
		}
	});
	const closed = once(child, 'close');
	try {
		let ready = false;
		for (let attempt = 0; attempt < 50; attempt++) {
			assert.equal(child.exitCode, null, 'Node server exited before becoming ready');
			try {
				ready = (await fetch(origin, { signal: AbortSignal.timeout(1000) })).ok;
			} catch {
				/* Wait for startup. */
			}
			if (ready) break;
			await setTimeout(200);
		}
		assert.ok(ready, 'Node server did not start');
		await callback(origin);
	} finally {
		child.kill('SIGTERM');
		await closed;
	}
}

const previewPort = 4199;
const previewOrigin = `http://127.0.0.1:${previewPort}`;
await withServer(
	{ port: previewPort, origin: previewOrigin, siteUrl: previewOrigin, indexable: false },
	async (origin) => {
		for (const path of ['/', '/guide', '/apps/dashboard', '/apps/notes', '/apps/assistant']) {
			const response = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5000) });
			assert.equal(response.status, 200, path);
			assert.match(
				response.headers.get('cache-control') ?? '',
				path === '/' || path === '/guide' ? /public/ : /private, no-store/
			);

			const html = await response.text();
			assert.equal(robotsMeta(html), 'noindex,nofollow', `${path} preview robots`);
			assertNoCanonical(html, `${path} preview`);
			if (path === '/') {
				const asset = html.match(/(_app\/immutable\/[^"'\s<>]+\.js)/)?.[1];
				assert.ok(asset, 'HTML must reference the client entry');
				const script = await fetch(`${origin}/${asset}`, { signal: AbortSignal.timeout(5000) });
				assert.equal(script.status, 200);
				assert.match(script.headers.get('content-type') ?? '', /javascript/);
			}
		}
		for (const path of ['/apps/missing', '/missing-route']) {
			const missing = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5000) });
			assert.equal(missing.status, 404, path);
			const html = await missing.text();
			assert.equal(robotsMeta(html), 'noindex,nofollow', `${path} preview robots`);
			assertNoCanonical(html, `${path} preview 404`);
		}
		assert.equal((await fetch(origin + '/api/backend/health')).status, 503);
		const config = await fetch(`${origin}/api/ai/config`, { signal: AbortSignal.timeout(5000) });
		assert.deepEqual(await config.json(), {
			ai: { enabled: false, providers: [] },
			mcp: { enabled: false, servers: [] }
		});
		assert.equal(config.headers.get('cache-control'), 'no-store');
	}
);

const productionOrigin = 'https://prod.example';
const productionPort = await pickPort();
const productionLocal = `http://127.0.0.1:${productionPort}`;
await withServer(
	{
		port: productionPort,
		origin: productionLocal,
		siteUrl: productionOrigin,
		indexable: true
	},
	async (origin) => {
		for (const path of ['/', '/guide']) {
			for (const requestPath of [path, `${path}?utm_source=smoke#section`]) {
				const response = await fetch(`${origin}${requestPath}`, {
					signal: AbortSignal.timeout(5000)
				});
				assert.equal(response.status, 200, requestPath);
				assert.match(response.headers.get('cache-control') ?? '', /(?:^|,\s*)public\b/);
				const html = await response.text();
				assert.equal(robotsMeta(html), 'index,follow', `${requestPath} production robots`);
				assertSingleCanonical(html, `${productionOrigin}${path}`, `${requestPath} production`);
			}
		}
		const dashboard = await fetch(`${origin}/apps/dashboard`, {
			signal: AbortSignal.timeout(5000)
		});
		assert.equal(dashboard.status, 200);
		assert.match(dashboard.headers.get('cache-control') ?? '', /private, no-store/);
		const dashboardHtml = await dashboard.text();
		assert.equal(robotsMeta(dashboardHtml), 'noindex,nofollow', 'private production robots');
		assertNoCanonical(dashboardHtml, '/apps/dashboard production private');
		for (const path of ['/apps/missing', '/missing-route']) {
			const missing = await fetch(`${origin}${path}`, { signal: AbortSignal.timeout(5000) });
			assert.equal(missing.status, 404, path);
			const html = await missing.text();
			assert.equal(robotsMeta(html), 'noindex,nofollow', `${path} production 404 robots`);
			assertNoCanonical(html, `${path} production 404`);
		}
		const robots = await (
			await fetch(`${origin}/robots.txt`, { signal: AbortSignal.timeout(5000) })
		).text();
		assert.match(robots, /Sitemap: https:\/\/prod\.example\/sitemap\.xml/);
		const sitemap = await (
			await fetch(`${origin}/sitemap.xml`, { signal: AbortSignal.timeout(5000) })
		).text();
		assert.ok(sitemap.includes('<loc>https://prod.example/</loc>'));
		assert.ok(sitemap.includes('<loc>https://prod.example/guide</loc>'));
		assert.ok(!sitemap.includes('/apps/'));
	}
);

console.log(
	'Standalone Node routes, private-cache headers, preview/production canonical+og:url SSR matrix and disabled capabilities passed.'
);
