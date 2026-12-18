import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PROFILES = ['site', 'data', 'rust'];
const PREVIEW_ORIGIN = 'https://preview.example';
const PRODUCTION_ORIGIN = 'https://prod.example';
const STARTUP_TIMEOUT_MS = 30_000;
const REQUEST_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;
const LOG_LIMIT = 8_000;
const BUILD_COMMAND = 'DEPLOY_TARGET=node bun run build';
const USAGE = `Usage: node scripts/profile-smoke.mjs [--profile site|data|rust]

Runs the built Node app (${BUILD_COMMAND}) on an isolated loopback port and checks
public SEO, 404, cache headers, preview/production indexing and disconnected services
for the selected reduced profile. Without --profile, reads starter-origin.json.
`;
const PRIVATE_ENV_KEYS = [
	'PUBLIC_SITE_URL',
	'PUBLIC_SEO_INDEXABLE',
	'PUBLIC_GOOGLE_SITE_VERIFICATION',
	'PUBLIC_BING_SITE_VERIFICATION',
	'PUBLIC_TWITTER_SITE',
	'PUBLIC_SEO_OAI_SEARCHBOT',
	'PUBLIC_SEO_GPTBOT_TRAINING',
	'PUBLIC_CONVEX_URL',
	'RUST_API_URL'
];

function parseArgs(argv) {
	if (argv.includes('--help') || argv.includes('-h')) return { help: true, profile: undefined };
	const options = { help: false, profile: undefined };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--profile') {
			const value = argv[index + 1];
			if (!value || value.startsWith('--'))
				throw new Error('--profile requires site, data or rust.');
			options.profile = value;
			index += 1;
			continue;
		}
		if (arg.startsWith('--profile=')) {
			options.profile = arg.slice('--profile='.length);
			continue;
		}
		throw new Error(`Unknown argument: ${arg}`);
	}
	if (options.profile !== undefined && !PROFILES.includes(options.profile))
		throw new Error('--profile must be site, data or rust.');
	return options;
}

function detectProfile() {
	if (existsSync(resolve(root, 'starter-origin.json'))) {
		try {
			const origin = JSON.parse(readFileSync(resolve(root, 'starter-origin.json'), 'utf8'));
			if (origin?.profile === 'demo')
				throw new Error('profile-smoke supports only site, data and rust profiles.');
			if (PROFILES.includes(origin?.profile)) return origin.profile;
		} catch (error) {
			if (error instanceof Error && error.message.startsWith('profile-smoke supports only'))
				throw error;
		}
	}
	if (existsSync(resolve(root, 'src/convex'))) return 'data';
	if (existsSync(resolve(root, 'backend'))) return 'rust';
	return 'site';
}

function readSlug() {
	if (existsSync(resolve(root, 'starter-origin.json'))) {
		try {
			const origin = JSON.parse(readFileSync(resolve(root, 'starter-origin.json'), 'utf8'));
			if (typeof origin?.slug === 'string' && origin.slug.trim()) return origin.slug;
		} catch {
			// Fall back to the package name below.
		}
	}
	const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
	assert.ok(typeof pkg.name === 'string' && pkg.name.trim(), 'package.json must include a name.');
	return pkg.name;
}

async function pickPort() {
	const server = createNetServer();
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	await new Promise((resolve, reject) =>
		server.close((error) => (error ? reject(error) : resolve()))
	);
	assert.ok(port > 0, 'Could not allocate a loopback port.');
	return port;
}

async function waitForClose(closed, timeoutMs) {
	let timer;
	try {
		await Promise.race([
			closed.catch(() => {}),
			new Promise((resolve) => {
				timer = globalThis.setTimeout(resolve, timeoutMs);
			})
		]);
	} finally {
		if (timer !== undefined) globalThis.clearTimeout(timer);
	}
}

