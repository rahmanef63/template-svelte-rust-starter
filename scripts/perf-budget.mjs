#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, realpathSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_COMMAND = 'DEPLOY_TARGET=node bun run build';
const STARTUP_TIMEOUT_MS = 30_000;
const NAVIGATION_TIMEOUT_MS = 30_000;
const NETWORK_IDLE_TIMEOUT_MS = 10_000;
const STOP_TIMEOUT_MS = 5_000;
const LOG_LIMIT = 8_000;

export const KIB = 1024;
export const DEFAULT_LANDING_BUDGET_KIB = 250;
export const DEFAULT_DASHBOARD_BUDGET_KIB = 350;
export const BUDGET_ENV = Object.freeze({
	landing: 'PERF_BUDGET_LANDING_KIB',
	dashboard: 'PERF_BUDGET_DASHBOARD_KIB'
});
export const BUDGETED_ROUTES = Object.freeze([
	Object.freeze({ path: '/', kind: 'landing', optional: false }),
	Object.freeze({ path: '/guide', kind: 'landing', optional: true }),
	Object.freeze({ path: '/apps/dashboard', kind: 'dashboard', optional: false })
]);

const SAFE_ENV = Object.freeze({
	HOST: '127.0.0.1',
	PUBLIC_SEO_INDEXABLE: 'false',
	PUBLIC_CONVEX_URL: '',
	RUST_API_URL: '',
	AUTH_ENABLED: 'false',
	AI_ENABLED: 'false',
	MCP_CLIENT_ENABLED: 'false',
	MCP_SERVER_ENABLED: 'false',
	PUBLIC_POSTHOG_ENABLED: 'false',
	PUBLIC_PWA_ENABLED: 'false',
	PUBLIC_WEBMCP_ENABLED: 'false',
	PUBLIC_PERF_VITALS_ENABLED: 'false',
	PAYMENTS_ENABLED: 'false',
	EMAIL_ENABLED: 'false',
	GCP_ENABLED: 'false',
	CLOUDFLARE_ENABLED: 'false'
});
const CLEARED_ENV_KEYS = [
	'PUBLIC_GOOGLE_SITE_VERIFICATION',
	'PUBLIC_BING_SITE_VERIFICATION',
	'PUBLIC_TWITTER_SITE',
	'PUBLIC_POSTHOG_KEY',
	'PUBLIC_POSTHOG_HOST'
];

const USAGE = `Usage: node scripts/perf-budget.mjs [options]

Measures initial JavaScript transfer bytes per route against the already-built
standalone Node app (${BUILD_COMMAND}). The script starts and stops its own server
on an isolated loopback port; do not run it concurrently with another build or server.

Routes:
  /                 landing    <= ${DEFAULT_LANDING_BUDGET_KIB} KiB (${BUDGET_ENV.landing})
  /guide            landing    <= ${DEFAULT_LANDING_BUDGET_KIB} KiB (skipped clearly when HTTP 404)
  /apps/dashboard   dashboard  <= ${DEFAULT_DASHBOARD_BUDGET_KIB} KiB (${BUDGET_ENV.dashboard})

Measurement: headless Chromium via Playwright, a fresh browser context and CDP
Network.setCacheDisabled per route, navigation followed to completion and bounded
network idle. Initial same-origin JavaScript resources are read from
PerformanceResourceTiming entries (initiatorType "script" or .js/.mjs pathname).
Bytes use transferSize when available, otherwise encodedBodySize; duplicate paths
are merged. transferSize includes response headers and any redirect overhead.

Options:
  --landing-kib <n>      Landing budget in KiB (overrides ${BUDGET_ENV.landing}).
  --dashboard-kib <n>    Dashboard budget in KiB (overrides ${BUDGET_ENV.dashboard}).
  --verbose              Print per-file JS resource breakdown.
  --json                 Print a machine-readable JSON report instead of the table.
  --root <dir>           Built application root (env PERF_BUDGET_ROOT; default repo root).
  --help                 Show this help.

Environment:
  ${BUDGET_ENV.landing}    Default ${DEFAULT_LANDING_BUDGET_KIB}.
  ${BUDGET_ENV.dashboard}  Default ${DEFAULT_DASHBOARD_BUDGET_KIB}.
  PERF_BUDGET_ROOT        Built app root when measuring an isolated build.
  PLAYWRIGHT_BROWSERS_PATH / PLAYWRIGHT_CHROME_PATH respected by Playwright.

Prerequisite: ${BUILD_COMMAND}`;

