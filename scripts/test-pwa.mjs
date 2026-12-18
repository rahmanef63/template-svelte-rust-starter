import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
	cpSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const RESERVED_PORTS = new Set([4173, 4197, 4198, 4199, 4201, 3199, 4005]);
const BUILD_TIMEOUT_MS = 300_000;
const STARTUP_TIMEOUT_MS = 30_000;
const STOP_TIMEOUT_MS = 5_000;
const LOG_LIMIT = 12_000;
const LOCK_STALE_MS = 30 * 60 * 1000;
const USAGE = `Usage: node scripts/test-pwa.mjs

Builds three isolated production Node builds with DEPLOY_TARGET=node:
  A: PUBLIC_PWA_ENABLED=true  (install/offline/cache checks)
  B: PUBLIC_PWA_ENABLED=true  (distinct version for update checks)
  C: PUBLIC_PWA_ENABLED=false (disabled default checks)
Then drives Chromium via Playwright against the built Node server on free
loopback ports. The script rebuilds the shared build/ sequentially, preserves
and restores any existing build/ output, and must not run concurrently with
other builds, gates or agents in this checkout.

Environment:
  PLAYWRIGHT_BROWSERS_PATH  optional Playwright browser cache directory
  PLAYWRIGHT_CHROME_PATH    optional explicit Chromium executable path
`;

function log(message) {
	console.log(`[pwa-smoke] ${message}`);
}

function tail(text, limit = LOG_LIMIT) {
	const value = String(text ?? '');
	return value.length > limit ? `…${value.slice(-limit)}` : value;
}

function lockPathForRoot() {
	const hash = createHash('sha1').update(root).digest('hex').slice(0, 12);
	return join(tmpdir(), `starter-pwa-smoke-${hash}.lock`);
}

function acquireLock(lockPath) {
	for (let attempt = 0; attempt < 2; attempt += 1) {
		try {
			writeFileSync(
				lockPath,
				JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), root }),
				{ flag: 'wx' }
			);
			return;
		} catch (error) {
			if (error?.code !== 'EEXIST') throw error;
			let stale = false;
			try {
				const existing = JSON.parse(readFileSync(lockPath, 'utf8'));
				const pid = Number(existing?.pid);
				const started = Date.parse(existing?.startedAt ?? '');
				if (!Number.isInteger(pid) || pid <= 0) stale = true;
				else {
					try {
						process.kill(pid, 0);
					} catch (killError) {
						if (killError?.code === 'ESRCH') stale = true;
					}
				}
				if (Number.isFinite(started) && Date.now() - started > LOCK_STALE_MS) stale = true;
			} catch {
				stale = true;
			}
			if (stale) {
				rmSync(lockPath, { force: true });
				continue;
			}
			throw new Error(
				`Another PWA smoke run appears active (lock: ${lockPath}). ` +
					'This script rebuilds build/ sequentially and must not run concurrently with other builds, gates or agents in this checkout.',
				{ cause: error }
			);
		}
	}
	throw new Error(`Could not acquire smoke lock: ${lockPath}`);
}

function releaseLock(lockPath) {
	if (lockPath) rmSync(lockPath, { force: true });
}

function killChild(child, signal) {
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	if (process.platform !== 'win32') {
		try {
			if (child.pid) process.kill(-child.pid, signal);
			return;
		} catch {
			// Fall back to signalling the direct child.
		}
	}
	try {
		child.kill(signal);
	} catch {
		// Process already exited.
	}
}

async function waitForClose(closed, timeoutMs) {
	let timer;
	try {
		await Promise.race([
			closed.catch(() => undefined),
			new Promise((resolvePromise) => {
				timer = globalThis.setTimeout(resolvePromise, timeoutMs);
			})
		]);
	} finally {
		if (timer !== undefined) globalThis.clearTimeout(timer);
	}
}

async function stopChild(child, closed) {
	if (!child) return;
	if (child.exitCode === null && child.signalCode === null) {
		killChild(child, 'SIGTERM');
		await waitForClose(closed, STOP_TIMEOUT_MS);
		if (child.exitCode === null && child.signalCode === null) {
			killChild(child, 'SIGKILL');
			await waitForClose(closed, 2000);
		}
	} else {
		await waitForClose(closed, 1000);
	}
}

function buildEnv(pwaEnabled) {
	return {
		...process.env,
		DEPLOY_TARGET: 'node',
		PUBLIC_PWA_ENABLED: pwaEnabled ? 'true' : 'false',
		PUBLIC_SITE_URL: '',
		PUBLIC_SEO_INDEXABLE: 'false',
		PUBLIC_CONVEX_URL: '',
		RUST_API_URL: '',
		PUBLIC_GOOGLE_SITE_VERIFICATION: '',
		PUBLIC_BING_SITE_VERIFICATION: '',
		PUBLIC_TWITTER_SITE: '',
		PUBLIC_POSTHOG_ENABLED: 'false',
		AUTH_ENABLED: 'false',
		AI_ENABLED: 'false',
		MCP_CLIENT_ENABLED: 'false',
		MCP_SERVER_ENABLED: 'false'
	};
}

