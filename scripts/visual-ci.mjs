import { spawn } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
	HARNESS_PATH,
	VIEWPORTS,
	VISUAL_CI_USAGE,
	buildCiEnv,
	chooseHarnessSource,
	classifyCoverage,
	compareVisualCaptures,
	exportCommitToDirectory,
	extractHarnessScreens,
	loadApprovalsFile,
	parseVisualCiArgs,
	resolveCommit,
	resolveTarget,
	writeUnavailableReport
} from './visual-ci-lib.mjs';

/**
 * @typedef {ReturnType<typeof parseVisualCiArgs>} CliOptions
 * @typedef {ReturnType<typeof compareVisualCaptures>} VisualCiReport
 * @typedef {ReturnType<typeof resolveTarget>} Target
 * @typedef {NonNullable<ReturnType<typeof extractHarnessScreens>>} HarnessScreens
 * @typedef {{ code: number, signal?: NodeJS.Signals | null, timedOut?: boolean, stdout: string, stderr: string }} CommandResult
 * @typedef {{ cwd: string, env: Record<string, string | undefined>, logFile: string, timeoutMs?: number }} CommandOptions
 * @typedef {import('node:child_process').ChildProcessByStdio<null, import('node:stream').Readable, import('node:stream').Readable>} SpawnedProcess
 * @typedef {Object} PreviewServerState
 * @property {SpawnedProcess} child
 * @property {string} output
 * @property {boolean} exited
 * @property {number | null} exitCode
 * @property {NodeJS.Signals | null} signal
 * @property {string} logFile
 * @property {Promise<void> | null} stopPromise
 */

/**
 * @param {unknown} error
 * @returns {string}
 */
function displayError(error) {
	return error instanceof Error ? error.message : String(error);
}

/**
 * @param {unknown} text
 * @param {number} [length]
 * @returns {string}
 */
function tailText(text, length = 800) {
	if (!text) return '';
	const normalized = String(text).replace(/\s+$/, '');
	return normalized.length > length ? `…${normalized.slice(-length)}` : normalized;
}

/**
 * @param {string | undefined} logFile
 * @param {string} content
 * @returns {void}
 */
function writeLog(logFile, content) {
	if (!logFile) return;
	mkdirSync(dirname(logFile), { recursive: true });
	writeFileSync(logFile, content);
}

/**
 * @param {string} root
 * @returns {string}
 */
function createRunArtifactDir(root) {
	mkdirSync(root, { recursive: true });
	const stamp = new Date()
		.toISOString()
		.replace(/[-:]/g, '')
		.replace(/\.\d+Z$/, 'Z');
	let suffix = '';
	let index = 0;
	let dir = join(root, `run-${stamp}-${process.pid}${suffix}`);
	while (existsSync(dir)) {
		index += 1;
		suffix = `-${index}`;
		dir = join(root, `run-${stamp}-${process.pid}${suffix}`);
	}
	mkdirSync(dir, { recursive: true });
	return dir;
}

/**
 * @param {CliOptions} options
 * @returns {unknown}
 */
function loadEvent(options) {
	if (!options.eventPath) return undefined;
	return JSON.parse(readFileSync(options.eventPath, 'utf8'));
}

/**
 * @param {CliOptions} options
 * @returns {Target}
 */
function resolveCliTarget(options) {
	return resolveTarget({
		eventName: options.eventName,
		event: loadEvent(options),
		base: options.base,
		head: options.head
	});
}

/**
 * @param {VisualCiReport} report
 * @returns {void}
 */
