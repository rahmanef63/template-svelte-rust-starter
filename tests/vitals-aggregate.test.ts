import { describe, expect, it } from 'vitest';
import {
	DEFAULT_VITALS_MIN_SAMPLES,
	aggregateVitalsEvents,
	aggregateVitalsJsonl,
	formatVitalsAggregateTable,
	nearestRankPercentile,
	parseVitalsJsonl,
	runVitalsAggregateCli
} from '../src/lib/server/vitals-aggregate';

function line(overrides: Record<string, unknown> = {}) {
	return JSON.stringify({
		name: 'LCP',
		value: 1800,
		rating: 'good',
		navigationType: 'navigate',
		routeId: '/',
		release: '1.0.0',
		...overrides
	});
}

function syntheticJsonl() {
	const lines: string[] = [];
	for (let index = 0; index < 20; index += 1) {
		lines.push(line({ routeId: '/', name: 'LCP', value: 1000 + index * 100, release: '1.0.0' }));
		lines.push(
			line({
				routeId: '/',
				name: 'INP',
				value: 100 + index * 10,
				release: '1.0.0',
				rating: 'good'
			})
		);
		lines.push(
			line({
				routeId: '/',
				name: 'CLS',
				value: (index + 1) / 100,
				release: '1.0.0',
				rating: 'good'
			})
		);
	}
	for (const value of [1000, 2000, 3000, 4000]) {
		lines.push(line({ routeId: '/', name: 'LCP', value, release: '0.9.0' }));
	}
	for (let index = 0; index < 20; index += 1) {
		lines.push(line({ routeId: '/apps/[slug]', name: 'LCP', value: 5000, release: '1.0.0' }));
	}
	for (const value of [1000, 1000]) {
		lines.push(line({ routeId: '/short', name: 'LCP', value, release: '1.0.0' }));
	}
	// Invalid/malicious lines are skipped and never echoed.
	lines.push('{bad json');
	lines.push('');
	lines.push(line({ name: 'FCP', value: 10 }));
	lines.push(line({ routeId: '/dashboard?token=SECRET&email=person@example.com' }));
	lines.push(line({ value: -1 }));
	lines.push(line({ routeId: '/', name: 'LCP', value: 1800, secret: 'SECRET', user_id: 'SECRET' }));
	return lines.join('\n');
}

