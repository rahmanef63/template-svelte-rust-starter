import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import * as visualCheckModule from '../scripts/visual-check.mjs';
import * as visualCiModule from '../scripts/visual-ci-lib.mjs';

interface Screen {
	name: string;
	path: string;
	state?: string;
}

interface CoverageScreen extends Screen {
	role?: string;
	reason?: string;
	approved?: boolean;
}

interface Coverage {
	baseHarnessPresent: boolean;
	screens: CoverageScreen[];
	common: Screen[];
	added: CoverageScreen[];
	removed: CoverageScreen[];
	errors: CoverageScreen[];
}

interface ResolveOk {
	ok: true;
	base: string;
	head: string;
	eventName: string;
	source: string;
	baselineRole: string;
	headRole: string;
}

interface ResolveFail {
	ok: false;
	code: string;
	reason: string;
}

interface VisualCiArgs {
	mode: string;
	maxDiffRatio: number;
	colorThreshold: number;
}

interface ApprovalEntry {
	kind?: string;
	base?: string;
	head?: string;
	viewport?: string;
	screen?: string;
	afterSha256?: string;
	diffSha256?: string;
	note?: string;
	path?: string;
}

interface VisualCiLib {
	HARD_MAX_DIFF_RATIO: number;
	HARD_MAX_COLOR_THRESHOLD: number;
	buildCiEnv: (sourceEnv?: Record<string, string | undefined>) => Record<string, string>;
	chooseHarnessSource: (input?: {
		baseHarnessPresent?: boolean;
		baseScreens?: Screen[];
		headScreens?: Screen[];
	}) => { source: string; reason: string };
	classifyCoverage: (input?: {
		headScreens?: Screen[];
		baseScreens?: Screen[];
		baseHarnessPresent?: boolean;
		baseRouteStatus?: Record<string, number | { status?: number; error?: string }>;
	}) => Coverage;
	compareVisualCaptures: (options: Record<string, unknown>) => VisualReport;
	defaultHarnessScreens: () => Screen[];
	exportCommitToDirectory: (repo: string, sha: string, dest: string) => string;
	extractHarnessScreens: (source: string) => Screen[] | null;
	gitArchiveArgs: (sha: string) => string[];
	loadApprovalsFile: (path: string) => ApprovalEntry[];
	parseVisualCiArgs: (argv: string[], env?: Record<string, string | undefined>) => VisualCiArgs;
	resolveTarget: (input?: {
		eventName?: string;
		event?: Record<string, unknown>;
		base?: string;
		head?: string;
	}) => ResolveOk | ResolveFail;
	sha256File: (path: string) => string;
}

const { VIEWPORTS, encodePng } = visualCheckModule as unknown as {
	VIEWPORTS: { name: string; width: number; height: number }[];
	encodePng: (width: number, height: number, rgba: Buffer) => Buffer;
};

const {
	HARD_MAX_COLOR_THRESHOLD,
	HARD_MAX_DIFF_RATIO,
	buildCiEnv,
	chooseHarnessSource,
	classifyCoverage,
	compareVisualCaptures,
	defaultHarnessScreens,
	exportCommitToDirectory,
	extractHarnessScreens,
	gitArchiveArgs,
	loadApprovalsFile,
	parseVisualCiArgs,
	resolveTarget,
	sha256File
} = visualCiModule as unknown as VisualCiLib;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(repoRoot, 'scripts', 'visual-ci.mjs');
const baseSha = 'a'.repeat(40);
const headSha = 'b'.repeat(40);
const harnessScreens = defaultHarnessScreens();

const tempDirs: string[] = [];

function tempDir(prefix = 'visual-ci-test-'): string {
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

function solidPng(rgba: [number, number, number, number], size = 4): Buffer {
	const pixels = Buffer.alloc(size * size * 4);
	for (let index = 0; index < pixels.length; index += 4) {
		pixels[index] = rgba[0];
		pixels[index + 1] = rgba[1];
		pixels[index + 2] = rgba[2];
		pixels[index + 3] = rgba[3];
	}
	return encodePng(size, size, pixels);
}

function changedPng(size = 4): Buffer {
	const pixels = Buffer.alloc(size * size * 4);
	for (let index = 0; index < pixels.length; index += 4) {
		pixels[index] = 10;
		pixels[index + 1] = 20;
		pixels[index + 2] = 30;
		pixels[index + 3] = 255;
	}
	pixels[0] = 250;
	pixels[1] = 250;
	pixels[2] = 250;
	pixels[3] = 255;
	return encodePng(size, size, pixels);
}

function dimensionChangedPng(width = 4, height = 6): Buffer {
	const pixels = Buffer.alloc(width * height * 4);
	for (let index = 0; index < pixels.length; index += 4) {
		pixels[index] = 40;
		pixels[index + 1] = 80;
		pixels[index + 2] = 120;
		pixels[index + 3] = 255;
	}
	return encodePng(width, height, pixels);
}

function writeCaptureSet(
	root: string,
	screens: { name: string; path: string }[],
	options: {
		rgba?: [number, number, number, number];
		override?: (viewport: string, screen: string) => Buffer | undefined;
	} = {}
): void {
	for (const viewport of VIEWPORTS) {
		mkdirSync(join(root, viewport.name), { recursive: true });
		for (const screen of screens) {
			const content =
				options.override?.(viewport.name, screen.name) ??
				solidPng(options.rgba ?? [10, 20, 30, 255]);
			writeFileSync(join(root, viewport.name, `${screen.name}.png`), content);
		}
	}
}

function runCli(args: string[], envExtra: Record<string, string> = {}) {
	const env: Record<string, string> = {
		PATH: process.env.PATH ?? '',
		HOME: process.env.HOME ?? '',
		...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {}),
		...envExtra
	};
	return spawnSync(process.execPath, [cliPath, ...args], {
		cwd: repoRoot,
		encoding: 'utf8',
		env,
		timeout: 30_000
	});
}

