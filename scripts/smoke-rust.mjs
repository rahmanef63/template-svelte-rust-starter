import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { EncryptJWT } from 'jose';

execFileSync('cargo', ['build', '--locked', '--manifest-path', 'backend/Cargo.toml'], {
	stdio: 'inherit'
});

async function port() {
	const server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const { port } = server.address();
	await new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	return port;
}

const directory = await mkdtemp(join(tmpdir(), 'svelte-rust-qa-'));
const rustPort = await port();
const appPort = await port();
const rustOrigin = `http://127.0.0.1:${rustPort}`;
const appOrigin = `http://127.0.0.1:${appPort}`;
const token = randomBytes(32).toString('base64url');
const sessionKey = randomBytes(32);

function start(command, args, env) {
	const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: 'inherit' });
	const closed = once(child, 'close');
	return { child, closed };
}

function startBackend() {
	const binary = process.platform === 'win32' ? 'starter-api.exe' : 'starter-api';
	return start(join('backend', 'target', 'debug', binary), [], {
		RUST_BIND: `127.0.0.1:${rustPort}`,
		RUST_DB_PATH: join(directory, 'smoke.sqlite3'),
		RUST_API_TOKEN: token
	});
}

async function stop(process) {
	if (!process) return;
	process.child.kill('SIGTERM');
	await process.closed;
}

async function ready(process, url) {
	for (let attempt = 0; attempt < 100; attempt++) {
		assert.equal(process.child.exitCode, null);
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(500) });
			const ready = response.ok;
			await response.body?.cancel();
			if (ready) return;
		} catch {
			// Allow the test process to open its listening socket.
		}
		await setTimeout(100);
	}
	assert.fail('Fixture did not start: ' + url);
}

async function identity(subject) {
	const expiresAt = Math.floor(Date.now() / 1000) + 600;
	const cookie = await new EncryptJWT({
		subject,
		idToken: 'fixture-id-token',
		idTokenExpiresAt: expiresAt,
		expiresAt
	})
		.setProtectedHeader({ alg: 'dir', enc: 'A256GCM' })
		.setIssuer(appOrigin)
		.setAudience('starter-session')
		.setExpirationTime(expiresAt)
		.encrypt(sessionKey);
	return 'starter-session=' + cookie;
}

function request(path, cookie, { method = 'GET', body, origin = appOrigin } = {}) {
	const headers = { origin };
	if (cookie) headers.cookie = cookie;
	if (body) headers['content-type'] = 'application/json';
	return fetch(appOrigin + path, {
		method,
		headers,
		body: body && JSON.stringify(body),
		signal: AbortSignal.timeout(5000)
	});
}

let rust = startBackend();
let web;
try {
	await ready(rust, rustOrigin + '/health');
	assert.equal((await fetch(rustOrigin + '/notes')).status, 401);
	web = start(process.execPath, ['build'], {
		HOST: '127.0.0.1',
		PORT: String(appPort),
		ORIGIN: appOrigin,
		PUBLIC_SITE_URL: appOrigin,
		PUBLIC_SEO_INDEXABLE: 'false',
		RUST_API_URL: rustOrigin,
		RUST_API_TOKEN: token,
		AUTH_ENABLED: 'true',
		AUTH_PROFILE: 'google-oidc',
		AUTH_CLIENT_ID: 'fixture',
		AUTH_CLIENT_SECRET: 'fixture',
		AUTH_SESSION_SECRET: sessionKey.toString('base64url')
	});
	await ready(web, appOrigin + '/api/backend/health');
	const health = await request('/api/backend/health');
	assert.equal(health.headers.get('cache-control'), 'no-store');
	assert.equal((await health.json()).stack, 'Rust + Axum + SQLite');

	const alice = await identity('alice');
	const bob = await identity('bob');
	assert.equal((await request('/api/notes')).status, 401);
	const draft = { method: 'POST', body: { body: 'SQLite smoke' } };
	assert.equal(
		(await request('/api/notes', alice, { ...draft, origin: 'https://other.example' })).status,
		403
	);
	assert.equal((await request('/api/notes', alice, draft)).status, 204);
	const saved = await request('/api/notes', alice);
	assert.equal(saved.headers.get('cache-control'), 'no-store');
	const [note] = await saved.json();
	assert.equal(note.body, 'SQLite smoke');
	assert.deepEqual(await (await request('/api/notes', bob)).json(), []);
	const path = '/api/notes/' + note.id;
	assert.equal((await request(path, bob, { method: 'DELETE' })).status, 404);

	await stop(rust);
	rust = startBackend();
	await ready(rust, rustOrigin + '/health');
	assert.deepEqual(await (await request('/api/notes', alice)).json(), [note]);
	assert.equal(
		(await request(path, alice, { method: 'PATCH', body: { body: 'Edited' } })).status,
		204
	);
	assert.equal((await request(path, alice, { method: 'DELETE' })).status, 204);
	assert.deepEqual(await (await request('/api/notes', alice)).json(), []);
	console.log(
		'SvelteKit to Rust /health, private notes CRUD, origin and ownership checks, and SQLite persistence passed.'
	);
} finally {
	await Promise.all([stop(web), stop(rust)]);
	await rm(directory, { recursive: true, force: true });
}