async function startApp(overrides) {
	const port = await pickPort();
	const origin = `http://127.0.0.1:${port}`;
	const env = { ...process.env };
	for (const key of PRIVATE_ENV_KEYS) delete env[key];
	Object.assign(env, {
		HOST: '127.0.0.1',
		PORT: String(port),
		ORIGIN: origin,
		AUTH_ENABLED: 'false',
		AI_ENABLED: 'false',
		MCP_CLIENT_ENABLED: 'false',
		MCP_SERVER_ENABLED: 'false',
		PUBLIC_POSTHOG_ENABLED: 'false'
	});
	for (const [key, value] of Object.entries(overrides)) {
		if (value === undefined) delete env[key];
		else env[key] = value;
	}
	const child = spawn(process.execPath, ['build'], {
		cwd: root,
		env,
		stdio: ['ignore', 'pipe', 'pipe']
	});
	let logs = '';
	const record = (chunk) => {
		logs = (logs + String(chunk)).slice(-LOG_LIMIT);
	};
	child.stdout.on('data', record);
	child.stderr.on('data', record);
	const closed = once(child, 'close');
	closed.catch(() => {});
	let spawnError;
	child.once('error', (error) => {
		spawnError = error;
	});
	const stop = async () => {
		if (child.exitCode === null && child.signalCode === null) {
			child.kill('SIGTERM');
			await waitForClose(closed, STOP_TIMEOUT_MS);
			if (child.exitCode === null && child.signalCode === null) {
				child.kill('SIGKILL');
				await waitForClose(closed, 2000);
			}
		} else {
			await waitForClose(closed, 1000);
		}
	};
	try {
		const deadline = Date.now() + STARTUP_TIMEOUT_MS;
		while (Date.now() < deadline) {
			if (spawnError) throw spawnError;
			if (child.exitCode !== null || child.signalCode !== null) {
				await waitForClose(closed, 1000);
				throw new Error(
					`Node server exited before becoming ready (${child.exitCode ?? child.signalCode}).\n${logs}`
				);
			}
			try {
				const response = await fetch(origin + '/', {
					redirect: 'manual',
					signal: AbortSignal.timeout(1000)
				});
				await response.body?.cancel();
				return { origin, stop, logs: () => logs };
			} catch {
				// Wait for the adapter server to listen.
			}
			await delay(200);
		}
		throw new Error(`Node server did not start within ${STARTUP_TIMEOUT_MS} ms.\n${logs}`);
	} catch (error) {
		await stop();
		throw error;
	}
}

async function withApp(overrides, callback) {
	const app = await startApp(overrides);
	let failure;
	let result;
	try {
		result = await callback(app);
	} catch (error) {
		failure = error;
	}
	try {
		await app.stop();
	} catch (error) {
		if (!failure) failure = error;
	}
	if (failure) {
		const serverLogs = app.logs().trim();
		if (failure instanceof Error && serverLogs) {
			failure.message += `\n--- server output ---\n${serverLogs}`;
		}
		throw failure;
	}
	return result;
}

async function request(origin, path, headers = {}) {
	const response = await fetch(origin + path, {
		headers,
		redirect: 'manual',
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
	});
	const body = await response.text();
	return { status: response.status, headers: response.headers, body };
}

