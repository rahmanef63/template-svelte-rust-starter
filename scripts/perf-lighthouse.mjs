#!/usr/bin/env node
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_LHCI_ORIGIN = 'http://127.0.0.1:4173';
export const DEFAULT_LHCI_RUNS = 3;
export const LHCI_ROUTES = Object.freeze(['/', '/guide']);
export const LAB_ASSERTIONS = Object.freeze({
	performance: 0.9,
	accessibility: 0.95,
	seo: 0.95
});
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

const USAGE = `Usage: node scripts/perf-lighthouse.mjs [options]

Prints a Lighthouse CI preset as JSON (default) or writes it with --emit for a
root lighthouserc.json. The preset asserts lab scores for public indexable pages
(/, /guide): performance >= 0.90, accessibility >= 0.95, seo >= 0.95, using
numberOfRuns medians. It starts the already-built Node output (node build) on
${DEFAULT_LHCI_ORIGIN} with PUBLIC_SITE_URL set to that origin and
PUBLIC_SEO_INDEXABLE=true; run "DEPLOY_TARGET=node bun run build" first.
It does not run a build itself. Reports upload to the gitignored test-results/lhci
directory (no credentials, no remote upload).

Options:
  --emit <path>        Write the JSON preset to path (for example lighthouserc.json).
  --origin <url>       Local app origin (env PERF_LHCI_ORIGIN; default ${DEFAULT_LHCI_ORIGIN}).
  --runs <n>           numberOfRuns (env PERF_LHCI_RUNS; default ${DEFAULT_LHCI_RUNS}).
  --no-start-server    Omit startServerCommand; serve the app yourself.
  --help               Show this help.

Lighthouse lab scores are not field p75 Core Web Vitals. Field p75 needs the
opt-in web-vitals reporter and enough real-user traffic.`;

function normalizeOrigin(value) {
	let url;
	try {
		url = new URL(String(value));
	} catch {
		throw new Error(`Invalid origin: ${String(value)}`);
	}
	if (
		!['http:', 'https:'].includes(url.protocol) ||
		url.username ||
		url.password ||
		url.pathname !== '/' ||
		url.search ||
		url.hash
	) {
		throw new Error(
			'Origin must be an http(s) origin without credentials, path, query or fragment.'
		);
	}
	if (url.protocol === 'http:' && !LOOPBACK_HOSTS.has(url.hostname)) {
		throw new Error('Origin must use HTTPS outside loopback (it is passed as PUBLIC_SITE_URL).');
	}
	return url;
}

export function createLighthousePreset({
	origin = DEFAULT_LHCI_ORIGIN,
	numberOfRuns = DEFAULT_LHCI_RUNS,
	startServer = true
} = {}) {
	const url = normalizeOrigin(origin);
	const normalizedOrigin = url.origin;
	const runs = Number(numberOfRuns);
	if (!Number.isInteger(runs) || runs < 1)
		throw new Error('numberOfRuns must be a positive integer.');
	if (startServer && url.protocol !== 'http:')
		throw new Error('startServer requires a local http:// origin; use startServer: false instead.');
	const port = url.port || (url.protocol === 'https:' ? '443' : '80');
	const serverEnv = [
		'HOST=127.0.0.1',
		`PORT=${port}`,
		`ORIGIN=${normalizedOrigin}`,
		`PUBLIC_SITE_URL=${normalizedOrigin}`,
		'PUBLIC_SEO_INDEXABLE=true',
		'PUBLIC_CONVEX_URL=',
		'RUST_API_URL=',
		'AUTH_ENABLED=false',
		'AI_ENABLED=false',
		'MCP_CLIENT_ENABLED=false',
		'MCP_SERVER_ENABLED=false',
		'PUBLIC_POSTHOG_ENABLED=false',
		'PUBLIC_PWA_ENABLED=false'
	].join(' ');
	const collect = {
		numberOfRuns: runs,
		url: LHCI_ROUTES.map((path) => `${normalizedOrigin}${path}`),
		settings: {
			onlyCategories: ['performance', 'accessibility', 'seo']
		}
	};
	if (startServer) {
		collect.startServerCommand = `${serverEnv} node build`;
		collect.startServerReadyPattern = 'Listening on';
		collect.startServerReadyTimeout = 30_000;
	}
	return {
		ci: {
			collect,
			assert: {
				assertions: {
					'categories:performance': ['error', { minScore: LAB_ASSERTIONS.performance }],
					'categories:accessibility': ['error', { minScore: LAB_ASSERTIONS.accessibility }],
					'categories:seo': ['error', { minScore: LAB_ASSERTIONS.seo }]
				}
			},
			upload: {
				target: 'filesystem',
				outputDir: 'test-results/lhci'
			}
		}
	};
}

export const LIGHTHOUSE_PRESET = createLighthousePreset();

export function parseLighthouseArgs(argv = [], env = process.env) {
	const options = {
		help: false,
		emit: undefined,
		origin: env.PERF_LHCI_ORIGIN?.trim() || DEFAULT_LHCI_ORIGIN,
		numberOfRuns: env.PERF_LHCI_RUNS?.trim() ? Number(env.PERF_LHCI_RUNS) : DEFAULT_LHCI_RUNS,
		startServer: true
	};
	for (let index = 0; index < argv.length; index += 1) {
		const raw = argv[index];
		if (raw === '--help' || raw === '-h') {
			options.help = true;
			continue;
		}
		if (raw === '--no-start-server') {
			options.startServer = false;
			continue;
		}
		let key = raw;
		let value;
		const equalsIndex = raw.indexOf('=');
		if (raw.startsWith('--') && equalsIndex !== -1) {
			key = raw.slice(0, equalsIndex);
			value = raw.slice(equalsIndex + 1);
		}
		if (key === '--emit' || key === '--origin' || key === '--runs') {
			if (value === undefined) {
				value = argv[index + 1];
				if (value === undefined || value.startsWith('--'))
					throw new Error(`${key} requires a value. Run with --help for usage.`);
				index += 1;
			}
			if (key === '--emit') options.emit = value;
			if (key === '--origin') options.origin = value;
			if (key === '--runs') options.numberOfRuns = Number(value);
			continue;
		}
		throw new Error(`Unknown argument: ${raw}. Run with --help for usage.`);
	}
	options.origin = normalizeOrigin(options.origin).origin;
	if (!Number.isInteger(options.numberOfRuns) || options.numberOfRuns < 1)
		throw new Error('--runs / PERF_LHCI_RUNS must be a positive integer.');
	return options;
}

function main() {
	const options = parseLighthouseArgs(process.argv.slice(2));
	if (options.help) {
		process.stdout.write(`${USAGE}\n`);
		return 0;
	}
	const preset = createLighthousePreset({
		origin: options.origin,
		numberOfRuns: options.numberOfRuns,
		startServer: options.startServer
	});
	const json = `${JSON.stringify(preset, null, 2)}\n`;
	if (options.emit) {
		const target = resolve(process.cwd(), options.emit);
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(target, json);
		console.log(`Wrote Lighthouse CI preset to ${options.emit}`);
	} else {
		process.stdout.write(json);
	}
	return 0;
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	try {
		process.exitCode = main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
