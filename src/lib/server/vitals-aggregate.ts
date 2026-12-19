// Field RUM p75 aggregator for JSONL vitals lines. Pure aggregation functions
// plus a Node/Bun CLI entrypoint; no network, credentials or production data.
// Percentile method is nearest-rank and results never claim production traffic.

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
	VITAL_NAMES,
	VITAL_THRESHOLDS,
	rateVital,
	type VitalName,
	type VitalRating
} from '../performance/vitals.ts';
import { sanitizeVitalsReport, type VitalsReportEvent } from './vitals-sink.ts';

export const DEFAULT_VITALS_MIN_SAMPLES = 20;
export const MAX_AGGREGATE_LINE_LENGTH = 2_048;

export interface VitalsAggregateGroup {
	readonly routeId: string;
	readonly name: VitalName;
	readonly release: string;
	readonly sampleCount: number;
	readonly p75: number;
	readonly rating: VitalRating;
	readonly threshold: { readonly good: number; readonly poor: number };
	readonly sufficientSamples: boolean;
	readonly meetsGoodThreshold: boolean;
}

export interface VitalsAggregateResult {
	readonly groups: readonly VitalsAggregateGroup[];
	readonly totalSamples: number;
	readonly skippedLines: number;
	readonly minSamples: number;
}

export interface VitalsAggregateOptions {
	readonly minSamples?: number;
}

export interface VitalsJsonlParseResult {
	readonly events: VitalsReportEvent[];
	readonly skippedLines: number;
}

export interface VitalsCliResult {
	readonly stdout: string;
	readonly stderr: string;
	readonly exitCode: number;
}

function positiveInteger(value: number | undefined, fallback: number): number {
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value < 1) return fallback;
	return value;
}

/** Nearest-rank percentile: index = ceil(p * n) - 1 over ascending finite values. */
export function nearestRankPercentile(
	values: readonly number[],
	percentile = 0.75
): number | undefined {
	if (!Number.isFinite(percentile) || percentile <= 0 || percentile > 1) return undefined;
	const clean = values.filter((value) => typeof value === 'number' && Number.isFinite(value));
	if (clean.length === 0) return undefined;
	const sorted = clean.slice().sort((a, b) => a - b);
	const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(percentile * sorted.length) - 1));
	return sorted[index];
}

/** Parse JSONL, skipping blank, overlong, malformed or non-allowlisted lines without echoing them. */
export function parseVitalsJsonl(text: string): VitalsJsonlParseResult {
	const events: VitalsReportEvent[] = [];
	let skippedLines = 0;
	const lines = typeof text === 'string' ? text.split(/\r?\n/) : [];
	for (const raw of lines) {
		const line = raw.trim();
		if (line.length === 0) continue;
		if (line.length > MAX_AGGREGATE_LINE_LENGTH) {
			skippedLines += 1;
			continue;
		}
		try {
			const parsed = JSON.parse(line) as unknown;
			const clean = sanitizeVitalsReport(parsed);
			if (!clean) {
				skippedLines += 1;
				continue;
			}
			events.push(clean);
		} catch {
			skippedLines += 1;
		}
	}
	return { events, skippedLines };
}

/** Group allowlisted events by routeId/name/release and compute sample count and p75. */
export function aggregateVitalsEvents(
	events: readonly unknown[],
	options: VitalsAggregateOptions = {}
): VitalsAggregateResult {
	const minSamples = positiveInteger(options.minSamples, DEFAULT_VITALS_MIN_SAMPLES);
	const buckets = new Map<
		string,
		{ routeId: string; name: VitalName; release: string; values: number[] }
	>();
	let totalSamples = 0;
	let skippedLines = 0;
	for (const candidate of events) {
		const clean = sanitizeVitalsReport(candidate);
		if (!clean) {
			skippedLines += 1;
			continue;
		}
		totalSamples += 1;
		const key = `${clean.routeId}\u0000${clean.name}\u0000${clean.release}`;
		let bucket = buckets.get(key);
		if (!bucket) {
			bucket = {
				routeId: clean.routeId,
				name: clean.name,
				release: clean.release,
				values: []
			};
			buckets.set(key, bucket);
		}
		bucket.values.push(clean.value);
	}
	const groups: VitalsAggregateGroup[] = [];
	for (const bucket of buckets.values()) {
		const p75 = nearestRankPercentile(bucket.values, 0.75);
		if (p75 === undefined) continue;
		const [good, poor] = VITAL_THRESHOLDS[bucket.name];
		const rating = rateVital(bucket.name, p75);
		groups.push(
			Object.freeze({
				routeId: bucket.routeId,
				name: bucket.name,
				release: bucket.release,
				sampleCount: bucket.values.length,
				p75,
				rating,
				threshold: Object.freeze({ good, poor }),
				sufficientSamples: bucket.values.length >= minSamples,
				meetsGoodThreshold: p75 <= good
			})
		);
	}
	const metricOrder = new Map<string, number>(VITAL_NAMES.map((name, index) => [name, index]));
	groups.sort(
		(a, b) =>
			a.routeId.localeCompare(b.routeId) ||
			(metricOrder.get(a.name) ?? 0) - (metricOrder.get(b.name) ?? 0) ||
			a.release.localeCompare(b.release)
	);
	return Object.freeze({
		groups: Object.freeze(groups),
		totalSamples,
		skippedLines,
		minSamples
	});
}