function bunCommand() {
	return process.platform === 'win32' ? 'bun.exe' : 'bun';
}

function nodeCommand() {
	if (process.versions.bun) return process.platform === 'win32' ? 'node.exe' : 'node';
	return process.execPath;
}

async function runBuild(label, pwaEnabled) {
	const started = Date.now();
	log(
		`${label}: building with DEPLOY_TARGET=node PUBLIC_PWA_ENABLED=${pwaEnabled ? 'true' : 'false'} ...`
	);
	const child = spawn(bunCommand(), ['run', 'build'], {
		cwd: root,
		env: buildEnv(pwaEnabled),
		stdio: ['ignore', 'pipe', 'pipe'],
		detached: process.platform !== 'win32'
	});
	let output = '';
	const record = (chunk) => {
		output = (output + String(chunk)).slice(-LOG_LIMIT);
	};
	child.stdout?.on('data', record);
	child.stderr?.on('data', record);
	const closed = once(child, 'close');
	closed.catch(() => undefined);
	let spawnError;
	child.once('error', (error) => {
		spawnError = error;
	});
	let timedOut = false;
	const timer = globalThis.setTimeout(() => {
		timedOut = true;
		killChild(child, 'SIGTERM');
		globalThis.setTimeout(() => killChild(child, 'SIGKILL'), 5000).unref?.();
	}, BUILD_TIMEOUT_MS);
	try {
		const [code, signal] = await closed;
		if (spawnError) throw spawnError;
		if (timedOut) {
			throw new Error(`${label} build timed out after ${BUILD_TIMEOUT_MS} ms.\n${tail(output)}`);
		}
		if (code !== 0) {
			throw new Error(`${label} build failed (${code ?? signal}).\n${tail(output)}`);
		}
	} finally {
		globalThis.clearTimeout(timer);
	}
	log(`${label}: built in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

function readBuildInfo(label, buildDir, requireServiceWorker) {
	const clientDir = join(buildDir, 'client');
	assert.ok(existsSync(clientDir), `Build ${label} is missing build/client.`);
	const appDirs = readdirSync(clientDir, { withFileTypes: true })
		.filter(
			(entry) => entry.isDirectory() && existsSync(join(clientDir, entry.name, 'version.json'))
		)
		.map((entry) => entry.name);
	assert.ok(appDirs.length >= 1, `Build ${label} is missing build/client/<app>/version.json.`);
	const versionPayload = JSON.parse(
		readFileSync(join(clientDir, appDirs[0], 'version.json'), 'utf8')
	);
	const version = versionPayload?.version;
	assert.ok(
		typeof version === 'string' && version.length > 0,
		`Build ${label} version.json does not contain a version string.`
	);
	const serviceWorkerPath = join(clientDir, 'service-worker.js');
	const hasServiceWorker = existsSync(serviceWorkerPath);
	if (requireServiceWorker) {
		assert.ok(
			hasServiceWorker,
			`Build ${label} is missing build/client/service-worker.js; PWA service worker was not emitted.`
		);
	}
	const serviceWorkerSource = hasServiceWorker ? readFileSync(serviceWorkerPath) : Buffer.alloc(0);
	const serviceWorkerHash = hasServiceWorker
		? createHash('sha256').update(serviceWorkerSource).digest('hex')
		: 'missing';
	return {
		version,
		versionPath: `/${appDirs[0]}/version.json`,
		serviceWorkerHash
	};
}

function stageBuild(label, tempRoot, requireServiceWorker) {
	const sourceBuild = join(root, 'build');
	assert.ok(
		existsSync(join(sourceBuild, 'index.js')),
		`Build ${label} did not produce build/index.js.`
	);
	const stageDir = mkdtempSync(join(tempRoot, `stage-${label.toLowerCase()}-`));
	const targetBuild = join(stageDir, 'build');
	cpSync(sourceBuild, targetBuild, { recursive: true });
	writeFileSync(
		join(stageDir, 'package.json'),
		JSON.stringify(
			{ name: `pwa-smoke-stage-${label.toLowerCase()}`, private: true, type: 'module' },
			null,
			2
		)
	);
	try {
		symlinkSync(
			join(root, 'node_modules'),
			join(stageDir, 'node_modules'),
			process.platform === 'win32' ? 'junction' : 'dir'
		);
	} catch (error) {
		throw new Error(
			`Could not link node_modules for staged build ${label}: ${error instanceof Error ? error.message : String(error)}`,
			{ cause: error }
		);
	}
	const info = readBuildInfo(label, targetBuild, requireServiceWorker);
	rmSync(sourceBuild, { recursive: true, force: true });
	log(
		`${label}: staged version ${info.version}, service-worker ${info.serviceWorkerHash === 'missing' ? 'absent' : `${info.serviceWorkerHash.slice(0, 12)}…`}`
	);
	return { label, stageDir, ...info };
}

async function pickPort() {
	for (let attempt = 0; attempt < 20; attempt += 1) {
		const server = createNetServer();
		await new Promise((resolvePromise, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', resolvePromise);
		});
		const address = server.address();
		const port = typeof address === 'object' && address ? address.port : 0;
		await new Promise((resolvePromise, reject) =>
			server.close((error) => (error ? reject(error) : resolvePromise()))
		);
		assert.ok(port > 0, 'Could not allocate a loopback port.');
		if (!RESERVED_PORTS.has(port)) return port;
	}
	throw new Error('Could not allocate a non-reserved loopback port.');
}

function serverEnv(pwaEnabled, port) {
	const origin = `http://127.0.0.1:${port}`;
	return {
		origin,
		env: {
			...process.env,
			NODE_ENV: 'production',
			HOST: '127.0.0.1',
			PORT: String(port),
			ORIGIN: origin,
			PUBLIC_SITE_URL: origin,
			PUBLIC_SEO_INDEXABLE: 'false',
			PUBLIC_PWA_ENABLED: pwaEnabled ? 'true' : 'false',
			PUBLIC_CONVEX_URL: '',
			RUST_API_URL: '',
			PUBLIC_GOOGLE_SITE_VERIFICATION: '',
			PUBLIC_BING_SITE_VERIFICATION: '',
			PUBLIC_TWITTER_SITE: '',
			PUBLIC_POSTHOG_ENABLED: 'false',
			AUTH_ENABLED: 'false',
			AI_ENABLED: 'false',
			MCP_CLIENT_ENABLED: 'false',
			MCP_SERVER_ENABLED: 'false'
		}
	};
}

async function startServer(stage, port, pwaEnabled, label) {
	const { origin, env } = serverEnv(pwaEnabled, port);
	const child = spawn(nodeCommand(), ['build'], {
		cwd: stage.stageDir,
		env,
		stdio: ['ignore', 'pipe', 'pipe'],
		detached: process.platform !== 'win32'
	});
	let logs = '';
	const record = (chunk) => {
		logs = (logs + String(chunk)).slice(-LOG_LIMIT);
	};
	child.stdout?.on('data', record);
	child.stderr?.on('data', record);
	const closed = once(child, 'close');
	closed.catch(() => undefined);
	let spawnError;
	child.once('error', (error) => {
		spawnError = error;
	});
	const stop = async () => {
		await stopChild(child, closed);
	};
	try {
		const deadline = Date.now() + STARTUP_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (spawnError) throw spawnError;
			if (child.exitCode !== null || child.signalCode !== null) {
				await waitForClose(closed, 1000);
				throw new Error(
					`${label} server exited before becoming ready (${child.exitCode ?? child.signalCode}).\n${tail(logs)}`
				);
			}
			try {
				const response = await fetch(`${origin}/`, {
					redirect: 'manual',
					signal: AbortSignal.timeout(1000)
				});
				await response.body?.cancel();
				if (response.status === 200) {
					log(`${label}: listening on ${origin}`);
					return { origin, port, stop, logs: () => logs };
				}
			} catch {
				// Wait for the Node server to listen.
			}
			await delay(200);
		}
		throw new Error(
			`${label} server did not start within ${STARTUP_TIMEOUT_MS} ms.\n${tail(logs)}`
		);
	} catch (error) {
		await stop();
		throw error;
	}
}