function soleRunArtifact(artifactRoot: string): string {
	const entries = readdirSync(artifactRoot).filter((entry) => entry.startsWith('run-'));
	expect(entries).toHaveLength(1);
	return join(artifactRoot, entries[0]);
}

interface ComparisonEntry {
	viewport: string;
	screen: string;
	status: string;
	diff?: string;
	diffRatio?: number;
	approved?: boolean;
}

interface CoverageEntry {
	kind: string;
	screen: string;
	status: string;
}

interface ApprovalUsed {
	kind: string;
	screen: string;
}

interface VisualReport {
	ok: boolean;
	result: string;
	exitCode: number;
	code?: string;
	counts: Record<string, number>;
	summary: { compared: number };
	comparisons: ComparisonEntry[];
	coverageEntries: CoverageEntry[];
	approvalsUsed: ApprovalUsed[];
}

function readJson(path: string): VisualReport {
	return JSON.parse(readFileSync(path, 'utf8')) as VisualReport;
}

function baseRouteStatusFor(
	screens: { name: string; path: string }[],
	overrides: Record<string, number> = {}
): Record<string, number> {
	const status: Record<string, number> = {};
	for (const screen of screens) status[screen.path] = 200;
	return { ...status, ...overrides };
}

describe('visual CI target resolution', () => {
	test('pull_request compares base.sha vs head.sha and never uses head as baseline', () => {
		const result = resolveTarget({
			eventName: 'pull_request',
			event: { pull_request: { base: { sha: baseSha }, head: { sha: headSha } } }
		});
		expect(result).toMatchObject({
			ok: true,
			base: baseSha,
			head: headSha,
			eventName: 'pull_request',
			source: 'pull_request',
			baselineRole: 'base',
			headRole: 'head'
		});
		const missingBase = resolveTarget({
			eventName: 'pull_request',
			event: { pull_request: { head: { sha: headSha } } }
		});
		expect(missingBase.ok).toBe(false);
		if (!missingBase.ok) {
			expect(missingBase.code).toBe('missing-baseline');
			expect('base' in missingBase).toBe(false);
		}
	});

	test('push compares event.before vs event.after and rejects a zero before', () => {
		const afterSha = 'c'.repeat(40);
		const result = resolveTarget({
			eventName: 'push',
			event: {
				before: baseSha,
				after: afterSha,
				sha: headSha,
				ref: 'refs/heads/main'
			}
		});
		expect(result).toMatchObject({ ok: true, base: baseSha, head: afterSha, source: 'push' });
		const fallbackSha = resolveTarget({
			eventName: 'push',
			event: { before: baseSha, sha: headSha }
		});
		expect(fallbackSha).toMatchObject({ ok: true, base: baseSha, head: headSha, source: 'push' });
		const zeroBefore = resolveTarget({
			eventName: 'push',
			event: { before: '0'.repeat(40), sha: headSha }
		});
		expect(zeroBefore.ok).toBe(false);
		if (!zeroBefore.ok) expect(zeroBefore.code).toBe('missing-baseline');
		const noBefore = resolveTarget({
			eventName: 'push',
			event: { after: headSha, sha: headSha }
		});
		expect(noBefore.ok).toBe(false);
		if (!noBefore.ok) expect(noBefore.code).toBe('missing-baseline');
	});

	test('forbids pull_request_target, rejects same-version and requires explicit manual commits', () => {
		const forbidden = resolveTarget({
			eventName: 'pull_request_target',
			event: { pull_request: { base: { sha: baseSha }, head: { sha: headSha } } }
		});
		expect(forbidden.ok).toBe(false);
		if (!forbidden.ok) expect(forbidden.code).toBe('forbidden-event');

		const sameVersion = resolveTarget({ base: baseSha, head: baseSha });
		expect(sameVersion.ok).toBe(false);
		if (!sameVersion.ok) expect(sameVersion.code).toBe('same-version');

		const manual = resolveTarget({ base: baseSha, head: headSha });
		expect(manual).toMatchObject({ ok: true, base: baseSha, head: headSha, source: 'cli' });

		const missingBase = resolveTarget({ head: headSha });
		expect(missingBase.ok).toBe(false);
		if (!missingBase.ok) expect(missingBase.code).toBe('missing-baseline');
	});

	test('args reject auto-update, loose thresholds and missing compare directories', () => {
		const options = parseVisualCiArgs(
			[
				'compare',
				'--before-dir',
				'before',
				'--after-dir',
				'after',
				'--base',
				baseSha,
				'--head',
				headSha,
				'--artifact-dir',
				'out'
			],
			{}
		);
		expect(options.mode).toBe('compare');
		expect(options.maxDiffRatio).toBe(HARD_MAX_DIFF_RATIO);
		expect(options.colorThreshold).toBe(HARD_MAX_COLOR_THRESHOLD);
		expect(() => parseVisualCiArgs(['--update'], {})).toThrow(/never auto-updates/);
		expect(() => parseVisualCiArgs(['--auto-approve'], {})).toThrow(/never auto-updates/);
		expect(() => parseVisualCiArgs(['--threshold', '0.01'], {})).toThrow(/loose thresholds/);
		expect(() => parseVisualCiArgs(['--color-threshold', '32'], {})).toThrow(/loose tolerances/);
		expect(() => parseVisualCiArgs([], { VISUAL_CI_MAX_DIFF_RATIO: '0.05' })).toThrow(
			/loose thresholds/
		);
		expect(() => parseVisualCiArgs(['compare', '--base', baseSha, '--head', headSha], {})).toThrow(
			/--before-dir/
		);
	});

	test('full-mode CLI fails explicitly without build when baseline is missing or event is forbidden', () => {
		const root = tempDir();
		const missing = runCli(['--head', headSha, '--artifact-dir', join(root, 'missing')]);
		expect(missing.status).toBe(1);
		const missingArtifact = soleRunArtifact(join(root, 'missing'));
		expect(readJson(join(missingArtifact, 'report.json'))).toMatchObject({
			ok: false,
			result: 'unavailable',
			code: 'missing-baseline',
			exitCode: 1
		});
		expect(readFileSync(join(missingArtifact, 'summary.md'), 'utf8')).not.toContain('**PASS**');

		const eventPath = join(root, 'event.json');
		writeFileSync(
			eventPath,
			JSON.stringify({ pull_request: { base: { sha: baseSha }, head: { sha: headSha } } })
		);
		const forbidden = runCli([
			'--event',
			eventPath,
			'--event-name',
			'pull_request_target',
			'--artifact-dir',
			join(root, 'forbidden')
		]);
		expect(forbidden.status).toBe(1);
		expect(readJson(join(soleRunArtifact(join(root, 'forbidden')), 'report.json'))).toMatchObject({
			ok: false,
			result: 'unavailable',
			code: 'forbidden-event',
			exitCode: 1
		});
	});
});