export function aggregateVitalsJsonl(
	text: string,
	options: VitalsAggregateOptions = {}
): VitalsAggregateResult {
	const parsed = parseVitalsJsonl(text);
	const result = aggregateVitalsEvents(parsed.events, options);
	return { ...result, skippedLines: result.skippedLines + parsed.skippedLines };
}

export function formatVitalsAggregateTable(result: VitalsAggregateResult): string {
	const lines = [
		'Field Web Vitals p75 (nearest-rank; synthetic/imported samples only, not production traffic)',
		`Minimum samples per group: ${result.minSamples}; total valid samples: ${result.totalSamples}; skipped lines: ${result.skippedLines}`,
		'Route | Metric | Release | Samples | p75 | Rating | Good <= | Poor > | Notes'
	];
	if (result.groups.length === 0) {
		lines.push('(no valid vitals samples)');
		return lines.join('\n');
	}
	for (const group of result.groups) {
		const notes: string[] = [];
		if (!group.sufficientSamples) notes.push(`insufficient samples (<${result.minSamples})`);
		if (!group.meetsGoodThreshold) notes.push('above good threshold');
		lines.push(
			[
				group.routeId,
				group.name,
				group.release,
				String(group.sampleCount),
				String(group.p75),
				group.rating,
				String(group.threshold.good),
				String(group.threshold.poor),
				notes.length > 0 ? notes.join('; ') : 'ok'
			].join(' | ')
		);
	}
	return lines.join('\n');
}

const USAGE =
	'Usage: node src/lib/server/vitals-aggregate.ts [file|-] [--min-samples N] [--json]\n' +
	'Reads structured vitals JSONL from a file or stdin and prints p75 per route/metric/release.';

export function runVitalsAggregateCli(
	argv: readonly string[],
	readInput?: (path: string | undefined) => string
): VitalsCliResult {
	let file: string | undefined;
	let asJson = false;
	let minSamples: number | undefined;
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === undefined) continue;
		if (arg === '--help' || arg === '-h') return { stdout: `${USAGE}\n`, stderr: '', exitCode: 0 };
		if (arg === '--json') {
			asJson = true;
			continue;
		}
		if (arg === '--min-samples' || arg.startsWith('--min-samples=')) {
			const raw = arg.includes('=') ? arg.slice('--min-samples='.length) : argv[++index];
			if (!raw || !/^[1-9]\d*$/.test(raw))
				return { stdout: '', stderr: '--min-samples must be a positive integer.\n', exitCode: 2 };
			minSamples = Number(raw);
			continue;
		}
		if (arg.startsWith('-') && arg !== '-')
			return { stdout: '', stderr: `Unknown argument: ${arg}\n${USAGE}\n`, exitCode: 2 };
		if (file !== undefined)
			return { stdout: '', stderr: `Unexpected extra input: ${arg}\n${USAGE}\n`, exitCode: 2 };
		file = arg;
	}
	let text: string;
	try {
		if (readInput) {
			text = readInput(file === '-' ? undefined : file);
		} else if (file === undefined || file === '-') {
			text = readFileSync(0, 'utf8');
		} else {
			text = readFileSync(file, 'utf8');
		}
	} catch {
		return { stdout: '', stderr: 'Unable to read vitals JSONL input.\n', exitCode: 1 };
	}
	if (text.length > 512_000)
		return {
			stdout: '',
			stderr: 'Vitals JSONL input is too large for this helper.\n',
			exitCode: 1
		};
	const result = aggregateVitalsJsonl(text, minSamples === undefined ? {} : { minSamples });
	const stdout = asJson
		? `${JSON.stringify(result, null, 2)}\n`
		: `${formatVitalsAggregateTable(result)}\n`;
	return { stdout, stderr: '', exitCode: 0 };
}

const isMain = (() => {
	try {
		if (typeof process === 'undefined' || typeof process.argv[1] !== 'string') return false;
		return import.meta.url === pathToFileURL(process.argv[1]).href;
	} catch {
		return false;
	}
})();

if (isMain) {
	const result = runVitalsAggregateCli(process.argv.slice(2));
	if (result.stdout) process.stdout.write(result.stdout);
	if (result.stderr) process.stderr.write(result.stderr);
	process.exitCode = result.exitCode;
}
