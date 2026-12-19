import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	DEFAULT_COLOR_THRESHOLD,
	DEFAULT_MAX_DIFF_RATIO,
	VIEWPORTS,
	compareRgba,
	decodePng,
	encodePng
} from './visual-check.mjs';

/**
 * @typedef {{ name: string, width: number, height: number }} Viewport
 * @typedef {{ name: string, path: string, state?: string }} HarnessScreen
 * @typedef {{ name: string, path: string, state?: string, role?: 'common' | 'added' | 'removed' | 'error', reason?: string, approved?: boolean }} CoverageScreen
 * @typedef {{ baseHarnessPresent: boolean, screens: CoverageScreen[], common: CoverageScreen[], added: CoverageScreen[], removed: CoverageScreen[], errors: CoverageScreen[] }} Coverage
 * @typedef {{ status?: number, error?: string }} ProbeResult
 * @typedef {Record<string, number | ProbeResult | undefined>} BaseRouteStatus
 * @typedef {{ kind?: string, base?: string, head?: string, viewport?: string, screen?: string, path?: string, afterSha256?: string, diffSha256?: string, note?: string }} ApprovalEntry
 * @typedef {{ artifactDir?: string, base?: string, head?: string, code?: string, error?: unknown, warnings?: string[], meta?: ReportMeta }} UnavailableInput
 * @typedef {{ baseHarness?: string, harnessSource?: string, [key: string]: unknown }} ReportMeta
 * @typedef {Object} VisualCiArgsOptions
 * @property {'run' | 'compare'} mode
 * @property {boolean} help
 * @property {string | undefined} base
 * @property {string | undefined} head
 * @property {string | undefined} eventPath
 * @property {string | undefined} eventName
 * @property {string} artifactDir
 * @property {string | undefined} approvalsPath
 * @property {number} maxDiffRatio
 * @property {number} colorThreshold
 * @property {string | undefined} workRoot
 * @property {boolean} keepWorkRoot
 * @property {string} repo
 * @property {string | undefined} beforeDir
 * @property {string | undefined} afterDir
 * @property {boolean} failOnAdded
 * @typedef {{ ok: true, eventName: string, base: string, head: string, source: string, baselineRole: 'base', headRole: 'head' }} TargetOk
 * @typedef {{ ok: false, code: string, reason: string }} TargetFailure
 * @typedef {TargetOk | TargetFailure} Target
 * @typedef {{ eventName?: string, event?: unknown, base?: string, head?: string }} TargetInput
 * @typedef {{ ok: true, base: string, head: string } | { ok: false, code: string, reason: string }} ComparisonTarget
 * @typedef {{ maxDiffRatio: number, colorThreshold: number }} Thresholds
 * @typedef {{ kind: 'mismatch' | 'removed', viewport?: string, screen: string, path?: string, afterSha256?: string, diffSha256?: string, note?: string }} ApprovalUsed
 * @typedef {{ kind: 'added' | 'removed' | 'error', screen: string, path?: string, status: 'added' | 'removed' | 'approved' | 'error', approved?: boolean, reason?: string }} CoverageEntry
 * @typedef {Object} ComparisonEntry
 * @property {string} viewport
 * @property {string} screen
 * @property {string} path
 * @property {'error' | 'missing-baseline' | 'missing-capture' | 'mismatch' | 'approved' | 'match'} status
 * @property {string} [reason]
 * @property {string} [before]
 * @property {string} [after]
 * @property {string} [afterSha256]
 * @property {string} [diff]
 * @property {string} [diffSha256]
 * @property {number | null} [diffPixels]
 * @property {number | null} [diffRatio]
 * @property {number | null} [maxChannelDelta]
 * @property {boolean} [approved]
 * @typedef {Object} VisualCiReport
 * @property {1} schema
 * @property {string} result
 * @property {boolean} ok
 * @property {number} exitCode
 * @property {string} [code]
 * @property {string} [error]
 * @property {string | null} base
 * @property {string | null} head
 * @property {string} comparedAt
 * @property {Thresholds} thresholds
 * @property {string | null} artifactDir
 * @property {ReportMeta} meta
 * @property {Coverage} coverage
 * @property {ComparisonEntry[]} comparisons
 * @property {CoverageEntry[]} coverageEntries
 * @property {ApprovalUsed[]} approvalsUsed
 * @property {string[]} warnings
 * @property {Record<string, number>} counts
 * @property {{ compared: number, added: number, removed: number, errors: number, failures?: number, approved?: number }} summary
 * @typedef {Object} CompareOptions
 * @property {string} [beforeDir]
 * @property {string} [afterDir]
 * @property {string} [artifactDir]
 * @property {string} [base]
 * @property {string} [head]
 * @property {HarnessScreen[] | null} [screens]
 * @property {Viewport[]} [viewports]
 * @property {Coverage | null} [coverage]
 * @property {number} [maxDiffRatio]
 * @property {number} [colorThreshold]
 * @property {ApprovalEntry[]} [approvals]
 * @property {boolean} [failOnAdded]
 * @property {string[]} [warnings]
 * @property {ReportMeta} [meta]
 * @typedef {{ base: string, head: string, viewport: string, screen: string, afterSha256: string, diffSha256?: string }} MismatchApprovalQuery
 * @typedef {{ base: string, head: string, screen: string, path: string }} RemovedApprovalQuery
 * @typedef {{ baseHarnessPresent?: boolean, baseScreens?: HarnessScreen[], headScreens?: HarnessScreen[] }} HarnessChoiceInput
 * @typedef {{ source: 'base' | 'head-fallback', reason: string }} HarnessChoice
 * @typedef {{ headScreens?: HarnessScreen[], baseScreens?: HarnessScreen[], baseHarnessPresent?: boolean, baseRouteStatus?: BaseRouteStatus }} CoverageInput
 */

const defaultRepoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export { VIEWPORTS };

export const ZERO_SHA = '0'.repeat(40);
export const HARD_MAX_DIFF_RATIO = DEFAULT_MAX_DIFF_RATIO;
export const HARD_MAX_COLOR_THRESHOLD = DEFAULT_COLOR_THRESHOLD;
export const SHA_PATTERN = /^[0-9a-f]{40}$/;
export const HARNESS_PATH = 'scripts/visual-check.mjs';
export const DEFAULT_ARTIFACT_DIR = 'test-results/visual-ci';