describe('visual CI harness and coverage', () => {
	test('extracts the screen catalog from the harness source', () => {
		expect(harnessScreens).toHaveLength(10);
		expect(harnessScreens).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ name: 'home', path: '/' }),
				expect.objectContaining({ name: 'guide', path: '/guide' }),
				expect.objectContaining({ name: 'apps-dashboard', path: '/apps/dashboard' })
			])
		);
		const parsed = extractHarnessScreens(
			"export const SCREENS = [{ name: 'one', path: '/', state: 'default', prepare: async () => {} }];"
		);
		expect(parsed).toEqual([{ name: 'one', path: '/', state: 'default' }]);
		expect(extractHarnessScreens('const OTHER = [];')).toBeNull();
	});

	test('reports added routes when base lacks /guide or the visual harness', () => {
		const status = baseRouteStatusFor(harnessScreens, { '/guide': 404 });
		const coverage = classifyCoverage({
			headScreens: harnessScreens,
			baseScreens: [],
			baseHarnessPresent: false,
			baseRouteStatus: status
		});
		expect(coverage.added.map((screen: { name: string }) => screen.name)).toEqual(['guide']);
		expect(coverage.added[0].reason).toMatch(/404/);
		expect(coverage.common.map((screen: { name: string }) => screen.name)).toEqual(
			harnessScreens
				.filter((screen: { name: string }) => screen.name !== 'guide')
				.map((screen: { name: string }) => screen.name)
		);
		expect(coverage.removed).toEqual([]);
		expect(coverage.errors).toEqual([]);

		const partialHarness = classifyCoverage({
			headScreens: harnessScreens,
			baseScreens: harnessScreens.filter((screen: { name: string }) => screen.name !== 'guide'),
			baseHarnessPresent: true,
			baseRouteStatus: baseRouteStatusFor(harnessScreens)
		});
		expect(partialHarness.added.map((screen: { name: string }) => screen.name)).toEqual(['guide']);
		expect(partialHarness.added[0].reason).toMatch(/not in base visual harness/);

		const errorCoverage = classifyCoverage({
			headScreens: harnessScreens,
			baseScreens: [],
			baseHarnessPresent: false,
			baseRouteStatus: baseRouteStatusFor(harnessScreens, { '/guide': 500 })
		});
		expect(errorCoverage.errors.map((screen: { name: string }) => screen.name)).toEqual(['guide']);
	});

	test('prefers the trusted base harness when catalogs match and falls back explicitly', () => {
		expect(
			chooseHarnessSource({
				baseHarnessPresent: true,
				baseScreens: harnessScreens,
				headScreens: harnessScreens
			})
		).toMatchObject({ source: 'base' });
		const missing = chooseHarnessSource({
			baseHarnessPresent: false,
			baseScreens: [],
			headScreens: harnessScreens
		});
		expect(missing.source).toBe('head-fallback');
		expect(missing.reason).toMatch(/no visual harness/);
		const changedCatalog = chooseHarnessSource({
			baseHarnessPresent: true,
			baseScreens: harnessScreens.filter((screen: Screen) => screen.name !== 'guide'),
			headScreens: harnessScreens
		});
		expect(changedCatalog.source).toBe('head-fallback');
		expect(changedCatalog.reason).toMatch(/catalog differs/);
	});

	test('compares common routes with the one-version harness and reports added coverage explicitly', () => {
		const status = baseRouteStatusFor(harnessScreens, { '/guide': 404 });
		const coverage = classifyCoverage({
			headScreens: harnessScreens,
			baseScreens: [],
			baseHarnessPresent: false,
			baseRouteStatus: status
		});
		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		writeCaptureSet(beforeDir, coverage.common);
		writeCaptureSet(afterDir, harnessScreens);
		const report = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact'),
			base: baseSha,
			head: headSha,
			screens: coverage.common,
			coverage
		});
		expect(report.ok).toBe(true);
		expect(report.result).toBe('pass-with-coverage-changes');
		expect(report.exitCode).toBe(0);
		expect(report.summary.compared).toBe(coverage.common.length * VIEWPORTS.length);
		expect(report.coverageEntries).toEqual([
			expect.objectContaining({ kind: 'added', screen: 'guide', status: 'added' })
		]);
		const summary = readFileSync(join(root, 'artifact', 'summary.md'), 'utf8');
		expect(summary).toContain('PASS-WITH-COVERAGE-CHANGES');
		expect(summary).toMatch(/guide.*added/);

		const strict = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-strict'),
			base: baseSha,
			head: headSha,
			screens: coverage.common,
			coverage,
			failOnAdded: true
		});
		expect(strict.ok).toBe(false);
		expect(strict.result).toBe('fail');
		expect(strict.exitCode).toBe(1);

		const brokenAfter = join(root, 'after-broken');
		writeCaptureSet(brokenAfter, harnessScreens, {
			override: (viewport, screen) =>
				viewport === 'desktop' && screen === 'home' ? changedPng() : undefined
		});
		const regression = compareVisualCaptures({
			beforeDir,
			afterDir: brokenAfter,
			artifactDir: join(root, 'artifact-regression'),
			base: baseSha,
			head: headSha,
			screens: coverage.common,
			coverage
		});
		expect(regression.ok).toBe(false);
		expect(regression.result).toBe('fail');
		expect(regression.exitCode).toBe(1);
		expect(regression.counts.mismatch).toBe(1);
		expect(regression.coverageEntries).toEqual([
			expect.objectContaining({ kind: 'added', screen: 'guide', status: 'added' })
		]);
	});

	test('reports removed screens as coverage loss and fails without approval', () => {
		const headScreens = harnessScreens.filter(
			(screen: { name: string }) => screen.name !== 'guide'
		);
		const coverage = classifyCoverage({
			headScreens,
			baseScreens: harnessScreens,
			baseHarnessPresent: true,
			baseRouteStatus: baseRouteStatusFor(headScreens)
		});
		expect(coverage.removed).toEqual([
			expect.objectContaining({ name: 'guide', path: '/guide', role: 'removed' })
		]);
		expect(coverage.common).toHaveLength(headScreens.length);

		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		const artifactDir = join(root, 'artifact-unapproved');
		writeCaptureSet(beforeDir, coverage.common);
		writeCaptureSet(afterDir, coverage.common);
		const unapproved = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir,
			base: baseSha,
			head: headSha,
			screens: coverage.common,
			coverage,
			approvals: []
		});
		expect(unapproved.ok).toBe(false);
		expect(unapproved.result).toBe('fail');
		expect(unapproved.exitCode).toBe(1);
		expect(unapproved.coverageEntries).toEqual([
			expect.objectContaining({ kind: 'removed', screen: 'guide', status: 'removed' })
		]);

		const approved = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-approved'),
			base: baseSha,
			head: headSha,
			screens: coverage.common,
			coverage,
			approvals: [{ kind: 'removed', base: baseSha, screen: 'guide', note: 'intentional' }]
		});
		expect(approved.ok).toBe(true);
		expect(approved.exitCode).toBe(0);
		expect(approved.approvalsUsed).toEqual([
			expect.objectContaining({ kind: 'removed', screen: 'guide' })
		]);
	});
});