describe('field vitals p75 aggregator', () => {
	it('uses nearest-rank p75 and rejects empty or invalid percentile inputs', () => {
		expect(nearestRankPercentile([])).toBeUndefined();
		expect(nearestRankPercentile([100])).toBe(100);
		expect(nearestRankPercentile([100, 200, 300, 400])).toBe(300);
		expect(nearestRankPercentile([10, 20, 30, 40, 50])).toBe(40);
		expect(nearestRankPercentile([5, 1, 4, 2, 3], 0.5)).toBe(3);
		expect(nearestRankPercentile([1, 2, 3], 1)).toBe(3);
		expect(nearestRankPercentile([1, 2, 3], 0)).toBeUndefined();
		expect(nearestRankPercentile([1, 2, 3], 1.1)).toBeUndefined();
		expect(nearestRankPercentile([1, Number.NaN, 3], 0.75)).toBe(3);
	});

	it('aggregates synthetic JSONL by route, metric and release with sample counts and thresholds', () => {
		const text = syntheticJsonl();
		const parsed = parseVitalsJsonl(text);
		expect(parsed.skippedLines).toBe(4);
		const result = aggregateVitalsJsonl(text);
		expect(result.minSamples).toBe(DEFAULT_VITALS_MIN_SAMPLES);
		expect(result.skippedLines).toBe(4);
		expect(result.totalSamples).toBe(20 * 3 + 4 + 20 + 2 + 1);
		expect(result.groups.map((group) => [group.routeId, group.name, group.release])).toEqual([
			['/', 'LCP', '0.9.0'],
			['/', 'LCP', '1.0.0'],
			['/', 'INP', '1.0.0'],
			['/', 'CLS', '1.0.0'],
			['/apps/[slug]', 'LCP', '1.0.0'],
			['/short', 'LCP', '1.0.0']
		]);
		const lcp = result.groups.find(
			(group) => group.routeId === '/' && group.name === 'LCP' && group.release === '1.0.0'
		);
		expect(lcp).toEqual({
			routeId: '/',
			name: 'LCP',
			release: '1.0.0',
			sampleCount: 21,
			p75: 2400,
			rating: 'good',
			threshold: { good: 2500, poor: 4000 },
			sufficientSamples: true,
			meetsGoodThreshold: true
		});
		const inp = result.groups.find((group) => group.name === 'INP');
		expect(inp).toMatchObject({
			sampleCount: 20,
			p75: 240,
			rating: 'needs-improvement',
			threshold: { good: 200, poor: 500 },
			sufficientSamples: true,
			meetsGoodThreshold: false
		});
		const cls = result.groups.find((group) => group.name === 'CLS');
		expect(cls).toMatchObject({
			sampleCount: 20,
			p75: 0.15,
			rating: 'needs-improvement',
			threshold: { good: 0.1, poor: 0.25 }
		});
		const oldRelease = result.groups.find(
			(group) => group.routeId === '/' && group.release === '0.9.0'
		);
		expect(oldRelease).toMatchObject({
			sampleCount: 4,
			p75: 3000,
			rating: 'needs-improvement',
			sufficientSamples: false,
			meetsGoodThreshold: false
		});
		const poor = result.groups.find((group) => group.routeId === '/apps/[slug]');
		expect(poor).toMatchObject({
			sampleCount: 20,
			p75: 5000,
			rating: 'poor',
			sufficientSamples: true,
			meetsGoodThreshold: false
		});
		const short = result.groups.find((group) => group.routeId === '/short');
		expect(short).toMatchObject({ sampleCount: 2, p75: 1000, sufficientSamples: false });
		expect(JSON.stringify(result)).not.toMatch(/SECRET|person@example|token=/);

		const relaxed = aggregateVitalsJsonl(text, { minSamples: 4 });
		expect(
			relaxed.groups.find((group) => group.routeId === '/' && group.release === '0.9.0')
				?.sufficientSamples
		).toBe(true);
		expect(relaxed.groups.find((group) => group.routeId === '/short')?.sufficientSamples).toBe(
			false
		);
	});

	it('rejects invalid event shapes in aggregateVitalsEvents and formats a clear table', () => {
		const result = aggregateVitalsEvents(
			[
				{
					name: 'LCP',
					value: 1000,
					rating: 'good',
					navigationType: 'navigate',
					routeId: '/',
					release: '1.0.0'
				},
				{
					name: 'LCP',
					value: Number.NaN,
					rating: 'good',
					navigationType: 'navigate',
					routeId: '/',
					release: '1.0.0'
				}
			],
			{ minSamples: 2 }
		);
		expect(result.totalSamples).toBe(1);
		expect(result.skippedLines).toBe(1);
		expect(result.groups[0]).toMatchObject({ sampleCount: 1, p75: 1000, sufficientSamples: false });
		const table = formatVitalsAggregateTable(result);
		expect(table).toContain('nearest-rank');
		expect(table).toContain('Minimum samples per group: 2');
		expect(table).toContain('/ | LCP | 1.0.0 | 1 | 1000 | good | 2500 | 4000');
		expect(table).toContain('insufficient samples (<2)');
		expect(formatVitalsAggregateTable(aggregateVitalsEvents([]))).toContain(
			'(no valid vitals samples)'
		);
	});

	it('runs the JSONL CLI through injected input and validates arguments', () => {
		const text = syntheticJsonl();
		const jsonRun = runVitalsAggregateCli(['--json'], () => text);
		expect(jsonRun.exitCode).toBe(0);
		expect(jsonRun.stderr).toBe('');
		const parsed = JSON.parse(jsonRun.stdout) as ReturnType<typeof aggregateVitalsJsonl>;
		expect(parsed.totalSamples).toBe(aggregateVitalsJsonl(text).totalSamples);
		expect(
			parsed.groups.find((group) => group.routeId === '/' && group.release === '1.0.0')
		).toMatchObject({ p75: 2400 });
		expect(jsonRun.stdout).not.toMatch(/SECRET|person@example/);

		const fileRun = runVitalsAggregateCli(['fixture.jsonl', '--min-samples', '4'], (path) => {
			expect(path).toBe('fixture.jsonl');
			return text;
		});
		expect(fileRun.exitCode).toBe(0);
		expect(fileRun.stdout).toContain('Minimum samples per group: 4');
		expect(fileRun.stdout).toContain('insufficient samples (<4)');
		expect(fileRun.stdout).not.toMatch(/SECRET|person@example/);

		const stdinRun = runVitalsAggregateCli(['-'], (path) => {
			expect(path).toBeUndefined();
			return text;
		});
		expect(stdinRun.exitCode).toBe(0);
		expect(runVitalsAggregateCli(['--help']).stdout).toContain('Usage:');
		expect(runVitalsAggregateCli(['--bogus']).exitCode).toBe(2);
		expect(runVitalsAggregateCli(['--min-samples', '0']).exitCode).toBe(2);
		expect(runVitalsAggregateCli(['--min-samples=abc']).exitCode).toBe(2);
		expect(runVitalsAggregateCli(['a.jsonl', 'b.jsonl']).exitCode).toBe(2);
		expect(
			runVitalsAggregateCli(['missing.jsonl'], () => {
				throw new Error('ENOENT SECRET path');
			})
		).toEqual({ stdout: '', stderr: 'Unable to read vitals JSONL input.\n', exitCode: 1 });
		expect(runVitalsAggregateCli([], () => 'x'.repeat(512_001)).exitCode).toBe(1);
	});
});