function metaRobots(html) {
	const tag = html.match(/<meta\b[^>]*\bname=["']robots["'][^>]*>/i)?.[0];
	assert.ok(tag, 'Missing robots meta tag.');
	const content = tag.match(/\bcontent=["']([^"']*)["']/i)?.[1];
	assert.ok(content !== undefined, 'Missing robots meta content.');
	return content;
}

function tagAttribute(tag, name) {
	return tag.match(new RegExp(`\\b${name}=["']([^"']*)["']`, 'i'))?.[1];
}

function canonicalHrefs(html) {
	return [...html.matchAll(/<link\b[^>]*\brel=["']canonical["'][^>]*>/gi)].map((match) =>
		tagAttribute(match[0], 'href')
	);
}

function ogUrlContents(html) {
	return [...html.matchAll(/<meta\b[^>]*\bproperty=["']og:url["'][^>]*>/gi)].map((match) =>
		tagAttribute(match[0], 'content')
	);
}

function assertNoCanonical(html, label) {
	assert.deepEqual(canonicalHrefs(html), [], `${label} must not emit a canonical link`);
	assert.deepEqual(ogUrlContents(html), [], `${label} must not emit og:url`);
}

function assertSingleCanonical(html, expected, label) {
	assert.equal(expected.includes('?'), false, `${label} canonical must not include a query`);
	assert.equal(expected.includes('#'), false, `${label} canonical must not include a hash`);
	assert.deepEqual(canonicalHrefs(html), [expected], `${label} must emit exactly one canonical`);
	assert.deepEqual(ogUrlContents(html), [expected], `${label} must emit exactly one og:url`);
}

function pageTitle(html) {
	const match = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
	assert.ok(match, 'Missing title tag.');
	return match[1].trim();
}

function assertHome(response, profile, slug) {
	assert.equal(response.status, 200, `GET / expected 200, got ${response.status}`);
	assert.match(
		response.headers.get('cache-control') ?? '',
		/(?:^|,\s*)public\b/,
		'GET / must be publicly cacheable'
	);
	assert.equal(pageTitle(response.body), slug, 'GET / title must match the product slug');
	assert.match(
		response.body,
		/<meta\b[^>]*\bname=["']description["'][^>]*\bcontent=["'][^"']+["']/i,
		'GET / must include a meta description'
	);
	if (profile === 'data')
		assert.ok(
			response.body.includes('Data service not configured'),
			'Data profile must report the disconnected fixed status.'
		);
	if (profile === 'rust')
		assert.ok(
			response.body.includes('/api/backend/health'),
			'Rust profile must link to the health proxy.'
		);
}

async function assertMissing(origin) {
	const missing = await request(origin, '/missing-profile-smoke-page');
	assert.equal(missing.status, 404, 'Missing route must return 404');
	assert.match(metaRobots(missing.body), /noindex/, 'Missing route must be noindex');
	assertNoCanonical(missing.body, 'Missing route');
	assert.match(
		missing.headers.get('cache-control') ?? '',
		/private/,
		'Missing route cache-control must be private'
	);
	assert.match(
		missing.headers.get('cache-control') ?? '',
		/no-store/,
		'Missing route cache-control must be no-store'
	);
}

async function assertPreview(origin, profile, slug) {
	const home = await request(origin, '/');
	assertHome(home, profile, slug);
	assert.match(metaRobots(home.body), /noindex/, 'Preview home must be noindex');
	assertNoCanonical(home.body, 'Preview home');
	const robots = await request(origin, '/robots.txt');
	assert.equal(robots.status, 200, 'GET /robots.txt status');
	assert.match(robots.headers.get('content-type') ?? '', /text\/plain/i, 'robots content type');
	assert.match(robots.body, /User-agent: \*/i, 'robots wildcard group');
	assert.ok(!robots.body.includes('Sitemap:'), 'Preview robots.txt must not list a sitemap');
	const sitemap = await request(origin, '/sitemap.xml');
	assert.equal(sitemap.status, 200, 'GET /sitemap.xml status');
	assert.match(sitemap.headers.get('content-type') ?? '', /xml/i, 'sitemap content type');
	assert.ok(sitemap.body.includes('<urlset'), 'sitemap must return a urlset document');
	assert.ok(!sitemap.body.includes('<loc>'), 'Preview sitemap must not list URLs');
	await assertMissing(origin);
}

async function assertProduction(origin, profile, slug) {
	const home = await request(origin, '/');
	assertHome(home, profile, slug);
	assert.equal(metaRobots(home.body), 'index,follow', 'Production home must be indexable');
	assertSingleCanonical(
		home.body,
		`${PRODUCTION_ORIGIN}/`,
		'Production home must use the explicit PUBLIC_SITE_URL origin'
	);
	const robots = await request(origin, '/robots.txt');
	assert.equal(robots.status, 200, 'GET /robots.txt status');
	assert.ok(
		robots.body.includes(`Sitemap: ${PRODUCTION_ORIGIN}/sitemap.xml`),
		'Production robots.txt must include the absolute sitemap line'
	);
	const sitemap = await request(origin, '/sitemap.xml');
	assert.equal(sitemap.status, 200, 'GET /sitemap.xml status');
	assert.ok(
		sitemap.body.includes(`<loc>${PRODUCTION_ORIGIN}/</loc>`),
		'Production sitemap must include the absolute public page URL'
	);
	assert.equal(
		(sitemap.body.match(/<loc>/g) ?? []).length,
		1,
		'Production sitemap must list only public pages'
	);
	assert.ok(!sitemap.body.includes(origin), 'Sitemap must not use the local request origin');
	assert.ok(!sitemap.body.includes('/api/'), 'Sitemap must not list API routes');
	assert.ok(!sitemap.body.includes('/apps/'), 'Sitemap must not list app routes');
	await assertMissing(origin);
}

async function assertDisconnectedRust(origin) {
	const health = await request(origin, '/api/backend/health', { accept: 'application/json' });
	assert.equal(health.status, 503, 'Rust health proxy must return 503 without RUST_API_URL');
	assert.equal(health.headers.get('cache-control'), 'no-store', 'Rust health cache-control');
	assert.match(
		health.headers.get('content-type') ?? '',
		/application\/json/i,
		'Rust health error content type'
	);
}

async function startFixture() {
	const state = { mode: 'error', hits: 0 };
	const sockets = new Set();
	const server = createHttpServer((req, res) => {
		req.resume();
		state.hits += 1;
		if (req.method !== 'GET' || req.url !== '/health') {
			res.writeHead(404, { 'content-type': 'text/plain' });
			res.end('not found');
			return;
		}
		if (state.mode === 'error') {
			res.writeHead(500, { 'content-type': 'text/plain' });
			res.end('SYNTHETIC_UPSTREAM_ERROR');
			return;
		}
		if (state.mode === 'oversized') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(
				JSON.stringify({
					ok: true,
					stack: 'Rust + Axum',
					version: '1.0.0',
					pad: 'x'.repeat(5000)
				})
			);
			return;
		}
		if (state.mode === 'malformed') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end('{"ok":true');
			return;
		}
		if (state.mode === 'invalid') {
			res.writeHead(200, { 'content-type': 'application/json' });
			res.end(JSON.stringify({ ok: true, stack: 'Synthetic', version: '1.0.0' }));
			return;
		}
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(
			JSON.stringify({
				ok: true,
				stack: 'Rust + Axum',
				version: '1.0.0',
				ignored: 'SYNTHETIC_EXTRA_FIELD'
			})
		);
	});
	server.on('connection', (socket) => {
		sockets.add(socket);
		socket.on('close', () => sockets.delete(socket));
	});
	await new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', resolve);
	});
	const address = server.address();
	const port = typeof address === 'object' && address ? address.port : 0;
	return {
		origin: `http://127.0.0.1:${port}`,
		state,
		close: async () => {
			for (const socket of sockets) socket.destroy();
			await new Promise((resolve) => server.close(() => resolve()));
		}
	};
}

async function assertRustProxyError(response, label) {
	assert.equal(response.status, 502, `${label} must map to 502`);
	assert.equal(response.headers.get('cache-control'), 'no-store', `${label} cache-control`);
	assert.ok(
		!response.body.includes('SYNTHETIC_UPSTREAM_ERROR'),
		`${label} must not leak upstream bodies`
	);
}

async function runRustProxyChecks() {
	const fixture = await startFixture();
	try {
		await withApp({ RUST_API_URL: fixture.origin }, async (app) => {
			fixture.state.mode = 'error';
			await assertRustProxyError(
				await request(app.origin, '/api/backend/health', { accept: 'application/json' }),
				'Upstream 500'
			);
			fixture.state.mode = 'oversized';
			await assertRustProxyError(
				await request(app.origin, '/api/backend/health', { accept: 'application/json' }),
				'Oversized health payload'
			);
			fixture.state.mode = 'malformed';
			await assertRustProxyError(
				await request(app.origin, '/api/backend/health', { accept: 'application/json' }),
				'Malformed health payload'
			);
			fixture.state.mode = 'invalid';
			await assertRustProxyError(
				await request(app.origin, '/api/backend/health', { accept: 'application/json' }),
				'Invalid health payload'
			);
			fixture.state.mode = 'valid';
			const ok = await request(app.origin, '/api/backend/health', {
				accept: 'application/json'
			});
			assert.equal(ok.status, 200, 'Valid synthetic health payload must return 200');
			assert.match(
				ok.headers.get('content-type') ?? '',
				/application\/json/i,
				'health content type'
			);
			assert.equal(ok.headers.get('cache-control'), 'no-store', 'health cache-control');
			assert.deepEqual(JSON.parse(ok.body), {
				ok: true,
				stack: 'Rust + Axum',
				version: '1.0.0'
			});
		});
		assert.ok(fixture.state.hits >= 5, 'Synthetic fixture must receive all proxy requests');
	} finally {
		await fixture.close();
	}
}

async function runProfile(profile, slug) {
	if (!PROFILES.includes(profile)) throw new Error('Unsupported profile: ' + String(profile));
	if (!existsSync(resolve(root, 'build/index.js')))
		throw new Error(`Missing build/index.js. Build the Node output first: ${BUILD_COMMAND}`);
	const preview = { PUBLIC_SITE_URL: PREVIEW_ORIGIN, PUBLIC_SEO_INDEXABLE: 'false' };
	const production = { PUBLIC_SITE_URL: PRODUCTION_ORIGIN, PUBLIC_SEO_INDEXABLE: 'true' };
	if (profile === 'site' || profile === 'data') {
		await withApp(preview, (app) => assertPreview(app.origin, profile, slug));
		await withApp(production, (app) => assertProduction(app.origin, profile, slug));
	} else {
		await withApp(preview, async (app) => {
			await assertPreview(app.origin, profile, slug);
			await assertDisconnectedRust(app.origin);
		});
		await withApp(production, (app) => assertProduction(app.origin, profile, slug));
		await runRustProxyChecks();
	}
	console.log(`Profile smoke passed: ${profile} (${slug}).`);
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
			const profile = options.profile ?? detectProfile();
			const slug = readSlug();
			await runProfile(profile, slug);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
