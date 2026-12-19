import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import * as qualityModule from '../scripts/quality-report-lib.mjs';

interface SkipProjectEntry {
	totalTests?: number;
	skipped: number;
	expected?: number;
	unexpected?: number;
	byCategory?: Record<string, number>;
}

interface UnexpectedSkip {
	project: string;
	file: string;
	title: string;
	line: number | null;
	reason: string;
	code: string;
}

interface SkipAudit {
	ok: boolean;
	total: number;
	expected: number;
	unexpected: number;
	unexpectedSkips: UnexpectedSkip[];
	byProject: Record<string, SkipProjectEntry>;
	byCategory: Record<string, number>;
	byReason: { reason: string; count: number; projects: string[]; categories: string[] }[];
}

interface JsRouteComparison {
	path: string;
	kind: string | null;
	current: { status: string; bytes: number | null; kib?: number | null; reason: string | null };
	baseline: { status: string; bytes: number | null; kib?: number | null; reason: string | null };
	deltaStatus: string;
	deltaBytes: number | null;
	deltaKib: number | null;
	deltaPercent: number | null;
	change: string;
}

interface JsSummary {
	available: boolean;
	status?: string;
	reason?: string;
	baseline: { provided?: boolean; status: string; reason?: string | null };
	routes: JsRouteComparison[];
	onlyInBaseline: { path: string; status: string; bytes: number | null }[];
	summary: {
		routes: number;
		comparable: number;
		unavailable: number;
		regressions: number;
		improvements: number;
		unchanged: number;
		totalDeltaBytes: number | null;
		totalDeltaKib: number | null;
		onlyInBaseline: number;
	} | null;
}

interface QualityReport {
	schema: number;
	tool: string;
	generatedAt: string;
	result: string;
	ok: boolean;
	exitCode: number;
	failures: string[];
	warnings: string[];
	skips: {
		available: boolean;
		ok: boolean | null;
		reason?: string;
		total: number | null;
		expected: number | null;
		unexpected: number | null;
		byProject: Record<string, SkipProjectEntry>;
		byCategory: Record<string, number>;
		byReason: { reason: string; count: number; projects: string[]; categories: string[] }[];
		unexpectedSkips: UnexpectedSkip[];
		baseline: {
			provided?: boolean;
			status: string;
			reason?: string | null;
			byProject: Record<
				string,
				{
					status?: string;
					skipped: number | null;
					previousSkipped: number | null;
					delta: number | null;
				}
			>;
		};
	};
	js: JsSummary;
	visual: {
		available: boolean;
		status?: string;
		reason?: string;
		result?: string;
		ok?: boolean | null;
		base?: string | null;
		head?: string | null;
		summary?: Record<string, number>;
		counts?: Record<string, number>;
	};
}

interface QualityLib {
	QUALITY_REPORT_USAGE: string;
	QualityReportError: new (code: string, message: string) => Error & { code: string };
	DEFAULT_SKIP_ALLOWLIST: Record<string, unknown>;
	compileAllowlist: (definition: unknown, label?: string) => Record<string, unknown>;
	parsePlaywrightReport: (raw: unknown, options?: { label?: string }) => Record<string, unknown>;
	auditSkips: (parsed: unknown, allowlist?: unknown) => SkipAudit;
	parsePerfBudgetReport: (raw: unknown, options?: { label?: string }) => Record<string, unknown>;
	summarizeJsRoutes: (current: unknown, base?: unknown) => JsSummary;
	adaptVisualCiReport: (raw: unknown, options?: { label?: string }) => QualityReport['visual'];
	generateQualityReport: (options?: Record<string, unknown>) => QualityReport;
	formatQualityReportMarkdown: (report: QualityReport) => string;
	writeQualityArtifacts: (
		artifactDir: string,
		report: QualityReport
	) => { jsonPath: string; markdownPath: string };
	readJsonFile: (filePath: string, label: string) => unknown;
	parseQualityReportArgs: (
		argv: string[],
		env?: Record<string, string | undefined>
	) => Record<string, unknown>;
}

const {
	QUALITY_REPORT_USAGE,
	QualityReportError,
	DEFAULT_SKIP_ALLOWLIST,
	compileAllowlist,
	parsePlaywrightReport,
	auditSkips,
	parsePerfBudgetReport,
	summarizeJsRoutes,
	adaptVisualCiReport,
	generateQualityReport,
	formatQualityReportMarkdown,
	writeQualityArtifacts,
	readJsonFile,
	parseQualityReportArgs
} = qualityModule as unknown as QualityLib;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(repoRoot, 'scripts', 'quality-report.mjs');
const PROJECTS = ['narrow-mobile', 'mobile', 'desktop', 'webkit', 'firefox'];
const NON_FULL_AXE_PROJECTS = new Set(['mobile', 'webkit', 'firefox']);
const NON_MOBILE_PROJECTS = new Set(['desktop', 'webkit', 'firefox']);
const ROUTES = [
	['home', '/'],
	['guide', '/guide'],
	['apps-dashboard', '/apps/dashboard'],
	['apps-live-data', '/apps/live-data'],
	['apps-notes', '/apps/notes'],
	['apps-assistant', '/apps/assistant'],
	['apps-settings', '/apps/settings']
] as const;
const CORE_ROUTES = new Set(['home', 'guide', 'apps-dashboard', 'apps-settings']);

