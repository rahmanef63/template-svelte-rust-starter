import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { exampleEnvs } from './example-envs.mjs';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'starter-'));
const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
const profileCapabilities = {
	site: { convex: false, storage: false, analytics: false, rust: false, demo: false },
	data: { convex: true, storage: false, analytics: false, rust: false, demo: false },
	rust: { convex: false, storage: false, analytics: false, rust: true, demo: false },
	demo: { convex: true, storage: false, analytics: true, rust: true, demo: true }
};
const syntheticPrivate = [
	'.env.local.example',
	'nested/.env.example',
	'nested/.dev.vars.example',
	'.env',
	'.env.local',
	'.env.production',
	'.envrc',
	'.env.example.local',
	'.dev.vars',
	'.dev.vars.starter-smoke',
	'.mso/state.json',
	'.agent/state.json',
	'other/.env',
	'nested/.env.local',
	'nested/.dev.vars',
	'nested/.mso/state.json',
	'src/.agent/state.json',
	'nested/.env/fixture.txt',
	'.dev.vars.local/sub/file',
	'nested/.agent/sub/file',
	'backend/.env.local',
	'backend/.dev.vars',
	'backend/.mso/state.json',
	'backend/.env.production/sub/file',
	'src/convex/.env.local',
	'src/convex/.dev.vars',
	'src/convex/.agent/state.json',
	'src/convex/.dev.vars.local/sub/file',
	'src/convex/.mso/nested/file'
];

function git(cwd, ...args) {
	return execFileSync('git', args, { cwd, env: gitEnv, encoding: 'utf8' }).trim();
}

function gitBuffer(cwd, ...args) {
	return execFileSync('git', args, { cwd, env: gitEnv });
}

function gitPaths(cwd, ...args) {
	return execFileSync('git', args, { cwd, env: gitEnv }).toString().split('\0').filter(Boolean);
}

function runScaffold(cwd, ...args) {
	return execFileSync('bun', ['run', 'scaffold', ...args], {
		cwd,
		env: gitEnv,
		encoding: 'utf8'
	});
}

function expectScaffoldFailure(cwd, args) {
	let failure;
	try {
		runScaffold(cwd, ...args);
	} catch (error) {
		failure = error;
	}
	assert.ok(failure, 'Expected scaffold to fail');
	assert.notEqual(failure.status, 0);
	return String(failure.stdout ?? '') + String(failure.stderr ?? '');
}

function previewPaths(output) {
	const lines = output.trim().split('\n').filter(Boolean);
	for (const line of lines) assert.ok(line.startsWith('+ '), `Unexpected preview line: ${line}`);
	const paths = lines.map((line) => line.slice(2)).sort();
	assert.equal(new Set(paths).size, paths.length, 'Preview lists a path more than once');
	return paths;
}

function listFiles(directory, base = directory) {
	if (!existsSync(directory)) return [];
	const entries = readdirSync(directory, { withFileTypes: true });
	const files = [];
	for (const entry of entries) {
		const full = join(directory, entry.name);
		if (entry.isDirectory()) files.push(...listFiles(full, base));
		else files.push(relative(base, full).split(sep).join('/'));
	}
	return files.sort();
}

function createFixtureRepo() {
	const directory = join(root, 'generator-fixture');
	mkdirSync(directory, { recursive: true });
	const tracked = gitPaths(repoRoot, 'ls-files', '-z');
	for (const path of tracked) {
		const target = join(directory, path);
		mkdirSync(dirname(target), { recursive: true });
		copyFileSync(join(repoRoot, path), target);
	}
	symlinkSync(
		join(repoRoot, 'node_modules'),
		join(directory, 'node_modules'),
		process.platform === 'win32' ? 'junction' : 'dir'
	);
	for (const path of syntheticPrivate) {
		const target = join(directory, path);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, 'SYNTHETIC_ONLY=1\n');
	}
	// A committed demo can itself run the release rehearsal with its own Worker name.
	const config = join(directory, 'cloudflare.config.ts');
	writeFileSync(
		config,
		readFileSync(config, 'utf8').replace(/name: '[a-z0-9-]+'/, "name: 'parent-demo'")
	);
	git(directory, 'init', '--quiet');
	git(directory, 'add', '-A');
	git(directory, 'add', '-f', '--', ...syntheticPrivate);
	git(
		directory,
		'-c',
		'user.name=Fixture',
		'-c',
		'user.email=fixture@example.invalid',
		'commit',
		'--quiet',
		'-m',
		'fixture baseline'
	);
	const committedPaths = gitPaths(directory, 'ls-tree', '-r', '--name-only', '-z', 'HEAD');
	for (const path of syntheticPrivate)
		assert.ok(
			committedPaths.includes(path),
			`fixture commit missed synthetic private path ${path}`
		);
	return directory;
}

