import { chromium } from '@playwright/test';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync, inflateSync } from 'node:zlib';

/**
 * @typedef {{ name: string, width: number, height: number }} Viewport
 * @typedef {{ name: string, path: string, state: string, prepare: (page: import('@playwright/test').Page) => Promise<void> }} Screen
 * @typedef {{ width: number, height: number, data: Buffer }} RgbaImage
 * @typedef {{ dimensionsMatch: false, baselineWidth: number, baselineHeight: number, currentWidth: number, currentHeight: number, diffPixels: null, diffRatio: null, maxChannelDelta: null, diffData: null }} RgbaMismatch
 * @typedef {{ dimensionsMatch: true, width: number, height: number, totalPixels: number, diffPixels: number, diffRatio: number, maxChannelDelta: number, diffData: Buffer }} RgbaMatch
 * @typedef {RgbaMismatch | RgbaMatch} RgbaComparison
 * @typedef {'error' | 'updated' | 'missing-baseline' | 'mismatch' | 'match'} VisualStatus
 * @typedef {Object} VisualScreenResult
 * @property {string} viewport
 * @property {string} name
 * @property {string} path
 * @property {string} state
 * @property {VisualStatus} status
 * @property {string} [reason]
 * @property {string} [current]
 * @property {string} [baseline]
 * @property {boolean} [dimensionsMatch]
 * @property {number | null} [diffPixels]
 * @property {number | null} [diffRatio]
 * @property {number | null} [maxChannelDelta]
 * @property {string} [diff]
 * @typedef {{ match: number, mismatch: number, 'missing-baseline': number, updated: number, error: number }} VisualCounts
 * @typedef {Object} VisualEnvironment
 * @property {string} platform
 * @property {string} arch
 * @property {string} node
 * @property {string} browserVersion
 * @typedef {Object} VisualCheckOptions
 * @property {boolean} help
 * @property {boolean} update
 * @property {string} baseUrl
 * @property {string} baselineDir
 * @property {string} artifactDir
 * @property {number} maxDiffRatio
 * @property {number} colorThreshold
 * @property {string[] | null} screens
 * @typedef {Object} VisualReport
 * @property {boolean} ok
 * @property {'update' | 'compare'} mode
 * @property {string} baseURL
 * @property {string} startedAt
 * @property {number} durationMs
 * @property {string} baselineDir
 * @property {string} artifactDir
 * @property {{ maxDiffRatio: number, colorThreshold: number }} options
 * @property {VisualEnvironment} environment
 * @property {string[]} warnings
 * @property {{ total: number, counts: VisualCounts }} summary
 * @property {VisualScreenResult[]} screens
 */

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_BASE_URL = 'http://127.0.0.1:4197';
const DEFAULT_BASELINE_DIR = 'test-results/visual-baseline';
const DEFAULT_ARTIFACT_ROOT = 'test-results/visual-check';
export const DEFAULT_MAX_DIFF_RATIO = 0.001;
export const DEFAULT_COLOR_THRESHOLD = 8;
const NAVIGATION_TIMEOUT_MS = 30_000;
const READY_TIMEOUT_MS = 15_000;

/** @type {Viewport[]} */
export const VIEWPORTS = [
	{ name: 'narrow', width: 320, height: 640 },
	{ name: 'mobile', width: 390, height: 844 },
	{ name: 'desktop', width: 1280, height: 800 }
];

