#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULTS = Object.freeze({
	baseUrl: 'http://127.0.0.1:4199',
	concurrency: 2,
	requests: 20,
	timeoutMs: 5_000,
	p95Ms: 1_000,
	maxErrorRate: 0,
	paths: Object.freeze(['/', '/guide', '/robots.txt'])
});

export const LIMITS = Object.freeze({
	concurrency: Object.freeze({ min: 1, max: 8 }),
	requests: Object.freeze({ min: 1, max: 200 }),
	timeoutMs: Object.freeze({ min: 100, max: 30_000 }),
	p95Ms: Object.freeze({ min: 1, max: 60_000 }),
	maxErrorRate: Object.freeze({ min: 0, max: 1 })
});

export const ENV = Object.freeze({
	baseUrl: 'LOAD_SMOKE_BASE_URL',
	concurrency: 'LOAD_SMOKE_CONCURRENCY',
	requests: 'LOAD_SMOKE_REQUESTS',
	timeoutMs: 'LOAD_SMOKE_TIMEOUT_MS',
	p95Ms: 'LOAD_SMOKE_P95_MS',
	maxErrorRate: 'LOAD_SMOKE_MAX_ERROR_RATE',
	paths: 'LOAD_SMOKE_PATHS'
});

export const ALLOWED_PATHS = Object.freeze(['/', '/guide', '/robots.txt']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

const USAGE = `Usage: node scripts/load-smoke.mjs [options]

Bounded, local-only low-volume performance smoke. It sends safe GET requests to
allowlisted public paths on an explicit loopback origin, without retries and
without following redirects. It is not a capacity, soak or stress test.

Options:
  --base-url <url>         Loopback http(s) origin. Default ${DEFAULTS.baseUrl}
                           (or ${ENV.baseUrl}). Only localhost, 127.0.0.1 and ::1.
  --concurrency <n>        In-flight requests, integer 1..8. Default ${DEFAULTS.concurrency}.
  --requests <n>           Fixed total requests, integer 1..200. Default ${DEFAULTS.requests}.
  --timeout-ms <n>         Per-request AbortSignal.timeout budget, 100..30000. Default ${DEFAULTS.timeoutMs}.
  --p95-ms <n>             p95 latency budget in milliseconds, 1..60000. Default ${DEFAULTS.p95Ms}.
  --max-error-rate <n>     Error rate budget as a fraction 0..1. Default ${DEFAULTS.maxErrorRate}.
  --paths <list>           Comma-separated subset of allowlisted paths: ${ALLOWED_PATHS.join(', ')}.
  --help                   Show this help.

Environment: ${Object.values(ENV).join(', ')}. CLI values override environment values.

Safety: only GET on ${ALLOWED_PATHS.join(', ')}; no auth, mutations, providers or external
hosts. Exit code 1 on invalid arguments, unsafe URL, latency budget failure, error
budget failure or an unavailable server.`;

function envValue(env, key) {
	const raw = env?.[key];
	if (raw === undefined || raw === null || String(raw).trim() === '') return undefined;
	return String(raw).trim();
}

export function normalizeLoopbackBaseUrl(value) {
	const text = typeof value === 'string' ? value.trim() : '';
	if (!text) throw new Error('Base URL must be a loopback http(s) URL.');
	let url;
	try {
		url = new URL(text);
	} catch {
		throw new Error(`Base URL is not a valid URL: ${JSON.stringify(text)}.`);
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		throw new Error('Base URL must use http or https.');
	if (url.username || url.password) throw new Error('Base URL must not include credentials.');
	if (url.search || url.hash)
		throw new Error('Base URL must not include a query string or fragment.');
	if (!LOOPBACK_HOSTS.has(url.hostname.toLowerCase()))
		throw new Error(
			`Base URL host must be loopback (localhost, 127.0.0.1 or ::1); refused ${JSON.stringify(url.hostname)}.`
		);
	if (url.pathname !== '/' && url.pathname !== '')
		throw new Error('Base URL must be an origin without a path.');
	return url.origin;
}

export function parsePaths(value) {
	const list = Array.isArray(value)
		? value.map((item) => String(item).trim())
		: String(value)
				.split(',')
				.map((item) => item.trim())
				.filter(Boolean);
	if (!list.length) throw new Error('At least one allowlisted public path is required.');
	for (const path of list) {
		if (!ALLOWED_PATHS.includes(path))
			throw new Error(
				`Path ${JSON.stringify(path)} is not allowlisted; allowed GET paths are ${ALLOWED_PATHS.join(', ')}.`
			);
	}
	return [...new Set(list)];
}

function parseBounded(raw, { label, flag, envName, min, max, integer = false }) {
	const text = typeof raw === 'number' ? String(raw) : raw;
	if (typeof text !== 'string' || !/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(text.trim()))
		throw new Error(
			`${label} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max} (${flag} / ${envName}).`
		);
	const value = Number(text.trim());
	if (
		!Number.isFinite(value) ||
		(integer && !Number.isInteger(value)) ||
		value < min ||
		value > max
	)
		throw new Error(
			`${label} must be ${integer ? 'an integer' : 'a number'} between ${min} and ${max} (${flag} / ${envName}); got ${JSON.stringify(text)}.`
		);
	return value;
}

export function resolveLoadOptions(argv = [], env = process.env) {
	const options = {
		help: false,
		baseUrl: normalizeLoopbackBaseUrl(envValue(env, ENV.baseUrl) ?? DEFAULTS.baseUrl),
		concurrency: parseBounded(envValue(env, ENV.concurrency) ?? DEFAULTS.concurrency, {
			label: 'concurrency',
			flag: '--concurrency',
			envName: ENV.concurrency,
			...LIMITS.concurrency,
			integer: true
		}),
		requests: parseBounded(envValue(env, ENV.requests) ?? DEFAULTS.requests, {
			label: 'requests',
			flag: '--requests',
			envName: ENV.requests,
			...LIMITS.requests,
			integer: true
		}),
		timeoutMs: parseBounded(envValue(env, ENV.timeoutMs) ?? DEFAULTS.timeoutMs, {
			label: 'timeout',
			flag: '--timeout-ms',
			envName: ENV.timeoutMs,
			...LIMITS.timeoutMs,
			integer: true
		}),
		p95Ms: parseBounded(envValue(env, ENV.p95Ms) ?? DEFAULTS.p95Ms, {
			label: 'p95 latency budget',
			flag: '--p95-ms',
			envName: ENV.p95Ms,
			...LIMITS.p95Ms
		}),
		maxErrorRate: parseBounded(envValue(env, ENV.maxErrorRate) ?? DEFAULTS.maxErrorRate, {
			label: 'error rate budget',
			flag: '--max-error-rate',
			envName: ENV.maxErrorRate,
			...LIMITS.maxErrorRate
		}),
		paths: parsePaths(envValue(env, ENV.paths) ?? DEFAULTS.paths)
	};

	for (let index = 0; index < argv.length; index += 1) {
		const raw = argv[index];
		if (raw === '--help' || raw === '-h') {
			options.help = true;
			continue;
		}
		let key = raw;
		let value;
		const equalsIndex = raw.indexOf('=');
		if (raw.startsWith('--') && equalsIndex !== -1) {
			key = raw.slice(0, equalsIndex);
			value = raw.slice(equalsIndex + 1);
		}
		const takeValue = () => {
			if (value !== undefined) {
				if (value === '') throw new Error(`${key} requires a value. Run with --help for usage.`);
				return value;
			}
			const next = argv[index + 1];
			if (next === undefined || next.startsWith('--'))
				throw new Error(`${key} requires a value. Run with --help for usage.`);
			index += 1;
			return next;
		};
		switch (key) {
			case '--base-url':
				options.baseUrl = normalizeLoopbackBaseUrl(takeValue());
				break;
			case '--concurrency':
				options.concurrency = parseBounded(takeValue(), {
					label: 'concurrency',
					flag: '--concurrency',
					envName: ENV.concurrency,
					...LIMITS.concurrency,
					integer: true
				});
				break;
			case '--requests':
				options.requests = parseBounded(takeValue(), {
					label: 'requests',
					flag: '--requests',
					envName: ENV.requests,
					...LIMITS.requests,
					integer: true
				});
				break;
			case '--timeout-ms':
				options.timeoutMs = parseBounded(takeValue(), {
					label: 'timeout',
					flag: '--timeout-ms',
					envName: ENV.timeoutMs,
					...LIMITS.timeoutMs,
					integer: true
				});
				break;
			case '--p95-ms':
				options.p95Ms = parseBounded(takeValue(), {
					label: 'p95 latency budget',
					flag: '--p95-ms',
					envName: ENV.p95Ms,
					...LIMITS.p95Ms
				});
				break;
			case '--max-error-rate':
				options.maxErrorRate = parseBounded(takeValue(), {
					label: 'error rate budget',
					flag: '--max-error-rate',
					envName: ENV.maxErrorRate,
					...LIMITS.maxErrorRate
				});
				break;
			case '--paths':
				options.paths = parsePaths(takeValue());
				break;
			default:
				throw new Error(`Unknown argument: ${raw}. Run with --help for usage.`);
		}
	}
	return options;
}

export function computeLatencyStats(durationsMs) {
	const values = Array.isArray(durationsMs)
		? durationsMs
				.filter((value) => typeof value === 'number' && Number.isFinite(value) && value >= 0)
				.sort((a, b) => a - b)
		: [];
	if (!values.length) return { count: 0, min: 0, p50: 0, p95: 0, max: 0 };
	const percentile = (percent) => {
		const rank = Math.ceil((percent / 100) * values.length);
		return values[Math.min(values.length - 1, Math.max(0, rank - 1))];
	};
	return {
		count: values.length,
		min: values[0],
		p50: percentile(50),
		p95: percentile(95),
		max: values.at(-1)
	};
}

export function formatMs(value) {
	return Number.isFinite(value) ? value.toFixed(1) : 'n/a';
}

export function formatPercent(rate) {
	return `${(Math.max(0, rate) * 100).toFixed(2)}%`;
}

export function evaluateLoadResult({ requests, errors, durationsMs, p95Ms, maxErrorRate }) {
	const stats = computeLatencyStats(durationsMs);
	const errorRate = requests > 0 ? errors / requests : 1;
	const failures = [];
	if (stats.p95 > p95Ms) {
		failures.push(
			`LOAD SMOKE FAILED: metric "p95 latency" actual ${formatMs(stats.p95)} ms exceeds budget ${formatMs(p95Ms)} ms (--p95-ms / ${ENV.p95Ms}).`
		);
	}
	if (errorRate > maxErrorRate) {
		failures.push(
			`LOAD SMOKE FAILED: metric "error rate" actual ${errors}/${requests} (${formatPercent(errorRate)}) exceeds budget ${formatPercent(maxErrorRate)} (--max-error-rate / ${ENV.maxErrorRate}).`
		);
	}
	return { ok: failures.length === 0, stats, errorRate, failures };
}

function describeError(cause, timeoutMs) {
	if (cause instanceof Error) {
		const code =
			cause.cause && typeof cause.cause === 'object' && 'code' in cause.cause
				? String(cause.cause.code)
				: undefined;
		if (cause.name === 'TimeoutError' || cause.name === 'AbortError')
			return `timeout or abort after ${timeoutMs} ms`;
		return `${cause.name}: ${cause.message}${code ? ` (${code})` : ''}`;
	}
	return 'request failed';
}

export async function runLoadSmoke(options, { fetchImpl = globalThis.fetch } = {}) {
	if (typeof fetchImpl !== 'function') throw new Error('A fetch implementation is required.');
	const durationsMs = new Array(options.requests);
	const errorSamples = [];
	let nextIndex = 0;
	let errors = 0;

	const worker = async () => {
		while (true) {
			const index = nextIndex;
			nextIndex += 1;
			if (index >= options.requests) return;
			const path = options.paths[index % options.paths.length];
			const startedAt = performance.now();
			try {
				const response = await fetchImpl(`${options.baseUrl}${path}`, {
					method: 'GET',
					headers: { accept: 'text/html,application/json,text/plain;q=0.9,*/*;q=0.1' },
					redirect: 'manual',
					signal: AbortSignal.timeout(options.timeoutMs)
				});
				await response.arrayBuffer();
				if (response.status !== 200) {
					errors += 1;
					errorSamples.push(`GET ${path} -> HTTP ${response.status}`);
				}
			} catch (cause) {
				errors += 1;
				errorSamples.push(`GET ${path} -> ${describeError(cause, options.timeoutMs)}`);
			} finally {
				durationsMs[index] = performance.now() - startedAt;
			}
		}
	};

	const workers = Array.from({ length: Math.min(options.concurrency, options.requests) }, () =>
		worker()
	);
	await Promise.all(workers);

	const evaluation = evaluateLoadResult({
		requests: options.requests,
		errors,
		durationsMs,
		p95Ms: options.p95Ms,
		maxErrorRate: options.maxErrorRate
	});
	return {
		...evaluation,
		requests: options.requests,
		errors,
		errorSamples,
		durationsMs,
		options
	};
}

export function formatLoadSummary(result) {
	const { options, stats, errorRate, requests, errors, ok } = result;
	return [
		'Load smoke (local loopback performance smoke; not a capacity, soak or stress test)',
		`  base-url     ${options.baseUrl}`,
		`  paths        ${options.paths.join(', ')}`,
		'  method       GET only (no redirects, no retries)',
		`  concurrency  ${options.concurrency}`,
		`  requests     ${requests}`,
		`  errors       ${errors}`,
		`  p50          ${formatMs(stats.p50)} ms`,
		`  p95          ${formatMs(stats.p95)} ms`,
		`  error rate   ${formatPercent(errorRate)} (${errors}/${requests})`,
		`  p95 budget   ${formatMs(options.p95Ms)} ms`,
		`  error budget ${formatPercent(options.maxErrorRate)}`,
		`  timeout      ${options.timeoutMs} ms per request`,
		`  result       ${ok ? 'PASS' : 'FAIL'}`
	].join('\n');
}

async function main() {
	const options = resolveLoadOptions(process.argv.slice(2));
	if (options.help) {
		process.stdout.write(`${USAGE}\n`);
		return 0;
	}
	const result = await runLoadSmoke(options);
	console.log(formatLoadSummary(result));
	if (result.errorSamples.length) {
		console.error('Request failures (no retries):');
		for (const sample of result.errorSamples.slice(0, 5)) console.error(`  ${sample}`);
		if (result.errorSamples.length > 5)
			console.error(`  ... and ${result.errorSamples.length - 5} more`);
	}
	if (!result.ok) {
		for (const failure of result.failures) console.error(failure);
		return 1;
	}
	return 0;
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	try {
		process.exitCode = await main();
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