const tempDirs: string[] = [];

function tempDir(prefix = 'quality-report-test-'): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

function passedTest(projectName: string): Record<string, unknown> {
	return {
		projectName,
		status: 'passed',
		annotations: [],
		results: [{ status: 'passed', annotations: [] }]
	};
}

function skippedTest(
	projectName: string,
	reason: string,
	options: { omitReason?: boolean; annotationOnTest?: boolean } = {}
): Record<string, unknown> {
	const annotation = options.omitReason ? { type: 'skip' } : { type: 'skip', description: reason };
	return {
		projectName,
		status: 'skipped',
		annotations: options.annotationOnTest ? [annotation] : [],
		results: [
			{
				status: 'skipped',
				annotations: options.annotationOnTest ? [] : [annotation]
			}
		]
	};
}

function makeSpec(title: string, tests: Record<string, unknown>[]): Record<string, unknown> {
	return { title, line: 1, tests };
}

function buildPlaywrightFixture(
	options: { omitOneDockSkip?: boolean; secret?: string } = {}
): Record<string, unknown> {
	const accessibilitySpecs = ROUTES.map(([name, path]) =>
		makeSpec(
			`${name}: semantics, reflow and axe (${path})`,
			PROJECTS.map((project) => {
				if (NON_FULL_AXE_PROJECTS.has(project) && !CORE_ROUTES.has(name)) {
					return skippedTest(
						project,
						`Full-route axe runs in desktop and narrow-mobile; ${project} checks the core routes only (docs/accessibility.md).`
					);
				}
				return passedTest(project);
			})
		)
	);
	accessibilitySpecs.push(
		makeSpec(
			'axe: open workspace menu state',
			PROJECTS.map((project) =>
				NON_FULL_AXE_PROJECTS.has(project)
					? skippedTest(
							project,
							`Open-menu axe scan runs in desktop and narrow-mobile; ${project} relies on the keyboard menu check and docs/accessibility.md manual review.`
						)
					: passedTest(project)
			)
		)
	);
	const mobileInputSpecs = [
		makeSpec(
			'desktop keeps the existing compact input sizing outside mobile and coarse-pointer viewports',
			PROJECTS.map((project) =>
				project === 'mobile' || project === 'narrow-mobile'
					? skippedTest(
							project,
							'Desktop density is checked in fine-pointer projects; mobile projects run the coarse-pointer checks.'
						)
					: passedTest(project)
			)
		)
	];
	for (const viewport of ['320px portrait', '375px portrait', '390px portrait', 'landscape']) {
		mobileInputSpecs.push(
			makeSpec(
				`mobile inputs stay at least 16px, focused and overflow-free at ${viewport}`,
				PROJECTS.map((project) =>
					NON_MOBILE_PROJECTS.has(project)
						? skippedTest(
								project,
								'Phone viewport checks run in the mobile projects; desktop keeps its existing density.'
							)
						: passedTest(project)
				)
			)
		);
	}
	mobileInputSpecs.push(
		makeSpec(
			'mobile input floor respects intentionally larger text and root text scaling',
			PROJECTS.map((project) =>
				NON_MOBILE_PROJECTS.has(project)
					? skippedTest(project, 'Mobile text floor behavior is checked in the mobile projects.')
					: passedTest(project)
			)
		)
	);
	const dockSpec = makeSpec(
		'mobile dock navigates, resets scroll and keeps content clear of the dock',
		PROJECTS.map((project) => {
			if (project === 'desktop' && options.omitOneDockSkip) return passedTest(project);
			return NON_MOBILE_PROJECTS.has(project)
				? skippedTest(project, 'Mobile app dock is hidden at desktop project widths')
				: passedTest(project);
		})
	);
	if (options.secret) {
		const dockTests = dockSpec.tests as Record<string, unknown>[];
		const desktopTest = dockTests.find((test) => test.projectName === 'desktop');
		if (desktopTest) {
			desktopTest.annotations = [{ type: 'note', description: options.secret }];
			desktopTest.results = [
				{
					status: 'skipped',
					annotations: [
						{ type: 'skip', description: 'Mobile app dock is hidden at desktop project widths' },
						{ type: 'note', description: options.secret }
					],
					stdout: [{ text: options.secret }],
					stderr: [{ text: options.secret }],
					error: { message: options.secret },
					attachments: [{ name: 'secret', body: options.secret }]
				}
			];
		}
	}
	return {
		config: { rootDir: '/synthetic/workspace' },
		...(options.secret ? { secret: options.secret } : {}),
		suites: [
			{
				title: 'tests/accessibility.e2e.ts',
				file: 'tests/accessibility.e2e.ts',
				specs: accessibilitySpecs
			},
			{
				title: 'tests/mobile-input.e2e.ts',
				file: 'tests/mobile-input.e2e.ts',
				specs: mobileInputSpecs
			},
			{
				title: 'tests/mobile-shell.e2e.ts',
				file: 'tests/mobile-shell.e2e.ts',
				specs: [dockSpec]
			}
		]
	};
}