function testGeneratorFixture() {
	const fixture = createFixtureRepo();
	const source = git(fixture, 'rev-parse', 'HEAD');

	const demoPreviewDir = join(root, 'fixture-demo-preview');
	const demoPreview = previewPaths(runScaffold(fixture, 'demo', 'fixture', demoPreviewDir));
	assert(!existsSync(demoPreviewDir));
	for (const path of syntheticPrivate)
		assert.ok(!demoPreview.includes(path), `demo preview included ${path}`);
	for (const path of [
		'.env.example',
		'.env.vercel.example',
		'.env.convex.example',
		'src/env.ts',
		'package.json',
		'bun.lock',
		'static/brand/logo.svg',
		'slices/app-shell/index.ts'
	])
		assert.ok(demoPreview.includes(path), `demo preview missed ${path}`);
	assert.deepEqual(
		demoPreview.filter((path) => path.startsWith('.github/')),
		['.github/workflows/ci.yml']
	);
	const demoWriteDir = join(root, 'fixture-demo-write');
	const demoWrite = previewPaths(runScaffold(fixture, 'demo', 'fixture', demoWriteDir, '--write'));
	assert.deepEqual(demoWrite, demoPreview);
	assert.deepEqual(listFiles(demoWriteDir), demoWrite);
	assert.match(readFileSync(join(demoWriteDir, 'cloudflare.config.ts'), 'utf8'), /name: 'fixture'/);
	for (const path of syntheticPrivate)
		assert(!existsSync(join(demoWriteDir, path)), `demo wrote ${path}`);

	const rustApp = join(root, 'fixture rust app');
	const rustPreview = previewPaths(runScaffold(fixture, 'rust', 'fixture', rustApp));
	assert.ok(rustPreview.includes('backend/src/api.rs'));
	assert.ok(rustPreview.includes('src/routes/api/backend/health/+server.ts'));
	for (const path of [
		'backend/.env.local',
		'backend/.dev.vars',
		'backend/.mso/state.json',
		'backend/.env.production/sub/file',
		'src/.agent/state.json',
		'other/.env',
		'nested/.env/fixture.txt',
		'.dev.vars.local/sub/file'
	])
		assert.ok(!rustPreview.includes(path), `rust preview included ${path}`);
	assert(!existsSync(rustApp));
	const rustWrite = previewPaths(runScaffold(fixture, 'rust', 'fixture', rustApp, '--write'));
	assert.deepEqual(rustWrite, rustPreview);
	assert.deepEqual(listFiles(rustApp), rustWrite);
	for (const path of [
		'backend/.env.local',
		'backend/.dev.vars',
		'backend/.mso/state.json',
		'backend/.env.production/sub/file'
	])
		assert(!existsSync(join(rustApp, path)), `rust wrote ${path}`);
	const rustOrigin = JSON.parse(readFileSync(join(rustApp, 'starter-origin.json'), 'utf8'));
	assert.equal(rustOrigin.source, source);
	assert.equal(rustOrigin.profile, 'rust');
	assert.equal(rustOrigin.generator, 3);

	const dataApp = join(root, 'fixture data app');
	const dataPreview = previewPaths(runScaffold(fixture, 'data', 'fixture', dataApp));
	assert.ok(dataPreview.includes('src/convex/starter.ts'));
	for (const path of [
		'src/convex/.env.local',
		'src/convex/.dev.vars',
		'src/convex/.agent/state.json',
		'src/convex/.dev.vars.local/sub/file',
		'src/convex/.mso/nested/file',
		'nested/.env/fixture.txt',
		'.dev.vars.local/sub/file'
	])
		assert.ok(!dataPreview.includes(path), `data preview included ${path}`);
	const dataWrite = previewPaths(runScaffold(fixture, 'data', 'fixture', dataApp, '--write'));
	assert.deepEqual(dataWrite, dataPreview);
	assert.deepEqual(listFiles(dataApp), dataWrite);
	for (const path of [
		'src/convex/.env.local',
		'src/convex/.dev.vars',
		'src/convex/.agent/state.json',
		'src/convex/.dev.vars.local/sub/file',
		'src/convex/.mso/nested/file'
	])
		assert(!existsSync(join(dataApp, path)), `data wrote ${path}`);

	const scaffoldFile = join(fixture, 'scripts/scaffold.ts');
	const scaffoldOriginal = readFileSync(scaffoldFile);
	writeFileSync(
		scaffoldFile,
		Buffer.concat([scaffoldOriginal, Buffer.from('\n// fixture synthetic modification\n')])
	);
	const rejectedDir = join(root, 'fixture-rejected');
	const unstagedError = expectScaffoldFailure(fixture, ['site', 'fixture', rejectedDir]);
	assert.match(unstagedError, /Generator inputs differ from HEAD/);
	assert.match(unstagedError, /scripts\/scaffold\.ts/);
	assert(!existsSync(rejectedDir));
	const writeError = expectScaffoldFailure(fixture, ['site', 'fixture', rejectedDir, '--write']);
	assert.match(writeError, /Generator inputs differ from HEAD/);
	assert(!existsSync(rejectedDir));
	writeFileSync(scaffoldFile, scaffoldOriginal);

	const blueprintFile = join(fixture, 'scripts/project-blueprint.ts');
	const blueprintOriginal = readFileSync(blueprintFile);
	writeFileSync(
		blueprintFile,
		Buffer.concat([blueprintOriginal, Buffer.from('\n// fixture synthetic modification\n')])
	);
	git(fixture, 'add', 'scripts/project-blueprint.ts');
	const stagedError = expectScaffoldFailure(fixture, ['site', 'fixture', rejectedDir]);
	assert.match(stagedError, /Generator inputs differ from HEAD/);
	assert.match(stagedError, /scripts\/project-blueprint\.ts/);
	assert(!existsSync(rejectedDir));
	writeFileSync(blueprintFile, blueprintOriginal);
	git(
		fixture,
		'restore',
		'--source=HEAD',
		'--staged',
		'--worktree',
		'scripts/project-blueprint.ts'
	);

	for (const modulePath of [
		'scripts/generator-inputs.mjs',
		'scripts/git-blobs.mjs',
		'scripts/example-envs.mjs',
		'scripts/profile-templates.ts',
		'scripts/profile-ci.ts',
		'scripts/profile-smoke.mjs'
	]) {
		const moduleFile = join(fixture, modulePath);
		const moduleOriginal = readFileSync(moduleFile);
		writeFileSync(
			moduleFile,
			Buffer.concat([moduleOriginal, Buffer.from('\n// fixture module guard\n')])
		);
		const moduleError = expectScaffoldFailure(fixture, ['site', 'fixture', rejectedDir]);
		assert.match(moduleError, /Generator inputs differ from HEAD/);
		assert.ok(moduleError.includes(modulePath), moduleError);
		assert(!existsSync(rejectedDir));
		writeFileSync(moduleFile, moduleOriginal);
	}

	const readmeFile = join(fixture, 'README.md');
	const readmeOriginal = readFileSync(readmeFile);
	writeFileSync(readmeFile, Buffer.concat([readmeOriginal, Buffer.from('\nunrelated change\n')]));
	git(fixture, 'add', 'README.md');
	mkdirSync(join(fixture, 'untracked'), { recursive: true });
	writeFileSync(join(fixture, 'untracked', 'scratch.txt'), 'synthetic scratch\n');
	const allowedDir = join(root, 'fixture-allowed');
	const allowedPreview = previewPaths(runScaffold(fixture, 'site', 'fixture', allowedDir));
	assert.ok(allowedPreview.includes('src/app.html'));
	for (const path of syntheticPrivate)
		assert.ok(!allowedPreview.includes(path), `site preview included ${path}`);
	assert(!existsSync(allowedDir));
	git(fixture, 'restore', '--source=HEAD', '--staged', '--worktree', 'README.md');
	rmSync(join(fixture, 'untracked'), { recursive: true, force: true });

	writeFileSync(
		blueprintFile,
		Buffer.concat([blueprintOriginal, Buffer.from('\n// fixture committed generator comment\n')])
	);
	git(fixture, 'add', 'scripts/project-blueprint.ts');
	git(
		fixture,
		'-c',
		'user.name=Fixture',
		'-c',
		'user.email=fixture@example.invalid',
		'commit',
		'--quiet',
		'-m',
		'fixture generator update'
	);
	const updatedSource = git(fixture, 'rev-parse', 'HEAD');
	assert.notEqual(updatedSource, source);
	const committedDir = join(root, 'fixture-committed');
	runScaffold(fixture, 'site', 'fixture', committedDir, '--write');
	const committedOrigin = JSON.parse(
		readFileSync(join(committedDir, 'starter-origin.json'), 'utf8')
	);
	assert.equal(committedOrigin.source, updatedSource);
}