function parseKib(value, label) {
	const text = typeof value === 'number' ? String(value) : value;
	if (typeof text !== 'string' || text.trim() === '')
		throw new Error(`${label} must be a positive number of KiB.`);
	const number = Number(text);
	if (!Number.isFinite(number) || number <= 0)
		throw new Error(`${label} must be a positive number of KiB.`);
	return number;
}

function readEnvKib(env, key, fallback) {
	const raw = env?.[key];
	if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
	return parseKib(String(raw), key);
}

export function resolveBudgetOptions(argv = [], env = process.env) {
	const options = {
		help: false,
		verbose: false,
		json: false,
		root: env?.PERF_BUDGET_ROOT || defaultRoot,
		budgets: {
			landingKib: readEnvKib(env, BUDGET_ENV.landing, DEFAULT_LANDING_BUDGET_KIB),
			dashboardKib: readEnvKib(env, BUDGET_ENV.dashboard, DEFAULT_DASHBOARD_BUDGET_KIB)
		}
	};
	for (let index = 0; index < argv.length; index += 1) {
		const raw = argv[index];
		if (raw === '--help' || raw === '-h') {
			options.help = true;
			continue;
		}
		if (raw === '--verbose') {
			options.verbose = true;
			continue;
		}
		if (raw === '--json') {
			options.json = true;
			continue;
		}
		let key = raw;
		let value;
		const equalsIndex = raw.indexOf('=');
		if (raw.startsWith('--') && equalsIndex !== -1) {
			key = raw.slice(0, equalsIndex);
			value = raw.slice(equalsIndex + 1);
		}
		if (key === '--root') {
			if (value === undefined) {
				value = argv[index + 1];
				if (value === undefined || value.startsWith('--'))
					throw new Error('--root requires a directory path. Run with --help for usage.');
				index += 1;
			}
			if (!value.trim()) throw new Error('--root requires a directory path.');
			options.root = resolve(defaultRoot, value);
			continue;
		}
		if (key === '--landing-kib' || key === '--dashboard-kib') {
			if (value === undefined) {
				value = argv[index + 1];
				if (value === undefined || value.startsWith('--'))
					throw new Error(`${key} requires a positive number of KiB. Run with --help for usage.`);
				index += 1;
			}
			const kib = parseKib(value, key);
			if (key === '--landing-kib') options.budgets.landingKib = kib;
			else options.budgets.dashboardKib = kib;
			continue;
		}
		throw new Error(`Unknown argument: ${raw}. Run with --help for usage.`);
	}
	return options;
}

export function routeBudgetKib(kind, budgets) {
	if (kind === 'landing') return budgets.landingKib;
	if (kind === 'dashboard') return budgets.dashboardKib;
	throw new Error(`Unknown budget kind: ${String(kind)}`);
}

export function routeBudgetBytes(kind, budgets) {
	return Math.round(routeBudgetKib(kind, budgets) * KIB);
}

export function formatKib(bytes) {
	return `${(bytes / KIB).toFixed(1)} KiB`;
}