const USAGE = `Usage: node scripts/visual-check.mjs [options]

Captures deterministic Playwright Chromium screenshots at 320, 390 and 1280 px CSS
viewports for the public routes and key app states, then either updates baselines
(--update) or compares against them (default).

This script never starts a build or server. Start the app first, for example:
  bun run build && bun run preview -- --host 127.0.0.1 --port 4197
  node scripts/visual-check.mjs --update

Options:
  --update                 Write or refresh baselines in the baseline directory.
  --base-url <url>         Running app origin (env VISUAL_BASE_URL or
                           PLAYWRIGHT_BASE_URL; default ${DEFAULT_BASE_URL}).
  --baseline-dir <dir>     Baseline directory (env VISUAL_BASELINE_DIR; default
                           ${DEFAULT_BASELINE_DIR}; resolved from the repo root).
  --artifact-dir <dir>     Artifact root (env VISUAL_ARTIFACT_DIR; default
                           ${DEFAULT_ARTIFACT_ROOT}); every run creates its own run-* subdirectory.
  --threshold <ratio>      Maximum differing pixel ratio, 0..1 (env
                           VISUAL_MAX_DIFF_RATIO; default ${DEFAULT_MAX_DIFF_RATIO} = 0.1%).
  --color-threshold <n>    Per-channel delta 0..255 treated as equal (env
                           VISUAL_COLOR_THRESHOLD; default ${DEFAULT_COLOR_THRESHOLD}).
  --screens <list>         Comma-separated screen names from the harness catalog to
                           capture (used by scripts/visual-ci.mjs to capture the
                           common routes on a base commit).
  --help                   Show this help.

Baselines are generated images. Keep them in the gitignored test-results directory or
in a CI artifact/cache directory; do not commit them. Comparison exits non-zero on any
dimension mismatch, diff above --threshold, missing baseline or capture error.`;

/**
 * @param {string | number} value
 * @param {string} label
 * @returns {number}
 */
function parseRatio(value, label) {
	const number = Number(value);
	if (!Number.isFinite(number) || number < 0 || number > 1)
		throw new Error(`${label} must be a number between 0 and 1.`);
	return number;
}

/**
 * @param {string | number} value
 * @param {string} label
 * @returns {number}
 */
function parseColorThreshold(value, label) {
	const number = Number(value);
	if (!Number.isInteger(number) || number < 0 || number > 255)
		throw new Error(`${label} must be an integer between 0 and 255.`);
	return number;
}

/**
 * @param {string[]} argv
 * @param {Record<string, string | undefined>} [env]
 * @returns {VisualCheckOptions}
 */
function parseArgs(argv, env = process.env) {
	/** @type {VisualCheckOptions} */
	const options = {
		help: false,
		update: false,
		baseUrl: env.VISUAL_BASE_URL || env.PLAYWRIGHT_BASE_URL || DEFAULT_BASE_URL,
		baselineDir: env.VISUAL_BASELINE_DIR || DEFAULT_BASELINE_DIR,
		artifactDir: env.VISUAL_ARTIFACT_DIR || DEFAULT_ARTIFACT_ROOT,
		maxDiffRatio:
			env.VISUAL_MAX_DIFF_RATIO === undefined
				? DEFAULT_MAX_DIFF_RATIO
				: parseRatio(env.VISUAL_MAX_DIFF_RATIO, 'VISUAL_MAX_DIFF_RATIO'),
		colorThreshold:
			env.VISUAL_COLOR_THRESHOLD === undefined
				? DEFAULT_COLOR_THRESHOLD
				: parseColorThreshold(env.VISUAL_COLOR_THRESHOLD, 'VISUAL_COLOR_THRESHOLD'),
		screens: null
	};

	for (let index = 0; index < argv.length; index += 1) {
		const raw = argv[index];
		if (raw === '--help' || raw === '-h') {
			options.help = true;
			continue;
		}
		if (raw === '--update') {
			options.update = true;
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
		if (
			key === '--base-url' ||
			key === '--baseline-dir' ||
			key === '--artifact-dir' ||
			key === '--screens'
		) {
			if (value === undefined) {
				value = argv[index + 1];
				if (!value || value.startsWith('--'))
					throw new Error(`${key} requires a value. Run with --help for usage.`);
				index += 1;
			}
			if (key === '--base-url') options.baseUrl = value;
			if (key === '--baseline-dir') options.baselineDir = value;
			if (key === '--artifact-dir') options.artifactDir = value;
			if (key === '--screens') {
				const names = [
					...new Set(value.split(',').map(/** @param {string} name */ (name) => name.trim()))
				];
				if (!names.length || names.some((name) => !name))
					throw new Error('--screens requires a comma-separated list of screen names.');
				const known = new Set(SCREENS.map((screen) => screen.name));
				const unknown = names.filter(/** @param {string} name */ (name) => !known.has(name));
				if (unknown.length) throw new Error(`Unknown --screens value(s): ${unknown.join(', ')}`);
				options.screens = names;
			}
			continue;
		}
		if (key === '--threshold' || key === '--color-threshold') {
			if (value === undefined) {
				value = argv[index + 1];
				if (!value || value.startsWith('--'))
					throw new Error(`${key} requires a value. Run with --help for usage.`);
				index += 1;
			}
			if (key === '--threshold') options.maxDiffRatio = parseRatio(value, '--threshold');
			else options.colorThreshold = parseColorThreshold(value, '--color-threshold');
			continue;
		}
		throw new Error(`Unknown argument: ${raw}. Run with --help for usage.`);
	}

	let baseUrl;
	try {
		baseUrl = new URL(options.baseUrl);
	} catch {
		throw new Error(`Invalid base URL: ${options.baseUrl}`);
	}
	if (!['http:', 'https:'].includes(baseUrl.protocol))
		throw new Error(`Base URL must be http or https: ${options.baseUrl}`);
	options.baseUrl = baseUrl.href.replace(/\/$/, '');
	return options;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const CRC_TABLE = (() => {
	const table = new Uint32Array(256);
	for (let n = 0; n < 256; n += 1) {
		let c = n;
		for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		table[n] = c >>> 0;
	}
	return table;
})();

/**
 * @param {Buffer} buffer
 * @returns {number}
 */
function crc32(buffer) {
	let value = 0xffffffff;
	for (const byte of buffer) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
	return (value ^ 0xffffffff) >>> 0;
}

/**
 * @param {string} type
 * @param {Buffer} data
 * @returns {Buffer}
 */
function pngChunk(type, data) {
	const typeBuffer = Buffer.from(type, 'ascii');
	const length = Buffer.alloc(4);
	length.writeUInt32BE(data.length, 0);
	const checksum = Buffer.alloc(4);
	checksum.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])), 0);
	return Buffer.concat([length, typeBuffer, data, checksum]);
}