function makePerfReport(
	routes: {
		path: string;
		status?: string;
		transferBytes?: number;
		kind?: string;
		reason?: string;
	}[],
	extra: Record<string, unknown> = {}
): Record<string, unknown> {
	return {
		ok: true,
		budgets: { landingKib: 250, dashboardKib: 350 },
		routes: routes.map((route) => ({
			kind: 'landing',
			status: route.status ?? 'ok',
			...(route.transferBytes === undefined ? {} : { transferBytes: route.transferBytes }),
			...(route.reason === undefined ? {} : { reason: route.reason }),
			resources: [],
			...route
		})),
		...extra
	};
}

describe('quality report skip audit', () => {
	test('audits the 32 actual skips per project, category and reason', () => {
		const parsed = parsePlaywrightReport(buildPlaywrightFixture());
		const audit = auditSkips(parsed);
		expect(audit.ok).toBe(true);
		expect(audit.total).toBe(32);
		expect(audit.expected).toBe(32);
		expect(audit.unexpected).toBe(0);
		expect(audit.unexpectedSkips).toEqual([]);
		expect(audit.byProject.desktop.skipped).toBe(6);
		expect(audit.byProject['narrow-mobile'].skipped).toBe(1);
		expect(audit.byProject.mobile.skipped).toBe(5);
		expect(audit.byProject.webkit.skipped).toBe(10);
		expect(audit.byProject.firefox.skipped).toBe(10);
		expect(audit.byProject.mobile.byCategory).toEqual({
			'accessibility-project-scope': 4,
			'desktop-density-on-mobile': 1
		});
		expect(audit.byCategory).toEqual({
			'accessibility-project-scope': 12,
			'desktop-density-on-mobile': 2,
			'mobile-only-viewport': 18
		});
		expect(Object.values(audit.byProject).reduce((sum, entry) => sum + entry.skipped, 0)).toBe(32);
		const viewportReason = audit.byReason.find((group) =>
			group.reason.startsWith('Phone viewport checks')
		);
		expect(viewportReason).toMatchObject({ count: 12 });
		expect(viewportReason?.projects).toEqual(['desktop', 'firefox', 'webkit']);
		expect(audit.byReason).toHaveLength(10);
	});

	test('detects unexpected skips without removing or softening tests', () => {
		const fixture = {
			suites: [
				{
					title: 'tests/accessibility.e2e.ts',
					file: 'tests/accessibility.e2e.ts',
					specs: [
						makeSpec('home: semantics, reflow and axe (/)', [
							{
								...skippedTest(
									'desktop',
									'Full-route axe runs in desktop and narrow-mobile; desktop checks the core routes only (docs/accessibility.md).'
								),
								annotations: [
									{
										type: 'skip',
										description:
											'Full-route axe runs in desktop and narrow-mobile; desktop checks the core routes only (docs/accessibility.md).'
									}
								]
							},
							passedTest('mobile')
						]),
						makeSpec('apps-notes: semantics, reflow and axe (/apps/notes)', [
							skippedTest(
								'mobile',
								'Full-route axe runs in desktop and narrow-mobile; mobile checks the core routes only (docs/accessibility.md).'
							),
							skippedTest('webkit', 'custom reason not in allowlist'),
							skippedTest('firefox', '', { omitReason: true })
						])
					]
				}
			]
		};
		const audit = auditSkips(parsePlaywrightReport(fixture));
		expect(audit.ok).toBe(false);
		expect(audit.total).toBe(4);
		expect(audit.expected).toBe(1);
		expect(audit.unexpected).toBe(3);
		expect(audit.byProject.desktop).toMatchObject({ skipped: 1, expected: 0, unexpected: 1 });
		expect(audit.byProject.mobile).toMatchObject({ skipped: 1, expected: 1, unexpected: 0 });
		expect(audit.byProject.webkit).toMatchObject({ skipped: 1, expected: 0, unexpected: 1 });
		expect(audit.byProject.firefox).toMatchObject({ skipped: 1, expected: 0, unexpected: 1 });
		expect(audit.unexpectedSkips.map((entry) => entry.code)).toEqual([
			'unmatched-skip',
			'unmatched-skip',
			'missing-skip-reason'
		]);
		expect(audit.unexpectedSkips.map((entry) => entry.project)).toEqual([
			'desktop',
			'webkit',
			'firefox'
		]);
		expect(audit.byReason.find((group) => group.reason === '(missing reason)')?.count).toBe(1);
	});

	test('custom allowlist validates strictly and gates matching fields', () => {
		const valid = {
			schema: 1,
			rules: [
				{
					id: 'synthetic-rule',
					category: 'synthetic',
					files: ['tests/synthetic.e2e.ts'],
					titlePatterns: ['^synthetic test$'],
					projects: ['desktop'],
					reasonPatterns: ['^synthetic reason$']
				}
			]
		};
		const compiled = compileAllowlist(valid);
		expect(compiled).toHaveProperty('schema', 1);
		const fixture = {
			suites: [
				{
					title: 'tests/synthetic.e2e.ts',
					file: 'tests/synthetic.e2e.ts',
					specs: [
						makeSpec('synthetic test', [
							skippedTest('desktop', 'synthetic reason'),
							skippedTest('mobile', 'synthetic reason')
						])
					]
				}
			]
		};
		const audit = auditSkips(parsePlaywrightReport(fixture), valid);
		expect(audit.ok).toBe(false);
		expect(audit.expected).toBe(1);
		expect(audit.unexpected).toBe(1);
		expect(audit.byProject.mobile.unexpected).toBe(1);

		for (const malformed of [
			{},
			{ schema: 1, rules: [] },
			{
				schema: 1,
				rules: [
					{
						id: 'bad-regex',
						category: 'x',
						files: ['tests/x.e2e.ts'],
						titlePatterns: ['('],
						projects: ['desktop'],
						reasonPatterns: ['ok']
					}
				]
			},
			{
				schema: 1,
				rules: [
					{
						id: 'missing-projects',
						category: 'x',
						files: ['tests/x.e2e.ts'],
						titlePatterns: ['ok'],
						projects: [],
						reasonPatterns: ['ok']
					}
				]
			}
		]) {
			expect(() => compileAllowlist(malformed)).toThrowError(QualityReportError);
		}
		expect(DEFAULT_SKIP_ALLOWLIST.rules).toHaveLength(6);
	});

	test('skip baseline delta is available or UNKNOWN, never a zero placeholder', () => {
		const current = buildPlaywrightFixture();
		const base = buildPlaywrightFixture({ omitOneDockSkip: true });
		const withBase = generateQualityReport({
			playwrightReport: current,
			basePlaywrightReport: base,
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		expect(withBase.skips.baseline.status).toBe('available');
		expect(withBase.skips.baseline.byProject.desktop).toMatchObject({
			skipped: 6,
			previousSkipped: 5,
			delta: 1
		});
		expect(withBase.skips.baseline.byProject.mobile.delta).toBe(0);

		const withoutBase = generateQualityReport({
			playwrightReport: current,
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		expect(withoutBase.skips.baseline.status).toBe('unavailable');
		expect(withoutBase.skips.baseline.byProject.desktop).toMatchObject({
			status: 'unavailable',
			skipped: 6,
			previousSkipped: null,
			delta: null
		});
		const markdown = formatQualityReportMarkdown(withoutBase);
		expect(markdown).toContain('Skip baseline: unavailable');
		expect(markdown).toContain('| desktop | 6 | UNKNOWN | UNKNOWN |');
	});
});

describe('quality report JS summary', () => {
	test('compares normalized comparable paths and marks missing baseline unavailable', () => {
		const current = parsePerfBudgetReport(
			makePerfReport([
				{ path: '/', transferBytes: 120000 },
				{ path: '/guide?token=SYNTHETIC_SECRET_QUERY', transferBytes: 50000 },
				{ path: '/apps/dashboard/', transferBytes: 300000 },
				{ path: 'https://starter.example/extra?token=SYNTHETIC_SECRET_QUERY', transferBytes: 1000 }
			])
		);
		const base = parsePerfBudgetReport(
			makePerfReport([
				{ path: '/', transferBytes: 100000 },
				{ path: '/guide/', transferBytes: 60000 },
				{ path: '/apps/dashboard', status: 'skipped', reason: 'HTTP 404' },
				{ path: '/removed', transferBytes: 500 }
			])
		);
		const summary = summarizeJsRoutes(current, base);
		expect(summary.available).toBe(true);
		expect(summary.baseline.status).toBe('available');
		const byPath = Object.fromEntries(summary.routes.map((route) => [route.path, route]));
		expect(byPath['/']).toMatchObject({
			deltaStatus: 'comparable',
			deltaBytes: 20000,
			deltaPercent: 20,
			change: 'regression'
		});
		expect(byPath['/guide']).toMatchObject({
			deltaStatus: 'comparable',
			deltaBytes: -10000,
			deltaPercent: -16.67,
			change: 'improvement'
		});
		expect(byPath['/apps/dashboard']).toMatchObject({
			deltaStatus: 'unavailable',
			deltaBytes: null,
			deltaKib: null,
			deltaPercent: null,
			change: 'UNKNOWN'
		});
		expect(byPath['/apps/dashboard'].baseline.status).toBe('unavailable');
		expect(byPath['/extra']).toMatchObject({
			deltaStatus: 'unavailable',
			deltaBytes: null,
			change: 'UNKNOWN'
		});
		expect(byPath['/extra'].baseline.reason).toBe('route missing from baseline report');
		expect(summary.onlyInBaseline).toEqual([
			{ path: '/removed', kind: 'landing', status: 'ok', bytes: 500 }
		]);
		expect(summary.summary).toMatchObject({
			routes: 4,
			comparable: 2,
			unavailable: 2,
			regressions: 1,
			improvements: 1,
			unchanged: 0,
			totalDeltaBytes: 10000,
			onlyInBaseline: 1
		});
		expect(JSON.stringify(summary)).not.toContain('SYNTHETIC_SECRET_QUERY');
	});

	test('missing baseline report yields unavailable/UNKNOWN for every route and null totals', () => {
		const current = parsePerfBudgetReport(
			makePerfReport([
				{ path: '/', transferBytes: 120000 },
				{ path: '/guide', status: 'skipped', reason: 'HTTP 404' }
			])
		);
		const summary = summarizeJsRoutes(current, null);
		expect(summary.baseline.status).toBe('unavailable');
		expect(summary.baseline.reason).toBe('missing baseline report');
		for (const route of summary.routes) {
			expect(route.baseline.status).toBe('unavailable');
			expect(route.deltaStatus).toBe('unavailable');
			expect(route.deltaBytes).toBeNull();
			expect(route.deltaKib).toBeNull();
			expect(route.change).toBe('UNKNOWN');
		}
		expect(summary.routes[1].current).toMatchObject({
			status: 'skipped',
			bytes: null,
			reason: 'HTTP 404'
		});
		expect(summary.summary).toMatchObject({
			routes: 2,
			comparable: 0,
			unavailable: 2,
			totalDeltaBytes: null,
			totalDeltaKib: null
		});
		const report = generateQualityReport({
			perfReport: makePerfReport([{ path: '/', transferBytes: 120000 }]),
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		const markdown = formatQualityReportMarkdown(report);
		expect(markdown).toContain('Baseline: unavailable (missing baseline report)');
		expect(markdown).toContain('Total delta (comparable routes): UNKNOWN');
		expect(markdown).toContain(
			'| `/` | 120000 B (117.2 KiB) | unavailable: missing baseline report | UNKNOWN | UNKNOWN | UNKNOWN |'
		);
	});

	test('JS regression and require-baseline gates fail only when requested', () => {
		const currentFixture = makePerfReport([{ path: '/', transferBytes: 130000 }]);
		const baseFixture = makePerfReport([{ path: '/', transferBytes: 120000 }]);

		const summaryOnly = generateQualityReport({
			perfReport: currentFixture,
			basePerfReport: baseFixture,
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		expect(summaryOnly.ok).toBe(true);
		expect(summaryOnly.result).toBe('pass');

		const regressionGate = generateQualityReport({
			perfReport: currentFixture,
			basePerfReport: baseFixture,
			failOnJsRegression: true,
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		expect(regressionGate.ok).toBe(false);
		expect(regressionGate.exitCode).toBe(1);
		expect(regressionGate.failures.join(' ')).toContain('--fail-on-js-regression');

		const missingBaselineRequired = generateQualityReport({
			perfReport: currentFixture,
			requireBaseline: true,
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		expect(missingBaselineRequired.ok).toBe(false);
		expect(missingBaselineRequired.failures.join(' ')).toContain('--require-baseline');

		const baselineProvided = generateQualityReport({
			playwrightReport: buildPlaywrightFixture(),
			basePlaywrightReport: buildPlaywrightFixture(),
			perfReport: currentFixture,
			basePerfReport: baseFixture,
			requireBaseline: true,
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		expect(baselineProvided.ok).toBe(true);
	});

	test('malformed Playwright and perf reports fail closed with clear errors', () => {
		const expectQualityError = (run: () => unknown, code: string, pattern: RegExp) => {
			try {
				run();
				throw new Error('expected quality error');
			} catch (error) {
				expect(error).toBeInstanceOf(QualityReportError);
				expect((error as Error & { code: string }).code).toBe(code);
				expect((error as Error).message).toMatch(pattern);
				expect((error as Error).message).not.toContain('SYNTHETIC_SECRET');
			}
		};

		expectQualityError(
			() => parsePlaywrightReport(null),
			'invalid-playwright-report',
			/expected a JSON object/
		);
		expectQualityError(
			() => parsePlaywrightReport({ suites: 'nope' }),
			'invalid-playwright-report',
			/missing "suites" array/
		);
		expectQualityError(
			() => parsePlaywrightReport({ suites: [{ specs: [{ title: 'x', tests: [{}] }] }] }),
			'invalid-playwright-report',
			/missing projectName/
		);
		expectQualityError(
			() =>
				parsePlaywrightReport({
					suites: [
						{
							specs: [
								{
									title: 'x',
									tests: [
										{
											projectName: 'desktop',
											status: 'skipped',
											annotations: 'SYNTHETIC_SECRET'
										}
									]
								}
							]
						}
					]
				}),
			'invalid-playwright-report',
			/annotations must be an array/
		);
		expectQualityError(
			() => parsePerfBudgetReport({ ok: true }),
			'invalid-perf-report',
			/missing "routes" array/
		);
		expectQualityError(
			() => parsePerfBudgetReport({ routes: [{ path: '/', status: 'ok' }] }),
			'invalid-perf-report',
			/requires a finite non-negative number transferBytes/
		);
		expectQualityError(
			() => parsePerfBudgetReport({ routes: [{ path: '/', status: 'ok', transferBytes: -1 }] }),
			'invalid-perf-report',
			/requires a finite non-negative number transferBytes/
		);
		expectQualityError(
			() =>
				parsePerfBudgetReport({
					routes: [
						{ path: '/?token=SYNTHETIC_SECRET', status: 'skipped' },
						{ path: '/', status: 'skipped' }
					]
				}),
			'invalid-perf-report',
			/duplicate route path "\/"/
		);
		expectQualityError(
			() =>
				parsePerfBudgetReport({
					routes: [{ path: '//evil.example/path?token=SYNTHETIC_SECRET', status: 'skipped' }]
				}),
			'invalid-perf-report',
			/must start with "\/" or be http\(s\) URLs/
		);
		expectQualityError(
			() => parsePerfBudgetReport({ routes: [{ path: '/', status: '' }] }),
			'invalid-perf-report',
			/missing a string status/
		);
	});

	test('malformed JSON files and visual-ci reports fail closed', () => {
		const dir = tempDir();
		const invalidPath = join(dir, 'invalid.json');
		const secret = 'SYNTHETIC_SECRET_JSON_PAYLOAD';
		writeFileSync(invalidPath, `{"token":"${secret}"`);
		expect(() => readJsonFile(invalidPath, 'fixture')).toThrowError(QualityReportError);
		try {
			readJsonFile(invalidPath, 'fixture');
		} catch (error) {
			expect((error as Error).message).toMatch(/not valid JSON/);
			expect((error as Error).message).not.toContain(secret);
		}
		const emptyPath = join(dir, 'empty.json');
		writeFileSync(emptyPath, '   ');
		try {
			readJsonFile(emptyPath, 'fixture');
		} catch (error) {
			expect((error as Error & { code: string }).code).toBe('invalid-json');
			expect((error as Error).message).toMatch(/empty/);
		}
		try {
			readJsonFile(join(dir, 'missing.json'), 'fixture');
		} catch (error) {
			expect((error as Error & { code: string }).code).toBe('missing-file');
			expect((error as Error).message).toMatch(/Could not read fixture file/);
		}
		expect(() => adaptVisualCiReport([])).toThrowError(QualityReportError);
		const unrecognized = adaptVisualCiReport({ token: secret });
		expect(unrecognized).toMatchObject({
			available: true,
			status: 'unavailable',
			result: 'unavailable',
			ok: false
		});
		expect(JSON.stringify(unrecognized)).not.toContain(secret);
	});

	test.each(['update', 'compare'])('rejects a nested %s capture as a visual CI result', (mode) => {
		const capture = { ok: true, mode, summary: { total: 1, counts: { match: 1 } }, screens: [] };
		expect(() => adaptVisualCiReport(capture)).toThrow(/capture.*run-level/i);
	});

	test('visual-ci adapter is loose, file-based and drops unknown fields', () => {
		const secret = 'SYNTHETIC_SECRET_VISUAL';
		const adapted = adaptVisualCiReport({
			schema: 1,
			result: 'pass-with-coverage-changes',
			ok: true,
			base: 'A'.repeat(40),
			head: 'b'.repeat(40),
			summary: { compared: 4, added: 1, removed: 0, errors: 0, failures: 0, approved: 0 },
			counts: { match: 4, mismatch: 0 },
			warnings: [secret],
			comparisons: [{ reason: secret }],
			secret
		});
		expect(adapted).toMatchObject({
			available: true,
			status: 'available',
			result: 'pass-with-coverage-changes',
			ok: true,
			base: 'a'.repeat(40),
			head: 'b'.repeat(40),
			summary: { compared: 4, added: 1 },
			counts: { match: 4, mismatch: 0 }
		});
		expect(JSON.stringify(adapted)).not.toContain(secret);
		const badSha = adaptVisualCiReport({ result: 'fail', ok: false, base: 'not-a-sha' });
		expect(badSha).toMatchObject({ base: null, head: null, status: 'fail', result: 'fail' });
	});
});

describe('quality report CLI and artifacts', () => {
	test('reads fixture files, writes lightweight artifacts and never leaks extra report data', () => {
		const dir = tempDir();
		const secret = 'SYNTHETIC_SECRET_SHOULD_NOT_LEAK';
		const playwrightPath = join(dir, 'playwright.json');
		const basePlaywrightPath = join(dir, 'playwright-base.json');
		const perfPath = join(dir, 'perf.json');
		const basePerfPath = join(dir, 'perf-base.json');
		const visualPath = join(dir, 'visual-ci.json');
		const artifactDir = join(dir, 'artifact');
		writeFileSync(playwrightPath, JSON.stringify(buildPlaywrightFixture({ secret })));
		writeFileSync(
			basePlaywrightPath,
			JSON.stringify(buildPlaywrightFixture({ omitOneDockSkip: true }))
		);
		writeFileSync(
			perfPath,
			JSON.stringify(
				makePerfReport(
					[
						{ path: '/?token=SYNTHETIC_SECRET_QUERY', transferBytes: 120000 },
						{ path: '/apps/dashboard', transferBytes: 300000 }
					],
					{ secret, resources: [{ path: '/_app/secret.js', transferBytes: 1 }] }
				)
			)
		);
		writeFileSync(
			basePerfPath,
			JSON.stringify(
				makePerfReport([
					{ path: '/', transferBytes: 110000 },
					{ path: '/apps/dashboard', transferBytes: 310000 }
				])
			)
		);
		writeFileSync(
			visualPath,
			JSON.stringify({
				schema: 1,
				result: 'pass',
				ok: true,
				base: 'a'.repeat(40),
				head: 'b'.repeat(40),
				summary: { compared: 3, added: 0, removed: 0, errors: 0, failures: 0, approved: 0 },
				counts: { match: 3 },
				secret
			})
		);

		const result = spawnSync(
			process.execPath,
			[
				cliPath,
				'--playwright-json',
				playwrightPath,
				'--base-playwright-json',
				basePlaywrightPath,
				'--perf-json',
				perfPath,
				'--base-perf-json',
				basePerfPath,
				'--visual-ci-json',
				visualPath,
				'--artifact-dir',
				artifactDir,
				'--json'
			],
			{ encoding: 'utf8' }
		);
		expect(result.status).toBe(0);
		const report = JSON.parse(result.stdout) as QualityReport;
		expect(report.ok).toBe(true);
		expect(report.skips.total).toBe(32);
		expect(report.skips.baseline.byProject.desktop).toMatchObject({
			skipped: 6,
			previousSkipped: 5,
			delta: 1
		});
		expect(report.js.routes.find((route) => route.path === '/')).toMatchObject({
			deltaStatus: 'comparable',
			deltaBytes: 10000,
			change: 'regression'
		});
		expect(report.visual).toMatchObject({ available: true, result: 'pass', ok: true });

		const reportJson = readFileSync(join(artifactDir, 'report.json'), 'utf8');
		const summaryMarkdown = readFileSync(join(artifactDir, 'summary.md'), 'utf8');
		expect(JSON.parse(reportJson)).toEqual(report);
		expect(summaryMarkdown).toContain('# Quality report');
		expect(summaryMarkdown).toContain('Result: **PASS**');
		expect(reportJson.length).toBeLessThan(100000);
		expect(summaryMarkdown.length).toBeLessThan(100000);
		for (const output of [result.stdout, reportJson, summaryMarkdown]) {
			expect(output).not.toContain(secret);
			expect(output).not.toContain('SYNTHETIC_SECRET_QUERY');
			expect(output).not.toContain('"attachments"');
			expect(output).not.toContain('"stdout"');
			expect(output).not.toContain('"resources"');
		}

		const human = spawnSync(
			process.execPath,
			[cliPath, '--playwright-json', playwrightPath, '--no-artifact'],
			{ encoding: 'utf8' }
		);
		expect(human.status).toBe(0);
		expect(human.stdout).toContain('# Quality report');
		expect(human.stdout).toContain('- Result: **PASS**');
		expect(human.stdout).toContain('Total skipped: 32');
	});

	test('unexpected skips exit 1 and malformed input exits 2 with clear stderr', () => {
		const dir = tempDir();
		const unexpectedFixture = {
			suites: [
				{
					title: 'tests/accessibility.e2e.ts',
					file: 'tests/accessibility.e2e.ts',
					specs: [
						makeSpec('home: semantics, reflow and axe (/)', [
							skippedTest('desktop', 'unexpected skip reason SYNTHETIC_SECRET_SKIP')
						])
					]
				}
			]
		};
		const unexpectedPath = join(dir, 'unexpected.json');
		writeFileSync(unexpectedPath, JSON.stringify(unexpectedFixture));
		const unexpected = spawnSync(
			process.execPath,
			[cliPath, '--playwright-json', unexpectedPath, '--no-artifact'],
			{ encoding: 'utf8' }
		);
		expect(unexpected.status).toBe(1);
		expect(unexpected.stderr).toContain('QUALITY REPORT FAILED');
		expect(unexpected.stdout).toContain('Unexpected: 1');
		expect(unexpected.stdout).toContain('unmatched-skip');
		expect(unexpected.stderr).not.toMatch(/\n\s+at /);

		const malformedPath = join(dir, 'malformed.json');
		writeFileSync(malformedPath, '{"routes": "SYNTHETIC_SECRET_MALFORMED"');
		const malformed = spawnSync(
			process.execPath,
			[cliPath, '--perf-json', malformedPath, '--no-artifact'],
			{ encoding: 'utf8' }
		);
		expect(malformed.status).toBe(2);
		expect(malformed.stderr).toMatch(/^QUALITY REPORT ERROR: .*not valid JSON/);
		expect(malformed.stderr).not.toContain('SYNTHETIC_SECRET_MALFORMED');
		expect(malformed.stderr).not.toMatch(/\n\s+at /);

		const badShapePath = join(dir, 'bad-shape.json');
		writeFileSync(badShapePath, JSON.stringify({ ok: true }));
		const badShape = spawnSync(
			process.execPath,
			[cliPath, '--perf-json', badShapePath, '--no-artifact'],
			{ encoding: 'utf8' }
		);
		expect(badShape.status).toBe(2);
		expect(badShape.stderr).toContain('missing "routes" array');
	});

	test('argument parsing supports help, equals syntax, env fallbacks and strict validation', () => {
		expect(() => parseQualityReportArgs([])).toThrowError(QualityReportError);
		expect(() => parseQualityReportArgs(['--playwright-json', 'a.json', '--unknown'])).toThrowError(
			/Unknown argument/
		);
		expect(() => parseQualityReportArgs(['--base-perf-json', 'base.json'])).toThrowError(
			/requires --perf-json/
		);
		expect(() =>
			parseQualityReportArgs(['--base-perf-json', 'base.json', '--playwright-json', 'p.json'])
		).toThrowError(/requires --perf-json/);
		expect(() => parseQualityReportArgs(['--base-perf-json', 'base.json'])).toThrowError(
			QualityReportError
		);
		expect(() => parseQualityReportArgs(['--perf-json', '--json'])).toThrowError(
			/requires a value/
		);
		const parsed = parseQualityReportArgs(
			[
				'--playwright-json=current.json',
				'--no-artifact',
				'--json',
				'--fail-on-js-regression',
				'--require-baseline'
			],
			{ QUALITY_REPORT_ARTIFACT_DIR: 'ignored-dir' }
		);
		expect(parsed).toMatchObject({
			playwrightJson: 'current.json',
			noArtifact: true,
			json: true,
			failOnJsRegression: true,
			requireBaseline: true
		});
		const fromEnv = parseQualityReportArgs([], {
			QUALITY_REPORT_PERF_JSON: 'env-perf.json',
			QUALITY_REPORT_ARTIFACT_DIR: 'env-artifacts'
		});
		expect(fromEnv).toMatchObject({
			perfJson: 'env-perf.json',
			artifactDir: 'env-artifacts'
		});
		const help = spawnSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
		expect(help.status).toBe(0);
		expect(help.stdout).toContain(QUALITY_REPORT_USAGE.split('\n')[0]);
		const artifactDir = tempDir();
		const report = generateQualityReport({
			playwrightReport: buildPlaywrightFixture(),
			generatedAt: '2026-01-01T00:00:00.000Z'
		});
		const written = writeQualityArtifacts(artifactDir, report);
		expect(written.markdownPath).toBe(join(artifactDir, 'summary.md'));
		expect(readFileSync(written.jsonPath, 'utf8')).toContain('"tool": "quality-report"');
	});
});
