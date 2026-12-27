#!/usr/bin/env node
// Local starter upgrade helper. Read-only inspection by default; explicit --output writes
// a reviewable patch outside the target project; --apply/--reverse need explicit flags.
import { applyPatch } from './upgrade-git.mjs';
import {
	UpgradeError,
	assertManifestApplySafe,
	buildPatch,
	formatMarkdown,
	inspectUpgrade,
	readPatchFile,
	validateOutputPath,
	validatePatchPath,
	validatePatch,
	validateProjectDir,
	writePatchFile
} from './upgrade-lib.mjs';

const USAGE = `Usage:
  node scripts/upgrade.mjs [inspect] --project <dir> --template <git-checkout> --target-sha <sha> [--json] [--fail-on-conflicts]
  node scripts/upgrade.mjs patch --project <dir> --template <git-checkout> --target-sha <sha> --output <patch-file> [--json] [--fail-on-conflicts]
  node scripts/upgrade.mjs apply-check --project <dir> --template <git-checkout> --target-sha <sha> [--patch <patch-file>] [--reverse] [--json]
  node scripts/upgrade.mjs apply --project <dir> --template <git-checkout> --target-sha <sha> --patch <patch-file> [--reverse] [--json]

Inspects starter-origin.json against an explicit trusted local template git checkout and
target commit. Default is read-only. The tool never fetches, pushes or uses remotes.

Options:
  --project <dir>       Generated project directory containing starter-origin.json.
  --template <dir>      Trusted local template git checkout.
  --target-sha <sha>    Target template commit SHA (hexadecimal). Alias: --to <sha>.
  --output <path>       Write a git-style patch for safe/new paths outside the target project.
  --patch <path>        Patch file outside the target project for --apply-check or --apply.
  --apply-check         Run git apply --check only (with --reverse checks rollback).
  --apply               Apply --patch (with --reverse rolls back). Refuses conflicts/lockfiles/custom.
  --reverse             Reverse direction; combine with --apply-check or --apply.
  --json                Emit a machine-readable JSON report to stdout.
  --fail-on-conflicts   Exit 1 when inspect/patch finds conflict entries.
  --help, -h            Show this help.

Exit codes: 0 success; 1 refusal, failed apply check, or --fail-on-conflicts; 2 invalid input.
`;

function parseArgs(argv) {
	const options = {
		help: false,
		json: false,
		failOnConflicts: false,
		applyCheck: false,
		apply: false,
		reverse: false,
		command: null,
		project: undefined,
		template: undefined,
		targetSha: undefined,
		output: undefined,
		patch: undefined
	};
	if (argv.includes('--help') || argv.includes('-h')) return { ...options, help: true };
	let index = 0;
	if (argv.length > 0 && !argv[0].startsWith('-')) {
		if (!['inspect', 'patch', 'apply-check', 'apply', 'reverse'].includes(argv[0]))
			throw new UpgradeError(`Unknown command: ${argv[0]}`);
		options.command = argv[0];
		index = 1;
	}
	const valueFlags = {
		'--project': 'project',
		'--template': 'template',
		'--target-sha': 'targetSha',
		'--to': 'targetSha',
		'--output': 'output',
		'--patch': 'patch'
	};
	for (; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--json') {
			options.json = true;
			continue;
		}
		if (arg === '--fail-on-conflicts') {
			options.failOnConflicts = true;
			continue;
		}
		if (arg === '--apply-check') {
			options.applyCheck = true;
			continue;
		}
		if (arg === '--apply') {
			options.apply = true;
			continue;
		}
		if (arg === '--reverse') {
			options.reverse = true;
			continue;
		}
		let key = arg;
		let inlineValue;
		const equals = arg.indexOf('=');
		if (arg.startsWith('--') && equals > 0) {
			key = arg.slice(0, equals);
			inlineValue = arg.slice(equals + 1);
		}
		const property = valueFlags[key];
		if (!property) throw new UpgradeError(`Unknown argument: ${arg}`);
		let value = inlineValue;
		if (value === undefined) {
			value = argv[index + 1];
			if (value === undefined || value.startsWith('--'))
				throw new UpgradeError(`${key} requires a value.`);
			index += 1;
		}
		if (value === '') throw new UpgradeError(`${key} requires a value.`);
		if (property === 'targetSha' && options.targetSha !== undefined && options.targetSha !== value)
			throw new UpgradeError('--target-sha and --to must not disagree.');
		options[property] = value;
	}
	if (options.command === 'patch') options.patchCommand = true;
	if (options.command === 'apply-check') options.applyCheck = true;
	if (options.command === 'apply') options.apply = true;
	if (options.command === 'reverse') {
		options.apply = true;
		options.reverse = true;
	}
	return options;
}

function emit(report, options, action) {
	if (options.json) {
		const payload = action ? { ...report, action } : report;
		process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
		return;
	}
	const lines = [];
	if (action?.mode === 'patch') {
		lines.push(
			`- Wrote patch outside target project: \`${action.output}\` (${action.bytes} bytes, ${action.patchPaths.length} paths).`
		);
		lines.push(
			'- Next: `--patch <file> --apply-check` to validate, then optional `--apply` after review.'
		);
	} else if (action?.mode === 'apply-check') {
		lines.push(
			`- \`git apply --check${action.reverse ? ' --reverse' : ''}\` on ${action.patch === 'generated' ? 'generated safe/new patch' : `\`${action.patch}\``}: exit ${action.status}.`
		);
		if (action.stderr) lines.push(`- git: ${action.stderr}`);
	} else if (action?.mode === 'apply') {
		lines.push(
			`- \`git apply${action.reverse ? ' --reverse' : ''}\` on \`${action.patch}\`: ${action.status === 0 ? 'applied' : `failed (exit ${action.status})`}.`
		);
		if (action.checkStatus !== undefined && action.checkStatus !== 0)
			lines.push(`- pre-apply \`git apply --check\` failed (exit ${action.checkStatus}).`);
		if (action.stderr) lines.push(`- git: ${action.stderr}`);
	}
	process.stdout.write(formatMarkdown(report, { lines }) + '\n');
}