export function evaluateRouteResult(result, budgets) {
	const budgetKib = routeBudgetKib(result.kind, budgets);
	const budgetBytes = routeBudgetBytes(result.kind, budgets);
	if (result.status === 'skipped') {
		return {
			outcome: 'skipped',
			actualBytes: 0,
			budgetKib,
			budgetBytes,
			exceededBy: 0,
			reason: result.reason ?? 'Skipped'
		};
	}
	if (result.status !== 'ok') {
		return {
			outcome: 'error',
			actualBytes: 0,
			budgetKib,
			budgetBytes,
			exceededBy: 0,
			reason: result.reason ?? 'Measurement failed'
		};
	}
	const actualBytes = Number.isFinite(result.transferBytes)
		? Math.max(0, Math.round(result.transferBytes))
		: 0;
	const exceededBy = Math.max(0, actualBytes - budgetBytes);
	return {
		outcome: exceededBy > 0 ? 'fail' : 'pass',
		actualBytes,
		budgetKib,
		budgetBytes,
		exceededBy
	};
}

export function evaluateBudgetResults(results, budgets) {
	const evaluations = results.map((result) => ({
		result,
		evaluation: evaluateRouteResult(result, budgets)
	}));
	const failures = [];
	for (const { result, evaluation } of evaluations) {
		if (evaluation.outcome === 'fail') {
			failures.push(
				`PERF BUDGET FAILED: ${result.path} [${result.kind}] initial JS transfer ${evaluation.actualBytes} B (${formatKib(evaluation.actualBytes)}) exceeds the ${evaluation.budgetKib} KiB budget (${evaluation.budgetBytes} B) by ${evaluation.exceededBy} B. Reduce client JS for this route, or raise ${BUDGET_ENV[result.kind]} explicitly after reviewing the bundle delta.`
			);
		} else if (evaluation.outcome === 'error') {
			failures.push(`PERF BUDGET ERROR: ${result.path} [${result.kind}] ${evaluation.reason}`);
		}
	}
	return { ok: failures.length === 0, failures, evaluations };
}

export function formatBudgetTable(results, budgets) {
	const rows = results.map((result) => {
		const evaluation = evaluateRouteResult(result, budgets);
		const budget = `${evaluation.budgetKib} KiB (${evaluation.budgetBytes} B)`;
		if (evaluation.outcome === 'pass' || evaluation.outcome === 'fail') {
			return {
				route: result.path,
				kind: result.kind,
				status: evaluation.outcome === 'pass' ? 'PASS' : 'FAIL',
				transfer: `${evaluation.actualBytes} B (${formatKib(evaluation.actualBytes)})`,
				budget,
				headroom:
					evaluation.outcome === 'pass'
						? formatKib(evaluation.budgetBytes - evaluation.actualBytes)
						: `-${formatKib(evaluation.exceededBy)}`
			};
		}
		return {
			route: result.path,
			kind: result.kind,
			status: evaluation.outcome === 'skipped' ? 'SKIP' : 'ERROR',
			transfer: evaluation.outcome === 'skipped' ? 'skipped' : 'measurement error',
			budget,
			headroom: 'n/a'
		};
	});
	const headers = {
		route: 'Route',
		kind: 'Kind',
		status: 'Status',
		transfer: 'JS transfer',
		budget: 'Budget',
		headroom: 'Headroom'
	};
	const keys = Object.keys(headers);
	const widths = Object.fromEntries(
		keys.map((key) => [
			key,
			Math.max(headers[key].length, ...rows.map((row) => String(row[key]).length))
		])
	);
	const line = (row) =>
		keys
			.map((key) => String(row[key]).padEnd(widths[key]))
			.join('  ')
			.trimEnd();
	return [
		line(headers),
		keys.map((key) => '-'.repeat(widths[key])).join('  '),
		...rows.map(line)
	].join('\n');
}

