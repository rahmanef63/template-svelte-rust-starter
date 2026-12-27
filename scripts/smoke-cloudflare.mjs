import { writeFileSync, unlinkSync } from 'node:fs';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout } from 'node:timers/promises';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const port = 4201;
const origin = `http://localhost:${port}`;
const vars = '.dev.vars.starter-smoke';
const health = { ok: true, stack: 'Rust + Axum', version: '1.0.0' };
const received = [];
let redirect = false;
const upstream = createServer((req, res) => {
	received.push(req.url);
	if (req.url !== '/health') return res.writeHead(404).end();
	if (redirect) return res.writeHead(302, { location: '/unexpected' }).end();
	res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(health));
});
upstream.listen(0, '127.0.0.1');
await once(upstream, 'listening');
upstream.unref();
writeFileSync(
	vars,
	[
		'PUBLIC_SITE_URL=' + origin,
		'PUBLIC_SEO_INDEXABLE=false',
		'PUBLIC_CONVEX_URL=',
		'RUST_API_URL=http://127.0.0.1:' + upstream.address().port,
		'AUTH_ENABLED=true',
		'AUTH_PROFILE=better-auth',
		'AUTH_CLIENT_ID=smoke.apps.googleusercontent.com',
		'AUTH_CLIENT_SECRET=fixture-only',
		'AUTH_SESSION_SECRET=' + randomBytes(32).toString('base64url'),
		'AI_ENABLED=false',
		'MCP_CLIENT_ENABLED=false',
		'MCP_SERVER_ENABLED=false'
	].join('\n'),
	{ flag: 'wx', mode: 0o600 }
);
process.on('exit', () => unlinkSync(vars));
const child = spawn(
	process.execPath,
	[
		'node_modules/vite/bin/vite.js',
		'preview',
		'--mode',
		'starter-smoke',
		'--host',
		'localhost',
		'--strictPort',
		'--port',
		String(port)
	],
	{
		stdio: ['ignore', 'inherit', 'inherit'],
		env: {
			...process.env,
			DEPLOY_TARGET: 'cloudflare',
			CLOUDFLARE_VITE_FORCE_LOCAL: 'true',
			CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false'
		}
	}
);
const closed = once(child, 'close');
function request(path, options) {
	return fetch(origin + path, {
		redirect: 'manual',
		signal: AbortSignal.timeout(5_000),
		...options
	});
}
try {
	let ready = false;
	for (let attempt = 0; attempt < 100; attempt++) {
		assert.equal(child.exitCode, null, 'The Worker exited before startup.');
		try {
			ready = (await fetch(origin, { signal: AbortSignal.timeout(500) })).ok;
		} catch {
			// The local Worker is still starting.
		}
		if (ready) break;
		await setTimeout(200);
	}
	assert.ok(ready, 'The Worker did not start.');
	for (const path of ['/', '/apps/dashboard', '/apps/notes', '/apps/assistant']) {
		const response = await request(path);
		assert.equal(response.status, 200, path);
		assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
		const html = await response.text();
		assert.match(html, /noindex,nofollow/, path);
		if (path === '/') {
			const asset = html.match(/(_app\/immutable\/[^"'\s<>]+\.js)/)?.[1];
			assert.ok(asset);
			assert.match((await request('/' + asset)).headers.get('content-type') ?? '', /javascript/);
		}
	}
	const proxy = await request('/api/backend/health');
	assert.equal(proxy.status, 200);
	assert.deepEqual(await proxy.json(), health);
	assert.match(proxy.headers.get('cache-control') ?? '', /no-store/);
	redirect = true;
	const rejected = await request('/api/backend/health');
	assert.equal(rejected.status, 502);
	await rejected.arrayBuffer();
	assert.deepEqual(received, ['/health', '/health'], 'Worker must never follow a Rust redirect');
	const login = await request('/auth/login');
	assert.equal(login.status, 303);
	const google = new URL(login.headers.get('location'));
	assert.equal(google.origin, 'https://accounts.google.com');
	assert.equal(google.searchParams.get('redirect_uri'), origin + '/api/auth/callback/google');
	assert.equal(google.searchParams.get('code_challenge_method'), 'S256');
	assert.ok(google.searchParams.get('state'));
	assert.match(login.headers.get('set-cookie') ?? '', /HttpOnly/i);
	assert.equal((await request('/auth/callback')).status, 404);
	assert.equal((await request('/api/auth/get-access-token')).status, 404);
	assert.equal((await request('/api/auth/update-user')).status, 404);
	assert.equal(
		(
			await request('/api/auth/update-user', {
				method: 'POST',
				headers: { origin, 'content-type': 'application/json' },
				body: '{}'
			})
		).status,
		404
	);
	const callback = await request('/api/auth/callback/google?code=fixture&state=invalid');
	assert.equal(callback.status, 302);
	assert.match(callback.headers.get('location') ?? '', /error=/);
	const token = await request('/auth/token', {
		method: 'POST',
		headers: { origin, 'content-type': 'application/json' },
		body: '{}'
	});
	assert.equal(token.status, 200);
	assert.deepEqual(await token.json(), { idToken: null, tokenIdentifier: null });
	const ai = await request('/api/ai/config');
	assert.deepEqual(await ai.json(), {
		ai: { enabled: false, providers: [] },
		mcp: { enabled: false, servers: [] }
	});
	assert.equal(ai.headers.get('cache-control'), 'no-store');
	console.log(
		'Cloudflare Worker SSR, assets, runtime bindings, auth isolation and disabled AI/MCP passed.'
	);
} finally {
	upstream.close();
	child.kill('SIGTERM');
	await closed;
}