// Reverse hunks can match repeated blocks in a product that has never been upgraded.
// Keep the CLI's structured check failure and refuse before invoking Git.
function checkPatch(project, report, paths, patch, reverse) {
	if (reverse) {
		const exact = new Set(
			report.entries.filter((entry) => entry.matchesTarget).map((entry) => entry.path)
		);
		if (paths.some((path) => !exact.has(path)))
			return {
				status: 1,
				stderr: 'Rollback requires every file to match the reviewed target.',
				stdout: Buffer.alloc(0)
			};
	}
	return applyPatch(project.realRoot, { patch, check: true, reverse });
}

function main() {
	let options;
	try {
		options = parseArgs(process.argv.slice(2));
		if (options.help) {
			process.stdout.write(USAGE);
			return 0;
		}
		if (!options.project) throw new UpgradeError('Missing --project <dir>.');
		if (!options.template) throw new UpgradeError('Missing --template <trusted-git-checkout>.');
		if (!options.targetSha) throw new UpgradeError('Missing --target-sha <sha> (or --to <sha>).');
		if (options.apply && options.applyCheck)
			throw new UpgradeError('--apply and --apply-check cannot be combined.');
		if (options.output !== undefined && (options.apply || options.applyCheck || options.reverse))
			throw new UpgradeError(
				'--output cannot be combined with --apply, --apply-check or --reverse.'
			);
		if (options.command === 'patch' && options.output === undefined)
			throw new UpgradeError('patch command requires --output <path>.');
		if (options.reverse && !options.apply && !options.applyCheck)
			throw new UpgradeError(
				'--reverse requires --apply-check (check rollback) or --apply (rollback).'
			);
		if (options.apply && options.patch === undefined)
			throw new UpgradeError('--apply requires --patch <path> produced earlier with --output.');

		const report = inspectUpgrade(
			{ project: options.project, template: options.template, targetSha: options.targetSha },
			{ warnings: true }
		);
		const project = validateProjectDir(options.project);

		if (options.output !== undefined) {
			const outputAbs = validateOutputPath(options.output, project, report.template);
			const patch = buildPatch(report);
			writePatchFile(outputAbs, patch);
			const action = {
				mode: 'patch',
				output: outputAbs,
				bytes: patch.length,
				patchPaths: report.patchable
			};
			emit(report, options, action);
			return options.failOnConflicts && report.counts.conflict > 0 ? 1 : 0;
		}

		if (options.applyCheck) {
			let patchBuffer;
			let patchSource;
			if (options.patch !== undefined) {
				const patchAbs = validatePatchPath(options.patch, project);
				patchBuffer = readPatchFile(patchAbs);
				patchSource = patchAbs;
			} else {
				patchBuffer = buildPatch(report);
				if (patchBuffer.length === 0)
					throw new UpgradeError('No safe or new upstream changes to check.', 1);
				patchSource = 'generated';
			}
			const patchPaths = validatePatch(patchBuffer, report, {
				action: options.reverse ? 'reverse-check' : 'apply-check',
				saved: options.patch !== undefined
			});
			const result = checkPatch(project, report, patchPaths, patchBuffer, options.reverse);
			const action = {
				mode: 'apply-check',
				reverse: options.reverse,
				patch: patchSource,
				patchPaths,
				status: result.status,
				stderr: result.stderr.trim(),
				stdout: result.stdout.toString('utf8').trim()
			};
			emit(report, options, action);
			return result.status === 0 ? 0 : 1;
		}

		if (options.apply) {
			if (!options.reverse) assertManifestApplySafe(report);
			const patchAbs = validatePatchPath(options.patch, project);
			const patchBuffer = readPatchFile(patchAbs);
			const patchPaths = validatePatch(patchBuffer, report, {
				action: options.reverse ? 'reverse-apply' : 'apply'
			});
			const check = checkPatch(project, report, patchPaths, patchBuffer, options.reverse);
			if (check.status !== 0) {
				const action = {
					mode: 'apply',
					reverse: options.reverse,
					patch: patchAbs,
					patchPaths,
					checkStatus: check.status,
					status: check.status,
					stderr: check.stderr.trim(),
					stdout: check.stdout.toString('utf8').trim(),
					applied: false
				};
				emit(report, options, action);
				return 1;
			}
			const applied = applyPatch(project.realRoot, {
				patch: patchBuffer,
				check: false,
				reverse: options.reverse
			});
			const action = {
				mode: 'apply',
				reverse: options.reverse,
				patch: patchAbs,
				patchPaths,
				checkStatus: check.status,
				status: applied.status,
				stderr: applied.stderr.trim(),
				stdout: applied.stdout.toString('utf8').trim(),
				applied: applied.status === 0
			};
			emit(report, options, action);
			return applied.status === 0 ? 0 : 1;
		}

		emit(report, options);
		return options.failOnConflicts && report.counts.conflict > 0 ? 1 : 0;
	} catch (error) {
		if (error instanceof UpgradeError) {
			process.stderr.write(`Error: ${error.message}\n`);
			return error.exitCode;
		}
		process.stderr.write(`Error: ${error?.message ?? String(error)}\n`);
		return 2;
	}
}

process.exitCode = main();
