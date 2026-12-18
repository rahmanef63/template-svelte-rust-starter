import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { buildRustBinary, pickPort, resolveConvexUrl } from './smoke-rust.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const binaryName = process.platform === 'win32' ? 'starter-api.exe' : 'starter-api';

function checkConvexOptIn() {
	const previous = process.env.STARTER_SMOKE_CONVEX_URL;
	try {
		delete process.env.STARTER_SMOKE_CONVEX_URL;
		assert.equal(resolveConvexUrl(undefined), '');
		assert.equal(resolveConvexUrl(), '');
		process.env.STARTER_SMOKE_CONVEX_URL = 'https://dummy.invalid.convex.cloud';
		assert.equal(resolveConvexUrl(undefined), 'https://dummy.invalid.convex.cloud');
		assert.equal(resolveConvexUrl(), 'https://dummy.invalid.convex.cloud');
		assert.equal(resolveConvexUrl(''), '');
		assert.equal(resolveConvexUrl('http://127.0.0.1:3210'), 'http://127.0.0.1:3210');
	} finally {
		if (previous === undefined) delete process.env.STARTER_SMOKE_CONVEX_URL;
		else process.env.STARTER_SMOKE_CONVEX_URL = previous;
	}
}

async function verifyHealth(binary) {
	assert.ok(existsSync(binary), 'Resolved binary is missing: ' + binary);
	const port = await pickPort();
	const child = spawn(binary, [], {
		env: { ...process.env, RUST_BIND: `127.0.0.1:${port}` },
		stdio: ['ignore', 'ignore', 'inherit']
	});
	const closed = once(child, 'close');
	let exit;
	try {
		let response;
		for (let attempt = 0; attempt < 100; attempt++) {
			assert.equal(child.exitCode, null, 'Rust binary exited before becoming ready');
			try {
				response = await fetch(`http://127.0.0.1:${port}/health`, {
					signal: AbortSignal.timeout(500)
				});
				break;
			} catch {
				// Wait for the binary to start listening.
			}
			await setTimeout(100);
		}
		assert.ok(response?.ok, 'Rust /health did not respond');
		const health = await response.json();
		assert.deepEqual(Object.keys(health).sort(), ['ok', 'stack', 'version']);
		assert.equal(health.ok, true);
		assert.equal(health.stack, 'Rust + Axum');
		assert.match(health.version, /^\d+\.\d+\.\d+$/);
	} finally {
		let forceKill;
		if (child.exitCode === null && child.signalCode === null) {
			child.kill('SIGTERM');
			forceKill = globalThis.setTimeout(() => {
				if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
			}, 5000);
		}
		try {
			exit = await closed;
		} finally {
			globalThis.clearTimeout(forceKill);
		}
	}
	if (process.platform !== 'win32') assert.deepEqual(exit, [0, null]);
}

const tempRoot = mkdtempSync(join(tmpdir(), 'starter-smoke-rust-'));
const previousTargetDir = process.env.CARGO_TARGET_DIR;
try {
	checkConvexOptIn();

	delete process.env.CARGO_TARGET_DIR;
	const defaultBinary = resolve(root, buildRustBinary({ cwd: root }));
	assert.equal(basename(defaultBinary), binaryName);
	assert.ok(existsSync(defaultBinary));
	await verifyHealth(defaultBinary);

	const customTarget = join(tempRoot, 'custom target dir');
	process.env.CARGO_TARGET_DIR = customTarget;
	const customBinary = resolve(root, buildRustBinary({ cwd: root }));
	assert.equal(basename(customBinary), binaryName);
	assert.ok(existsSync(customBinary));
	const realCustomBinary = realpathSync(customBinary);
	const inTemp = relative(realpathSync(tempRoot), realCustomBinary);
	assert.ok(
		inTemp && !inTemp.startsWith('..' + sep) && inTemp !== '..' && !isAbsolute(inTemp),
		`Custom binary ${customBinary} is outside ${tempRoot}`
	);
	assert.notEqual(realCustomBinary, realpathSync(defaultBinary));
	await verifyHealth(customBinary);

	console.log(
		'Default and custom CARGO_TARGET_DIR binary resolution, execution and local /health HTTP passed.'
	);
} finally {
	if (previousTargetDir === undefined) delete process.env.CARGO_TARGET_DIR;
	else process.env.CARGO_TARGET_DIR = previousTargetDir;
	rmSync(tempRoot, { recursive: true, force: true });
}
