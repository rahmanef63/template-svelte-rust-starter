import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const REPORT_SCHEMA = 1;
export const DEFAULT_ARTIFACT_DIR = 'test-results/quality-report';
export const MAX_INPUT_BYTES = 32 * 1024 * 1024;
export const KIB = 1024;

export const QUALITY_REPORT_USAGE = `Usage: node scripts/quality-report.mjs [options]

Builds a lightweight QA summary from existing report files without running tests,
browsers, builds or servers.

Inputs (at least one current report is required):
  --playwright-json <path>       Current Playwright JSON reporter output
                                 (playwright test --reporter=json).
  --base-playwright-json <path>  Optional baseline Playwright JSON for skip deltas.
  --perf-json <path>             Current \`perf-budget --json\` report.
  --base-perf-json <path>        Optional baseline \`perf-budget --json\` report.
  --visual-ci-json <path>        Optional visual-ci report.json (loose file adapter;
                                 this script never imports visual-ci modules).

Options:
  --skip-allowlist <path>        Optional JSON skip allowlist overriding the built-in
                                 project/file/title/reason allowlist.
  --artifact-dir <dir>           Write report.json and summary.md here
                                 (default ${DEFAULT_ARTIFACT_DIR}; env QUALITY_REPORT_ARTIFACT_DIR).
  --no-artifact                  Do not write artifact files.
  --json                         Print the JSON report instead of Markdown.
  --fail-on-js-regression        Exit 1 when any comparable JS route grows vs baseline.
  --require-baseline             Exit 1 when a current section lacks a comparable baseline.
  --help                         Show this help.

Environment variables: QUALITY_REPORT_PLAYWRIGHT_JSON, QUALITY_REPORT_BASE_PLAYWRIGHT_JSON,
QUALITY_REPORT_PERF_JSON, QUALITY_REPORT_BASE_PERF_JSON, QUALITY_REPORT_VISUAL_CI_JSON,
QUALITY_REPORT_SKIP_ALLOWLIST, QUALITY_REPORT_ARTIFACT_DIR.

Exit codes:
  0  Report generated; no gate failures.
  1  Gate failure: unexpected skip, JS regression with --fail-on-js-regression, or
     missing baseline with --require-baseline.
  2  Invalid arguments or malformed/unreadable input (fail closed).

Missing baselines are reported as unavailable/UNKNOWN with null deltas, never as zero.
`;

/**
 * @typedef {Record<string, unknown>} JsonObject
 * @typedef {{
 *   id: string;
 *   category: string;
 *   description: string;
 *   files: string[];
 *   titlePatterns: RegExp[];
 *   projects: string[];
 *   reasonPatterns: RegExp[];
 * }} CompiledSkipRule
 * @typedef {{
 *   schema: number;
 *   rules: CompiledSkipRule[];
 * }} CompiledAllowlist
 * @typedef {{ type: string; description: string }} SkipAnnotation
 * @typedef {{
 *   project: string;
 *   file: string;
 *   title: string;
 *   line: number | null;
 *   path: string[];
 *   reason: string;
 * }} SkippedTest
 * @typedef {{ total: number; skipped: number }} ProjectTotal
 * @typedef {{
 *   suites: number;
 *   specs: number;
 *   tests: number;
 *   skippedTests: SkippedTest[];
 *   projectTotals: Map<string, ProjectTotal>;
 * }} ParsedPlaywrightReport
 * @typedef {{
 *   totalTests: number;
 *   skipped: number;
 *   expected: number;
 *   unexpected: number;
 *   byCategory: Record<string, number>;
 * }} ProjectSkipAudit
 * @typedef {{
 *   project: string;
 *   file: string;
 *   title: string;
 *   line: number | null;
 *   reason: string;
 *   code: 'unmatched-skip' | 'missing-skip-reason';
 * }} UnexpectedSkip
 * @typedef {{
 *   reason: string;
 *   count: number;
 *   projects: string[];
 *   categories: string[];
 * }} SkipReasonGroup
 * @typedef {{
 *   id: string;
 *   category: string;
 *   description: string;
 *   projects: string[];
 * }} AllowlistRuleSummary
 * @typedef {{
 *   ok: boolean;
 *   total: number;
 *   expected: number;
 *   unexpected: number;
 *   unexpectedSkips: UnexpectedSkip[];
 *   byProject: Record<string, ProjectSkipAudit>;
 *   byCategory: Record<string, number>;
 *   byReason: SkipReasonGroup[];
 *   allowlist: { schema: number; rules: AllowlistRuleSummary[] };
 * }} SkipAudit
 * @typedef {{
 *   path: string;
 *   kind: string | null;
 *   status: string;
 *   transferBytes: number | null;
 *   reason: string;
 * }} ParsedPerfRoute
 * @typedef {{ ok: boolean | null; routes: ParsedPerfRoute[] }} ParsedPerfReport
 * @typedef {{
 *   status: string;
 *   reason: string | null;
 *   bytes: number | null;
 *   kib: number | null;
 * }} RouteMeasurement
 * @typedef {{
 *   path: string;
 *   kind: string | null;
 *   current: RouteMeasurement;
 *   baseline: RouteMeasurement;
 *   deltaStatus: string;
 *   deltaBytes: number | null;
 *   deltaKib: number | null;
 *   deltaPercent: number | null;
 *   change: string;
 * }} JsRouteSummary
 * @typedef {{
 *   path: string;
 *   kind: string | null;
 *   status: string;
 *   bytes: number | null;
 * }} BaselineOnlyRoute
 * @typedef {{
 *   routes: number;
 *   comparable: number;
 *   unavailable: number;
 *   regressions: number;
 *   improvements: number;
 *   unchanged: number;
 *   totalDeltaBytes: number | null;
 *   totalDeltaKib: number | null;
 *   onlyInBaseline: number;
 * }} JsSummaryCounts
 * @typedef {{
 *   available: boolean;
 *   status?: string;
 *   reason?: string;
 *   reportedOk?: boolean | null;
 *   baseline: { provided?: boolean; status: string; reason?: string | null };
 *   routes: JsRouteSummary[];
 *   onlyInBaseline: BaselineOnlyRoute[];
 *   summary: JsSummaryCounts | null;
 * }} JsSummary
 * @typedef {{
 *   available: boolean;
 *   status?: string;
 *   reason?: string;
 *   result?: string;
 *   ok?: boolean | null;
 *   base?: string | null;
 *   head?: string | null;
 *   summary?: Record<string, number>;
 *   counts?: Record<string, number>;
 * }} VisualSummary
 * @typedef {{
 *   status?: string;
 *   skipped: number | null;
 *   previousSkipped: number | null;
 *   delta: number | null;
 * }} SkipBaselineProject
 * @typedef {{
 *   provided: boolean;
 *   status: string;
 *   reason?: string | null;
 *   byProject: Record<string, SkipBaselineProject>;
 * }} SkipBaseline
 * @typedef {{
 *   available: boolean;
 *   ok: boolean | null;
 *   status?: string;
 *   reason?: string;
 *   totalTests?: number | null;
 *   total: number | null;
 *   expected: number | null;
 *   unexpected: number | null;
 *   byProject: Record<string, ProjectSkipAudit>;
 *   byCategory: Record<string, number>;
 *   byReason: SkipReasonGroup[];
 *   unexpectedSkips: UnexpectedSkip[];
 *   allowlist?: { schema: number; rules: AllowlistRuleSummary[] };
 *   baseline: SkipBaseline;
 * }} SkipReport
 * @typedef {{
 *   schema: number;
 *   tool: string;
 *   generatedAt: string;
 *   result: string;
 *   ok: boolean;
 *   exitCode: number;
 *   failures: string[];
 *   warnings: string[];
 *   skips: SkipReport;
 *   js: JsSummary;
 *   visual: VisualSummary;
 * }} QualityReport
 * @typedef {{
 *   help: boolean;
 *   json: boolean;
 *   noArtifact: boolean;
 *   failOnJsRegression: boolean;
 *   requireBaseline: boolean;
 *   playwrightJson: string | undefined;
 *   basePlaywrightJson: string | undefined;
 *   perfJson: string | undefined;
 *   basePerfJson: string | undefined;
 *   visualCiJson: string | undefined;
 *   skipAllowlist: string | undefined;
 *   artifactDir: string;
 * }} QualityReportOptions
 * @typedef {{
 *   playwrightReport?: unknown;
 *   basePlaywrightReport?: unknown;
 *   perfReport?: unknown;
 *   basePerfReport?: unknown;
 *   visualCiReport?: unknown;
 *   skipAllowlist?: unknown;
 *   requireBaseline?: boolean;
 *   failOnJsRegression?: boolean;
 *   generatedAt?: string;
 * }} GenerateQualityReportInput
 */