function printReport(report) {
	for (const warning of report.warnings ?? []) console.warn(`Warning: ${warning}`);
	const reportPath = report.artifactDir
		? `${report.artifactDir}/summary.md`
		: '(no artifact directory)';
	const summary = report.summary ?? { compared: 0 };
	const added = report.coverage?.added?.length ?? 0;
	const removed = report.coverage?.removed?.length ?? 0;
	if (report.ok) {
		console.log(
			`Visual CI ${String(report.result).toUpperCase()} (${summary.compared} compared, ${added} added, ${removed} removed). Report: ${reportPath}`
		);
	} else {
		console.error(
			`Visual CI ${String(report.result).toUpperCase()}${report.error ? `: ${report.error}` : ''}. Report: ${reportPath}`
		);
	}
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {CommandOptions} options
 * @returns {Promise<CommandResult>}
 */
function runCommand(command, args, { cwd, env, logFile, timeoutMs = 15 * 60 * 1000 }) {
	return new Promise((resolvePromise) => {
		let settled = false;
		/**
		 * @param {CommandResult} value
		 * @returns {void}
		 */
		const finish = (value) => {
			if (settled) return;
			settled = true;
			resolvePromise(value);
		};
		/** @type {SpawnedProcess} */
		let child;
		try {
			child = spawn(command, args, {
				cwd,
				env,
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: process.platform !== 'win32'
			});
		} catch (error) {
			const message = displayError(error);
			writeLog(logFile, `${message}\n`);
			finish({ code: 1, stdout: '', stderr: message });
			return;
		}
		let stdout = '';
		let stderr = '';
		/**
		 * @param {string} target
		 * @param {unknown} chunk
		 * @returns {string}
		 */
		const append = (target, chunk) => {
			const next = target + String(chunk);
			return next.length > 512 * 1024 ? next.slice(-512 * 1024) : next;
		};
		child.stdout.on('data', (chunk) => {
			stdout = append(stdout, chunk);
		});
		child.stderr.on('data', (chunk) => {
			stderr = append(stderr, chunk);
		});
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			killTree(child);
		}, timeoutMs);
		child.on('error', (error) => {
			clearTimeout(timer);
			const message = displayError(error);
			writeLog(logFile, `${message}\n`);
			finish({ code: 1, stdout, stderr: message });
		});
		child.on('close', (code, signal) => {
			clearTimeout(timer);
			writeLog(
				logFile,
				`$ ${command} ${args.join(' ')}\n${stdout}${stderr}${timedOut ? '\n[timed out]\n' : ''}`
			);
			finish({ code: code ?? 1, signal, timedOut, stdout, stderr });
		});
	});
}

class StageError extends Error {
	/**
	 * @param {string} stage
	 * @param {string} message
	 */
	constructor(stage, message) {
		super(message);
		this.name = 'StageError';
		this.stage = stage;
	}
}

/**
 * @param {import('node:child_process').ChildProcess | null | undefined} child
 * @param {NodeJS.Signals} [signal]
 * @returns {void}
 */
function killTree(child, signal = 'SIGTERM') {
	if (!child || child.killed) return;
	try {
		if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal);
	} catch {
		// Process group may already be gone; fall back to the direct child.
	}
	try {
		child.kill(signal);
	} catch {
		// Ignore already-exited children.
	}
}

/**
 * @param {string} root
 * @param {number} port
 * @param {Record<string, string | undefined>} env
 * @param {string} logFile
 * @returns {PreviewServerState}
 */
function startPreviewServer(root, port, env, logFile) {
	/** @type {PreviewServerState} */
	const state = {
		child: spawn(
			'bun',
			['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
			{
				cwd: root,
				env,
				stdio: ['ignore', 'pipe', 'pipe'],
				detached: process.platform !== 'win32'
			}
		),
		output: '',
		exited: false,
		exitCode: null,
		signal: null,
		logFile,
		stopPromise: null
	};
	/** @param {unknown} chunk */
	const append = (chunk) => {
		state.output += String(chunk);
		if (state.output.length > 512 * 1024) state.output = state.output.slice(-512 * 1024);
	};
	state.child.stdout.on('data', append);
	state.child.stderr.on('data', append);
	state.child.on('error', (error) => {
		append(displayError(error));
		state.exited = true;
		state.exitCode = 1;
		writeLog(logFile, state.output);
	});
	state.child.on('exit', (code, signal) => {
		state.exited = true;
		state.exitCode = code;
		state.signal = signal;
		writeLog(logFile, state.output);
	});
	return state;
}

/**
 * @param {string} url
 * @param {PreviewServerState} state
 * @param {number} [timeoutMs]
 * @returns {Promise<void>}
 */
async function waitForServer(url, state, timeoutMs = 60_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (state.exited)
			throw new Error(
				`Preview server exited before becoming ready (exit ${state.exitCode ?? state.signal}): ${tailText(state.output)}`
			);
		try {
			const response = await fetch(`${url}/`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(2000)
			});
			await response.body?.cancel();
			if (response.ok) return;
		} catch {
			// Server not listening yet.
		}
		await delay(250);
	}
	throw new Error(
		`Preview server at ${url} did not become ready within ${timeoutMs} ms: ${tailText(state.output)}`
	);
}