async function pickPort() {
	const server = createNetServer();
	server.listen(0, '127.0.0.1');
	await once(server, 'listening');
	const { port } = server.address();
	await new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	return port;
}

async function waitFor(check, attempts = 100, interval = 100) {
	for (let attempt = 0; attempt < attempts; attempt++) {
		if (await check()) return true;
		await delay(interval);
	}
	return false;
}

async function startHttp(handler) {
	const sockets = new Set();
	const server = createHttpServer(handler);
	server.on('connection', (socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const { port } = server.address();
	return {
		origin: `http://127.0.0.1:${port}`,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => server.close(() => resolve()));
		}
	};
}

async function withDataServer(directory, publicConvexUrl, callback) {
	const port = await pickPort();
	const origin = `http://127.0.0.1:${port}`;
	const childEnv = {
		...process.env,
		HOST: '127.0.0.1',
		PORT: String(port),
		ORIGIN: origin,
		PUBLIC_SITE_URL: origin,
		PUBLIC_SEO_INDEXABLE: 'false',
		PUBLIC_POSTHOG_ENABLED: 'false',
		AUTH_ENABLED: 'false'
	};
	if (publicConvexUrl === undefined) delete childEnv.PUBLIC_CONVEX_URL;
	else childEnv.PUBLIC_CONVEX_URL = publicConvexUrl;
	const child = spawn(process.execPath, ['build'], {
		cwd: directory,
		env: childEnv,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let logs = '';
	child.stdout.on('data', (chunk) => (logs += chunk));
	child.stderr.on('data', (chunk) => (logs += chunk));
	const closed = once(child, 'close');
	try {
		const started = await waitFor(async () => {
			if (child.exitCode !== null)
				throw new Error(`Data profile server exited early (${child.exitCode}): ${logs}`);
			try {
				const response = await fetch(origin + '/__ready__', {
					signal: AbortSignal.timeout(1000)
				});
				await response.body?.cancel();
				return response.status === 404;
			} catch {
				return false;
			}
		});
		assert.ok(started, `Data profile server did not start: ${logs}`);
		return await callback(origin);
	} finally {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill('SIGTERM');
			let timer;
			const forced = new Promise((resolve) => {
				timer = globalThis.setTimeout(() => {
					if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
					resolve();
				}, 5000);
			});
			await Promise.race([closed, forced]);
			globalThis.clearTimeout(timer);
			await closed;
		} else {
			await closed;
		}
	}
}

async function assertDataPage(origin, expected, forbidden = []) {
	const response = await fetch(origin + '/', { signal: AbortSignal.timeout(15000) });
	assert.equal(response.status, 200);
	const html = await response.text();
	assert.match(html, /noindex,nofollow/);
	assert.ok(html.includes(expected), `Expected "${expected}" in page`);
	for (const marker of forbidden) assert.ok(!html.includes(marker), `Page leaked "${marker}"`);
	return html;
}

async function testDataRuntime(directory) {
	execFileSync('bun', ['run', 'build'], {
		cwd: directory,
		env: { ...process.env, DEPLOY_TARGET: 'node' },
		stdio: 'inherit'
	});
	let timeoutElapsed = 0;

	await withDataServer(directory, undefined, async (origin) => {
		await assertDataPage(origin, 'Data service not configured');
	});
	await withDataServer(directory, '', async (origin) => {
		await assertDataPage(origin, 'Data service not configured');
	});

	await withDataServer(directory, 'not a valid url // SECRET_URL_MARKER', async (origin) => {
		await assertDataPage(origin, 'Data service temporarily unavailable', [
			'SECRET_URL_MARKER',
			'Invalid deployment',
			'Must start with',
			'not a valid url'
		]);
	});

	const closedPort = await pickPort();
	await withDataServer(
		directory,
		`http://127.0.0.1:${closedPort}/SECRET_PATH_MARKER`,
		async (origin) => {
			await assertDataPage(origin, 'Data service temporarily unavailable', [
				'SECRET_PATH_MARKER',
				'ECONNREFUSED',
				'fetch failed',
				String(closedPort)
			]);
		}
	);

	const failing = await startHttp((request, response) => {
		request.resume();
		response.writeHead(500, { 'content-type': 'text/plain' });
		response.end('PROVIDER_SECRET_MARKER');
	});
	try {
		await withDataServer(directory, failing.origin, async (origin) => {
			await assertDataPage(origin, 'Data service temporarily unavailable', [
				'PROVIDER_SECRET_MARKER',
				'ECONNREFUSED',
				'fetch failed'
			]);
		});
	} finally {
		await failing.close();
	}

	const providerError = await startHttp((request, response) => {
		request.resume();
		response.writeHead(200, { 'content-type': 'application/json' });
		response.end(JSON.stringify({ status: 'error', errorMessage: 'PROVIDER_ERROR_SECRET' }));
	});
	try {
		await withDataServer(directory, providerError.origin, async (origin) => {
			await assertDataPage(origin, 'Data service temporarily unavailable', [
				'PROVIDER_ERROR_SECRET'
			]);
		});
	} finally {
		await providerError.close();
	}

	const malformed = await startHttp((request, response) => {
		request.resume();
		response.writeHead(200, { 'content-type': 'application/json' });
		response.end(
			JSON.stringify({
				status: 'success',
				value: { ok: true, stack: '', secret: 'PROVIDER_PAYLOAD_MARKER' }
			})
		);
	});
	try {
		await withDataServer(directory, malformed.origin, async (origin) => {
			await assertDataPage(origin, 'Data service temporarily unavailable', [
				'PROVIDER_PAYLOAD_MARKER'
			]);
		});
	} finally {
		await malformed.close();
	}

	let followed = false;
	for (const mode of ['redirect', 'oversized', 'long-label']) {
		const invalid = await startHttp((request, response) => {
			request.resume();
			if (request.url === '/next') followed = true;
			if (mode === 'redirect' && request.url !== '/next') {
				response.writeHead(307, { Location: '/next' });
				response.end();
				return;
			}
			response.writeHead(200, { 'content-type': 'application/json' });
			response.write('{"status":"success","value":{"ok":true,"stack":"SHOULD_NOT_RENDER');
			response.end(
				(mode === 'long-label' ? 'x'.repeat(257) : '') +
					'","padding":"' +
					(mode === 'oversized' ? 'x'.repeat(16384) : '') +
					'"}}'
			);
		});
		try {
			await withDataServer(directory, invalid.origin, async (origin) => {
				await assertDataPage(origin, 'Data service temporarily unavailable', ['SHOULD_NOT_RENDER']);
			});
		} finally {
			await invalid.close();
		}
	}
	assert.equal(followed, false, 'a status redirect must not be followed');
	let aborted = false;
	const hanging = await startHttp((request, response) => {
		request.resume();
		response.on('close', () => {
			if (!response.writableEnded) aborted = true;
		});
	});
	try {
		await withDataServer(directory, hanging.origin, async (origin) => {
			const started = Date.now();
			await assertDataPage(origin, 'Data service temporarily unavailable', ['ECONNREFUSED']);
			timeoutElapsed = Date.now() - started;
			assert.ok(
				timeoutElapsed >= 2000 && timeoutElapsed < 12000,
				`Timeout response took ${timeoutElapsed}ms`
			);
			assert.ok(
				await waitFor(() => aborted, 30, 100),
				'Mock server did not observe request cancellation'
			);
		});
	} finally {
		await hanging.close();
	}

	let seenRequest;
	const happy = await startHttp(async (request, response) => {
		let body = '';
		for await (const chunk of request) body += chunk;
		seenRequest = { method: request.method, url: request.url, body: JSON.parse(body) };
		response.writeHead(200, { 'content-type': 'application/json' });
		response.end(
			JSON.stringify({
				status: 'success',
				value: { ok: true, stack: 'Svelte 5 Runes + Bun + Convex', version: '0.1.0' }
			})
		);
	});
	try {
		await withDataServer(directory, happy.origin, async (origin) => {
			await assertDataPage(origin, 'Svelte 5 Runes + Bun + Convex');
		});
		assert.equal(seenRequest?.method, 'POST');
		assert.equal(seenRequest?.url, '/api/query');
		assert.equal(seenRequest?.body?.path, 'starter:status');
	} finally {
		await happy.close();
	}
	console.log(
		`Data profile SSR checks passed: fixed HTTP 200 states, provider failures, mock status and cancelled timeout after ${timeoutElapsed} ms.`
	);
}

try {
	testGeneratorFixture();
	const source = git(repoRoot, 'rev-parse', 'HEAD');
	const pkg = JSON.parse(git(repoRoot, 'show', source + ':package.json'));
	for (const profile of Object.keys(profileCapabilities)) {
		const first = join(root, profile);
		const generate = (where, write = true) =>
			runScaffold(repoRoot, profile, 'fixture', where, ...(write ? ['--write'] : []));
		const preview = generate(first, false);
		assert(!existsSync(first));
		assert.deepEqual(generate(first), preview);
		const paths = previewPaths(preview);
		assert.deepEqual(listFiles(first), paths);
		assert.ok(paths.includes('.env.example'), `${profile} missed .env.example`);
		if (profile === 'demo') {
			for (const path of exampleEnvs)
				assert.ok(paths.includes(path), `demo preview missed ${path}`);
		}
		assert.deepEqual(
			paths.filter((path) => path.startsWith('.github/')),
			['.github/workflows/ci.yml'],
			`${profile} must receive exactly the generated workflow`
		);
		const worker = readFileSync(join(first, 'cloudflare.config.ts'), 'utf8');
		assert.equal(
			worker.includes('fetch_redirect_error'),
			profileCapabilities[profile].rust || profileCapabilities[profile].convex,
			`${profile} Worker must support the installed client's redirect policy`
		);
		const generatedWorkflow = readFileSync(join(first, '.github/workflows/ci.yml'), 'utf8');
		assert.match(generatedWorkflow, /^name: CI$/m);
		assert.match(generatedWorkflow, /permissions:\n {2}contents: read/);
		assert.ok(!/secrets\.|deploy|release-review|gitleaks/.test(generatedWorkflow));
		const workflowRunCommands = [...generatedWorkflow.matchAll(/^\s+- run: (.+)$/gm)].map((match) =>
			match[1].trim()
		);
		assert.ok(workflowRunCommands.includes('bun install --frozen-lockfile'));
		assert.ok(workflowRunCommands.includes('bun run verify'));
		const origin = JSON.parse(readFileSync(join(first, 'starter-origin.json'), 'utf8'));
		assert.deepEqual(Object.keys(origin).sort(), [
			'generator',
			'installed',
			'lastMigration',
			'profile',
			'slug',
			'source',
			'starterVersion'
		]);
		assert.deepEqual(origin, {
			source,
			starterVersion: pkg.version,
			generator: 3,
			profile,
			slug: 'fixture',
			installed: profileCapabilities[profile],
			lastMigration: null
		});
		const second = first + '-copy';
		generate(second);
		assert.deepEqual(listFiles(second), paths);
		for (const path of paths)
			assert.deepEqual(readFileSync(join(first, path)), readFileSync(join(second, path)), path);
		writeFileSync(join(second, 'custom.txt'), 'custom');
		const brand = join(second, 'src/lib/config/app.ts');
		const data = join(second, 'fixture-data.json');
		writeFileSync(brand, 'custom brand');
		writeFileSync(data, '[1,2,3]');
		const target = join(second, 'src/app.html');
		const original = readFileSync(target);
		const gitIn = (...args) => gitBuffer(second, ...args);
		gitIn('init', '--quiet');
		gitIn('add', 'src/app.html');
		const patch = Buffer.concat([original, Buffer.from('<!-- patch -->')]);
		writeFileSync(target, patch);
		const diff = gitIn('diff', '--', 'src/app.html');
		gitIn('restore', '--worktree', 'src/app.html');
		execFileSync('git', ['apply', '--check', '-'], { cwd: second, input: diff, env: gitEnv });
		execFileSync('git', ['apply', '-'], { cwd: second, input: diff, env: gitEnv });
		assert.deepEqual(readFileSync(target), patch);
		execFileSync('git', ['apply', '--reverse', '-'], { cwd: second, input: diff, env: gitEnv });
		assert.deepEqual(readFileSync(target), original);
		assert.throws(() => generate(second));
		assert.equal(readFileSync(brand, 'utf8'), 'custom brand');
		assert.equal(readFileSync(data, 'utf8'), '[1,2,3]');
		assert.equal(readFileSync(join(second, 'custom.txt'), 'utf8'), 'custom');
		if (profile === 'demo') {
			const demoPkg = JSON.parse(readFileSync(join(first, 'package.json'), 'utf8'));
			assert.equal(demoPkg.name, pkg.name);
			assert.equal(demoPkg.version, pkg.version);
			assert.match(
				readFileSync(join(first, 'src/lib/config/app.ts'), 'utf8'),
				/Svelte Rust Starter/
			);
			assert.match(readFileSync(join(first, 'cloudflare.config.ts'), 'utf8'), /name: 'fixture'/);
			assert.equal(
				JSON.parse(readFileSync(join(first, 'version.json'), 'utf8')).version,
				pkg.version
			);
			assert.match(readFileSync(join(first, 'backend/Cargo.toml'), 'utf8'), /version = "1\.0\.0"/);
			assert.ok(paths.includes('bun.lock'), 'demo needs the source lockfile');
			for (const command of [
				'cargo fmt --check --manifest-path backend/Cargo.toml',
				'bun run test:api',
				'bun run verify',
				'bun run test:e2e',
				'bun run test:dev',
				'bun run test:pwa',
				'bun audit',
				'cargo audit --file backend/Cargo.lock'
			])
				assert.ok(workflowRunCommands.includes(command), `demo workflow missed ${command}`);
			assert.ok(!workflowRunCommands.includes('bun run test:smoke'));
		} else {
			assert(!existsSync(join(first, 'src/routes/apps')));
			assert.equal(existsSync(join(first, 'backend')), profile === 'rust');
			assert.equal(existsSync(join(first, 'src/convex')), profile === 'data');
			assert.ok(!paths.includes('bun.lock'), 'reduced dependencies need a fresh lockfile');
			assert.deepEqual(
				paths.filter((path) => exampleEnvs.has(path)),
				['.env.example']
			);
			const reducedPkg = JSON.parse(readFileSync(join(first, 'package.json'), 'utf8'));
			for (const file of ['README.md', 'AGENTS.md', 'docs/code-map.md']) {
				const guide = readFileSync(join(first, file), 'utf8');
				const firstInstall = guide.indexOf('`bun install`');
				const frozen = guide.indexOf('`bun install --frozen-lockfile`');
				assert.ok(
					firstInstall >= 0 &&
						frozen > firstInstall &&
						guide.slice(firstInstall, frozen).includes('bun.lock'),
					`${profile}/${file} must explain creating the lockfile before a frozen install`
				);
				assert.ok(
					guide.includes('`DEPLOY_TARGET`') && guide.includes('`bun run test:smoke`'),
					`${profile}/${file} must distinguish adapter selection and Node smoke`
				);
				assert.match(
					guide,
					/default `?vercel\b/i,
					`${profile}/${file} omits the default Vercel adapter`
				);
				for (const [, command] of guide.matchAll(/`bun run ([a-z0-9:-]+)`/g)) {
					assert.ok(
						Object.hasOwn(reducedPkg.scripts, command),
						`${profile}/${file} references missing script ${command}`
					);
				}
			}
			assert.equal(reducedPkg.name, 'fixture');
			assert.equal(reducedPkg.version, '0.1.0');
			assert.equal(reducedPkg.scripts.verify, 'bun run check && bun run build');
			assert.equal(
				reducedPkg.scripts['test:smoke'],
				'DEPLOY_TARGET=node bun run build && node scripts/profile-smoke.mjs'
			);
			assert.ok(!reducedPkg.scripts['test:e2e'] && !reducedPkg.scripts['test:dev']);
			if (profile === 'site') assert.deepEqual(reducedPkg.dependencies, {});
			if (profile === 'data') assert.deepEqual(Object.keys(reducedPkg.dependencies), ['convex']);
			if (profile === 'rust') assert.deepEqual(Object.keys(reducedPkg.dependencies), ['zod']);
			assert.equal(reducedPkg.devDependencies['@playwright/test'], undefined);
			assert.equal(reducedPkg.devDependencies['vitest'], undefined);
			assert.equal(reducedPkg.devDependencies['web-vitals'], undefined);
			if (profile === 'rust')
				assert.match(
					readFileSync(join(first, 'backend/Cargo.toml'), 'utf8'),
					/version = "1\.0\.0"/
				);
			const expectedWorkflowCommands =
				profile === 'rust'
					? [
							'bun install --frozen-lockfile',
							'bun audit',
							'cargo audit --file backend/Cargo.lock',
							'cargo fmt --check --manifest-path backend/Cargo.toml',
							'cargo clippy --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings',
							'bun run test:api',
							'bun run verify',
							'bun run build',
							'bun run test:smoke'
						]
					: [
							'bun install --frozen-lockfile',
							'bun audit',
							'bun run verify',
							'bun run build',
							'bun run test:smoke'
						];
			assert.deepEqual(workflowRunCommands, expectedWorkflowCommands);
			assert.match(
				readFileSync(join(first, 'src/lib/config/public-pages.ts'), 'utf8'),
				/export const PUBLIC_PAGES/
			);
			assert.ok(existsSync(join(first, 'scripts/profile-smoke.mjs')));
			const run = (...args) => execFileSync('bun', args, { cwd: first, stdio: 'inherit' });
			run('install', '--linker', 'isolated');
			assert.ok(existsSync(join(first, 'bun.lock')), `${profile} failed to create bun.lock`);
		}
		const run = (...args) => execFileSync('bun', args, { cwd: first, stdio: 'inherit' });
		const beforeInstall = readFileSync(join(first, 'bun.lock'));
		run('install', '--frozen-lockfile', '--linker', 'isolated');
		assert.ok(
			readFileSync(join(first, 'bun.lock')).equals(beforeInstall),
			`${profile} changed the frozen lockfile`
		);
		console.log(`Checking ${profile} Workers build at ${source}`);
		run('audit');
		execFileSync('bun', ['run', 'build'], {
			cwd: first,
			stdio: 'inherit',
			env: {
				...process.env,
				DEPLOY_TARGET: 'cloudflare',
				CLOUDFLARE_VITE_FORCE_LOCAL: 'true',
				CF_SEND_TELEMETRY: 'false'
			}
		});
		if (profileCapabilities[profile].rust) run('run', 'test:api');
		if (profile === 'demo') {
			run('run', 'verify');
			const nodeBuildEnv = { ...process.env, DEPLOY_TARGET: 'node' };
			execFileSync('bun', ['run', 'build'], { cwd: first, stdio: 'inherit', env: nodeBuildEnv });
			execFileSync('node', ['scripts/smoke-node.mjs'], { cwd: first, stdio: 'inherit' });
		} else {
			run('run', 'verify');
			run('run', 'test:smoke');
			if (profile === 'data') await testDataRuntime(first);
			if (profile === 'site') {
				const appFile = join(first, 'src/lib/config/app.ts');
				const originalApp = readFileSync(appFile);
				writeFileSync(appFile, 'export const appConfig = { broken syntax');
				let failure;
				try {
					run('run', 'verify');
				} catch (error) {
					failure = error;
				}
				assert.ok(failure, 'Broken fixture must make the workflow verify command fail');
				assert.notEqual(failure.status, 0);
				writeFileSync(appFile, originalApp);
			}
		}
	}
} finally {
	rmSync(root, { force: true, recursive: true });
}