/**
 * @param {Buffer | Uint8Array | string} input
 * @returns {RgbaImage}
 */
export function decodePng(input) {
	const buffer = Buffer.isBuffer(input) ? input : Buffer.from(input);
	if (buffer.length < 8 || !buffer.subarray(0, 8).equals(PNG_SIGNATURE))
		throw new Error('Not a PNG file.');
	let offset = 8;
	let width = 0;
	let height = 0;
	let bitDepth = 0;
	let colorType = 0;
	let interlace = 0;
	/** @type {Buffer[]} */
	const idat = [];
	while (offset + 8 <= buffer.length) {
		const length = buffer.readUInt32BE(offset);
		const type = buffer.toString('ascii', offset + 4, offset + 8);
		const start = offset + 8;
		const end = start + length;
		if (end + 4 > buffer.length) throw new Error('Truncated PNG chunk.');
		if (type === 'IHDR') {
			width = buffer.readUInt32BE(start);
			height = buffer.readUInt32BE(start + 4);
			bitDepth = buffer[start + 8];
			colorType = buffer[start + 9];
			if (buffer[start + 10] !== 0 || buffer[start + 11] !== 0)
				throw new Error('Unsupported PNG compression or filter method.');
			interlace = buffer[start + 12];
		} else if (type === 'IDAT') {
			idat.push(buffer.subarray(start, end));
		} else if (type === 'IEND') {
			break;
		}
		offset = end + 4;
	}
	if (!width || !height) throw new Error('PNG is missing IHDR dimensions.');
	if (bitDepth !== 8 || interlace !== 0 || (colorType !== 2 && colorType !== 6))
		throw new Error(
			`Unsupported PNG format (bitDepth=${bitDepth}, colorType=${colorType}, interlace=${interlace}).`
		);
	const channels = colorType === 6 ? 4 : 3;
	const raw = inflateSync(Buffer.concat(idat));
	const stride = width * channels;
	if (raw.length < (stride + 1) * height) throw new Error('PNG pixel data is truncated.');
	const pixels = Buffer.alloc(height * stride);
	/**
	 * @param {number} a
	 * @param {number} b
	 * @param {number} c
	 * @returns {number}
	 */
	const paeth = (a, b, c) => {
		const p = a + b - c;
		const pa = Math.abs(p - a);
		const pb = Math.abs(p - b);
		const pc = Math.abs(p - c);
		return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
	};
	for (let y = 0; y < height; y += 1) {
		const rowStart = y * (stride + 1);
		const filter = raw[rowStart];
		const outStart = y * stride;
		const prevStart = (y - 1) * stride;
		for (let x = 0; x < stride; x += 1) {
			const value = raw[rowStart + 1 + x];
			const left = x >= channels ? pixels[outStart + x - channels] : 0;
			const up = y > 0 ? pixels[prevStart + x] : 0;
			const upLeft = y > 0 && x >= channels ? pixels[prevStart + x - channels] : 0;
			/** @type {number} */
			let predictor;
			switch (filter) {
				case 0:
					predictor = 0;
					break;
				case 1:
					predictor = left;
					break;
				case 2:
					predictor = up;
					break;
				case 3:
					predictor = (left + up) >> 1;
					break;
				case 4:
					predictor = paeth(left, up, upLeft);
					break;
				default:
					throw new Error(`Unsupported PNG filter type ${filter}.`);
			}
			pixels[outStart + x] = (value + predictor) & 0xff;
		}
	}
	if (channels === 4) return { width, height, data: pixels };
	const rgba = Buffer.alloc(width * height * 4);
	for (let source = 0, target = 0; source < pixels.length; source += 3, target += 4) {
		rgba[target] = pixels[source];
		rgba[target + 1] = pixels[source + 1];
		rgba[target + 2] = pixels[source + 2];
		rgba[target + 3] = 255;
	}
	return { width, height, data: rgba };
}