describe('visual CI comparison', () => {
	test('unmodified synthetic captures pass in the API and compare CLI', () => {
		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		const artifactDir = join(root, 'artifact');
		writeCaptureSet(beforeDir, harnessScreens);
		writeCaptureSet(afterDir, harnessScreens);
		const report = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir,
			base: baseSha,
			head: headSha,
			screens: harnessScreens
		});
		expect(report.ok).toBe(true);
		expect(report.result).toBe('pass');
		expect(report.exitCode).toBe(0);
		expect(report.summary.compared).toBe(harnessScreens.length * VIEWPORTS.length);
		expect(report.counts).toEqual({ match: harnessScreens.length * VIEWPORTS.length });
		expect(existsSync(join(artifactDir, 'report.json'))).toBe(true);
		expect(existsSync(join(artifactDir, 'diff'))).toBe(false);
		expect(readFileSync(join(artifactDir, 'summary.md'), 'utf8')).toContain('**PASS**');

		const cliRoot = join(root, 'cli-artifacts');
		const cli = runCli([
			'compare',
			'--base',
			baseSha,
			'--head',
			headSha,
			'--before-dir',
			beforeDir,
			'--after-dir',
			afterDir,
			'--artifact-dir',
			cliRoot
		]);
		expect(cli.status).toBe(0);
		expect(cli.stdout).toContain('Visual CI PASS');
		const reportPath = join(soleRunArtifact(cliRoot), 'report.json');
		expect(readJson(reportPath)).toMatchObject({ ok: true, result: 'pass', exitCode: 0 });
	});

	test('fails nonzero when a fixture pixel intentionally changes and writes diff artifacts', () => {
		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		const artifactRoot = join(root, 'artifacts');
		writeCaptureSet(beforeDir, harnessScreens);
		writeCaptureSet(afterDir, harnessScreens, {
			override: (viewport, screen) =>
				viewport === 'desktop' && screen === 'home' ? changedPng() : undefined
		});
		const result = runCli([
			'compare',
			'--base',
			baseSha,
			'--head',
			headSha,
			'--before-dir',
			beforeDir,
			'--after-dir',
			afterDir,
			'--artifact-dir',
			artifactRoot
		]);
		expect(result.status).toBe(1);
		const artifactDir = soleRunArtifact(artifactRoot);
		const report = readJson(join(artifactDir, 'report.json'));
		expect(report.result).toBe('fail');
		expect(report.ok).toBe(false);
		expect(report.exitCode).toBe(1);
		const mismatch = report.comparisons.find(
			(entry: { viewport: string; screen: string }) =>
				entry.viewport === 'desktop' && entry.screen === 'home'
		);
		expect(mismatch).toMatchObject({ status: 'mismatch' });
		if (!mismatch?.diff) throw new Error('expected a diff image path for the changed fixture');
		expect(mismatch.diffRatio).toBeGreaterThan(HARD_MAX_DIFF_RATIO);
		expect(mismatch.diff).toMatch(/^diff\/desktop\/home\.png$/);
		expect(existsSync(join(artifactDir, mismatch.diff))).toBe(true);
		expect(report.counts.mismatch).toBe(1);
		expect(readFileSync(join(artifactDir, 'summary.md'), 'utf8')).toMatch(/Result: \*\*FAIL\*\*/);
	});

	test('fails on missing after capture and missing before baseline, never passing', () => {
		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		writeCaptureSet(beforeDir, harnessScreens);
		writeCaptureSet(afterDir, harnessScreens);
		rmSync(join(afterDir, 'narrow', 'home.png'));
		const missingCapture = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-missing-capture'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens
		});
		expect(missingCapture.ok).toBe(false);
		expect(missingCapture.result).toBe('fail');
		expect(missingCapture.exitCode).toBe(1);
		expect(
			missingCapture.comparisons.find(
				(entry: { viewport: string; screen: string }) =>
					entry.viewport === 'narrow' && entry.screen === 'home'
			)
		).toMatchObject({ status: 'missing-capture' });

		const emptyBefore = join(root, 'empty-before');
		mkdirSync(emptyBefore, { recursive: true });
		const missingBaseline = compareVisualCaptures({
			beforeDir: emptyBefore,
			afterDir: join(root, 'after'),
			artifactDir: join(root, 'artifact-missing-baseline'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens
		});
		expect(missingBaseline.ok).toBe(false);
		expect(missingBaseline.result).toBe('fail');
		expect(missingBaseline.exitCode).toBe(1);
		expect(
			missingBaseline.comparisons.every(
				(entry: { status: string }) => entry.status === 'missing-baseline'
			)
		).toBe(true);
		expect(
			readFileSync(join(root, 'artifact-missing-baseline', 'summary.md'), 'utf8')
		).not.toContain('**PASS**');
	});

	test('refuses same-version rebaseline false green and leaves before captures untouched', () => {
		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		writeCaptureSet(beforeDir, harnessScreens);
		writeCaptureSet(afterDir, harnessScreens);
		const beforePath = join(beforeDir, 'desktop', 'home.png');
		const beforeHash = sha256File(beforePath);
		const beforeEntries = readdirSync(beforeDir).sort();

		const same = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-same'),
			base: baseSha,
			head: baseSha,
			screens: harnessScreens
		});
		expect(same.ok).toBe(false);
		expect(same.result).toBe('unavailable');
		expect(same.exitCode).toBe(1);
		expect(same.code).toBe('same-version');
		expect(sha256File(beforePath)).toBe(beforeHash);
		expect(readdirSync(beforeDir).sort()).toEqual(beforeEntries);
		expect(readFileSync(join(root, 'artifact-same', 'summary.md'), 'utf8')).not.toContain(
			'**PASS**'
		);

		const cliResult = runCli([
			'compare',
			'--base',
			baseSha,
			'--head',
			baseSha,
			'--before-dir',
			beforeDir,
			'--after-dir',
			afterDir,
			'--artifact-dir',
			join(root, 'cli-same')
		]);
		expect(cliResult.status).toBe(1);

		const updateResult = runCli(['--update']);
		expect(updateResult.status).toBe(1);
		expect(updateResult.stderr).toMatch(/never auto-updates/);
	});

	test('accepts only narrow hash-pinned approvals and rejects mismatched approvals', () => {
		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		writeCaptureSet(beforeDir, harnessScreens);
		writeCaptureSet(afterDir, harnessScreens, {
			override: (viewport, screen) =>
				viewport === 'desktop' && screen === 'home' ? changedPng() : undefined
		});
		const afterPath = join(afterDir, 'desktop', 'home.png');
		const afterSha256 = sha256File(afterPath);
		const approvalsPath = join(root, 'approvals.json');
		writeFileSync(
			approvalsPath,
			JSON.stringify({
				schema: 1,
				approvals: [
					{
						base: baseSha,
						head: headSha,
						viewport: 'desktop',
						screen: 'home',
						afterSha256,
						note: 'reviewed fixture change'
					}
				]
			})
		);
		const approvals = loadApprovalsFile(approvalsPath);
		const approved = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-approved'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens,
			approvals
		});
		expect(approved.ok).toBe(true);
		expect(approved.exitCode).toBe(0);
		expect(
			approved.comparisons.find(
				(entry: { viewport: string; screen: string }) =>
					entry.viewport === 'desktop' && entry.screen === 'home'
			)
		).toMatchObject({ status: 'approved', approved: true });
		expect(approved.approvalsUsed).toHaveLength(1);
		expect(createHash('sha256').update(readFileSync(afterPath)).digest('hex')).toBe(afterSha256);

		const wrongBase = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-wrong-base'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens,
			approvals: approvals.map((entry) => ({
				...entry,
				base: 'c'.repeat(40)
			}))
		});
		expect(wrongBase.ok).toBe(false);
		expect(wrongBase.exitCode).toBe(1);

		const wrongHash = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-wrong-hash'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens,
			approvals: approvals.map((entry) => ({
				...entry,
				afterSha256: '0'.repeat(64)
			}))
		});
		expect(wrongHash.ok).toBe(false);
		expect(wrongHash.exitCode).toBe(1);

		const wrongDiffHash = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-wrong-diff-hash'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens,
			approvals: approvals.map((entry) => ({
				...entry,
				diffSha256: '0'.repeat(64)
			}))
		});
		expect(wrongDiffHash.ok).toBe(false);
		expect(wrongDiffHash.exitCode).toBe(1);

		const loose = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-loose'),
			base: baseSha,
			head: headSha,
			screens: harnessScreens,
			maxDiffRatio: 0.5
		});
		expect(loose.ok).toBe(false);
		expect(loose.code).toBe('loose-threshold');
		expect(loose.exitCode).toBe(1);
	});
});