export class QualityReportError extends Error {
	/**
	 * @param {string} code
	 * @param {string} message
	 */
	constructor(code, message) {
		super(message);
		this.name = 'QualityReportError';
		this.code = code;
	}
}

/**
 * @param {unknown} value
 * @returns {value is JsonObject}
 */
const isPlainObject = (value) =>
	value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * @param {unknown} value
 * @returns {value is unknown[]}
 */
const isUnknownArray = (value) => Array.isArray(value);

/**
 * @param {unknown} error
 * @returns {string}
 */
const errorCode = (error) => {
	if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
		return error.code;
	}
	return 'read error';
};

/**
 * @param {unknown} value
 * @param {number} [maxLength]
 * @returns {string}
 */
const sanitizeText = (value, maxLength = 300) => {
	if (typeof value !== 'string') return '';
	let withoutControls = '';
	for (const character of value) {
		const code = character.charCodeAt(0);
		withoutControls += code < 32 || code === 127 ? ' ' : character;
	}
	const normalized = withoutControls.replace(/\s+/g, ' ').trim();
	if (normalized.length <= maxLength) return normalized;
	return `${normalized.slice(0, Math.max(0, maxLength - 1))}…`;
};

/**
 * @param {unknown} value
 * @param {unknown} [rootDir]
 * @returns {string}
 */
const normalizeReportPath = (value, rootDir = '') => {
	if (typeof value !== 'string' || !value.trim()) return '';
	let normalized = value.trim().replace(/\\/g, '/');
	const root =
		typeof rootDir === 'string' ? rootDir.trim().replace(/\\/g, '/').replace(/\/+$/, '') : '';
	if (root && normalized.startsWith(`${root}/`)) normalized = normalized.slice(root.length + 1);
	if (normalized.startsWith('./')) normalized = normalized.slice(2);
	if (normalized.startsWith('/')) {
		const testsIndex = normalized.lastIndexOf('/tests/');
		normalized =
			testsIndex !== -1
				? normalized.slice(testsIndex + 1)
				: normalized.slice(normalized.lastIndexOf('/') + 1);
	}
	const parts = normalized
		.split('/')
		.filter((part) => part !== '' && part !== '.' && part !== '..');
	return sanitizeText(parts.join('/'), 300);
};

/**
 * @param {unknown} raw
 * @returns {string}
 */