/**
 * @param {number} width
 * @param {number} height
 * @param {Buffer | Uint8Array} rgba
 * @returns {Buffer}
 */
export function encodePng(width, height, rgba) {
	if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
		throw new Error('PNG dimensions must be positive integers.');
	const pixels = Buffer.isBuffer(rgba) ? rgba : Buffer.from(rgba);
	if (pixels.length !== width * height * 4)
		throw new Error('RGBA buffer length does not match PNG dimensions.');
	const stride = width * 4;
	const raw = Buffer.alloc((stride + 1) * height);
	for (let y = 0; y < height; y += 1) {
		raw[y * (stride + 1)] = 0;
		pixels.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
	}
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8;
	ihdr[9] = 6;
	ihdr[10] = 0;
	ihdr[11] = 0;
	ihdr[12] = 0;
	return Buffer.concat([
		PNG_SIGNATURE,
		pngChunk('IHDR', ihdr),
		pngChunk('IDAT', deflateSync(raw, { level: 6 })),
		pngChunk('IEND', Buffer.alloc(0))
	]);
}

/**
 * @param {RgbaImage} baseline
 * @param {RgbaImage} current
 * @param {{ colorThreshold?: number }} [options]
 * @returns {RgbaComparison}
 */
export function compareRgba(baseline, current, { colorThreshold = DEFAULT_COLOR_THRESHOLD } = {}) {
	if (baseline.width !== current.width || baseline.height !== current.height) {
		return {
			dimensionsMatch: false,
			baselineWidth: baseline.width,
			baselineHeight: baseline.height,
			currentWidth: current.width,
			currentHeight: current.height,
			diffPixels: null,
			diffRatio: null,
			maxChannelDelta: null,
			diffData: null
		};
	}
	const { width, height } = baseline;
	const totalPixels = width * height;
	const before = baseline.data;
	const after = current.data;
	const diffData = Buffer.alloc(totalPixels * 4);
	let diffPixels = 0;
	let maxChannelDelta = 0;
	for (let index = 0; index < totalPixels * 4; index += 4) {
		const delta = Math.max(
			Math.abs(before[index] - after[index]),
			Math.abs(before[index + 1] - after[index + 1]),
			Math.abs(before[index + 2] - after[index + 2]),
			Math.abs(before[index + 3] - after[index + 3])
		);
		if (delta > maxChannelDelta) maxChannelDelta = delta;
		if (delta > colorThreshold) {
			diffPixels += 1;
			diffData[index] = 220;
			diffData[index + 1] = 38;
			diffData[index + 2] = 38;
			diffData[index + 3] = 255;
		} else {
			const gray = Math.round(
				(0.2126 * before[index] + 0.7152 * before[index + 1] + 0.0722 * before[index + 2]) * 0.35 +
					140
			);
			diffData[index] = gray;
			diffData[index + 1] = gray;
			diffData[index + 2] = gray;
			diffData[index + 3] = 255;
		}
	}
	return {
		dimensionsMatch: true,
		width,
		height,
		totalPixels,
		diffPixels,
		diffRatio: diffPixels / totalPixels,
		maxChannelDelta,
		diffData
	};
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} label
 * @returns {Promise<unknown>}
 */