describe('release visual approval manifest', () => {
	const releaseBase = '839850518031390ae74094e912f6bea3400370b5';
	const manifestPath = join(repoRoot, '.github', 'visual-approvals.json');

	test('pins exactly the reviewed main mismatch hashes and fails new pixels without rebaseline', () => {
		const approvals = loadApprovalsFile(manifestPath);
		expect(approvals).toHaveLength(15);
		const expectedHashes = [
			{
				viewport: 'narrow',
				screen: 'home',
				afterSha256: 'b6c30cfa5a0f8e8460b56f5b9dad3d399d9b3eaef399b8a2b1a1f08dc4dbf285'
			},
			{
				viewport: 'narrow',
				screen: 'apps-dashboard',
				afterSha256: '4b866ad860e1a693a2aca2a9eba032200109319f2832d724a32cbd3555f500b6',
				diffSha256: '63fd25e7603722551620306615ca2ef3eaf2b19ca005891a955a0c7f6a68d655'
			},
			{
				viewport: 'narrow',
				screen: 'apps-notes',
				afterSha256: 'b4e8c3018eb7a227eac2e52eda5c50fd070a8a0fd525362b4b9352e250cea2fa',
				diffSha256: '658c1c399373f4a1e24d98cce5f2e2bc2300c64d2e3ad95d2a347a85d7a2dd0a'
			},
			{
				viewport: 'narrow',
				screen: 'apps-settings',
				afterSha256: 'be02aea2cf3df106833da959df752a83941aff50a5fbe50f19a75cb1f0165086',
				diffSha256: '6318498d896eb66dd89ec6a2f0983dc904237e4a13a23c394fa6b05a1d2daff4'
			},
			{
				viewport: 'narrow',
				screen: 'apps-dashboard-interaction',
				afterSha256: '397867dda5217acfbd195394c0ee6b759408a1f112f37c0f981ced0af0ab5e0e',
				diffSha256: '0722fcff0d729b7f70515a57058c443706f4d149c7dad4422a2625441cd14a13'
			},
			{
				viewport: 'narrow',
				screen: 'apps-settings-disclosure',
				afterSha256: '47db0cc0986d7667aa9ff6d23c4f083139b660787eb07026cbb8b91797bdbace',
				diffSha256: '484630fb172ccaa4fc414119af3fd9a8b78071a9665785b3cfb18eff3bf43d30'
			},
			{
				viewport: 'narrow',
				screen: 'apps-dashboard-workspace-menu',
				afterSha256: '894c3b5894b6357b7fdc5a4b7b085334075a4739c49a2c2a37940e2e94b1d1f8',
				diffSha256: '46c1cdf9897c6e321c64bc4eba0d95efc4e08a72ae6184bc2b5c943a9af390eb'
			},
			{
				viewport: 'mobile',
				screen: 'home',
				afterSha256: '1a09569513571fde5d159142913c88b4ef4db3fcaabe7bce8be2ecdbb81dadf1'
			},
			{
				viewport: 'mobile',
				screen: 'apps-dashboard',
				afterSha256: 'c9699f31edee2f7cf9774ed666e97b4770b092bb963263dee685318cd15df74a',
				diffSha256: 'a80e7607c696ff894e2a93f2826f74fb9693d731a10196c68ceba01a4191d259'
			},
			{
				viewport: 'mobile',
				screen: 'apps-dashboard-interaction',
				afterSha256: '2c7760d49c9aa1ed4d14146948e79306d49ed18694df42960e19a45313569e7c',
				diffSha256: '8e2c2686a0d4a4da9e75a6db46d2eb2af6c52605b8add514f2372807d46cc071'
			},
			{
				viewport: 'mobile',
				screen: 'apps-dashboard-workspace-menu',
				afterSha256: '86a603d35ce27d833fca84478ac586912608ab5447a9cfd8dc42f2a75ef08be6',
				diffSha256: '695ac42fa84f5c794704f21ff525d3f7fd57c110ef4456a5db0aca096795e4a7'
			},
			{
				viewport: 'desktop',
				screen: 'home',
				afterSha256: '09f24a80cd305aeb752b56d383fa71c5ee421e1ea45cb9a5825da17cda6d46ac'
			},
			{
				viewport: 'desktop',
				screen: 'apps-dashboard',
				afterSha256: '51ddb102912470244017c3116b1bf1b8584432d67d8b95c35a421b83ab672c87',
				diffSha256: '563230d8a75181965222ffa6d30ecfedd68c35eaf8c68a6d94db64fe143509ac'
			},
			{
				viewport: 'desktop',
				screen: 'apps-dashboard-interaction',
				afterSha256: 'c84f2d6fa119a602546090611f2c8ca532b8e6571174be9c033da2c6e02aa7a3',
				diffSha256: '888f12d60686398d81e397ce0476d468ef4bbce51c3b4036879928c90140a3d5'
			},
			{
				viewport: 'desktop',
				screen: 'apps-dashboard-workspace-menu',
				afterSha256: 'a28210ed36eb3933912e3db685b3ae59705fa13e00464b195aacacc7c786b4d9',
				diffSha256: '3066bb11fde08aeaf011c5180d0faeeb2aed88cc859bf3026b1ce48bc7b9ea7f'
			}
		];
		const normalized = approvals.map((entry) => ({
			viewport: entry.viewport,
			screen: entry.screen,
			afterSha256: entry.afterSha256,
			...(entry.diffSha256 ? { diffSha256: entry.diffSha256 } : {})
		}));
		expect(normalized).toEqual(expectedHashes);
		for (const entry of approvals) {
			expect(entry.kind).toBe('mismatch');
			expect(entry.base).toBe(releaseBase);
			expect(entry.head).toBeUndefined();
			expect(['narrow', 'mobile', 'desktop']).toContain(entry.viewport);
			expect(typeof entry.screen).toBe('string');
			expect(entry.afterSha256).toMatch(/^[0-9a-f]{64}$/);
			expect((entry.diffSha256 ?? '') === '' || /^[0-9a-f]{64}$/.test(entry.diffSha256 ?? '')).toBe(
				true
			);
			if (entry.screen !== 'home') expect(entry.diffSha256).toMatch(/^[0-9a-f]{64}$/);
			else expect(entry.diffSha256).toBeUndefined();
			expect(entry.note?.length ?? 0).toBeGreaterThan(20);
		}
		expect(new Set(approvals.map((entry) => `${entry.viewport}:${entry.screen}`)).size).toBe(15);

		const root = tempDir();
		const homeScreens = harnessScreens.filter((screen) => screen.name === 'home');
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		writeCaptureSet(beforeDir, homeScreens);
		writeCaptureSet(afterDir, homeScreens, {
			override: (viewport, screen) =>
				viewport === 'narrow' && screen === 'home' ? changedPng() : undefined
		});
		const beforeHash = sha256File(join(beforeDir, 'narrow', 'home.png'));
		const unapproved = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-unapproved'),
			base: releaseBase,
			head: headSha,
			screens: homeScreens,
			approvals
		});
		expect(unapproved.ok).toBe(false);
		expect(unapproved.exitCode).toBe(1);
		expect(unapproved.approvalsUsed).toEqual([]);
		expect(sha256File(join(beforeDir, 'narrow', 'home.png'))).toBe(beforeHash);
		expect(readJson(join(root, 'artifact-unapproved', 'report.json'))).toMatchObject({
			result: 'fail',
			approvalsUsed: [],
			summary: { approved: 0, failures: 1 }
		});
	});

	test('approves only an exact reviewed dimension-change hash and never rebaselines the base', () => {
		const root = tempDir();
		const homeScreens = harnessScreens.filter((screen) => screen.name === 'home');
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		writeCaptureSet(beforeDir, homeScreens);
		writeCaptureSet(afterDir, homeScreens, {
			override: (viewport, screen) =>
				viewport === 'narrow' && screen === 'home' ? dimensionChangedPng() : undefined
		});
		const beforePath = join(beforeDir, 'narrow', 'home.png');
		const afterPath = join(afterDir, 'narrow', 'home.png');
		const beforeHash = sha256File(beforePath);
		const afterHash = sha256File(afterPath);
		const approvals = loadApprovalsFile(manifestPath).filter((entry) => entry.screen === 'home');
		const approved = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-approved'),
			base: releaseBase,
			head: headSha,
			screens: homeScreens,
			approvals: [
				{
					kind: 'mismatch',
					base: releaseBase,
					viewport: 'narrow',
					screen: 'home',
					afterSha256: afterHash,
					note: 'reviewed dimension change'
				}
			]
		});
		expect(approved.ok).toBe(true);
		expect(approved.exitCode).toBe(0);
		expect(
			approved.comparisons.find(
				(entry: { viewport: string; screen: string }) =>
					entry.viewport === 'narrow' && entry.screen === 'home'
			)
		).toMatchObject({ status: 'approved', approved: true });
		expect(approved.approvalsUsed).toHaveLength(1);
		expect(sha256File(beforePath)).toBe(beforeHash);
		expect(sha256File(afterPath)).toBe(afterHash);

		const wrongBase = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-wrong-base'),
			base: 'c'.repeat(40),
			head: headSha,
			screens: homeScreens,
			approvals: [
				{
					kind: 'mismatch',
					base: releaseBase,
					viewport: 'narrow',
					screen: 'home',
					afterSha256: afterHash,
					note: 'approval keyed to a different base must not match'
				}
			]
		});
		expect(wrongBase.ok).toBe(false);
		expect(wrongBase.exitCode).toBe(1);

		const wrongHash = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-wrong-hash'),
			base: releaseBase,
			head: headSha,
			screens: homeScreens,
			approvals: [
				{
					kind: 'mismatch',
					base: releaseBase,
					viewport: 'narrow',
					screen: 'home',
					afterSha256: '0'.repeat(64),
					note: 'wrong hash fixture'
				}
			]
		});
		expect(wrongHash.ok).toBe(false);
		expect(wrongHash.exitCode).toBe(1);

		const missing = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir: join(root, 'artifact-missing'),
			base: releaseBase,
			head: headSha,
			screens: homeScreens,
			approvals
		});
		expect(missing.ok).toBe(false);
		expect(missing.approvalsUsed).toEqual([]);
		expect(sha256File(beforePath)).toBe(beforeHash);
	});
});

