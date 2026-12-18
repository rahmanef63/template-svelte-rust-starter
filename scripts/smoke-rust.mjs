import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export function resolveConvexUrl(value = process.env.STARTER_SMOKE_CONVEX_URL) {
	return value ?? '';
}

export function buildRustBinary({
	manifestPath = join('backend', 'Cargo.toml'),
	targetName = 'starter-api',
	env = process.env,
	cwd = process.cwd()
} = {}) {
	let stdout;
	try {
		stdout = execFileSync(
			'cargo',
			['build', '--locked', '--manifest-path', manifestPath, '--message-format=json'],
			{
				cwd,
				env,
				encoding: 'utf8',
				maxBuffer: 64 * 1024 * 1024,
				stdio: ['ignore', 'pipe', 'inherit']
			}
		);
	} catch (error) {
		const output = typeof error.stdout === 'string' ? error.stdout : String(error.stdout ?? '');
		for (const line of output.split(/\r?\n/)) {
			if (!line.trim()) continue;
			try {
				const message = JSON.parse(line);
				if (message.reason === 'compiler-message' && message.message?.rendered) {
					process.stderr.write(message.message.rendered);
				}
			} catch {
				// Ignore non-JSON output when rendering build diagnostics.
			}
		}
		throw error;
	}
	let executable = '';
	for (const line of stdout.split(/\r?\n/)) {
		if (!line.trim()) continue;
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			continue;
		}
		if (message.reason === 'compiler-message' && message.message?.rendered) {
			process.stderr.write(message.message.rendered);
			continue;
		}
		if (message.reason !== 'compiler-artifact') continue;
		if (message.target?.name !== targetName || !message.executable) continue;
		executable = message.executable;
	}
	if (!executable) {
		throw new Error(`cargo build did not report an executable artifact for "${targetName}".`);
	}
	return executable;
}

export async function pickPort() {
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

async function stopService(service) {
	if (!service) return;
	const { child, closed } = service;
	if (child.exitCode === null && child.signalCode === null) {
		child.kill('SIGTERM');
		const forceKill = globalThis.setTimeout(() => {
			if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
		}, 5000);
		try {
			await closed;
		} finally {
			globalThis.clearTimeout(forceKill);
		}
	}
	if (process.platform !== 'win32') {
		assert.deepEqual([child.exitCode, child.signalCode], [0, null]);
	}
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

async function main() {
	const convexUrl = resolveConvexUrl(process.env.STARTER_SMOKE_CONVEX_URL);
	const binary = buildRustBinary();
	const rustPort = await pickPort();
	const appPort = await pickPort();
	const rustOrigin = `http://127.0.0.1:${rustPort}`;
	const appOrigin = `http://127.0.0.1:${appPort}`;
	let rust;
	let web;
	let browser;
	let primaryError;
	try {
		rust = start(binary, [], {
			RUST_BIND: `127.0.0.1:${rustPort}`
		});
		web = start(process.execPath, ['build'], {
			HOST: '127.0.0.1',
			PORT: String(appPort),
			ORIGIN: appOrigin,
			PUBLIC_SITE_URL: appOrigin,
			PUBLIC_CONVEX_URL: convexUrl,
			PUBLIC_POSTHOG_ENABLED: 'false',
			AUTH_ENABLED: 'false',
			RUST_API_URL: rustOrigin
		});
		await ready(rust, rustOrigin + '/health');
		await ready(web, appOrigin + '/api/backend/health');
		const upstream = await fetch(rustOrigin + '/health');
		const health = await fetch(appOrigin + '/api/backend/health');
		assert.equal(health.headers.get('cache-control'), 'no-store');
		const actual = await health.json();
		assert.deepEqual(actual, await upstream.json());
		assert.deepEqual(Object.keys(actual).sort(), ['ok', 'stack', 'version']);
		assert.equal(actual.stack, 'Rust + Axum');

		const { chromium, expect } = await import('@playwright/test');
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
	} catch (error) {
		primaryError = error;
		throw error;
	} finally {
		let cleanupError;
		try {
			await browser?.close();
		} catch (error) {
			if (primaryError) console.error('Browser cleanup failed:', error);
			else cleanupError = error;
		}
		const results = await Promise.allSettled([stopService(web), stopService(rust)]);
		for (const result of results) {
			if (result.status !== 'rejected') continue;
			if (primaryError) console.error('Service cleanup failed:', result.reason);
			else cleanupError ??= result.reason;
		}
		if (!primaryError && cleanupError) throw cleanupError;
	}
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) await main();