const waitForEnabledButton = (page, label) =>
	page.waitForFunction(
		(text) =>
			[...document.querySelectorAll('button')].some(
				(button) => button.textContent?.trim() === text && !button.disabled
			),
		label,
		{ timeout: READY_TIMEOUT_MS }
	);

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<unknown>}
 */
const waitForShell = (page) =>
	page.waitForFunction(
		() => {
			const trigger = /** @type {HTMLButtonElement | null} */ (
				document.querySelector('button[aria-label^="Switch workspace:"]')
			);
			return Boolean(trigger && !trigger.disabled && document.querySelector('[data-app-scroll]'));
		},
		undefined,
		{ timeout: READY_TIMEOUT_MS }
	);

/**
 * @param {import('@playwright/test').Page} page
 * @returns {Promise<void>}
 */
async function settlePage(page) {
	await page.evaluate(async () => {
		if (document.fonts?.ready) await document.fonts.ready;
		await Promise.all(
			[...document.images].map((image) => {
				if (image.complete) return undefined;
				return new Promise((resolveImage) => {
					image.addEventListener('load', resolveImage, { once: true });
					image.addEventListener('error', resolveImage, { once: true });
				});
			})
		);
		await new Promise((resolveFrame) =>
			requestAnimationFrame(() => requestAnimationFrame(resolveFrame))
		);
	});
}

/** @type {Screen[]} */
export const SCREENS = [
	{
		name: 'home',
		path: '/',
		state: 'default',
		prepare: async (page) => {
			await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
		}
	},
	{
		name: 'guide',
		path: '/guide',
		state: 'default',
		prepare: async (page) => {
			await page.getByRole('heading', { level: 1 }).waitFor({ state: 'visible' });
		}
	},
	{
		name: 'apps-dashboard',
		path: '/apps/dashboard',
		state: 'default',
		prepare: async (page) => {
			await waitForShell(page);
			await waitForEnabledButton(page, 'Architecture');
		}
	},
	{
		name: 'apps-live-data',
		path: '/apps/live-data',
		state: 'default',
		prepare: async (page) => {
			await waitForShell(page);
			await page.getByText('Convex is ready to link').waitFor({ state: 'visible' });
		}
	},
	{
		name: 'apps-notes',
		path: '/apps/notes',
		state: 'default',
		prepare: async (page) => {
			await waitForShell(page);
			await page.getByText('Sign-in is not configured.', { exact: false }).waitFor({
				state: 'visible'
			});
		}
	},
	{
		name: 'apps-assistant',
		path: '/apps/assistant',
		state: 'default',
		prepare: async (page) => {
			await waitForShell(page);
			await waitForEnabledButton(page, 'Check setup');
		}
	},
	{
		name: 'apps-settings',
		path: '/apps/settings',
		state: 'default',
		prepare: async (page) => {
			await waitForShell(page);
			await waitForEnabledButton(page, 'Workspace');
		}
	},
	{
		name: 'apps-dashboard-interaction',
		path: '/apps/dashboard',
		state: 'interaction-kit mode',
		prepare: async (page) => {
			await waitForShell(page);
			await waitForEnabledButton(page, 'Interaction kit');
			await page.getByRole('button', { name: 'Interaction kit', exact: true }).click();
			await page.getByText('Adaptive grid', { exact: true }).waitFor({ state: 'visible' });
		}
	},
	{
		name: 'apps-settings-disclosure',
		path: '/apps/settings',
		state: 'advanced-template-rules open',
		prepare: async (page) => {
			await waitForShell(page);
			await waitForEnabledButton(page, 'Workspace');
			await page.locator('details summary', { hasText: 'Advanced template rules' }).click();
			await page.locator('details[open]').waitFor({ state: 'visible' });
		}
	},
	{
		name: 'apps-dashboard-workspace-menu',
		path: '/apps/dashboard',
		state: 'workspace-menu open',
		prepare: async (page) => {
			await waitForShell(page);
			await waitForEnabledButton(page, 'Architecture');
			await page.locator('button[aria-label="Switch workspace: Starter workspace"]').click();
			await page.getByRole('menu').waitFor({ state: 'visible' });
		}
	}
];

/**
 * @param {string} path
 * @returns {string}
 */