describe('visual CI isolation and secret handling', () => {
	test('child env uses only allowlisted keys and clean-clone fixtures, never secrets', () => {
		const secrets = [
			'ghp_fixture_secret_value',
			'sk-fixture-secret',
			'approval-secret',
			'postgres://fixture:secret@example.invalid/db',
			'super-secret-fixture'
		];
		const env = buildCiEnv({
			PATH: '/usr/bin',
			HOME: '/home/tester',
			BUN_INSTALL_CACHE_DIR: '/tmp/bun-cache',
			GITHUB_TOKEN: secrets[0],
			OLLAMA_API_KEY: secrets[1],
			VISUAL_CI_APPROVAL_TOKEN: secrets[2],
			DATABASE_URL: secrets[3],
			SOME_SECRET: secrets[4],
			CONVEX_DEPLOY_KEY: secrets[4]
		});
		expect(env.PATH).toBe('/usr/bin');
		expect(env.HOME).toBe('/home/tester');
		expect(env.BUN_INSTALL_CACHE_DIR).toBe('/tmp/bun-cache');
		expect(env).toMatchObject({
			AUTH_ENABLED: 'false',
			AI_ENABLED: 'false',
			MCP_CLIENT_ENABLED: 'false',
			MCP_SERVER_ENABLED: 'false',
			PUBLIC_CONVEX_URL: '',
			RUST_API_URL: '',
			PUBLIC_SITE_URL: 'https://starter.example',
			PUBLIC_SEO_INDEXABLE: 'true',
			TZ: 'UTC'
		});
		const serialized = JSON.stringify(env);
		for (const secret of secrets) expect(serialized).not.toContain(secret);
		for (const key of Object.keys(env))
			expect(key).not.toMatch(/TOKEN|SECRET|PASSWORD|API_KEY|CREDENTIAL|PRIVATE/i);

		const root = tempDir();
		const beforeDir = join(root, 'before');
		const afterDir = join(root, 'after');
		const artifactRoot = join(root, 'artifacts');
		writeCaptureSet(beforeDir, harnessScreens);
		writeCaptureSet(afterDir, harnessScreens);
		const cli = runCli(
			[
				'compare',
				'--base',
				baseSha,
				'--head',
				headSha,
				'--before-dir',
				beforeDir,
				'--after-dir',
				afterDir,
				'--artifact-dir',
				artifactRoot
			],
			{
				GITHUB_TOKEN: secrets[0],
				OLLAMA_API_KEY: secrets[1],
				VISUAL_CI_APPROVAL_TOKEN: secrets[2],
				SOME_SECRET: secrets[4]
			}
		);
		expect(cli.status).toBe(0);
		const artifactDir = soleRunArtifact(artifactRoot);
		const output =
			readFileSync(join(artifactDir, 'report.json'), 'utf8') +
			readFileSync(join(artifactDir, 'summary.md'), 'utf8') +
			cli.stdout +
			cli.stderr;
		for (const secret of secrets) expect(output).not.toContain(secret);
	});

	test('exports base and head commits to isolated temp directories without touching the checkout', () => {
		const repo = tempDir('visual-ci-git-');
		const git = (...args: string[]): string => {
			const result = spawnSync('git', ['-C', repo, ...args], {
				encoding: 'utf8',
				env: {
					PATH: process.env.PATH ?? '',
					HOME: process.env.HOME ?? ''
				}
			});
			expect(result.status).toBe(0);
			return result.stdout.trim();
		};
		git('init', '-q');
		mkdirSync(join(repo, 'scripts'), { recursive: true });
		writeFileSync(join(repo, 'value.txt'), 'base\n');
		writeFileSync(join(repo, 'scripts', 'visual-check.mjs'), 'export const SCREENS = [];\n');
		git('add', '.');
		git(
			'-c',
			'user.name=Visual CI Test',
			'-c',
			'user.email=visual-ci@example.invalid',
			'-c',
			'commit.gpgsign=false',
			'commit',
			'-q',
			'-m',
			'base'
		);
		const base = git('rev-parse', 'HEAD');
		writeFileSync(join(repo, 'value.txt'), 'head\n');
		git('add', '.');
		git(
			'-c',
			'user.name=Visual CI Test',
			'-c',
			'user.email=visual-ci@example.invalid',
			'-c',
			'commit.gpgsign=false',
			'commit',
			'-q',
			'-m',
			'head'
		);
		const head = git('rev-parse', 'HEAD');
		const workRoot = tempDir('visual-ci-work-');
		const baseDir = join(workRoot, 'base');
		const headDir = join(workRoot, 'head');
		exportCommitToDirectory(repo, base, baseDir);
		exportCommitToDirectory(repo, head, headDir);
		expect(readFileSync(join(baseDir, 'value.txt'), 'utf8')).toBe('base\n');
		expect(readFileSync(join(headDir, 'value.txt'), 'utf8')).toBe('head\n');
		expect(existsSync(join(baseDir, '.git'))).toBe(false);
		expect(existsSync(join(headDir, '.git'))).toBe(false);
		expect(readFileSync(join(repo, 'value.txt'), 'utf8')).toBe('head\n');
		expect(git('rev-parse', 'HEAD')).toBe(head);
		expect(git('status', '--porcelain')).toBe('');
		expect(gitArchiveArgs(base)).toEqual(['archive', '--format=tar', base]);
	});
});