export function formatBudgetReport(results, budgets, options = {}) {
	const lines = [
		'Initial JS transfer budget (local Node app, headless Chromium, cache disabled)',
		'',
		formatBudgetTable(results, budgets),
		''
	];
	const notes = [];
	for (const result of results) {
		const evaluation = evaluateRouteResult(result, budgets);
		if (evaluation.outcome === 'skipped')
			notes.push(`Skipped ${result.path}: ${evaluation.reason}`);
		if (evaluation.outcome === 'error') notes.push(`Error ${result.path}: ${evaluation.reason}`);
		if (result.redirected && result.finalUrl)
			notes.push(`Redirected ${result.path} -> ${result.finalUrl}`);
	}
	if (notes.length) {
		lines.push('Notes:', ...notes.map((note) => `- ${note}`), '');
	}
	if (options.verbose) {
		for (const result of results) {
			if (result.status !== 'ok') continue;
			const resources = result.resources ?? [];
			lines.push(`${result.path} JS resources (${resources.length}):`);
			for (const resource of resources) {
				lines.push(
					`  ${String(resource.transferBytes).padStart(8)} B  ${formatKib(resource.transferBytes).padStart(9)}  ${resource.path}`
				);
			}
			lines.push('');
		}
	}
	lines.push(
		`Budgets: landing <= ${budgets.landingKib} KiB (${BUDGET_ENV.landing}), dashboard <= ${budgets.dashboardKib} KiB (${BUDGET_ENV.dashboard}).`
	);
	lines.push(
		`Tune from observed actuals with ${BUDGET_ENV.landing} / ${BUDGET_ENV.dashboard} or --landing-kib / --dashboard-kib.`
	);
	return lines.join('\n');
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
	if (!(port > 0)) throw new Error('Could not allocate a loopback port.');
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

function serverEnv(origin, port) {
	const env = { ...process.env };
	for (const key of CLEARED_ENV_KEYS) delete env[key];
	Object.assign(env, SAFE_ENV, {
		PORT: String(port),
		ORIGIN: origin,
		PUBLIC_SITE_URL: origin
	});
	return env;
}

async function startApp(root = defaultRoot) {
	if (!existsSync(resolve(root, 'build', 'index.js')))
		throw new Error(`Missing build/index.js. Build the Node output first: ${BUILD_COMMAND}`);
	const port = await pickPort();
	const origin = `http://127.0.0.1:${port}`;
	const child = spawn(process.execPath, ['build'], {
		cwd: root,
		env: serverEnv(origin, port),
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

async function launchBrowser() {
	let playwright;
	try {
		playwright = await import('@playwright/test');
	} catch (error) {
		throw new Error(
			`Playwright is required for perf-budget; install devDependencies with bun install. ${
				error instanceof Error ? error.message : String(error)
			}`,
			{ cause: error }
		);
	}
	const executablePath = process.env.PLAYWRIGHT_CHROME_PATH?.trim();
	return playwright.chromium.launch({
		headless: true,
		...(executablePath ? { executablePath } : {})
	});
}

async function measureRoute(browser, origin, route) {
	const context = await browser.newContext({ serviceWorkers: 'block' });
	try {
		const page = await context.newPage();
		const cdp = await context.newCDPSession(page);
		await cdp.send('Network.enable');
		await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
		const response = await page.goto(origin + route.path, {
			waitUntil: 'load',
			timeout: NAVIGATION_TIMEOUT_MS
		});
		if (!response) throw new Error(`Navigation to ${route.path} returned no response.`);
		const httpStatus = response.status();
		const finalUrl = page.url();
		if (route.optional && httpStatus === 404) {
			return {
				...route,
				status: 'skipped',
				httpStatus,
				reason: `HTTP 404 (${route.path} is not present in this build)`,
				transferBytes: 0,
				encodedBytes: 0,
				resources: [],
				finalUrl,
				redirected: false
			};
		}
		if (httpStatus !== 200) {
			return {
				...route,
				status: 'error',
				httpStatus,
				reason: `Expected HTTP 200, got ${httpStatus}`,
				transferBytes: 0,
				encodedBytes: 0,
				resources: [],
				finalUrl,
				redirected: false
			};
		}
		await page
			.waitForLoadState('networkidle', { timeout: NETWORK_IDLE_TIMEOUT_MS })
			.catch(() => {});
		const measured = await page.evaluate(() => {
			const pageOrigin = location.origin;
			const byPath = new Map();
			for (const entry of performance.getEntriesByType('resource')) {
				if (!entry.name.startsWith(`${pageOrigin}/`)) continue;
				const url = new URL(entry.name);
				const isScript = entry.initiatorType === 'script' || /\.m?js$/i.test(url.pathname);
				if (!isScript) continue;
				const encodedBytes = Number.isFinite(entry.encodedBodySize)
					? Math.max(0, Math.round(entry.encodedBodySize))
					: 0;
				const transferBytes =
					Number.isFinite(entry.transferSize) && entry.transferSize > 0
						? Math.max(0, Math.round(entry.transferSize))
						: encodedBytes;
				const decodedBytes = Number.isFinite(entry.decodedBodySize)
					? Math.max(0, Math.round(entry.decodedBodySize))
					: 0;
				const existing = byPath.get(url.pathname);
				if (!existing || transferBytes > existing.transferBytes) {
					byPath.set(url.pathname, {
						path: url.pathname,
						transferBytes,
						encodedBytes,
						decodedBytes
					});
				}
			}
			return {
				resources: [...byPath.values()].sort((a, b) => a.path.localeCompare(b.path))
			};
		});
		const resources = measured.resources;
		const transferBytes = resources.reduce((sum, resource) => sum + resource.transferBytes, 0);
		const encodedBytes = resources.reduce((sum, resource) => sum + resource.encodedBytes, 0);
		let redirected = false;
		try {
			redirected = new URL(finalUrl).pathname !== route.path;
		} catch {
			redirected = false;
		}
		return {
			...route,
			status: 'ok',
			httpStatus,
			finalUrl,
			redirected,
			transferBytes,
			encodedBytes,
			resources
		};
	} finally {
		await context.close();
	}
}

async function runPerfBudget(options) {
	const app = await startApp(options.root ?? defaultRoot);
	let browser;
	let primaryError;
	const results = [];
	try {
		browser = await launchBrowser();
		for (const route of BUDGETED_ROUTES) {
			try {
				results.push(await measureRoute(browser, app.origin, route));
			} catch (error) {
				results.push({
					...route,
					status: 'error',
					reason: error instanceof Error ? error.message : String(error),
					transferBytes: 0,
					encodedBytes: 0,
					resources: []
				});
			}
		}
	} catch (error) {
		primaryError = error;
	}
	let cleanupError;
	try {
		await browser?.close();
	} catch (error) {
		if (primaryError) console.error('Browser cleanup failed:', error);
		else cleanupError = error;
	}
	try {
		await app.stop();
	} catch (error) {
		if (primaryError) console.error('Server cleanup failed:', error);
		else cleanupError ??= error;
	}
	if (primaryError) {
		const serverLogs = app.logs().trim();
		if (primaryError instanceof Error && serverLogs)
			primaryError.message += `\n--- server output ---\n${serverLogs}`;
		throw primaryError;
	}
	if (cleanupError) throw cleanupError;
	const evaluation = evaluateBudgetResults(results, options.budgets);
	if (options.json) {
		console.log(
			JSON.stringify(
				{
					ok: evaluation.ok,
					budgets: options.budgets,
					routes: results.map((result, index) => ({
						...result,
						evaluation: evaluation.evaluations[index].evaluation
					})),
					failures: evaluation.failures
				},
				null,
				2
			)
		);
	} else {
		console.log(formatBudgetReport(results, options.budgets, { verbose: options.verbose }));
		if (!evaluation.ok) {
			console.error('');
			for (const failure of evaluation.failures) console.error(failure);
		} else {
			console.log('Result: PASS - all measured routes are within the initial JS transfer budget.');
		}
	}
	return evaluation.ok ? 0 : 1;
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	try {
		const options = resolveBudgetOptions(process.argv.slice(2));
		if (options.help) {
			process.stdout.write(`${USAGE}\n`);
		} else {
			process.exitCode = await runPerfBudget(options);
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