function displayPath(path) {
	const relativePath = relative(root, path);
	return (relativePath || '.').split(sep).join('/');
}

/**
 * @param {unknown} error
 * @returns {string}
 */
function displayError(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * @param {string} baseUrl
 * @returns {Promise<void>}
 */
async function checkBaseUrl(baseUrl) {
	let response;
	try {
		response = await fetch(`${baseUrl}/`, {
			redirect: 'manual',
			signal: AbortSignal.timeout(5000)
		});
	} catch (error) {
		throw new Error(
			`Visual check needs a running app at ${baseUrl}. Start it in another terminal (for example: bun run build && bun run preview -- --host 127.0.0.1 --port 4197) or pass --base-url / VISUAL_BASE_URL. (${displayError(error)})`,
			{ cause: error }
		);
	}
	await response.body?.cancel();
	if (!response.ok)
		throw new Error(`Visual check base URL ${baseUrl} returned HTTP ${response.status}.`);
}

/**
 * @param {VisualReport} report
 * @returns {string}
 */
function formatReport(report) {
	const counts = Object.entries(report.summary.counts)
		.map(([status, count]) => `${status}: ${count}`)
		.join(', ');
	const rows = report.screens.map((screen) => {
		const ratio =
			screen.diffRatio === undefined || screen.diffRatio === null
				? '-'
				: `${(screen.diffRatio * 100).toFixed(4)}%`;
		const reason = screen.reason ? ` (${screen.reason})` : '';
		return `| ${screen.viewport} | ${screen.name} | ${screen.status}${reason} | ${screen.diffPixels ?? '-'} | ${ratio} | ${screen.maxChannelDelta ?? '-'} | \`${screen.current ?? '-'}\` | \`${screen.baseline ?? '-'}\` | ${screen.diff ? `\`${screen.diff}\`` : '-'} |`;
	});
	return [
		'# Visual check report',
		'',
		`- Result: **${report.ok ? 'PASS' : 'FAIL'}**`,
		`- Mode: ${report.mode}`,
		`- Base URL: ${report.baseURL}`,
		`- Started: ${report.startedAt}`,
		`- Duration: ${report.durationMs} ms`,
		`- Baseline directory: \`${report.baselineDir}\``,
		`- Artifact directory: \`${report.artifactDir}\``,
		`- Thresholds: max differing pixels ${(report.options.maxDiffRatio * 100).toFixed(3)}% (${report.options.maxDiffRatio}), per-channel color tolerance ${report.options.colorThreshold}/255`,
		`- Environment: ${report.environment.platform} ${report.environment.arch}, Node ${report.environment.node}, Chromium ${report.environment.browserVersion}`,
		`- Screens: ${counts}`,
		...(report.warnings.length
			? ['', '## Warnings', '', ...report.warnings.map((warning) => `- ${warning}`)]
			: []),
		'',
		'## Screens',
		'',
		'| Viewport | Screen | Status | Diff pixels | Diff ratio | Max channel delta | Current | Baseline | Diff image |',
		'| --- | --- | --- | --- | --- | --- | --- | --- | --- |',
		...rows,
		''
	].join('\n');
}

/**
 * @param {VisualReport} report
 * @returns {void}
 */
function printSummary(report) {
	for (const screen of report.screens) {
		const ratio =
			screen.diffRatio === undefined || screen.diffRatio === null
				? '-'
				: `${(screen.diffRatio * 100).toFixed(4)}%`;
		let details = '';
		if (screen.status === 'error' || screen.status === 'missing-baseline') {
			details = ` - ${screen.reason ?? 'failed'}`;
		} else if (screen.status === 'match' || screen.status === 'mismatch') {
			details = ` - diff pixels ${screen.diffPixels ?? '-'} (${ratio})`;
			if (screen.reason) details += `; ${screen.reason}`;
		}
		console.log(`[${screen.status}] ${screen.viewport}/${screen.name}${details}`);
	}
	for (const warning of report.warnings) console.warn(`Warning: ${warning}`);
	const counts = Object.entries(report.summary.counts)
		.filter(([, count]) => count > 0)
		.map(([status, count]) => `${count} ${status}`)
		.join(', ');
	const reportPath = `${report.artifactDir}/report.md`;
	if (report.ok) {
		console.log(`Visual check passed (${counts || '0 screens'}). Report: ${reportPath}`);
	} else {
		console.error(`Visual check failed (${counts}). Report: ${reportPath}`);
	}
}

/**
 * @param {VisualCheckOptions} options
 * @returns {Promise<number>}
 */
export async function runVisualCheck(options) {
	const baselineDir = resolve(root, options.baselineDir);
	const artifactRoot = resolve(root, options.artifactDir);
	await checkBaseUrl(options.baseUrl);

	const launchOptions = process.env.PLAYWRIGHT_CHROME_PATH
		? { executablePath: process.env.PLAYWRIGHT_CHROME_PATH }
		: {};
	const browser = await chromium.launch(launchOptions);
	const startedAt = new Date();
	const runStamp = startedAt
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z');
	const artifactDir = join(artifactRoot, `run-${runStamp}-${process.pid}`);
	mkdirSync(artifactDir, { recursive: true });
	const currentRoot = join(artifactDir, 'current');
	const diffRoot = join(artifactDir, 'diff');
	/** @type {VisualEnvironment} */
	const environment = {
		platform: process.platform,
		arch: process.arch,
		node: process.version,
		browserVersion: browser.version()
	};
	/** @type {string[]} */
	const warnings = [];
	const manifestPath = join(baselineDir, 'baseline.json');

	if (!options.update) {
		if (!existsSync(baselineDir))
			warnings.push(
				`Baseline directory ${displayPath(baselineDir)} does not exist; run with --update in the same environment first.`
			);
		else if (existsSync(manifestPath)) {
			try {
				const manifest =
					/** @type {{ environment?: { browserVersion?: string, platform?: string } }} */ (
						JSON.parse(readFileSync(manifestPath, 'utf8'))
					);
				if (
					manifest.environment?.browserVersion &&
					manifest.environment.browserVersion !== environment.browserVersion
				)
					warnings.push(
						`Baseline Chromium ${manifest.environment.browserVersion} differs from current ${environment.browserVersion}.`
					);
				if (
					manifest.environment?.platform &&
					manifest.environment.platform !== environment.platform
				)
					warnings.push(
						`Baseline platform ${manifest.environment.platform} differs from current ${environment.platform}.`
					);
			} catch (error) {
				warnings.push(`Could not read baseline manifest: ${displayError(error)}`);
			}
		}
	}

	const screenFilter = options.screens;
	const activeScreens = screenFilter
		? SCREENS.filter((screen) => screenFilter.includes(screen.name))
		: SCREENS;
	/** @type {VisualScreenResult[]} */
	const screens = [];
	/** @type {{ from: string, to: string }[]} */
	const pendingBaselines = [];
	try {
		for (const viewport of VIEWPORTS) {
			const context = await browser.newContext({
				viewport: { width: viewport.width, height: viewport.height },
				deviceScaleFactor: 1,
				isMobile: false,
				hasTouch: false,
				locale: 'en-US',
				timezoneId: 'UTC',
				colorScheme: 'light',
				reducedMotion: 'reduce'
			});
			try {
				for (const screen of activeScreens) {
					/** @type {VisualScreenResult} */
					const result = {
						viewport: viewport.name,
						name: screen.name,
						path: screen.path,
						state: screen.state,
						status: 'error'
					};
					const page = await context.newPage();
					/** @type {string[]} */
					const pageErrors = [];
					page.on('pageerror', (error) => pageErrors.push(`pageerror: ${error.message}`));
					page.on('response', (response) => {
						if (response.status() >= 400)
							pageErrors.push(`HTTP ${response.status()}: ${response.url()}`);
					});
					try {
						const response = await page.goto(`${options.baseUrl}${screen.path}`, {
							waitUntil: 'load',
							timeout: NAVIGATION_TIMEOUT_MS
						});
						if (!response || !response.ok())
							throw new Error(`Navigation returned ${response?.status() ?? 'no response'}`);
						await screen.prepare(page);
						await settlePage(page);
						if (pageErrors.length) throw new Error(pageErrors.join('; '));

						const currentPath = join(currentRoot, viewport.name, `${screen.name}.png`);
						const baselinePath = join(baselineDir, viewport.name, `${screen.name}.png`);
						mkdirSync(dirname(currentPath), { recursive: true });
						await page.screenshot({
							path: currentPath,
							fullPage: true,
							animations: 'disabled',
							caret: 'hide',
							scale: 'css',
							type: 'png'
						});
						result.current = displayPath(currentPath);
						result.baseline = displayPath(baselinePath);

						if (options.update) {
							pendingBaselines.push({ from: currentPath, to: baselinePath });
							result.status = 'updated';
						} else if (!existsSync(baselinePath)) {
							result.status = 'missing-baseline';
							result.reason = 'no baseline file; run with --update in the same environment';
						} else {
							const baseline = decodePng(readFileSync(baselinePath));
							const current = decodePng(readFileSync(currentPath));
							const comparison = compareRgba(baseline, current, {
								colorThreshold: options.colorThreshold
							});
							result.dimensionsMatch = comparison.dimensionsMatch;
							result.diffPixels = comparison.diffPixels;
							result.diffRatio = comparison.diffRatio;
							result.maxChannelDelta = comparison.maxChannelDelta;
							if (!comparison.dimensionsMatch) {
								result.status = 'mismatch';
								result.reason = `dimensions ${comparison.baselineWidth}x${comparison.baselineHeight} -> ${comparison.currentWidth}x${comparison.currentHeight}`;
							} else {
								if (comparison.diffPixels > 0) {
									const diffPath = join(diffRoot, viewport.name, `${screen.name}.png`);
									mkdirSync(dirname(diffPath), { recursive: true });
									writeFileSync(
										diffPath,
										encodePng(comparison.width, comparison.height, comparison.diffData)
									);
									result.diff = displayPath(diffPath);
								}
								if (comparison.diffRatio > options.maxDiffRatio) {
									result.status = 'mismatch';
									result.reason = `diff ratio ${(comparison.diffRatio * 100).toFixed(4)}% exceeds ${(options.maxDiffRatio * 100).toFixed(3)}%`;
								} else {
									result.status = 'match';
								}
							}
						}
					} catch (error) {
						result.status = 'error';
						result.reason = displayError(error);
					} finally {
						await page.close();
					}
					screens.push(result);
				}
			} finally {
				await context.close();
			}
		}

		/** @type {VisualCounts} */
		const counts = {
			match: 0,
			mismatch: 0,
			'missing-baseline': 0,
			updated: 0,
			error: 0
		};
		for (const screen of screens) counts[screen.status] += 1;
		const ok =
			counts.mismatch === 0 &&
			counts['missing-baseline'] === 0 &&
			counts.error === 0 &&
			(!options.update || counts.updated === screens.length);

		if (options.update && counts.error === 0) {
			for (const { from, to } of pendingBaselines) {
				mkdirSync(dirname(to), { recursive: true });
				copyFileSync(from, to);
			}
			mkdirSync(baselineDir, { recursive: true });
			writeFileSync(
				manifestPath,
				`${JSON.stringify(
					{
						schema: 1,
						createdAt: new Date().toISOString(),
						environment,
						options: {
							maxDiffRatio: options.maxDiffRatio,
							colorThreshold: options.colorThreshold
						},
						viewports: VIEWPORTS,
						screens: activeScreens.map((screen) => ({ name: screen.name, path: screen.path }))
					},
					null,
					2
				)}\n`
			);
		}

		/** @type {VisualReport} */
		const report = {
			ok,
			mode: options.update ? 'update' : 'compare',
			baseURL: options.baseUrl,
			startedAt: startedAt.toISOString(),
			durationMs: Date.now() - startedAt.getTime(),
			baselineDir: displayPath(baselineDir),
			artifactDir: displayPath(artifactDir),
			options: {
				maxDiffRatio: options.maxDiffRatio,
				colorThreshold: options.colorThreshold
			},
			environment,
			warnings,
			summary: { total: screens.length, counts },
			screens
		};
		writeFileSync(join(artifactDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
		writeFileSync(join(artifactDir, 'report.md'), formatReport(report));
		printSummary(report);
		return report.ok ? 0 : 1;
	} finally {
		await browser.close();
	}
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	try {
		const options = parseArgs(process.argv.slice(2));
		if (options.help) {
			process.stdout.write(`${USAGE}\n`);
		} else {
			const code = await runVisualCheck(options);
			process.exitCode = code;
		}
	} catch (error) {
		console.error(displayError(error));
		process.exitCode = 1;
	}
}