/**
 * @param {PreviewServerState | null | undefined} state
 * @returns {Promise<void>}
 */
function stopPreviewServer(state) {
	if (!state) return Promise.resolve();
	if (state.stopPromise) return state.stopPromise;
	/** @type {Promise<void>} */
	const stopPromise = new Promise((resolvePromise) => {
		if (state.exited || !state.child?.pid) {
			resolvePromise();
			return;
		}
		let settled = false;
		const finish = () => {
			if (settled) return;
			settled = true;
			resolvePromise();
		};
		state.child.once('close', finish);
		killTree(state.child, 'SIGTERM');
		const force = setTimeout(() => {
			killTree(state.child, 'SIGKILL');
			finish();
		}, 3000);
		force.unref?.();
		const safety = setTimeout(finish, 5000);
		safety.unref?.();
	});
	state.stopPromise = stopPromise;
	return stopPromise;
}

/**
 * @returns {Promise<number>}
 */
function getFreePort() {
	return new Promise((resolvePromise, reject) => {
		const server = createServer();
		server.unref();
		server.on('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const address = server.address();
			const port = typeof address === 'object' && address ? address.port : 0;
			server.close((error) => {
				if (error) reject(error);
				else if (!port) reject(new Error('Could not allocate a free loopback port.'));
				else resolvePromise(port);
			});
		});
	});
}

/**
 * @param {string} baseUrl
 * @param {string[]} paths
 * @returns {Promise<Record<string, number | { status?: number, error?: string } | undefined>>}
 */
async function probeRoutes(baseUrl, paths) {
	/** @type {Record<string, number | { status?: number, error?: string } | undefined>} */
	const result = {};
	for (const path of paths) {
		try {
			const response = await fetch(`${baseUrl}${path}`, {
				redirect: 'manual',
				signal: AbortSignal.timeout(10_000)
			});
			await response.body?.cancel();
			result[path] = response.status;
		} catch (error) {
			result[path] = { error: displayError(error) };
		}
	}
	return result;
}

/**
 * @param {CliOptions} options
 * @returns {Promise<number>}
 */
async function runCompareMode(options) {
	const artifactDir = createRunArtifactDir(options.artifactDir);
	try {
		const target = resolveCliTarget(options);
		if (!target.ok) {
			const report = writeUnavailableReport({
				artifactDir,
				base: options.base,
				head: options.head,
				code: target.code,
				error: target.reason,
				meta: { mode: 'compare' }
			});
			printReport(report);
			return report.exitCode;
		}
		const approvals = loadApprovalsFile(options.approvalsPath);
		const harnessPath = join(options.repo, HARNESS_PATH);
		if (!existsSync(harnessPath)) {
			const report = writeUnavailableReport({
				artifactDir,
				base: target.base,
				head: target.head,
				code: 'missing-harness',
				error: `Could not find ${HARNESS_PATH} in ${options.repo}.`,
				meta: { mode: 'compare' }
			});
			printReport(report);
			return report.exitCode;
		}
		const screens = extractHarnessScreens(readFileSync(harnessPath, 'utf8')) ?? [];
		if (!screens.length) {
			const report = writeUnavailableReport({
				artifactDir,
				base: target.base,
				head: target.head,
				code: 'invalid-harness',
				error: 'Could not read the SCREENS catalog from scripts/visual-check.mjs.',
				meta: { mode: 'compare' }
			});
			printReport(report);
			return report.exitCode;
		}
		const report = compareVisualCaptures({
			beforeDir: options.beforeDir,
			afterDir: options.afterDir,
			artifactDir,
			base: target.base,
			head: target.head,
			screens,
			viewports: VIEWPORTS,
			maxDiffRatio: options.maxDiffRatio,
			colorThreshold: options.colorThreshold,
			approvals,
			meta: {
				mode: 'compare',
				eventName: target.eventName,
				source: target.source,
				harnessSource: 'repo',
				baseHarness: 'compare-only'
			}
		});
		printReport(report);
		return report.exitCode;
	} catch (error) {
		const report = writeUnavailableReport({
			artifactDir,
			base: options.base,
			head: options.head,
			code: 'compare-error',
			error: displayError(error),
			meta: { mode: 'compare' }
		});
		printReport(report);
		return report.exitCode;
	}
}