// Same clean-clone fixture env as playwright.config.ts webServer.env. These are
// synthetic placeholders, never credentials.
export const FIXTURE_ENV = Object.freeze({
	AUTH_ENABLED: 'false',
	AI_ENABLED: 'false',
	MCP_CLIENT_ENABLED: 'false',
	MCP_SERVER_ENABLED: 'false',
	PUBLIC_CONVEX_URL: '',
	RUST_API_URL: '',
	PUBLIC_SITE_URL: 'https://starter.example',
	PUBLIC_SEO_INDEXABLE: 'true',
	PUBLIC_GOOGLE_SITE_VERIFICATION: 'google-test-token',
	PUBLIC_BING_SITE_VERIFICATION: 'BING_TEST_TOKEN',
	PUBLIC_TWITTER_SITE: '@starter'
});

// Allowlist only. Everything else (tokens, keys, secrets, provider URLs) is
// dropped before a child build, preview or capture process starts.
export const ALLOWED_ENV_KEYS = Object.freeze([
	'PATH',
	'HOME',
	'TMPDIR',
	'TMP',
	'TEMP',
	'LANG',
	'LC_ALL',
	'LC_CTYPE',
	'TZ',
	'TERM',
	'CI',
	'GITHUB_ACTIONS',
	'RUNNER_TEMP',
	'RUNNER_TOOL_CACHE',
	'RUNNER_OS',
	'RUNNER_ARCH',
	'PLAYWRIGHT_BROWSERS_PATH',
	'PLAYWRIGHT_CHROME_PATH',
	'BUN_INSTALL',
	'BUN_INSTALL_BIN',
	'BUN_INSTALL_CACHE_DIR',
	'XDG_CACHE_HOME',
	'XDG_CONFIG_HOME',
	'XDG_DATA_HOME',
	'npm_config_cache',
	'SystemRoot',
	'ComSpec',
	'USERPROFILE',
	'APPDATA',
	'LOCALAPPDATA'
]);

export const VISUAL_CI_USAGE = `Usage:
  node scripts/visual-ci.mjs --base <sha> --head <sha> [options]
  node scripts/visual-ci.mjs [--event <event.json>] [--event-name <name>] [options]
  node scripts/visual-ci.mjs compare --before-dir <dir> --after-dir <dir> --base <sha> --head <sha> [options]

Full mode exports the base and head commits with git archive into a temporary
directory outside the checkout, installs each commit with its own lockfile, builds
and serves both on free loopback ports, captures base and head with one harness
version (head's scripts/visual-check.mjs) and compares base (before) vs head (after)
under the clean-clone Playwright fixture environment. The baseline is always the base
commit; head captures are never used as a baseline.

compare mode skips git, builds and browsers and compares existing <viewport>/<screen>.png
captures in --before-dir and --after-dir.

Base/head resolution:
  pull_request    base.sha vs head.sha (never head.sha as baseline)
  push            event.before vs event.after (fallback event.sha); zero before = unavailable
  manual          explicit --base and --head (full 40-character commit SHAs)
  pull_request_target is rejected: never run pull-request code with secrets.

Options:
  --base <sha>              Baseline/base commit (full 40-char SHA).
  --head <sha>              Head commit (full 40-char SHA).
  --event <path>            GitHub event JSON path (env GITHUB_EVENT_PATH).
  --event-name <name>       GitHub event name (env GITHUB_EVENT_NAME).
  --artifact-dir <dir>      Artifact root (env VISUAL_CI_ARTIFACT_DIR; default
                            ${DEFAULT_ARTIFACT_DIR}). Every run creates run-* inside.
  --approvals <file>        Explicit approvals JSON file (env VISUAL_CI_APPROVALS).
                            Entries pin base SHA, screen/viewport and exact SHA-256.
  --threshold <ratio>       Max differing pixel ratio; cannot exceed
                            ${HARD_MAX_DIFF_RATIO} (0.1%). Default ${HARD_MAX_DIFF_RATIO}.
  --color-threshold <n>     Per-channel tolerance; cannot exceed
                            ${HARD_MAX_COLOR_THRESHOLD}/255. Default ${HARD_MAX_COLOR_THRESHOLD}.
  --work-root <dir>         Temp parent for isolated git archives (default os.tmpdir()).
  --keep-work-root          Keep the temp work root for debugging (default: removed).
  --repo <dir>              Git checkout to export from (default: repo root).
  --fail-on-added           Treat added routes/screens as failures (default: reported).
  --before-dir <dir>        compare mode: base/before capture directory.
  --after-dir <dir>         compare mode: head/after capture directory.
  --help                    Show this help.

Safety:
  - Never pass --update: visual CI never auto-updates baselines or approves changes.
  - Loose thresholds above the defaults are rejected, not clamped.
  - Only screen-level approvals whose base SHA and after/diff SHA-256 match exactly
    are accepted; there is no wildcard or auto-approve mode.
  - Missing before capture = missing baseline failure; missing after capture = failure.
    A missing baseline or same-version comparison never passes.
  - Artifacts contain before/, after/, diff/, logs/, report.json and summary.md with
    synthetic fixture data only. Keep them in a short-lived CI artifact directory.`;

/**
 * @param {unknown} error
 * @returns {string}
 */