async function startCrossOriginFixture(port) {
	const requests = [];
	const sockets = new Set();
	const server = createHttpServer((req, res) => {
		requests.push({ method: req.method, url: req.url });
		res.writeHead(200, {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store',
			'access-control-allow-origin': '*'
		});
		res.end(JSON.stringify({ ok: true, fixture: 'cross-origin', path: req.url }));
	});
	server.on('connection', (socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
	});
	await new Promise((resolvePromise, reject) => {
		server.once('error', reject);
		server.listen(port, '127.0.0.1', resolvePromise);
	});
	return {
		origin: `http://127.0.0.1:${port}`,
		requests,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolvePromise) => server.close(() => resolvePromise()));
		}
	};
}

function parseArgs(argv) {
	if (argv.includes('--help') || argv.includes('-h')) return { help: true };
	return { help: false };
}

async function main() {
	const lockPath = lockPathForRoot();
	let locked = false;
	let tempRoot;
	let fixture;
	let server;
	let hadPreviousBuild = false;
	let backedUp = false;
	let previousBuildBackup;

	try {
		acquireLock(lockPath);
		locked = true;
		tempRoot = mkdtempSync(join(tmpdir(), 'starter-pwa-smoke-'));
		log(`Repository: ${root}`);
		log(`Temp directory: ${tempRoot}`);

		const buildDir = join(root, 'build');
		hadPreviousBuild = existsSync(buildDir);
		if (hadPreviousBuild) {
			previousBuildBackup = join(tempRoot, 'previous-build');
			cpSync(buildDir, previousBuildBackup, { recursive: true });
			backedUp = true;
			rmSync(buildDir, { recursive: true, force: true });
			log('Backed up existing build/ output; it will be restored after the smoke run.');
		}

		await runBuild('Build A', true);
		const stageA = stageBuild('A', tempRoot, true);
		await runBuild('Build B', true);
		const stageB = stageBuild('B', tempRoot, true);
		await runBuild('Build C', false);
		const stageC = stageBuild('C', tempRoot, false);

		assert.notEqual(
			stageA.version,
			stageB.version,
			`Builds A and B produced the same SvelteKit version (${stageA.version}); the update smoke test needs distinct builds.`
		);
		assert.notEqual(
			stageA.serviceWorkerHash,
			stageB.serviceWorkerHash,
			'Builds A and B produced identical service-worker.js; update detection cannot be verified.'
		);

		const port = await pickPort();
		const fixturePort = await pickPort();
		fixture = await startCrossOriginFixture(fixturePort);

		const modulePath = resolve(root, 'tests/pwa-smoke.ts');
		const smokeModule = await import(pathToFileURL(modulePath).href);
		const { runEnabledPwaSmoke, runDisabledPwaSmoke } = smokeModule;
		assert.equal(
			typeof runEnabledPwaSmoke,
			'function',
			'tests/pwa-smoke.ts must export runEnabledPwaSmoke'
		);
		assert.equal(
			typeof runDisabledPwaSmoke,
			'function',
			'tests/pwa-smoke.ts must export runDisabledPwaSmoke'
		);

		server = await startServer(stageA, port, true, 'Enabled build A');
		const checks = await runEnabledPwaSmoke({
			origin: server.origin,
			crossOriginOrigin: fixture.origin,
			buildA: {
				label: 'A',
				version: stageA.version,
				serviceWorkerHash: stageA.serviceWorkerHash,
				versionPath: stageA.versionPath
			},
			buildB: {
				label: 'B',
				version: stageB.version,
				serviceWorkerHash: stageB.serviceWorkerHash,
				versionPath: stageB.versionPath
			},
			restartWithBuildB: async () => {
				log('Restarting Node server on the same port with build B ...');
				await server.stop();
				server = undefined;
				await delay(150);
				server = await startServer(stageB, port, true, 'Enabled build B');
			},
			log: (message) => log(message)
		});
		await server.stop();
		server = undefined;

		const disabledPort = await pickPort();
		server = await startServer(stageC, disabledPort, false, 'Disabled build C');
		const disabledChecks = await runDisabledPwaSmoke({
			origin: server.origin,
			log: (message) => log(message)
		});

		log(
			`PWA smoke passed: ${checks.length + disabledChecks.length} checks (build A install/offline/cache, A→B update, disabled default).`
		);
	} finally {
		if (server) {
			try {
				await server.stop();
			} catch (error) {
				log(
					`Warning: failed to stop Node server cleanly: ${error instanceof Error ? error.message : String(error)}`
				);
			}
		}
		if (fixture) {
			try {
				await fixture.close();
			} catch (error) {
				log(
					`Warning: failed to close cross-origin fixture: ${error instanceof Error ? error.message : String(error)}`
				);
			}
		}
		if (tempRoot) {
			try {
				if (backedUp && previousBuildBackup && existsSync(previousBuildBackup)) {
					rmSync(join(root, 'build'), { recursive: true, force: true });
					cpSync(previousBuildBackup, join(root, 'build'), { recursive: true });
					log('Restored previous build/ output.');
				} else if (!hadPreviousBuild) {
					rmSync(join(root, 'build'), { recursive: true, force: true });
				}
			} catch (error) {
				log(
					`Warning: could not restore build/: ${error instanceof Error ? error.message : String(error)}`
				);
			} finally {
				rmSync(tempRoot, { recursive: true, force: true });
			}
		}
		if (locked) releaseLock(lockPath);
	}
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));

if (isMain) {
	try {
		const options = parseArgs(process.argv.slice(2));
		if (options.help) {
			process.stdout.write(USAGE);
		} else {
			await main();
		}
	} catch (error) {
		console.error(`[pwa-smoke] ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 1;
	}
}
