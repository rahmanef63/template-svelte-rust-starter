import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { chromium, expect } from '@playwright/test';

execFileSync('cargo', ['build', '--locked', '--manifest-path', 'backend/Cargo.toml'], {
	stdio: 'inherit'
});

async function pickPort() {
	const server = createServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const { port } = server.address();
	await new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	return port;
}

function start(command, args, env) {
	const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: 'inherit' });
	return { child, closed: once(child, 'close') };
}

async function ready(service, url) {
	for (let attempt = 0; attempt < 100; attempt++) {
		assert.equal(service.child.exitCode, null);
		try {
			const response = await fetch(url, { signal: AbortSignal.timeout(500) });
			const ok = response.ok;
			await response.body?.cancel();
			if (ok) return;
		} catch {
			// Wait for the service to start.
		}
		await setTimeout(100);
	}
	assert.fail('Service did not start: ' + url);
}

const rustPort = await pickPort();
const appPort = await pickPort();
const rustOrigin = `http://127.0.0.1:${rustPort}`;
const appOrigin = `http://127.0.0.1:${appPort}`;
const convexUrl = process.env.STARTER_SMOKE_CONVEX_URL ?? '';
const binary = process.platform === 'win32' ? 'starter-api.exe' : 'starter-api';
const rust = start(join('backend', 'target', 'debug', binary), [], {
	RUST_BIND: `127.0.0.1:${rustPort}`
});
const web = start(process.execPath, ['build'], {
	HOST: '127.0.0.1',
	PORT: String(appPort),
	ORIGIN: appOrigin,
	PUBLIC_SITE_URL: appOrigin,
	PUBLIC_CONVEX_URL: convexUrl,
	PUBLIC_POSTHOG_ENABLED: 'false',
	AUTH_ENABLED: 'false',
	RUST_API_URL: rustOrigin
});
let browser;
try {
	await ready(rust, rustOrigin + '/health');
	await ready(web, appOrigin + '/api/backend/health');
	const upstream = await fetch(rustOrigin + '/health');
	const health = await fetch(appOrigin + '/api/backend/health');
	assert.equal(health.headers.get('cache-control'), 'no-store');
	const actual = await health.json();
	assert.deepEqual(actual, await upstream.json());
	assert.deepEqual(Object.keys(actual).sort(), ['ok', 'stack', 'version']);
	assert.equal(actual.stack, 'Rust + Axum');

	browser = await chromium.launch();
	const page = await browser.newPage();
	await page.goto(appOrigin + '/apps/live-data');
	await expect(page.getByText('Rust + Axum', { exact: true })).toBeVisible();
	if (convexUrl) {
		await expect(page.getByText('Svelte 5 Runes + Bun + Convex', { exact: true })).toBeVisible();
		console.log('Convex realtime and Rust /health both passed on the SvelteKit screen.');
	} else {
		await expect(page.getByText('Convex is ready to link')).toBeVisible();
		console.log('Rust /health and SvelteKit browser status passed with Convex left unlinked.');
	}
} finally {
	await browser?.close();
	for (const service of [web, rust]) service.child.kill('SIGTERM');
	const [, [code, signal]] = await Promise.all([web.closed, rust.closed]);
	if (process.platform !== 'win32') assert.deepEqual([code, signal], [0, null]);
}