/**
 * @param {CliOptions} options
 * @returns {Promise<number>}
 */
async function runFullMode(options) {
	const artifactDir = createRunArtifactDir(options.artifactDir);
	const logsDir = join(artifactDir, 'logs');
	mkdirSync(logsDir, { recursive: true });
	/** @type {string | undefined} */
	let baseSha = options.base;
	/** @type {string | undefined} */
	let headSha = options.head;
	/** @type {string | undefined} */
	let workRoot;
	/** @type {Target | undefined} */
	let target;
	/** @type {PreviewServerState[]} */
	const servers = [];
	try {
		target = resolveCliTarget(options);
		if (!target.ok) {
			const report = writeUnavailableReport({
				artifactDir,
				base: options.base,
				head: options.head,
				code: target.code,
				error: target.reason,
				meta: { mode: 'run' }
			});
			printReport(report);
			return report.exitCode;
		}
		baseSha = resolveCommit(options.repo, target.base);
		headSha = resolveCommit(options.repo, target.head);
		if (baseSha === headSha) {
			const report = writeUnavailableReport({
				artifactDir,
				base: baseSha,
				head: headSha,
				code: 'same-version',
				error: 'Resolved base and head are the same commit; refusing self-comparison.',
				meta: { mode: 'run', eventName: target.eventName, source: target.source }
			});
			printReport(report);
			return report.exitCode;
		}
		const approvals = loadApprovalsFile(options.approvalsPath);
		const workParent = options.workRoot ? resolve(options.workRoot) : tmpdir();
		mkdirSync(workParent, { recursive: true });
		workRoot = mkdtempSync(join(workParent, 'visual-ci-'));
		const baseRoot = join(workRoot, 'base');
		const headRoot = join(workRoot, 'head');
		exportCommitToDirectory(options.repo, baseSha, baseRoot);
		exportCommitToDirectory(options.repo, headSha, headRoot);

		const headHarnessPath = join(headRoot, HARNESS_PATH);
		if (!existsSync(headHarnessPath))
			throw new StageError(
				'missing-harness',
				`Head commit ${headSha} has no ${HARNESS_PATH}; one-version harness capture is unavailable.`
			);
		const headScreens = extractHarnessScreens(readFileSync(headHarnessPath, 'utf8'));
		if (!headScreens || !headScreens.length)
			throw new StageError('invalid-harness', `Could not read SCREENS from head ${HARNESS_PATH}.`);
		const baseHarnessPath = join(baseRoot, HARNESS_PATH);
		/** @type {'present' | 'missing' | 'unparsed'} */
		let baseHarness = 'missing';
		/** @type {HarnessScreens} */
		let baseScreens = [];
		if (existsSync(baseHarnessPath)) {
			const parsed = extractHarnessScreens(readFileSync(baseHarnessPath, 'utf8'));
			if (parsed && parsed.length) {
				baseHarness = 'present';
				baseScreens = parsed;
			} else {
				baseHarness = 'unparsed';
			}
		}

		const harnessChoice = chooseHarnessSource({
			baseHarnessPresent: baseHarness === 'present',
			baseScreens,
			headScreens
		});
		/** @type {string} */
		let harnessPath = headHarnessPath;
		/** @type {boolean} */
		let harnessSupportsScreens = false;
		/** @type {number} */
		let harnessScreenCount = headScreens.length;
		if (harnessChoice.source === 'base') {
			const baseHarnessSource = readFileSync(baseHarnessPath, 'utf8');
			const harnessCopyPath = join(headRoot, 'scripts', 'visual-ci-harness.mjs');
			mkdirSync(dirname(harnessCopyPath), { recursive: true });
			writeFileSync(harnessCopyPath, baseHarnessSource);
			harnessPath = harnessCopyPath;
			harnessSupportsScreens = baseHarnessSource.includes('--screens');
			harnessScreenCount = baseScreens.length;
		} else {
			const headHarnessSource = readFileSync(headHarnessPath, 'utf8');
			harnessPath = headHarnessPath;
			harnessSupportsScreens = headHarnessSource.includes('--screens');
			harnessScreenCount = headScreens.length;
		}
		/** @type {string[]} */
		const warnings = [];
		if (harnessChoice.source === 'head-fallback') warnings.push(harnessChoice.reason);
		if (baseHarness === 'unparsed')
			warnings.push(
				'Base scripts/visual-check.mjs exists but its SCREENS catalog could not be parsed; route probing is used.'
			);

		const env = buildCiEnv(process.env);
		/**
		 * @param {string} name
		 * @param {string} command
		 * @param {string[]} args
		 * @param {string} cwd
		 * @param {Record<string, string | undefined>} [stageEnv]
		 * @returns {Promise<CommandResult>}
		 */
		const stage = async (name, command, args, cwd, stageEnv = env) => {
			const logFile = join(logsDir, `${name}.log`);
			const result = await runCommand(command, args, { cwd, env: stageEnv, logFile });
			if (result.code !== 0) {
				throw new StageError(
					name,
					`${name} failed with exit code ${result.code}${result.timedOut ? ' (timeout)' : ''}. See logs/${name}.log. ${tailText(result.stderr || result.stdout)}`
				);
			}
			return result;
		};

		const buildEnv = { ...env, DEPLOY_TARGET: 'node' };
		await stage('base-install', 'bun', ['install', '--frozen-lockfile'], baseRoot);
		await stage('base-build', 'bun', ['run', 'build'], baseRoot, buildEnv);
		await stage('head-install', 'bun', ['install', '--frozen-lockfile'], headRoot);
		await stage('head-build', 'bun', ['run', 'build'], headRoot, buildEnv);

		const basePort = await getFreePort();
		const baseUrl = `http://127.0.0.1:${basePort}`;
		const baseServer = startPreviewServer(
			baseRoot,
			basePort,
			env,
			join(logsDir, 'base-preview.log')
		);
		servers.push(baseServer);
		await waitForServer(baseUrl, baseServer);
		const baseRouteStatus = await probeRoutes(baseUrl, [
			...new Set(headScreens.map((screen) => screen.path))
		]);
		const coverage = classifyCoverage({
			headScreens,
			baseScreens,
			baseHarnessPresent: baseHarness === 'present',
			baseRouteStatus
		});
		const beforeDir = join(artifactDir, 'before');
		const afterDir = join(artifactDir, 'after');
		const commonNames = coverage.common.map((screen) => screen.name);
		const needsBaseFilter = commonNames.length !== harnessScreenCount;
		if (commonNames.length > 0) {
			if (needsBaseFilter && !harnessSupportsScreens)
				throw new StageError(
					'unsupported-harness',
					'The selected harness lacks --screens filtering needed to capture only common screens on the base commit.'
				);
			/** @type {string[]} */
			const captureArgs = [
				harnessPath,
				'--update',
				'--base-url',
				baseUrl,
				'--baseline-dir',
				beforeDir,
				'--artifact-dir',
				join(artifactDir, 'before-capture')
			];
			if (needsBaseFilter) captureArgs.push('--screens', commonNames.join(','));
			await stage('base-capture', process.execPath, captureArgs, headRoot);
		}
		await stopPreviewServer(baseServer);

		const headPort = await getFreePort();
		const headUrl = `http://127.0.0.1:${headPort}`;
		const headServer = startPreviewServer(
			headRoot,
			headPort,
			env,
			join(logsDir, 'head-preview.log')
		);
		servers.push(headServer);
		await waitForServer(headUrl, headServer);
		await stage(
			'head-capture',
			process.execPath,
			[
				harnessPath,
				'--update',
				'--base-url',
				headUrl,
				'--baseline-dir',
				afterDir,
				'--artifact-dir',
				join(artifactDir, 'after-capture')
			],
			headRoot
		);
		await stopPreviewServer(headServer);

		const perfScript = join(headRoot, 'scripts', 'perf-budget.mjs');
		if (!existsSync(perfScript))
			throw new StageError(
				'missing-perf',
				`Head commit ${headSha} has no scripts/perf-budget.mjs.`
			);
		for (const [label, targetRoot] of [
			['base', baseRoot],
			['head', headRoot]
		]) {
			const result = await stage(
				`perf-${label}`,
				process.execPath,
				[perfScript, '--json', '--root', targetRoot],
				headRoot
			);
			let parsed;
			try {
				parsed = JSON.parse(result.stdout);
			} catch {
				throw new StageError(`perf-${label}`, 'perf-budget did not return pure JSON.');
			}
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
				throw new StageError(`perf-${label}`, 'perf-budget returned an invalid report.');
			writeFileSync(
				join(artifactDir, `perf-${label}.json`),
				result.stdout.endsWith('\n') ? result.stdout : `${result.stdout}\n`
			);
		}

		const report = compareVisualCaptures({
			beforeDir,
			afterDir,
			artifactDir,
			base: baseSha,
			head: headSha,
			screens: coverage.common,
			viewports: VIEWPORTS,
			coverage,
			maxDiffRatio: options.maxDiffRatio,
			colorThreshold: options.colorThreshold,
			approvals,
			failOnAdded: options.failOnAdded,
			warnings,
			meta: {
				mode: 'run',
				eventName: target.eventName,
				source: target.source,
				baseHarness,
				harnessSource: harnessChoice.source,
				harnessSha: harnessChoice.source === 'base' ? baseSha : headSha,
				headScreens: headScreens.length,
				baseScreens: baseScreens.length,
				fixtures: 'playwright clean-clone env',
				isolatedArchive: true,
				...(options.keepWorkRoot ? { workRoot } : {})
			}
		});
		printReport(report);
		return report.exitCode;
	} catch (error) {
		const report = writeUnavailableReport({
			artifactDir,
			base: baseSha,
			head: headSha,
			code: error instanceof StageError ? error.stage : 'run-error',
			error: displayError(error),
			meta: {
				mode: 'run',
				...(target && target.ok ? { eventName: target.eventName, source: target.source } : {})
			}
		});
		printReport(report);
		return report.exitCode;
	} finally {
		for (const server of servers) await stopPreviewServer(server);
		if (workRoot && !options.keepWorkRoot) {
			try {
				rmSync(workRoot, { recursive: true, force: true });
			} catch {
				// Best-effort cleanup of the isolated temp root.
			}
		}
	}
}

/**
 * @param {string[]} [argv]
 * @param {Record<string, string | undefined>} [env]
 * @returns {Promise<number>}
 */
async function main(argv = process.argv.slice(2), env = process.env) {
	/** @type {CliOptions | undefined} */
	let options;
	try {
		options = parseVisualCiArgs(argv, env);
	} catch (error) {
		console.error(displayError(error));
		return 1;
	}
	if (options.help) {
		process.stdout.write(`${VISUAL_CI_USAGE}\n`);
		return 0;
	}
	try {
		return options.mode === 'compare' ? await runCompareMode(options) : await runFullMode(options);
	} catch (error) {
		console.error(displayError(error));
		return 1;
	}
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	main()
		.then((code) => {
			process.exitCode = code;
		})
		.catch((error) => {
			console.error(displayError(error));
			process.exitCode = 1;
		});
}