export function normalizeRoutePath(raw) {
	if (typeof raw !== 'string' || !raw.trim()) {
		throw new QualityReportError('invalid-perf-report', 'Perf report route is missing a path.');
	}
	const text = raw.trim();
	let pathname;
	if (/^https?:\/\//i.test(text)) {
		try {
			pathname = new URL(text).pathname;
		} catch {
			throw new QualityReportError(
				'invalid-perf-report',
				'Perf report contains a route that is not a valid URL or path.'
			);
		}
	} else if (text.startsWith('/') && !text.startsWith('//')) {
		const queryIndex = text.search(/[?#]/);
		pathname = queryIndex === -1 ? text : text.slice(0, queryIndex);
	} else {
		throw new QualityReportError(
			'invalid-perf-report',
			'Perf report route paths must start with "/" or be http(s) URLs.'
		);
	}
	pathname = pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
	return pathname === '' ? '/' : pathname;
}

/**
 * @param {number} bytes
 * @returns {number}
 */
const roundKib = (bytes) => Math.round((bytes / KIB) * 1000) / 1000;

/**
 * @param {number} bytes
 * @returns {string}
 */
export function formatKib(bytes) {
	return `${(bytes / KIB).toFixed(1)} KiB`;
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
const normalizeSha = (value) => {
	if (typeof value !== 'string') return null;
	const normalized = value.trim().toLowerCase();
	return /^[0-9a-f]{40}$/.test(normalized) ? normalized : null;
};

// Default skip allowlist for the committed e2e suite and its five configured projects.
// Each skip is allowed only when file, title, project and non-empty reason all match.
export const DEFAULT_SKIP_ALLOWLIST = Object.freeze({
	schema: 1,
	rules: Object.freeze([
		Object.freeze({
			id: 'axe-route-project-scope',
			category: 'accessibility-project-scope',
			description:
				'Full-route axe scans run only in desktop and narrow-mobile; other projects check core routes (docs/accessibility.md).',
			files: Object.freeze(['tests/accessibility.e2e.ts']),
			titlePatterns: Object.freeze(['^[a-z0-9-]+: semantics, reflow and axe \\(/.*\\)$']),
			projects: Object.freeze(['mobile', 'webkit', 'firefox']),
			reasonPatterns: Object.freeze(['^Full-route axe runs in desktop and narrow-mobile; '])
		}),
		Object.freeze({
			id: 'axe-menu-project-scope',
			category: 'accessibility-project-scope',
			description:
				'Open workspace menu axe scan runs only in desktop and narrow-mobile (docs/accessibility.md).',
			files: Object.freeze(['tests/accessibility.e2e.ts']),
			titlePatterns: Object.freeze(['^axe: open workspace menu state$']),
			projects: Object.freeze(['mobile', 'webkit', 'firefox']),
			reasonPatterns: Object.freeze(['^Open-menu axe scan runs in desktop and narrow-mobile; '])
		}),
		Object.freeze({
			id: 'mobile-input-viewport',
			category: 'mobile-only-viewport',
			description:
				'Phone viewport input checks run only in mobile projects; other projects keep desktop density (tests/mobile-input.e2e.ts).',
			files: Object.freeze(['tests/mobile-input.e2e.ts']),
			titlePatterns: Object.freeze([
				'^mobile inputs stay at least 16px, focused and overflow-free at '
			]),
			projects: Object.freeze(['desktop', 'webkit', 'firefox']),
			reasonPatterns: Object.freeze(['^Phone viewport checks run in the mobile projects; '])
		}),
		Object.freeze({
			id: 'mobile-input-text-floor',
			category: 'mobile-only-viewport',
			description:
				'Mobile text floor behavior is checked only in mobile projects (tests/mobile-input.e2e.ts).',
			files: Object.freeze(['tests/mobile-input.e2e.ts']),
			titlePatterns: Object.freeze([
				'^mobile input floor respects intentionally larger text and root text scaling$'
			]),
			projects: Object.freeze(['desktop', 'webkit', 'firefox']),
			reasonPatterns: Object.freeze([
				'^Mobile text floor behavior is checked in the mobile projects\\.$'
			])
		}),
		Object.freeze({
			id: 'desktop-input-density',
			category: 'desktop-density-on-mobile',
			description:
				'Desktop compact input density is skipped in mobile projects only (tests/mobile-input.e2e.ts).',
			files: Object.freeze(['tests/mobile-input.e2e.ts']),
			titlePatterns: Object.freeze([
				'^desktop keeps the existing compact input sizing outside mobile and coarse-pointer viewports$'
			]),
			projects: Object.freeze(['mobile', 'narrow-mobile']),
			reasonPatterns: Object.freeze(['^Desktop density is checked in fine-pointer projects; '])
		}),
		Object.freeze({
			id: 'mobile-dock',
			category: 'mobile-only-viewport',
			description:
				'Mobile app dock navigation is checked only in mobile projects (tests/mobile-shell.e2e.ts).',
			files: Object.freeze(['tests/mobile-shell.e2e.ts']),
			titlePatterns: Object.freeze([
				'^mobile dock navigates, resets scroll and keeps content clear of the dock$'
			]),
			projects: Object.freeze(['desktop', 'webkit', 'firefox']),
			reasonPatterns: Object.freeze(['^Mobile app dock is hidden at desktop project widths$'])
		})
	])
});

/**
 * @param {unknown} definition
 * @param {string} [label]
 * @returns {CompiledAllowlist}
 */
export function compileAllowlist(definition, label = 'skip allowlist') {
	if (!isPlainObject(definition)) {
		throw new QualityReportError('invalid-allowlist', `${label} must be a JSON object.`);
	}
	if (definition.schema !== 1) {
		throw new QualityReportError('invalid-allowlist', `${label} must declare "schema": 1.`);
	}
	const rawRules = definition.rules;
	if (!isUnknownArray(rawRules) || rawRules.length === 0) {
		throw new QualityReportError(
			'invalid-allowlist',
			`${label} must contain a non-empty "rules" array.`
		);
	}
	/** @type {Set<string>} */
	const ids = new Set();
	/** @type {CompiledSkipRule[]} */
	const rules = rawRules.map((raw, index) => {
		if (!isPlainObject(raw)) {
			throw new QualityReportError(
				'invalid-allowlist',
				`${label} rules[${index}] must be an object.`
			);
		}
		const id = sanitizeText(raw.id, 80);
		if (!id) {
			throw new QualityReportError(
				'invalid-allowlist',
				`${label} rules[${index}] is missing a string "id".`
			);
		}
		if (ids.has(id)) {
			throw new QualityReportError('invalid-allowlist', `${label} has duplicate rule id "${id}".`);
		}
		ids.add(id);
		const category = sanitizeText(raw.category, 80);
		if (!category) {
			throw new QualityReportError(
				'invalid-allowlist',
				`${label} rule "${id}" is missing a string "category".`
			);
		}
		/**
		 * @param {string} field
		 * @returns {string[]}
		 */
		const stringList = (field) => {
			const value = raw[field];
			if (!isUnknownArray(value) || value.length === 0) {
				throw new QualityReportError(
					'invalid-allowlist',
					`${label} rule "${id}" requires a non-empty string array "${field}".`
				);
			}
			/** @type {string[]} */
			const strings = [];
			for (const item of value) {
				if (typeof item !== 'string' || !item.trim()) {
					throw new QualityReportError(
						'invalid-allowlist',
						`${label} rule "${id}" requires a non-empty string array "${field}".`
					);
				}
				strings.push(item.trim());
			}
			return strings;
		};
		/**
		 * @param {string} field
		 * @returns {RegExp[]}
		 */
		const compilePatterns = (field) =>
			stringList(field).map((pattern) => {
				try {
					return new RegExp(pattern);
				} catch {
					throw new QualityReportError(
						'invalid-allowlist',
						`${label} rule "${id}" has an invalid regular expression in "${field}".`
					);
				}
			});
		return {
			id,
			category,
			description: sanitizeText(raw.description ?? '', 300),
			files: stringList('files').map((file) => normalizeReportPath(file)),
			titlePatterns: compilePatterns('titlePatterns'),
			projects: stringList('projects'),
			reasonPatterns: compilePatterns('reasonPatterns')
		};
	});
	return { schema: 1, rules };
}

const DEFAULT_COMPILED_ALLOWLIST = compileAllowlist(DEFAULT_SKIP_ALLOWLIST);

/**
 * @param {unknown} value
 * @param {string} context
 * @returns {SkipAnnotation[]}
 */
const readAnnotations = (value, context) => {
	if (value === undefined || value === null) return [];
	if (!isUnknownArray(value)) {
		throw new QualityReportError(
			'invalid-playwright-report',
			`Invalid Playwright JSON report: ${context} annotations must be an array.`
		);
	}
	return value.map((annotation, index) => {
		if (!isPlainObject(annotation)) {
			throw new QualityReportError(
				'invalid-playwright-report',
				`Invalid Playwright JSON report: ${context} annotations[${index}] is malformed.`
			);
		}
		const annotationType = annotation.type;
		if (typeof annotationType !== 'string') {
			throw new QualityReportError(
				'invalid-playwright-report',
				`Invalid Playwright JSON report: ${context} annotations[${index}] is malformed.`
			);
		}
		const description = annotation.description;
		if (description !== undefined && description !== null && typeof description !== 'string') {
			throw new QualityReportError(
				'invalid-playwright-report',
				`Invalid Playwright JSON report: ${context} annotations[${index}].description must be a string.`
			);
		}
		return {
			type: sanitizeText(annotationType, 40),
			description: sanitizeText(description ?? '', 300)
		};
	});
};

/**
 * @param {unknown} raw
 * @param {{ label?: string }} [options]
 * @returns {ParsedPlaywrightReport}
 */
export function parsePlaywrightReport(raw, { label = 'Playwright JSON report' } = {}) {
	if (!isPlainObject(raw)) {
		throw new QualityReportError(
			'invalid-playwright-report',
			`Invalid ${label}: expected a JSON object.`
		);
	}
	const suites = raw.suites;
	if (!isUnknownArray(suites)) {
		throw new QualityReportError(
			'invalid-playwright-report',
			`Invalid ${label}: missing "suites" array.`
		);
	}
	const config = raw.config;
	const rootDir = isPlainObject(config) && typeof config.rootDir === 'string' ? config.rootDir : '';
	/** @type {Map<string, string>} */
	const configProjects = new Map();
	if (isPlainObject(config) && isUnknownArray(config.projects)) {
		for (const project of config.projects) {
			if (isPlainObject(project) && typeof project.name === 'string' && project.name.trim()) {
				if (typeof project.id === 'string') configProjects.set(project.id, project.name.trim());
			}
		}
	}
	/** @type {Map<string, ProjectTotal>} */
	const projectTotals = new Map();
	/** @type {SkippedTest[]} */
	const skippedTests = [];
	let suiteCount = 0;
	let specCount = 0;
	let testCount = 0;

	/**
	 * @param {JsonObject} test
	 * @param {string} context
	 * @returns {string}
	 */
	const resolveProject = (test, context) => {
		const projectName = test.projectName;
		if (typeof projectName === 'string' && projectName.trim()) {
			return sanitizeText(projectName, 80);
		}
		const projectId = test.projectId;
		if (typeof projectId === 'string') {
			const mapped = configProjects.get(projectId);
			if (mapped !== undefined) return sanitizeText(mapped, 80);
		}
		throw new QualityReportError(
			'invalid-playwright-report',
			`Invalid ${label}: ${context} is missing projectName.`
		);
	};

	/**
	 * @param {unknown} suite
	 * @param {string} inheritedFile
	 * @param {string[]} trail
	 * @param {string} context
	 */
	const walkSuite = (suite, inheritedFile, trail, context) => {
		if (!isPlainObject(suite)) {
			throw new QualityReportError(
				'invalid-playwright-report',
				`Invalid ${label}: ${context} must be an object.`
			);
		}
		suiteCount += 1;
		const suiteFile = suite.file;
		const suiteLocation = suite.location;
		const rawFile =
			typeof suiteFile === 'string' && suiteFile.trim()
				? suiteFile
				: isPlainObject(suiteLocation) && typeof suiteLocation.file === 'string'
					? suiteLocation.file
					: inheritedFile;
		const file = normalizeReportPath(rawFile, rootDir) || 'unknown';
		const suiteTitle = sanitizeText(suite.title ?? '', 120);
		const nextTrail = suiteTitle ? [...trail, suiteTitle] : trail;
		const suiteSpecs = suite.specs;
		if (suiteSpecs !== undefined) {
			if (!isUnknownArray(suiteSpecs)) {
				throw new QualityReportError(
					'invalid-playwright-report',
					`Invalid ${label}: ${context}.specs must be an array.`
				);
			}
			for (let specIndex = 0; specIndex < suiteSpecs.length; specIndex += 1) {
				const spec = suiteSpecs[specIndex];
				const specContext = `${context}.specs[${specIndex}]`;
				if (!isPlainObject(spec)) {
					throw new QualityReportError(
						'invalid-playwright-report',
						`Invalid ${label}: ${specContext} must be an object.`
					);
				}
				specCount += 1;
				const specTitle = spec.title;
				if (typeof specTitle !== 'string' || !specTitle.trim()) {
					throw new QualityReportError(
						'invalid-playwright-report',
						`Invalid ${label}: ${specContext} is missing a title.`
					);
				}
				const title = sanitizeText(specTitle, 300);
				const specFileValue = spec.file;
				const specFile =
					normalizeReportPath(
						typeof specFileValue === 'string' && specFileValue.trim() ? specFileValue : rawFile,
						rootDir
					) || file;
				const specLine = spec.line;
				const specLocation = spec.location;
				const locationLine = isPlainObject(specLocation) ? specLocation.line : undefined;
				const line =
					typeof specLine === 'number' && Number.isInteger(specLine) && specLine > 0
						? specLine
						: typeof locationLine === 'number' && Number.isInteger(locationLine) && locationLine > 0
							? locationLine
							: null;
				const specTests = spec.tests;
				if (!isUnknownArray(specTests)) {
					throw new QualityReportError(
						'invalid-playwright-report',
						`Invalid ${label}: ${specContext}.tests must be an array.`
					);
				}
				for (let testIndex = 0; testIndex < specTests.length; testIndex += 1) {
					const test = specTests[testIndex];
					const testContext = `${specContext}.tests[${testIndex}]`;
					if (!isPlainObject(test)) {
						throw new QualityReportError(
							'invalid-playwright-report',
							`Invalid ${label}: ${testContext} must be an object.`
						);
					}
					testCount += 1;
					const project = resolveProject(test, testContext);
					let totals = projectTotals.get(project);
					if (!totals) {
						totals = { total: 0, skipped: 0 };
						projectTotals.set(project, totals);
					}
					totals.total += 1;
					const testResults = test.results;
					if (testResults !== undefined && !isUnknownArray(testResults)) {
						throw new QualityReportError(
							'invalid-playwright-report',
							`Invalid ${label}: ${testContext}.results must be an array.`
						);
					}
					const results = testResults ?? [];
					const annotations = [...readAnnotations(test.annotations, testContext)];
					/** @type {string[]} */
					const resultStatuses = [];
					for (let resultIndex = 0; resultIndex < results.length; resultIndex += 1) {
						const result = results[resultIndex];
						if (!isPlainObject(result)) {
							throw new QualityReportError(
								'invalid-playwright-report',
								`Invalid ${label}: ${testContext}.results[${resultIndex}] must be an object.`
							);
						}
						const resultStatus = result.status;
						if (resultStatus !== undefined && typeof resultStatus !== 'string') {
							throw new QualityReportError(
								'invalid-playwright-report',
								`Invalid ${label}: ${testContext}.results[${resultIndex}].status must be a string.`
							);
						}
						resultStatuses.push(typeof resultStatus === 'string' ? resultStatus : '');
						annotations.push(
							...readAnnotations(result.annotations, `${testContext}.results[${resultIndex}]`)
						);
					}
					const status = typeof test.status === 'string' ? test.status : '';
					const skipped =
						status === 'skipped' ||
						(status === '' &&
							resultStatuses.length > 0 &&
							resultStatuses.every((value) => value === 'skipped'));
					if (!skipped) continue;
					totals.skipped += 1;
					const skipAnnotation = annotations.find(
						(annotation) =>
							(annotation.type === 'skip' || annotation.type === 'fixme') && annotation.description
					);
					skippedTests.push({
						project,
						file: specFile,
						title,
						line,
						path: nextTrail,
						reason: skipAnnotation ? skipAnnotation.description : ''
					});
				}
			}
		}
		const childSuites = suite.suites;
		if (childSuites !== undefined) {
			if (!isUnknownArray(childSuites)) {
				throw new QualityReportError(
					'invalid-playwright-report',
					`Invalid ${label}: ${context}.suites must be an array.`
				);
			}
			for (let index = 0; index < childSuites.length; index += 1) {
				walkSuite(childSuites[index], rawFile, nextTrail, `${context}.suites[${index}]`);
			}
		}
	};

	for (let index = 0; index < suites.length; index += 1) {
		walkSuite(suites[index], '', [], `suites[${index}]`);
	}
	return {
		suites: suiteCount,
		specs: specCount,
		tests: testCount,
		skippedTests,
		projectTotals
	};
}

/**
 * @param {CompiledSkipRule} rule
 * @param {SkippedTest} entry
 * @returns {boolean}
 */
const ruleMatches = (rule, entry) =>
	rule.files.includes(entry.file) &&
	rule.projects.includes(entry.project) &&
	rule.titlePatterns.some((pattern) => pattern.test(entry.title)) &&
	Boolean(entry.reason) &&
	rule.reasonPatterns.some((pattern) => pattern.test(entry.reason));

/**
 * @param {unknown} parsed
 * @param {unknown} [allowlist]
 * @returns {SkipAudit}
 */
export function auditSkips(parsed, allowlist = DEFAULT_COMPILED_ALLOWLIST) {
	if (!isPlainObject(parsed)) {
		throw new QualityReportError(
			'invalid-playwright-report',
			'Parsed Playwright report is malformed.'
		);
	}
	const skippedTestsRaw = parsed.skippedTests;
	if (!isUnknownArray(skippedTestsRaw)) {
		throw new QualityReportError(
			'invalid-playwright-report',
			'Parsed Playwright report is malformed.'
		);
	}
	/** @type {SkippedTest[]} */
	const skippedTests = /** @type {SkippedTest[]} */ (skippedTestsRaw);
	const projectTotalsRaw = parsed.projectTotals;
	const projectTotals =
		projectTotalsRaw instanceof Map
			? /** @type {Map<string, ProjectTotal>} */ (projectTotalsRaw)
			: null;
	const hasCompiledRules =
		isPlainObject(allowlist) &&
		isUnknownArray(allowlist.rules) &&
		allowlist.rules.every(
			(rule) =>
				isPlainObject(rule) &&
				isUnknownArray(rule.titlePatterns) &&
				rule.titlePatterns.every((pattern) => pattern instanceof RegExp) &&
				isUnknownArray(rule.reasonPatterns) &&
				rule.reasonPatterns.every((pattern) => pattern instanceof RegExp)
		);
	const compiled = hasCompiledRules
		? /** @type {CompiledAllowlist} */ (allowlist)
		: compileAllowlist(allowlist);
	/** @type {Record<string, ProjectSkipAudit>} */
	const byProject = {};
	for (const [project, totals] of projectTotals ?? []) {
		byProject[project] = {
			totalTests: totals.total,
			skipped: 0,
			expected: 0,
			unexpected: 0,
			byCategory: {}
		};
	}
	/** @type {Record<string, number>} */
	const byCategory = {};
	/** @type {Map<string, { reason: string; count: number; projects: Set<string>; categories: Set<string> }>} */
	const reasonGroups = new Map();
	/** @type {UnexpectedSkip[]} */
	const unexpectedSkips = [];
	let expected = 0;

	for (const entry of skippedTests) {
		if (!byProject[entry.project]) {
			byProject[entry.project] = {
				totalTests: 0,
				skipped: 0,
				expected: 0,
				unexpected: 0,
				byCategory: {}
			};
		}
		const project = byProject[entry.project];
		project.skipped += 1;
		const rule = compiled.rules.find((candidate) => ruleMatches(candidate, entry));
		const reason = entry.reason || '(missing reason)';
		const category = rule ? rule.category : 'unexpected';
		if (rule) {
			expected += 1;
			project.expected += 1;
			project.byCategory[category] = (project.byCategory[category] ?? 0) + 1;
			byCategory[category] = (byCategory[category] ?? 0) + 1;
		} else {
			project.unexpected += 1;
			project.byCategory.unexpected = (project.byCategory.unexpected ?? 0) + 1;
			/** @type {'unmatched-skip' | 'missing-skip-reason'} */
			const code = entry.reason ? 'unmatched-skip' : 'missing-skip-reason';
			unexpectedSkips.push({
				project: entry.project,
				file: entry.file,
				title: entry.title,
				line: entry.line,
				reason,
				code
			});
		}
		const key = reason;
		let group = reasonGroups.get(key);
		if (!group) {
			group = { reason, count: 0, projects: new Set(), categories: new Set() };
			reasonGroups.set(key, group);
		}
		group.count += 1;
		group.projects.add(entry.project);
		group.categories.add(category);
	}

	const byReason = [...reasonGroups.values()]
		.map((group) => ({
			reason: group.reason,
			count: group.count,
			projects: [...group.projects].sort(),
			categories: [...group.categories].sort()
		}))
		.sort((left, right) => right.count - left.count || left.reason.localeCompare(right.reason));

	return {
		ok: unexpectedSkips.length === 0,
		total: skippedTests.length,
		expected,
		unexpected: unexpectedSkips.length,
		unexpectedSkips,
		byProject: Object.fromEntries(
			Object.entries(byProject).sort(([left], [right]) => left.localeCompare(right))
		),
		byCategory: Object.fromEntries(
			Object.entries(byCategory).sort(([left], [right]) => left.localeCompare(right))
		),
		byReason,
		allowlist: {
			schema: compiled.schema,
			rules: compiled.rules.map((rule) => ({
				id: rule.id,
				category: rule.category,
				description: rule.description,
				projects: rule.projects
			}))
		}
	};
}

/**
 * @param {unknown} raw
 * @param {{ label?: string }} [options]
 * @returns {ParsedPerfReport}
 */
export function parsePerfBudgetReport(raw, { label = 'perf-budget JSON report' } = {}) {
	if (!isPlainObject(raw)) {
		throw new QualityReportError(
			'invalid-perf-report',
			`Invalid ${label}: expected a JSON object.`
		);
	}
	const rawRoutes = raw.routes;
	if (!isUnknownArray(rawRoutes)) {
		throw new QualityReportError(
			'invalid-perf-report',
			`Invalid ${label}: missing "routes" array.`
		);
	}
	/** @type {Set<string>} */
	const seen = new Set();
	/** @type {ParsedPerfRoute[]} */
	const routes = rawRoutes.map((route, index) => {
		if (!isPlainObject(route)) {
			throw new QualityReportError(
				'invalid-perf-report',
				`Invalid ${label}: routes[${index}] must be an object.`
			);
		}
		const path = normalizeRoutePath(route.path);
		if (seen.has(path)) {
			throw new QualityReportError(
				'invalid-perf-report',
				`Invalid ${label}: duplicate route path "${path}".`
			);
		}
		seen.add(path);
		const routeStatus = route.status;
		if (typeof routeStatus !== 'string' || !routeStatus.trim()) {
			throw new QualityReportError(
				'invalid-perf-report',
				`Invalid ${label}: route "${path}" is missing a string status.`
			);
		}
		const status = sanitizeText(routeStatus, 40);
		/** @type {number | null} */
		let transferBytes = null;
		if (status === 'ok') {
			const rawBytes = route.transferBytes;
			if (typeof rawBytes !== 'number' || !Number.isFinite(rawBytes) || rawBytes < 0) {
				throw new QualityReportError(
					'invalid-perf-report',
					`Invalid ${label}: route "${path}" with status "ok" requires a finite non-negative number transferBytes.`
				);
			}
			transferBytes = Math.round(rawBytes);
		}
		return {
			path,
			kind: typeof route.kind === 'string' ? sanitizeText(route.kind, 40) : null,
			status,
			transferBytes,
			reason: typeof route.reason === 'string' ? sanitizeText(route.reason, 200) : ''
		};
	});
	return {
		ok: typeof raw.ok === 'boolean' ? raw.ok : null,
		routes
	};
}

/**
 * @param {number} deltaBytes
 * @returns {'regression' | 'improvement' | 'unchanged'}
 */
const routeChange = (deltaBytes) =>
	deltaBytes > 0 ? 'regression' : deltaBytes < 0 ? 'improvement' : 'unchanged';

/**
 * @param {ParsedPerfReport | null} currentReport
 * @param {ParsedPerfReport | null} [baseReport]
 * @returns {JsSummary}
 */
export function summarizeJsRoutes(currentReport, baseReport = null) {
	if (!currentReport) {
		return {
			available: false,
			status: 'unavailable',
			reason: 'no perf-budget JSON report provided',
			baseline: { provided: false, status: 'unavailable', reason: 'missing baseline report' },
			routes: [],
			onlyInBaseline: [],
			summary: null
		};
	}
	/** @type {Map<string, ParsedPerfRoute>} */
	const baseByPath = new Map();
	if (baseReport) {
		for (const route of baseReport.routes) baseByPath.set(route.path, route);
	}
	/** @type {Set<string>} */
	const currentPaths = new Set();
	/** @type {JsRouteSummary[]} */
	const routes = currentReport.routes.map((current) => {
		currentPaths.add(current.path);
		const baselineRoute = baseByPath.get(current.path) ?? null;
		const currentBytes = current.transferBytes;
		const currentMeasured =
			current.status === 'ok' &&
			currentBytes !== null &&
			Number.isFinite(currentBytes) &&
			currentBytes >= 0;
		const baselineBytes = baselineRoute ? baselineRoute.transferBytes : null;
		const baselineMeasured =
			baselineRoute !== null &&
			baselineRoute.status === 'ok' &&
			baselineBytes !== null &&
			Number.isFinite(baselineBytes) &&
			baselineBytes >= 0;
		/** @type {RouteMeasurement} */
		let baseline;
		if (!baseReport) {
			baseline = {
				status: 'unavailable',
				reason: 'missing baseline report',
				bytes: null,
				kib: null
			};
		} else if (!baselineRoute) {
			baseline = {
				status: 'unavailable',
				reason: 'route missing from baseline report',
				bytes: null,
				kib: null
			};
		} else if (!baselineMeasured || baselineBytes === null) {
			baseline = {
				status: 'unavailable',
				reason: `baseline route status is ${baselineRoute.status}`,
				bytes: null,
				kib: null
			};
		} else {
			baseline = {
				status: 'comparable',
				reason: null,
				bytes: baselineBytes,
				kib: roundKib(baselineBytes)
			};
		}
		/** @type {RouteMeasurement} */
		let currentEntry;
		if (currentMeasured && currentBytes !== null) {
			currentEntry = {
				status: 'ok',
				bytes: currentBytes,
				kib: roundKib(currentBytes),
				reason: null
			};
		} else {
			currentEntry = {
				status: current.status,
				bytes: null,
				kib: null,
				reason: current.reason || null
			};
		}
		/** @type {string} */
		let deltaStatus = 'unavailable';
		/** @type {number | null} */
		let deltaBytes = null;
		/** @type {number | null} */
		let deltaKib = null;
		/** @type {number | null} */
		let deltaPercent = null;
		/** @type {string} */
		let change = 'UNKNOWN';
		if (
			currentMeasured &&
			currentBytes !== null &&
			baseline.status === 'comparable' &&
			baseline.bytes !== null
		) {
			deltaStatus = 'comparable';
			deltaBytes = currentBytes - baseline.bytes;
			deltaKib = roundKib(deltaBytes);
			deltaPercent =
				baseline.bytes > 0 ? Math.round((deltaBytes / baseline.bytes) * 10000) / 100 : null;
			change = routeChange(deltaBytes);
		}
		return {
			path: current.path,
			kind: current.kind,
			current: currentEntry,
			baseline,
			deltaStatus,
			deltaBytes,
			deltaKib,
			deltaPercent,
			change
		};
	});
	/** @type {BaselineOnlyRoute[]} */
	const onlyInBaseline = baseReport
		? baseReport.routes
				.filter((route) => !currentPaths.has(route.path))
				.map((route) => ({
					path: route.path,
					kind: route.kind,
					status: route.status,
					bytes: route.status === 'ok' ? route.transferBytes : null
				}))
		: [];
	const comparable = routes.filter((route) => route.deltaStatus === 'comparable');
	/** @type {number | null} */
	const totalDeltaBytes = comparable.length
		? comparable.reduce((sum, route) => sum + (route.deltaBytes ?? 0), 0)
		: null;
	return {
		available: true,
		status: 'available',
		reportedOk: currentReport.ok,
		baseline: {
			provided: Boolean(baseReport),
			status: baseReport && comparable.length > 0 ? 'available' : 'unavailable',
			reason: !baseReport
				? 'missing baseline report'
				: comparable.length === 0
					? 'no comparable routes in baseline'
					: null
		},
		routes,
		onlyInBaseline,
		summary: {
			routes: routes.length,
			comparable: comparable.length,
			unavailable: routes.length - comparable.length,
			regressions: routes.filter((route) => route.change === 'regression').length,
			improvements: routes.filter((route) => route.change === 'improvement').length,
			unchanged: routes.filter((route) => route.change === 'unchanged').length,
			totalDeltaBytes,
			totalDeltaKib: totalDeltaBytes === null ? null : roundKib(totalDeltaBytes),
			onlyInBaseline: onlyInBaseline.length
		}
	};
}

/**
 * @param {unknown} raw
 * @param {{ label?: string }} [options]
 * @returns {VisualSummary}
 */
export function adaptVisualCiReport(raw, { label = 'visual-ci report' } = {}) {
	if (!isPlainObject(raw)) {
		throw new QualityReportError(
			'invalid-visual-ci-report',
			`Invalid ${label}: expected a JSON object.`
		);
	}
	if ((raw.mode === 'update' || raw.mode === 'compare') && isUnknownArray(raw.screens)) {
		throw new QualityReportError(
			'invalid-visual-ci-report',
			`Invalid ${label}: a single capture cannot replace the run-level comparison report.`
		);
	}
	const recognized =
		typeof raw.result === 'string' ||
		typeof raw.ok === 'boolean' ||
		isPlainObject(raw.summary) ||
		isPlainObject(raw.counts) ||
		isUnknownArray(raw.comparisons) ||
		isPlainObject(raw.coverage);
	const rawResult = typeof raw.result === 'string' ? raw.result.trim().toLowerCase() : '';
	const result = ['pass', 'pass-with-coverage-changes', 'fail', 'unavailable'].includes(rawResult)
		? rawResult
		: raw.ok === true
			? 'pass'
			: raw.ok === false
				? 'fail'
				: 'unavailable';
	if (!recognized) {
		return {
			available: true,
			status: 'unavailable',
			reason: 'unrecognized visual-ci report shape',
			result: 'unavailable',
			ok: false,
			base: null,
			head: null,
			summary: {},
			counts: {}
		};
	}
	const ok =
		typeof raw.ok === 'boolean'
			? raw.ok
			: result === 'pass' || result === 'pass-with-coverage-changes';
	/** @type {Record<string, number>} */
	const summary = {};
	const summarySource = raw.summary;
	if (isPlainObject(summarySource)) {
		for (const key of ['compared', 'added', 'removed', 'errors', 'failures', 'approved']) {
			const value = summarySource[key];
			if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
				summary[key] = Math.round(value);
			}
		}
	}
	/** @type {Record<string, number>} */
	const counts = {};
	const countsSource = raw.counts;
	if (isPlainObject(countsSource)) {
		for (const [key, value] of Object.entries(countsSource)) {
			if (
				/^[a-z0-9_-]{1,40}$/i.test(key) &&
				typeof value === 'number' &&
				Number.isFinite(value) &&
				value >= 0
			) {
				counts[key] = Math.round(value);
			}
		}
	}
	return {
		available: true,
		status: result === 'pass' || result === 'pass-with-coverage-changes' ? 'available' : result,
		result,
		ok,
		base: normalizeSha(raw.base),
		head: normalizeSha(raw.head),
		summary,
		counts
	};
}

/**
 * @param {SkipAudit} currentAudit
 * @param {SkipAudit | null} baseAudit
 * @param {boolean} baseProvided
 * @returns {SkipBaseline}
 */
const compareSkipBaseline = (currentAudit, baseAudit, baseProvided) => {
	if (!baseProvided || !baseAudit) {
		/** @type {Record<string, SkipBaselineProject>} */
		const unavailableByProject = {};
		for (const [project, entry] of Object.entries(currentAudit.byProject)) {
			unavailableByProject[project] = {
				status: 'unavailable',
				skipped: entry.skipped,
				previousSkipped: null,
				delta: null
			};
		}
		return {
			provided: false,
			status: 'unavailable',
			reason: 'missing baseline playwright report',
			byProject: unavailableByProject
		};
	}
	const projectNames = [
		...new Set([...Object.keys(currentAudit.byProject), ...Object.keys(baseAudit.byProject)])
	].sort();
	/** @type {Record<string, SkipBaselineProject>} */
	const byProject = {};
	let comparableProjects = 0;
	for (const project of projectNames) {
		const currentEntry = currentAudit.byProject[project];
		const baseEntry = baseAudit.byProject[project];
		if (currentEntry && baseEntry) {
			comparableProjects += 1;
			byProject[project] = {
				status: 'comparable',
				skipped: currentEntry.skipped,
				previousSkipped: baseEntry.skipped,
				delta: currentEntry.skipped - baseEntry.skipped
			};
		} else {
			byProject[project] = {
				status: 'unavailable',
				skipped: currentEntry ? currentEntry.skipped : null,
				previousSkipped: baseEntry ? baseEntry.skipped : null,
				delta: null
			};
		}
	}
	const available = comparableProjects === projectNames.length && comparableProjects > 0;
	return {
		provided: true,
		status: available ? 'available' : 'unavailable',
		reason: available ? null : 'project sets differ between current and baseline reports',
		byProject
	};
};

/**
 * @param {GenerateQualityReportInput} [input]
 * @returns {QualityReport}
 */
export function generateQualityReport({
	playwrightReport = null,
	basePlaywrightReport = null,
	perfReport = null,
	basePerfReport = null,
	visualCiReport = null,
	skipAllowlist = null,
	requireBaseline = false,
	failOnJsRegression = false,
	generatedAt = new Date().toISOString()
} = {}) {
	/** @type {string[]} */
	const warnings = [];
	/** @type {string[]} */
	const failures = [];
	const compiledAllowlist = skipAllowlist
		? compileAllowlist(skipAllowlist)
		: DEFAULT_COMPILED_ALLOWLIST;

	/** @type {SkipReport} */
	let skips;
	if (playwrightReport) {
		const parsed = parsePlaywrightReport(playwrightReport, {
			label: 'Playwright JSON report'
		});
		const audit = auditSkips(parsed, compiledAllowlist);
		/** @type {SkipAudit | null} */
		let baseAudit = null;
		if (basePlaywrightReport) {
			const parsedBase = parsePlaywrightReport(basePlaywrightReport, {
				label: 'base Playwright JSON report'
			});
			baseAudit = auditSkips(parsedBase, compiledAllowlist);
		}
		skips = {
			available: true,
			ok: audit.ok,
			totalTests: parsed.tests,
			total: audit.total,
			expected: audit.expected,
			unexpected: audit.unexpected,
			byProject: audit.byProject,
			byCategory: audit.byCategory,
			byReason: audit.byReason,
			unexpectedSkips: audit.unexpectedSkips,
			allowlist: audit.allowlist,
			baseline: compareSkipBaseline(audit, baseAudit, Boolean(basePlaywrightReport))
		};
		if (!audit.ok) {
			failures.push(
				`${audit.unexpected} unexpected skip(s) did not match the skip allowlist (project/file/title/reason).`
			);
		}
	} else {
		skips = {
			available: false,
			status: 'unavailable',
			reason: 'no Playwright JSON report provided',
			ok: null,
			totalTests: null,
			total: null,
			expected: null,
			unexpected: null,
			byProject: {},
			byCategory: {},
			byReason: [],
			unexpectedSkips: [],
			baseline: {
				provided: false,
				status: 'unavailable',
				reason: 'missing baseline report',
				byProject: {}
			}
		};
		warnings.push('Skip audit unavailable: no Playwright JSON report provided.');
	}

	/** @type {JsSummary} */
	let js;
	if (perfReport) {
		const currentParsed = parsePerfBudgetReport(perfReport, {
			label: 'perf-budget JSON report'
		});
		const baseParsed = basePerfReport
			? parsePerfBudgetReport(basePerfReport, { label: 'base perf-budget JSON report' })
			: null;
		js = summarizeJsRoutes(currentParsed, baseParsed);
		if (js.baseline.status !== 'available') {
			warnings.push(
				`JS baseline unavailable: ${js.baseline.reason ?? 'no comparable routes in baseline'}.`
			);
		}
		if (js.summary && failOnJsRegression && js.summary.regressions > 0) {
			failures.push(
				`${js.summary.regressions} JS route(s) exceed their baseline transfer bytes (--fail-on-js-regression).`
			);
		}
	} else {
		js = summarizeJsRoutes(null, null);
		warnings.push('JS per-route summary unavailable: no perf-budget JSON report provided.');
	}

	/** @type {VisualSummary} */
	const visual = visualCiReport
		? adaptVisualCiReport(visualCiReport)
		: {
				available: false,
				status: 'unavailable',
				reason: 'no visual-ci report provided',
				result: 'unavailable',
				ok: null,
				base: null,
				head: null,
				summary: {},
				counts: {}
			};
	if (!visual.available)
		warnings.push('Visual CI summary unavailable: no visual-ci report provided.');

	if (requireBaseline) {
		if (js.available && js.summary && js.summary.unavailable > 0) {
			failures.push(
				`${js.summary.unavailable} JS route(s) lack a comparable baseline (--require-baseline).`
			);
		}
		if (skips.available && skips.baseline.status !== 'available') {
			failures.push('Skip counts lack a comparable baseline report (--require-baseline).');
		}
	}

	const ok = failures.length === 0;
	return {
		schema: REPORT_SCHEMA,
		tool: 'quality-report',
		generatedAt,
		result: ok ? 'pass' : 'fail',
		ok,
		exitCode: ok ? 0 : 1,
		failures,
		warnings,
		skips,
		js,
		visual
	};
}

/**
 * @param {unknown} value
 * @returns {string}
 */
const markdownCell = (value) => String(value ?? '-').replace(/\|/g, '\\|');

/**
 * @param {QualityReport} report
 * @returns {string}
 */
export function formatQualityReportMarkdown(report) {
	const lines = [
		'# Quality report',
		'',
		`- Result: **${String(report.result).toUpperCase()}**`,
		`- Generated: ${report.generatedAt}`,
		`- Schema: ${report.schema}`
	];
	if (report.failures?.length) {
		lines.push('', '## Failures', '', ...report.failures.map((failure) => `- ${failure}`));
	}
	if (report.warnings?.length) {
		lines.push('', '## Warnings', '', ...report.warnings.map((warning) => `- ${warning}`));
	}
	lines.push('', '## Skip audit', '');
	if (!report.skips?.available) {
		lines.push(`Unavailable: ${report.skips?.reason ?? 'no Playwright JSON report provided'}.`);
	} else {
		lines.push(
			`- Total skipped: ${report.skips.total}`,
			`- Expected (allowlisted): ${report.skips.expected}`,
			`- Unexpected: ${report.skips.unexpected}`,
			'',
			'| Project | Skipped | Expected | Unexpected | Categories |',
			'| --- | ---: | ---: | ---: | --- |',
			...Object.entries(report.skips.byProject).map(([project, entry]) => {
				const categories = Object.entries(entry.byCategory)
					.sort(([left], [right]) => left.localeCompare(right))
					.map(([category, count]) => `${category}: ${count}`)
					.join(', ');
				return `| ${markdownCell(project)} | ${entry.skipped} | ${entry.expected} | ${entry.unexpected} | ${markdownCell(categories || '-')} |`;
			})
		);
		if (Object.keys(report.skips.byCategory).length) {
			lines.push(
				'',
				'| Category | Count |',
				'| --- | ---: |',
				...Object.entries(report.skips.byCategory)
					.sort(([left], [right]) => left.localeCompare(right))
					.map(([category, count]) => `| ${markdownCell(category)} | ${count} |`)
			);
		}
		if (report.skips.byReason.length) {
			lines.push(
				'',
				'| Skip reason | Count | Projects | Categories |',
				'| --- | ---: | --- | --- |',
				...report.skips.byReason.map(
					(group) =>
						`| ${markdownCell(group.reason)} | ${group.count} | ${markdownCell(group.projects.join(', '))} | ${markdownCell(group.categories.join(', '))} |`
				)
			);
		}
		if (report.skips.unexpectedSkips.length) {
			lines.push(
				'',
				'### Unexpected skips',
				'',
				'| Project | File | Title | Reason | Code |',
				'| --- | --- | --- | --- | --- |',
				...report.skips.unexpectedSkips.map(
					(entry) =>
						`| ${markdownCell(entry.project)} | ${markdownCell(entry.file)} | ${markdownCell(entry.title)} | ${markdownCell(entry.reason)} | ${entry.code} |`
				)
			);
		}
		lines.push(
			'',
			`Skip baseline: ${report.skips.baseline?.status ?? 'unavailable'}${report.skips.baseline?.reason ? ` (${report.skips.baseline.reason})` : ''}`
		);
		if (report.skips.baseline?.byProject && Object.keys(report.skips.baseline.byProject).length) {
			lines.push(
				'',
				'| Project | Skips | Previous | Delta |',
				'| --- | ---: | ---: | ---: |',
				...Object.entries(report.skips.baseline.byProject).map(([project, entry]) => {
					const previous = entry.previousSkipped === null ? 'UNKNOWN' : entry.previousSkipped;
					const delta = entry.delta === null ? 'UNKNOWN' : entry.delta;
					return `| ${markdownCell(project)} | ${entry.skipped ?? 'UNKNOWN'} | ${previous} | ${delta} |`;
				})
			);
		}
	}

	lines.push('', '## JS per route vs baseline', '');
	if (!report.js?.available) {
		lines.push(`Unavailable: ${report.js?.reason ?? 'no perf-budget JSON report provided'}.`);
	} else {
		const baseline = report.js.baseline;
		const summary = /** @type {JsSummaryCounts} */ (report.js.summary);
		lines.push(
			`- Baseline: ${baseline.status}${baseline.reason ? ` (${baseline.reason})` : ''}`,
			`- Comparable routes: ${summary.comparable}/${summary.routes}; regressions: ${summary.regressions}, improvements: ${summary.improvements}, unchanged: ${summary.unchanged}`,
			`- Total delta (comparable routes): ${summary.totalDeltaBytes === null ? 'UNKNOWN' : `${summary.totalDeltaBytes} B (${formatKib(summary.totalDeltaBytes)})`}`,
			''
		);
		if (report.js.routes.length) {
			lines.push(
				'| Route | Current | Baseline | Delta | Delta % | Change |',
				'| --- | --- | --- | ---: | ---: | --- |',
				...report.js.routes.map((route) => {
					const currentBytes = route.current.bytes;
					const current =
						route.current.status === 'ok' && currentBytes !== null
							? `${currentBytes} B (${formatKib(currentBytes)})`
							: `${route.current.status}${route.current.reason ? `: ${route.current.reason}` : ''}`;
					const baselineBytes = route.baseline.bytes;
					const base =
						route.baseline.status === 'comparable' && baselineBytes !== null
							? `${baselineBytes} B (${formatKib(baselineBytes)})`
							: `unavailable${route.baseline.reason ? `: ${route.baseline.reason}` : ''}`;
					const delta = route.deltaBytes === null ? 'UNKNOWN' : `${route.deltaBytes} B`;
					const percent =
						route.deltaPercent === null ? 'UNKNOWN' : `${route.deltaPercent.toFixed(2)}%`;
					return `| \`${markdownCell(route.path)}\` | ${markdownCell(current)} | ${markdownCell(base)} | ${delta} | ${percent} | ${route.change} |`;
				})
			);
		}
		if (report.js.onlyInBaseline.length) {
			lines.push(
				'',
				'Baseline-only routes (not in current report):',
				'',
				...report.js.onlyInBaseline.map(
					(route) => `- \`${markdownCell(route.path)}\` (${route.status})`
				)
			);
		}
	}

	lines.push('', '## Visual CI', '');
	if (!report.visual?.available) {
		lines.push(`Unavailable: ${report.visual?.reason ?? 'no visual-ci report provided'}.`);
	} else {
		lines.push(
			`- Result: ${report.visual.result}`,
			`- Status: ${report.visual.status}`,
			`- Base: ${report.visual.base ?? '-'}`,
			`- Head: ${report.visual.head ?? '-'}`
		);
		const summaryEntries = Object.entries(report.visual.summary ?? {});
		if (summaryEntries.length) {
			lines.push(
				`- Summary: ${summaryEntries.map(([key, value]) => `${key}=${value}`).join(', ')}`
			);
		}
	}
	lines.push('');
	return lines.join('\n');
}

/**
 * @param {unknown} artifactDir
 * @param {QualityReport} report
 * @returns {{ jsonPath: string; markdownPath: string }}
 */
export function writeQualityArtifacts(artifactDir, report) {
	if (typeof artifactDir !== 'string' || !artifactDir.trim()) {
		throw new QualityReportError(
			'invalid-arguments',
			'Artifact directory must be a non-empty path.'
		);
	}
	mkdirSync(artifactDir, { recursive: true });
	const jsonPath = join(artifactDir, 'report.json');
	const markdownPath = join(artifactDir, 'summary.md');
	writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`);
	writeFileSync(markdownPath, formatQualityReportMarkdown(report));
	return { jsonPath, markdownPath };
}

/**
 * @param {unknown} filePath
 * @param {string} label
 * @returns {unknown}
 */
export function readJsonFile(filePath, label) {
	if (typeof filePath !== 'string' || !filePath.trim()) {
		throw new QualityReportError('invalid-arguments', `${label} path is required.`);
	}
	/** @type {string} */
	let text;
	try {
		text = readFileSync(filePath, 'utf8');
	} catch (error) {
		const code = errorCode(error);
		throw new QualityReportError(
			'missing-file',
			`Could not read ${label} file ${filePath} (${code}).`
		);
	}
	if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
		throw new QualityReportError(
			'input-too-large',
			`${label} file exceeds the ${MAX_INPUT_BYTES} byte input limit: ${filePath}.`
		);
	}
	if (!text.trim()) {
		throw new QualityReportError('invalid-json', `${label} file is empty: ${filePath}.`);
	}
	try {
		return /** @type {unknown} */ (JSON.parse(text));
	} catch {
		throw new QualityReportError('invalid-json', `${label} file is not valid JSON: ${filePath}.`);
	}
}

/**
 * @param {string} filePath
 * @returns {unknown}
 */
export function loadSkipAllowlistFile(filePath) {
	const raw = readJsonFile(filePath, 'skip allowlist');
	compileAllowlist(raw, `Skip allowlist ${filePath}`);
	return raw;
}

/**
 * @param {string[]} [argv]
 * @param {Record<string, string | undefined>} [env]
 * @returns {QualityReportOptions}
 */
export function parseQualityReportArgs(argv = [], env = {}) {
	const options = {
		help: false,
		json: false,
		noArtifact: false,
		failOnJsRegression: false,
		requireBaseline: false,
		playwrightJson: env.QUALITY_REPORT_PLAYWRIGHT_JSON || undefined,
		basePlaywrightJson: env.QUALITY_REPORT_BASE_PLAYWRIGHT_JSON || undefined,
		perfJson: env.QUALITY_REPORT_PERF_JSON || undefined,
		basePerfJson: env.QUALITY_REPORT_BASE_PERF_JSON || undefined,
		visualCiJson: env.QUALITY_REPORT_VISUAL_CI_JSON || undefined,
		skipAllowlist: env.QUALITY_REPORT_SKIP_ALLOWLIST || undefined,
		artifactDir:
			env.QUALITY_REPORT_ARTIFACT_DIR === undefined || env.QUALITY_REPORT_ARTIFACT_DIR === ''
				? DEFAULT_ARTIFACT_DIR
				: env.QUALITY_REPORT_ARTIFACT_DIR
	};
	/**
	 * @type {Record<string, 'playwrightJson' | 'basePlaywrightJson' | 'perfJson' | 'basePerfJson' | 'visualCiJson' | 'skipAllowlist' | 'artifactDir'>}
	 */
	const valueOptions = {
		'--playwright-json': 'playwrightJson',
		'--base-playwright-json': 'basePlaywrightJson',
		'--perf-json': 'perfJson',
		'--perf-budget-json': 'perfJson',
		'--base-perf-json': 'basePerfJson',
		'--base-perf-budget-json': 'basePerfJson',
		'--visual-ci-json': 'visualCiJson',
		'--skip-allowlist': 'skipAllowlist',
		'--artifact-dir': 'artifactDir'
	};
	for (let index = 0; index < argv.length; index += 1) {
		const raw = argv[index];
		if (raw === '--help' || raw === '-h') {
			options.help = true;
			continue;
		}
		if (raw === '--json') {
			options.json = true;
			continue;
		}
		if (raw === '--no-artifact') {
			options.noArtifact = true;
			continue;
		}
		if (raw === '--fail-on-js-regression') {
			options.failOnJsRegression = true;
			continue;
		}
		if (raw === '--require-baseline') {
			options.requireBaseline = true;
			continue;
		}
		let key = raw;
		/** @type {string | undefined} */
		let value;
		const equalsIndex = raw.indexOf('=');
		if (raw.startsWith('--') && equalsIndex !== -1) {
			key = raw.slice(0, equalsIndex);
			value = raw.slice(equalsIndex + 1);
		}
		if (Object.hasOwn(valueOptions, key)) {
			if (value === undefined) {
				value = argv[index + 1];
				if (value === undefined || value.startsWith('--')) {
					throw new QualityReportError(
						'invalid-arguments',
						`${key} requires a value. Run with --help for usage.`
					);
				}
				index += 1;
			}
			if (!value.trim()) {
				throw new QualityReportError(
					'invalid-arguments',
					`${key} requires a non-empty value. Run with --help for usage.`
				);
			}
			const optionName = valueOptions[key];
			if (optionName === 'artifactDir') options.artifactDir = value;
			else options[optionName] = value;
			continue;
		}
		throw new QualityReportError(
			'invalid-arguments',
			`Unknown argument: ${raw}. Run with --help for usage.`
		);
	}
	if (!options.help) {
		if (options.basePlaywrightJson && !options.playwrightJson) {
			throw new QualityReportError(
				'invalid-arguments',
				'--base-playwright-json requires --playwright-json.'
			);
		}
		if (options.basePerfJson && !options.perfJson) {
			throw new QualityReportError('invalid-arguments', '--base-perf-json requires --perf-json.');
		}
		if (!options.playwrightJson && !options.perfJson && !options.visualCiJson) {
			throw new QualityReportError(
				'invalid-arguments',
				'At least one current input report is required (--playwright-json, --perf-json or --visual-ci-json). Run with --help for usage.'
			);
		}
	}
	return options;
}

/**
 * @param {QualityReportOptions} options
 * @returns {QualityReport}
 */
export function loadQualityReport(options) {
	const allowlist = options.skipAllowlist ? loadSkipAllowlistFile(options.skipAllowlist) : null;
	const playwrightReport = options.playwrightJson
		? readJsonFile(options.playwrightJson, 'Playwright JSON report')
		: null;
	const basePlaywrightReport = options.basePlaywrightJson
		? readJsonFile(options.basePlaywrightJson, 'base Playwright JSON report')
		: null;
	const perfReport = options.perfJson
		? readJsonFile(options.perfJson, 'perf-budget JSON report')
		: null;
	const basePerfReport = options.basePerfJson
		? readJsonFile(options.basePerfJson, 'base perf-budget JSON report')
		: null;
	const visualCiReport = options.visualCiJson
		? readJsonFile(options.visualCiJson, 'visual-ci report')
		: null;
	return generateQualityReport({
		playwrightReport,
		basePlaywrightReport,
		perfReport,
		basePerfReport,
		visualCiReport,
		skipAllowlist: allowlist,
		requireBaseline: options.requireBaseline,
		failOnJsRegression: options.failOnJsRegression
	});
}