function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function normalizeSha(value) {
	return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isFullSha(value) {
	return SHA_PATTERN.test(normalizeSha(value));
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isZeroSha(value) {
	if (typeof value !== 'string') return true;
	const trimmed = value.trim();
	return trimmed.length === 0 || /^0+$/.test(trimmed);
}

/**
 * @param {string | number} value
 * @param {string} label
 * @returns {number}
 */
export function parseCiRatio(value, label) {
	const number = Number(value);
	if (!Number.isFinite(number) || number < 0 || number > 1)
		throw new Error(`${label} must be a number between 0 and 1.`);
	if (number > HARD_MAX_DIFF_RATIO)
		throw new Error(
			`${label} ${value} exceeds the visual CI maximum ${HARD_MAX_DIFF_RATIO} (0.1% of pixels); loose thresholds are not allowed.`
		);
	return number;
}

/**
 * @param {string | number} value
 * @param {string} label
 * @returns {number}
 */
export function parseCiColorThreshold(value, label) {
	const number = Number(value);
	if (!Number.isInteger(number) || number < 0 || number > 255)
		throw new Error(`${label} must be an integer between 0 and 255.`);
	if (number > HARD_MAX_COLOR_THRESHOLD)
		throw new Error(
			`${label} ${value} exceeds the visual CI maximum ${HARD_MAX_COLOR_THRESHOLD}/255; loose tolerances are not allowed.`
		);
	return number;
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 * @returns {VisualCiArgsOptions}
 */
export function parseVisualCiArgs(argv, env = process.env) {
	const args = [...argv];
	/** @type {'run' | 'compare'} */
	let mode = 'run';
	if (args[0] === 'compare') {
		mode = 'compare';
		args.shift();
	}
	/** @type {VisualCiArgsOptions} */
	const options = {
		mode,
		help: false,
		base: undefined,
		head: undefined,
		eventPath: env.GITHUB_EVENT_PATH || undefined,
		eventName: env.GITHUB_EVENT_NAME || undefined,
		artifactDir: env.VISUAL_CI_ARTIFACT_DIR || DEFAULT_ARTIFACT_DIR,
		approvalsPath: env.VISUAL_CI_APPROVALS || undefined,
		maxDiffRatio:
			env.VISUAL_CI_MAX_DIFF_RATIO === undefined
				? HARD_MAX_DIFF_RATIO
				: parseCiRatio(env.VISUAL_CI_MAX_DIFF_RATIO, 'VISUAL_CI_MAX_DIFF_RATIO'),
		colorThreshold:
			env.VISUAL_CI_COLOR_THRESHOLD === undefined
				? HARD_MAX_COLOR_THRESHOLD
				: parseCiColorThreshold(env.VISUAL_CI_COLOR_THRESHOLD, 'VISUAL_CI_COLOR_THRESHOLD'),
		workRoot: env.VISUAL_CI_WORK_ROOT || undefined,
		keepWorkRoot: false,
		repo: env.VISUAL_CI_REPO || defaultRepoRoot,
		beforeDir: undefined,
		afterDir: undefined,
		failOnAdded: false
	};

	for (let index = 0; index < args.length; index += 1) {
		const raw = args[index];
		if (raw === '--help' || raw === '-h') {
			options.help = true;
			continue;
		}
		if (raw === '--update' || raw === '--auto-approve' || raw === '--approve-all') {
			throw new Error(
				`${raw} is not supported: visual CI never auto-updates baselines or auto-approves visual changes. Use an explicit approvals file with exact base SHA and SHA-256 hashes.`
			);
		}
		if (raw === '--keep-work-root') {
			options.keepWorkRoot = true;
			continue;
		}
		if (raw === '--fail-on-added') {
			options.failOnAdded = true;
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
		const valueOptions = [
			'--base',
			'--head',
			'--event',
			'--event-name',
			'--artifact-dir',
			'--approvals',
			'--threshold',
			'--color-threshold',
			'--work-root',
			'--repo',
			'--before-dir',
			'--after-dir'
		];
		if (valueOptions.includes(key)) {
			if (value === undefined) {
				value = args[index + 1];
				if (value === undefined || value.startsWith('--'))
					throw new Error(`${key} requires a value. Run with --help for usage.`);
				index += 1;
			}
			if (key === '--base') options.base = normalizeSha(value);
			if (key === '--head') options.head = normalizeSha(value);
			if (key === '--event') options.eventPath = value;
			if (key === '--event-name') options.eventName = value;
			if (key === '--artifact-dir') options.artifactDir = value;
			if (key === '--approvals') options.approvalsPath = value;
			if (key === '--threshold') options.maxDiffRatio = parseCiRatio(value, '--threshold');
			if (key === '--color-threshold')
				options.colorThreshold = parseCiColorThreshold(value, '--color-threshold');
			if (key === '--work-root') options.workRoot = value;
			if (key === '--repo') options.repo = value;
			if (key === '--before-dir') options.beforeDir = value;
			if (key === '--after-dir') options.afterDir = value;
			continue;
		}
		throw new Error(`Unknown argument: ${raw}. Run with --help for usage.`);
	}

	if (options.mode === 'compare') {
		if (!options.beforeDir || !options.afterDir)
			throw new Error('compare mode requires --before-dir and --after-dir.');
	} else if (options.beforeDir || options.afterDir) {
		throw new Error('--before-dir and --after-dir are only valid in compare mode.');
	}

	options.repo = resolve(options.repo);
	if (options.artifactDir) options.artifactDir = resolve(options.repo, options.artifactDir);
	if (options.workRoot) options.workRoot = resolve(options.repo, options.workRoot);
	if (options.approvalsPath) options.approvalsPath = resolve(options.repo, options.approvalsPath);
	if (options.beforeDir) options.beforeDir = resolve(options.repo, options.beforeDir);
	if (options.afterDir) options.afterDir = resolve(options.repo, options.afterDir);
	if (options.eventPath) options.eventPath = resolve(options.repo, options.eventPath);
	return options;
}

/**
 * @param {TargetInput} [input]
 * @returns {Target}
 */
export function resolveTarget({ eventName, event, base, head } = {}) {
	const explicitBase = base === undefined ? undefined : normalizeSha(base);
	const explicitHead = head === undefined ? undefined : normalizeSha(head);
	const rawEventName = typeof eventName === 'string' ? eventName.trim() : '';
	const payload =
		event && typeof event === 'object' ? /** @type {Record<string, unknown>} */ (event) : undefined;
	const pullRequest =
		payload?.pull_request && typeof payload.pull_request === 'object'
			? /** @type {{ base?: { sha?: unknown }, head?: { sha?: unknown } }} */ (payload.pull_request)
			: undefined;
	const inferredEventName =
		rawEventName ||
		(pullRequest
			? 'pull_request'
			: payload && ('before' in payload || 'after' in payload)
				? 'push'
				: 'workflow_dispatch');

	if (inferredEventName === 'pull_request_target') {
		return {
			ok: false,
			code: 'forbidden-event',
			reason:
				'pull_request_target is forbidden: visual CI must never run pull-request code with secrets or write permissions.'
		};
	}

	let targetBase = explicitBase;
	let targetHead = explicitHead;
	let source = explicitBase || explicitHead ? 'cli' : 'event';

	if (inferredEventName === 'pull_request') {
		if (!payload || !pullRequest) {
			if (!targetBase || !targetHead)
				return {
					ok: false,
					code: 'invalid-event',
					reason: 'pull_request event payload is missing pull_request.base/head.'
				};
		} else {
			if (!targetBase) targetBase = normalizeSha(pullRequest.base?.sha);
			if (!targetHead) targetHead = normalizeSha(pullRequest.head?.sha);
			if (!explicitBase && !explicitHead) source = 'pull_request';
		}
	} else if (inferredEventName === 'push') {
		if (!payload) {
			if (!targetBase || !targetHead)
				return {
					ok: false,
					code: 'invalid-event',
					reason: 'push event payload is missing before/after.'
				};
		} else {
			if (!targetBase) targetBase = normalizeSha(payload.before);
			if (!targetHead) targetHead = normalizeSha(payload.after ?? payload.sha);
			if (!explicitBase && !explicitHead) source = 'push';
		}
	} else if (!targetBase || !targetHead) {
		if (!targetBase && !targetHead && !payload)
			return {
				ok: false,
				code: 'missing-baseline',
				reason:
					'No base commit provided. Pass --base <sha> and --head <sha>, or a pull_request/push event payload. Missing baseline is never treated as a pass.'
			};
	}

	if (!targetBase || isZeroSha(targetBase)) {
		return {
			ok: false,
			code: 'missing-baseline',
			reason:
				'Base commit is missing or all-zero; no baseline is available. Visual CI never creates a baseline from head.'
		};
	}
	if (!targetHead || isZeroSha(targetHead)) {
		return {
			ok: false,
			code: 'missing-head',
			reason: 'Head commit is missing or all-zero; cannot capture the candidate revision.'
		};
	}
	if (!isFullSha(targetBase) || !isFullSha(targetHead)) {
		return {
			ok: false,
			code: 'invalid-sha',
			reason: `Base and head must be full 40-character hexadecimal commit SHAs (got base=${targetBase || 'missing'}, head=${targetHead || 'missing'}).`
		};
	}
	if (targetBase === targetHead) {
		return {
			ok: false,
			code: 'same-version',
			reason:
				'Base and head are the same commit. Refusing a self-comparison because it would be a false green.'
		};
	}
	return {
		ok: true,
		eventName: inferredEventName,
		base: targetBase,
		head: targetHead,
		source,
		baselineRole: 'base',
		headRole: 'head'
	};
}

/**
 * @param {Record<string, string | undefined>} [sourceEnv]
 * @returns {Record<string, string>}
 */
export function buildCiEnv(sourceEnv = process.env) {
	/** @type {Record<string, string>} */
	const env = {};
	for (const key of ALLOWED_ENV_KEYS) {
		const value = sourceEnv?.[key];
		if (typeof value === 'string' && value.length > 0) env[key] = value;
	}
	return {
		...env,
		...FIXTURE_ENV,
		TZ: 'UTC',
		LANG: 'C.UTF-8',
		LC_ALL: 'C.UTF-8'
	};
}

/**
 * @param {unknown} source
 * @returns {HarnessScreen[] | null}
 */
export function extractHarnessScreens(source) {
	if (typeof source !== 'string') return null;
	const match = /(?:export\s+)?const\s+SCREENS\s*=\s*\[/.exec(source);
	if (!match) return null;
	const start = match.index + match[0].length - 1;
	let index = start;
	let depth = 0;
	/** @type {string | null} */
	let quote = null;
	let escaped = false;
	let entryStart = -1;
	let entryDepth = 0;
	/** @type {string[]} */
	const entries = [];
	while (index < source.length) {
		const ch = source[index];
		if (quote) {
			if (escaped) escaped = false;
			else if (ch === '\\') escaped = true;
			else if (ch === quote) quote = null;
			index += 1;
			continue;
		}
		if (ch === '/' && source[index + 1] === '/') {
			const newline = source.indexOf('\n', index);
			index = newline === -1 ? source.length : newline + 1;
			continue;
		}
		if (ch === '/' && source[index + 1] === '*') {
			const end = source.indexOf('*/', index + 2);
			index = end === -1 ? source.length : end + 2;
			continue;
		}
		if (ch === "'" || ch === '"' || ch === '`') {
			quote = ch;
			index += 1;
			continue;
		}
		if (ch === '[' || ch === '{' || ch === '(') {
			depth += 1;
			if (ch === '{' && depth === 2 && entryStart === -1) {
				entryStart = index;
				entryDepth = depth;
			}
			index += 1;
			continue;
		}
		if (ch === ']' || ch === '}' || ch === ')') {
			if (ch === '}' && entryStart !== -1 && depth === entryDepth) {
				entries.push(source.slice(entryStart, index + 1));
				entryStart = -1;
			}
			depth -= 1;
			if (depth === 0) break;
			index += 1;
			continue;
		}
		index += 1;
	}
	/** @type {HarnessScreen[]} */
	const screens = [];
	for (const entry of entries) {
		const nameMatch = /\bname:\s*(['"])([^'"]+)\1/.exec(entry);
		const pathMatch = /\bpath:\s*(['"])([^'"]+)\1/.exec(entry);
		if (!nameMatch || !pathMatch) continue;
		const stateMatch = /\bstate:\s*(['"])([^'"]+)\1/.exec(entry);
		screens.push({
			name: nameMatch[2],
			path: pathMatch[2],
			...(stateMatch ? { state: stateMatch[2] } : {})
		});
	}
	return screens;
}

/**
 * @param {number | ProbeResult | undefined} value
 * @returns {ProbeResult}
 */
function statusOf(value) {
	if (typeof value === 'number') return { status: value };
	if (value && typeof value === 'object') {
		if (typeof value.status === 'number') return { status: value.status };
		if (value.error) return { error: String(value.error) };
	}
	return { error: 'route was not probed' };
}

/**
 * @param {CoverageInput} [input]
 * @returns {Coverage}
 */
export function classifyCoverage({
	headScreens = [],
	baseScreens = [],
	baseHarnessPresent = false,
	baseRouteStatus = {}
} = {}) {
	const baseByKey = new Map(baseScreens.map((screen) => [`${screen.name}|${screen.path}`, screen]));
	const headByKey = new Map(headScreens.map((screen) => [`${screen.name}|${screen.path}`, screen]));
	/** @type {CoverageScreen[]} */
	const screens = [];
	/** @type {CoverageScreen[]} */
	const common = [];
	/** @type {CoverageScreen[]} */
	const added = [];
	/** @type {CoverageScreen[]} */
	const removed = [];
	/** @type {CoverageScreen[]} */
	const errors = [];

	for (const screen of headScreens) {
		const key = `${screen.name}|${screen.path}`;
		/** @type {CoverageScreen} */
		const entry = {
			name: screen.name,
			path: screen.path,
			...(screen.state ? { state: screen.state } : {})
		};
		if (baseHarnessPresent && baseByKey.has(key)) {
			const rawStatus = baseRouteStatus[screen.path];
			if (rawStatus !== undefined) {
				const probe = statusOf(rawStatus);
				if (probe.error || probe.status === 404 || probe.status === 410) {
					entry.role = 'error';
					entry.reason = probe.error
						? `base route probe for ${screen.path} failed: ${probe.error}`
						: `base harness lists ${screen.name} (${screen.path}) but base returned HTTP ${probe.status}`;
					errors.push(entry);
					screens.push(entry);
					continue;
				}
			}
			entry.role = 'common';
			common.push(entry);
			screens.push(entry);
			continue;
		}
		const probe = statusOf(baseRouteStatus[screen.path]);
		if (probe.error) {
			entry.role = 'error';
			entry.reason = `base route probe for ${screen.path} failed: ${probe.error}`;
			errors.push(entry);
		} else if (probe.status === 404 || probe.status === 410) {
			entry.role = 'added';
			entry.reason = `route ${screen.path} returned HTTP ${probe.status} at base; added in head (no baseline)`;
			added.push(entry);
		} else if (typeof probe.status === 'number' && probe.status >= 200 && probe.status < 400) {
			if (baseHarnessPresent) {
				entry.role = 'added';
				entry.reason = `screen ${screen.name} (${screen.path}) is not in base visual harness; added in head (no baseline)`;
				added.push(entry);
			} else {
				entry.role = 'common';
				common.push(entry);
			}
		} else {
			entry.role = 'error';
			entry.reason = `base route probe for ${screen.path} returned HTTP ${probe.status ?? 'unknown'}`;
			errors.push(entry);
		}
		screens.push(entry);
	}

	for (const screen of baseScreens) {
		const key = `${screen.name}|${screen.path}`;
		if (headByKey.has(key)) continue;
		/** @type {CoverageScreen} */
		const entry = {
			name: screen.name,
			path: screen.path,
			role: 'removed',
			reason: `screen ${screen.name} (${screen.path}) was in base visual harness but is removed from head`
		};
		removed.push(entry);
		screens.push(entry);
	}

	return { screens, common, added, removed, errors, baseHarnessPresent };
}

/**
 * @param {string | undefined} path
 * @returns {ApprovalEntry[]}
 */
export function loadApprovalsFile(path) {
	if (!path) return [];
	/** @type {{ schema?: unknown, approvals?: unknown }} */
	let parsed;
	try {
		parsed = /** @type {{ schema?: unknown, approvals?: unknown }} */ (
			JSON.parse(readFileSync(path, 'utf8'))
		);
	} catch (error) {
		throw new Error(`Could not read approvals file ${path}: ${errorMessage(error)}`, {
			cause: error
		});
	}
	if (
		!parsed ||
		typeof parsed !== 'object' ||
		parsed.schema !== 1 ||
		!Array.isArray(parsed.approvals)
	)
		throw new Error('Approvals file must be JSON with schema: 1 and an approvals array.');
	return /** @type {ApprovalEntry[]} */ (
		parsed.approvals.filter((entry) => entry && typeof entry === 'object')
	);
}

/**
 * @param {Buffer | Uint8Array | string} buffer
 * @returns {string}
 */
export function sha256Buffer(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}

/**
 * @param {string} path
 * @returns {string}
 */
export function sha256File(path) {
	return sha256Buffer(readFileSync(path));
}

/**
 * @param {unknown} approval
 * @param {string} base
 * @param {string} head
 * @returns {boolean}
 */
function approvalBaseMatches(approval, base, head) {
	if (!approval || typeof approval !== 'object') return false;
	const entry = /** @type {ApprovalEntry} */ (approval);
	if (normalizeSha(entry.base) !== base) return false;
	if (entry.head !== undefined && normalizeSha(entry.head) !== head) return false;
	return true;
}

/**
 * @param {ApprovalEntry[]} approvals
 * @param {MismatchApprovalQuery} query
 * @returns {ApprovalEntry | undefined}
 */
function findMismatchApproval(
	approvals,
	{ base, head, viewport, screen, afterSha256, diffSha256 }
) {
	return approvals.find((approval) => {
		if (!approvalBaseMatches(approval, base, head)) return false;
		if ((approval.kind ?? 'mismatch') !== 'mismatch') return false;
		if (approval.viewport !== viewport || approval.screen !== screen) return false;
		if (normalizeSha(approval.afterSha256) !== afterSha256) return false;
		if (approval.diffSha256 !== undefined && normalizeSha(approval.diffSha256) !== diffSha256)
			return false;
		return true;
	});
}

/**
 * @param {ApprovalEntry[]} approvals
 * @param {RemovedApprovalQuery} query
 * @returns {ApprovalEntry | undefined}
 */
function findRemovedApproval(approvals, { base, head, screen, path }) {
	return approvals.find((approval) => {
		if (!approvalBaseMatches(approval, base, head)) return false;
		if (approval.kind !== 'removed') return false;
		if (approval.screen !== screen) return false;
		if (approval.path !== undefined && approval.path !== path) return false;
		return true;
	});
}

/**
 * @returns {HarnessScreen[]}
 */
export function defaultHarnessScreens() {
	const source = readFileSync(join(defaultRepoRoot, HARNESS_PATH), 'utf8');
	return extractHarnessScreens(source) ?? [];
}

/**
 * @param {HarnessChoiceInput} [input]
 * @returns {HarnessChoice}
 */
export function chooseHarnessSource({
	baseHarnessPresent = false,
	baseScreens = [],
	headScreens = []
} = {}) {
	const catalogsEqual =
		baseHarnessPresent &&
		baseScreens.length === headScreens.length &&
		baseScreens.every((baseScreen) =>
			headScreens.some(
				(headScreen) => headScreen.name === baseScreen.name && headScreen.path === baseScreen.path
			)
		);
	if (catalogsEqual)
		return { source: 'base', reason: 'base harness present and screen catalog matches head' };
	return {
		source: 'head-fallback',
		reason: baseHarnessPresent
			? 'base harness screen catalog differs from head; using one head-harness version for both sides'
			: 'base commit has no visual harness; using one head-harness version for both sides'
	};
}

/**
 * @param {string} file
 * @param {string | null | undefined} artifactDir
 * @returns {string}
 */
function displayArtifactPath(file, artifactDir) {
	if (!artifactDir) return file;
	const relativePath = relative(artifactDir, file);
	if (!relativePath.startsWith('..')) return relativePath.split(sep).join('/');
	return file;
}

/**
 * @param {unknown} sha
 * @returns {string[]}
 */
export function gitArchiveArgs(sha) {
	return ['archive', '--format=tar', normalizeSha(sha)];
}

/**
 * @param {string} repo
 * @param {unknown} sha
 * @param {string} dest
 * @returns {string}
 */
export function exportCommitToDirectory(repo, sha, dest) {
	const fullSha = normalizeSha(sha);
	if (!isFullSha(fullSha)) throw new Error(`Refusing to export invalid commit SHA: ${sha}`);
	if (existsSync(dest)) throw new Error(`Refusing to export into existing directory: ${dest}`);
	mkdirSync(dest, { recursive: true });
	const safeEnv = {
		...(process.env.PATH ? { PATH: process.env.PATH } : {}),
		...(process.env.HOME ? { HOME: process.env.HOME } : {}),
		...(process.env.TMPDIR ? { TMPDIR: process.env.TMPDIR } : {})
	};
	const archive = spawnSync('git', ['-C', repo, ...gitArchiveArgs(fullSha)], {
		env: safeEnv,
		maxBuffer: 512 * 1024 * 1024
	});
	if (archive.error || archive.status !== 0) {
		rmSync(dest, { recursive: true, force: true });
		const detail = archive.error ? archive.error.message : archive.stderr?.toString().trim();
		throw new Error(`git archive failed for ${fullSha}: ${detail || 'unknown error'}`);
	}
	const extract = spawnSync('tar', ['-x', '-C', dest], {
		env: safeEnv,
		input: archive.stdout,
		maxBuffer: 64 * 1024 * 1024
	});
	if (extract.error || extract.status !== 0) {
		rmSync(dest, { recursive: true, force: true });
		const detail = extract.error ? extract.error.message : extract.stderr?.toString().trim();
		throw new Error(`tar extraction failed for ${fullSha}: ${detail || 'unknown error'}`);
	}
	return dest;
}

/**
 * @param {string} repo
 * @param {string} rev
 * @returns {string}
 */
export function resolveCommit(repo, rev) {
	const safeEnv = {
		...(process.env.PATH ? { PATH: process.env.PATH } : {}),
		...(process.env.HOME ? { HOME: process.env.HOME } : {})
	};
	const result = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', `${rev}^{commit}`], {
		env: safeEnv,
		encoding: 'utf8'
	});
	if (result.error || result.status !== 0)
		throw new Error(
			`Could not resolve commit ${rev} in ${repo}: ${result.stderr?.trim() || 'git rev-parse failed'}`
		);
	return result.stdout.trim().toLowerCase();
}

/**
 * @returns {Coverage}
 */
function emptyCoverage() {
	return {
		baseHarnessPresent: false,
		screens: [],
		common: [],
		added: [],
		removed: [],
		errors: []
	};
}

/**
 * @param {UnavailableInput} [input]
 * @returns {VisualCiReport}
 */
export function writeUnavailableReport({
	artifactDir,
	base,
	head,
	code = 'unavailable',
	error,
	warnings = [],
	meta = {}
} = {}) {
	/** @type {VisualCiReport} */
	const report = {
		schema: 1,
		result: 'unavailable',
		ok: false,
		exitCode: 1,
		code,
		error: errorMessage(error ?? 'Visual CI unavailable.'),
		base: base ? normalizeSha(base) : null,
		head: head ? normalizeSha(head) : null,
		comparedAt: new Date().toISOString(),
		thresholds: {
			maxDiffRatio: HARD_MAX_DIFF_RATIO,
			colorThreshold: HARD_MAX_COLOR_THRESHOLD
		},
		artifactDir: artifactDir ? artifactDir.split(sep).join('/') : null,
		meta,
		coverage: emptyCoverage(),
		comparisons: [],
		coverageEntries: [],
		approvalsUsed: [],
		warnings: [...warnings],
		counts: {},
		summary: { compared: 0, added: 0, removed: 0, errors: 1 }
	};
	if (artifactDir) writeArtifactReport(artifactDir, report);
	return report;
}

/**
 * @param {VisualCiReport} report
 * @returns {string}
 */
export function formatSummary(report) {
	const lines = [
		'# Visual CI report',
		'',
		`- Result: **${String(report.result).toUpperCase()}**`,
		`- Exit code: ${report.exitCode}`,
		...(report.code ? [`- Code: ${report.code}`] : []),
		...(report.error ? [`- Error: ${report.error}`] : []),
		`- Base (baseline commit): \`${report.base ?? '-'}\``,
		`- Head: \`${report.head ?? '-'}\``,
		`- Base harness: ${report.meta?.baseHarness ?? 'n/a'}`,
		`- Harness source: ${report.meta?.harnessSource ?? 'head'}`,
		`- Thresholds: max differing pixels ${(report.thresholds.maxDiffRatio * 100).toFixed(3)}% (${report.thresholds.maxDiffRatio}), per-channel color tolerance ${report.thresholds.colorThreshold}/255`,
		`- Compared screens: ${report.summary?.compared ?? report.comparisons.length}`,
		`- Coverage: added ${report.coverage.added.length}, removed ${report.coverage.removed.length}, errors ${report.coverage.errors.length}`,
		`- Artifact directory: \`${report.artifactDir ?? '-'}\``,
		'- Baseline policy: before captures come from the base commit; after/head captures are never used as a baseline.'
	];
	if (report.error) lines.push('', `## Error`, '', report.error);
	if (report.warnings?.length) {
		lines.push('', '## Warnings', '', ...report.warnings.map((warning) => `- ${warning}`));
	}
	if (
		report.coverage.added.length ||
		report.coverage.removed.length ||
		report.coverage.errors.length
	) {
		lines.push(
			'',
			'## Coverage',
			'',
			'| Screen | Path | Role | Reason |',
			'| --- | --- | --- | --- |',
			...report.coverage.screens
				.filter((screen) => screen.role !== 'common')
				.map(
					(screen) =>
						`| ${screen.name} | \`${screen.path}\` | ${screen.role}${screen.approved ? ' (approved)' : ''} | ${screen.reason ?? '-'} |`
				)
		);
	}
	if (report.comparisons.length) {
		lines.push(
			'',
			'## Screens',
			'',
			'| Viewport | Screen | Status | Diff pixels | Diff ratio | Diff image | Reason |',
			'| --- | --- | --- | --- | --- | --- | --- |',
			...report.comparisons.map((entry) => {
				const ratio =
					entry.diffRatio === undefined || entry.diffRatio === null
						? '-'
						: `${(entry.diffRatio * 100).toFixed(4)}%`;
				return `| ${entry.viewport} | ${entry.screen} | ${entry.status} | ${entry.diffPixels ?? '-'} | ${ratio} | ${entry.diff ? `\`${entry.diff}\`` : '-'} | ${entry.reason ?? '-'} |`;
			})
		);
	}
	if (report.coverageEntries.length) {
		lines.push(
			'',
			'## Coverage entries',
			'',
			'| Screen | Path | Status | Reason |',
			'| --- | --- | --- | --- |',
			...report.coverageEntries.map(
				(entry) =>
					`| ${entry.screen} | \`${entry.path ?? '-'}\` | ${entry.status} | ${entry.reason ?? '-'} |`
			)
		);
	}
	if (report.approvalsUsed.length) {
		lines.push(
			'',
			'## Explicit approvals used',
			'',
			...report.approvalsUsed.map(
				(entry) =>
					`- ${entry.kind} ${entry.screen}${entry.viewport ? ` @ ${entry.viewport}` : ''}${entry.afterSha256 ? ` after ${entry.afterSha256.slice(0, 12)}…` : ''}${entry.note ? `: ${entry.note}` : ''}`
			)
		);
	}
	lines.push(
		'',
		'Artifacts contain synthetic clean-clone fixture captures; keep the directory short-lived.',
		''
	);
	return lines.join('\n');
}

/**
 * @param {string} artifactDir
 * @param {VisualCiReport} report
 * @returns {void}
 */
export function writeArtifactReport(artifactDir, report) {
	mkdirSync(artifactDir, { recursive: true });
	writeFileSync(join(artifactDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
	writeFileSync(join(artifactDir, 'summary.md'), formatSummary(report));
}

/**
 * @param {unknown} base
 * @param {unknown} head
 * @returns {ComparisonTarget}
 */
function validateComparisonTarget(base, head) {
	const normalizedBase = normalizeSha(base);
	const normalizedHead = normalizeSha(head);
	if (!isFullSha(normalizedBase) || !isFullSha(normalizedHead))
		return {
			ok: false,
			code: 'invalid-sha',
			reason: 'Base and head must be full 40-character commit SHAs.'
		};
	if (normalizedBase === ZERO_SHA || normalizedHead === ZERO_SHA)
		return {
			ok: false,
			code: 'missing-baseline',
			reason: 'Base/head commit is all-zero; baseline unavailable.'
		};
	if (normalizedBase === normalizedHead)
		return {
			ok: false,
			code: 'same-version',
			reason:
				'Base and head are the same commit; refusing self-comparison (no rebaseline false green).'
		};
	return { ok: true, base: normalizedBase, head: normalizedHead };
}

/**
 * @param {CompareOptions} [input]
 * @returns {VisualCiReport}
 */
export function compareVisualCaptures({
	beforeDir,
	afterDir,
	artifactDir,
	base,
	head,
	screens = null,
	viewports = VIEWPORTS,
	coverage = null,
	maxDiffRatio = HARD_MAX_DIFF_RATIO,
	colorThreshold = HARD_MAX_COLOR_THRESHOLD,
	approvals = [],
	failOnAdded = false,
	warnings = [],
	meta = {}
} = {}) {
	const target = validateComparisonTarget(base, head);
	if (!target.ok)
		return writeUnavailableReport({
			artifactDir,
			base,
			head,
			code: target.code,
			error: target.reason,
			meta
		});
	if (!Number.isFinite(maxDiffRatio) || maxDiffRatio < 0 || maxDiffRatio > HARD_MAX_DIFF_RATIO)
		return writeUnavailableReport({
			artifactDir,
			base: target.base,
			head: target.head,
			code: 'loose-threshold',
			error: `maxDiffRatio ${maxDiffRatio} exceeds the visual CI maximum ${HARD_MAX_DIFF_RATIO}.`,
			meta
		});
	if (
		!Number.isInteger(colorThreshold) ||
		colorThreshold < 0 ||
		colorThreshold > HARD_MAX_COLOR_THRESHOLD
	)
		return writeUnavailableReport({
			artifactDir,
			base: target.base,
			head: target.head,
			code: 'loose-threshold',
			error: `colorThreshold ${colorThreshold} exceeds the visual CI maximum ${HARD_MAX_COLOR_THRESHOLD}.`,
			meta
		});
	if (!beforeDir || !afterDir || !artifactDir)
		return writeUnavailableReport({
			artifactDir,
			base: target.base,
			head: target.head,
			code: 'missing-paths',
			error: 'compareVisualCaptures requires beforeDir, afterDir and artifactDir.',
			meta
		});
	const resolvedBefore = resolve(beforeDir);
	const resolvedAfter = resolve(afterDir);
	const resolvedArtifact = resolve(artifactDir);
	if (
		resolvedArtifact === resolvedBefore ||
		resolvedArtifact === resolvedAfter ||
		resolvedBefore === resolvedAfter
	)
		return writeUnavailableReport({
			artifactDir: resolvedArtifact,
			base: target.base,
			head: target.head,
			code: 'unsafe-paths',
			error:
				'beforeDir, afterDir and artifactDir must be distinct; refusing to overwrite captures.',
			meta
		});

	const effectiveCoverage = coverage ?? emptyCoverage();
	/** @type {HarnessScreen[]} */
	const compareScreens = screens ?? effectiveCoverage.common ?? [];
	/** @type {ComparisonEntry[]} */
	const comparisonEntries = [];
	/** @type {ApprovalUsed[]} */
	const approvalsUsed = [];

	for (const viewport of viewports) {
		for (const screen of compareScreens) {
			const beforePath = join(resolvedBefore, viewport.name, `${screen.name}.png`);
			const afterPath = join(resolvedAfter, viewport.name, `${screen.name}.png`);
			/** @type {ComparisonEntry} */
			const entry = {
				viewport: viewport.name,
				screen: screen.name,
				path: screen.path,
				status: 'error'
			};
			try {
				if (!existsSync(beforePath)) {
					entry.status = 'missing-baseline';
					entry.reason = `missing before capture ${displayArtifactPath(beforePath, resolvedArtifact)}; base baseline unavailable`;
				} else if (!existsSync(afterPath)) {
					entry.status = 'missing-capture';
					entry.reason = `missing after capture ${displayArtifactPath(afterPath, resolvedArtifact)}`;
				} else {
					const beforeBuffer = readFileSync(beforePath);
					const afterBuffer = readFileSync(afterPath);
					const afterSha256 = sha256Buffer(afterBuffer);
					entry.before = displayArtifactPath(beforePath, resolvedArtifact);
					entry.after = displayArtifactPath(afterPath, resolvedArtifact);
					entry.afterSha256 = afterSha256;
					const beforeImage = decodePng(beforeBuffer);
					const afterImage = decodePng(afterBuffer);
					const comparison = compareRgba(beforeImage, afterImage, { colorThreshold });
					if (!comparison.dimensionsMatch) {
						entry.status = 'mismatch';
						entry.reason = `dimensions ${comparison.baselineWidth}x${comparison.baselineHeight} -> ${comparison.currentWidth}x${comparison.currentHeight}`;
						const approval = findMismatchApproval(approvals, {
							base: target.base,
							head: target.head,
							viewport: viewport.name,
							screen: screen.name,
							afterSha256,
							diffSha256: undefined
						});
						if (approval) {
							entry.status = 'approved';
							entry.approved = true;
							entry.reason = `explicit approval for dimension change${approval.note ? `: ${approval.note}` : ''}`;
							approvalsUsed.push({
								kind: 'mismatch',
								viewport: viewport.name,
								screen: screen.name,
								afterSha256,
								...(approval.note ? { note: approval.note } : {})
							});
						}
					} else {
						entry.diffPixels = comparison.diffPixels;
						entry.diffRatio = comparison.diffRatio;
						entry.maxChannelDelta = comparison.maxChannelDelta;
						if (comparison.diffPixels > 0) {
							const diffPath = join(resolvedArtifact, 'diff', viewport.name, `${screen.name}.png`);
							mkdirSync(dirname(diffPath), { recursive: true });
							writeFileSync(
								diffPath,
								encodePng(comparison.width, comparison.height, comparison.diffData)
							);
							const diffSha256 = sha256File(diffPath);
							entry.diff = displayArtifactPath(diffPath, resolvedArtifact);
							entry.diffSha256 = diffSha256;
							if (comparison.diffRatio > maxDiffRatio) {
								const approval = findMismatchApproval(approvals, {
									base: target.base,
									head: target.head,
									viewport: viewport.name,
									screen: screen.name,
									afterSha256,
									diffSha256
								});
								if (approval) {
									entry.status = 'approved';
									entry.approved = true;
									entry.reason = `explicit approval${approval.note ? `: ${approval.note}` : ''}`;
									approvalsUsed.push({
										kind: 'mismatch',
										viewport: viewport.name,
										screen: screen.name,
										afterSha256,
										diffSha256,
										...(approval.note ? { note: approval.note } : {})
									});
								} else {
									entry.status = 'mismatch';
									entry.reason = `diff ratio ${(comparison.diffRatio * 100).toFixed(4)}% exceeds ${(maxDiffRatio * 100).toFixed(3)}%`;
								}
							} else {
								entry.status = 'match';
							}
						} else {
							entry.status = 'match';
						}
					}
				}
			} catch (error) {
				entry.status = 'error';
				entry.reason = errorMessage(error);
			}
			comparisonEntries.push(entry);
		}
	}

	/** @type {CoverageEntry[]} */
	const coverageEntries = [];
	for (const screen of effectiveCoverage.added) {
		coverageEntries.push({
			kind: 'added',
			screen: screen.name,
			path: screen.path,
			status: 'added',
			reason: screen.reason ?? 'added coverage without base baseline'
		});
	}
	for (const screen of effectiveCoverage.removed) {
		const approval = findRemovedApproval(approvals, {
			base: target.base,
			head: target.head,
			screen: screen.name,
			path: screen.path
		});
		if (approval) {
			screen.approved = true;
			coverageEntries.push({
				kind: 'removed',
				screen: screen.name,
				path: screen.path,
				status: 'approved',
				approved: true,
				reason: `explicit approval for removed coverage${approval.note ? `: ${approval.note}` : ''}`
			});
			approvalsUsed.push({
				kind: 'removed',
				screen: screen.name,
				path: screen.path,
				...(approval.note ? { note: approval.note } : {})
			});
		} else {
			coverageEntries.push({
				kind: 'removed',
				screen: screen.name,
				path: screen.path,
				status: 'removed',
				reason: screen.reason ?? 'coverage removed from head harness'
			});
		}
	}
	for (const screen of effectiveCoverage.errors) {
		coverageEntries.push({
			kind: 'error',
			screen: screen.name,
			path: screen.path,
			status: 'error',
			reason: screen.reason ?? 'base route coverage error'
		});
	}

	/** @type {Record<string, number>} */
	const counts = {};
	for (const entry of [...comparisonEntries, ...coverageEntries])
		counts[entry.status] = (counts[entry.status] ?? 0) + 1;
	const failureStatuses = new Set([
		'mismatch',
		'missing-baseline',
		'missing-capture',
		'error',
		'removed'
	]);
	const failures = [...comparisonEntries, ...coverageEntries].filter((entry) =>
		failureStatuses.has(entry.status)
	);
	const comparedCount = comparisonEntries.length;
	const addedCount = coverageEntries.filter((entry) => entry.kind === 'added').length;
	const removedCount = coverageEntries.filter((entry) => entry.kind === 'removed').length;
	const coverageErrors = coverageEntries.filter((entry) => entry.kind === 'error').length;
	const strictAddedFailure = failOnAdded && addedCount > 0;
	const nothingCompared = comparedCount === 0;
	const ok = failures.length === 0 && !strictAddedFailure && !nothingCompared;
	const result =
		failures.length > 0 || strictAddedFailure
			? 'fail'
			: nothingCompared
				? 'unavailable'
				: addedCount > 0
					? 'pass-with-coverage-changes'
					: 'pass';

	/** @type {VisualCiReport} */
	const report = {
		schema: 1,
		result,
		ok,
		exitCode: ok ? 0 : 1,
		...(strictAddedFailure
			? { error: 'Added routes/screens require explicit coverage review (--fail-on-added).' }
			: nothingCompared
				? { error: 'No common screens were compared; missing baseline is not a pass.' }
				: {}),
		base: target.base,
		head: target.head,
		comparedAt: new Date().toISOString(),
		thresholds: { maxDiffRatio, colorThreshold },
		artifactDir: resolvedArtifact.split(sep).join('/'),
		meta: {
			...(meta ?? {}),
			baseHarness:
				meta?.baseHarness ?? (effectiveCoverage.baseHarnessPresent ? 'present' : 'missing'),
			harnessSource: meta?.harnessSource ?? 'head'
		},
		coverage: {
			baseHarnessPresent: Boolean(effectiveCoverage.baseHarnessPresent),
			screens: effectiveCoverage.screens,
			common: effectiveCoverage.common,
			added: effectiveCoverage.added,
			removed: effectiveCoverage.removed,
			errors: effectiveCoverage.errors
		},
		comparisons: comparisonEntries,
		coverageEntries,
		approvalsUsed,
		warnings: [...warnings],
		counts,
		summary: {
			compared: comparedCount,
			added: addedCount,
			removed: removedCount,
			errors: coverageErrors,
			failures: failures.length,
			approved: approvalsUsed.length
		}
	};
	writeArtifactReport(resolvedArtifact, report);
	return report;
}
