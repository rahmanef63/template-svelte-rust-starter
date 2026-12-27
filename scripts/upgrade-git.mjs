// Local-only git plumbing for the upgrade helper. No fetch, pull, push, remote or network
// transport is ever invoked; GIT_ALLOW_PROTOCOL is emptied and user/system config is ignored.
import { spawnSync } from 'node:child_process';
import { realpathSync, statSync } from 'node:fs';
import { devNull } from 'node:os';
import { dirname, resolve } from 'node:path';
import { readBlobs } from './git-blobs.mjs';
import { validateRepoPath } from './upgrade-scope.mjs';

export function gitEnv() {
	return {
		...process.env,
		GIT_CONFIG_GLOBAL: devNull,
		GIT_CONFIG_NOSYSTEM: '1',
		GIT_TERMINAL_PROMPT: '0',
		GIT_ASKPASS: 'true',
		GIT_ALLOW_PROTOCOL: '',
		LC_ALL: 'C'
	};
}

export function runGit(cwd, args, { input, allowFailure = false, env } = {}) {
	const result = spawnSync('git', args, {
		cwd,
		env: env ? { ...gitEnv(), ...env } : gitEnv(),
		input,
		maxBuffer: 128 * 1024 * 1024
	});
	if (result.error) throw new Error(`Failed to run git: ${result.error.message}`);
	const status = result.status ?? 2;
	const stdout = result.stdout ?? Buffer.alloc(0);
	const stderr = result.stderr ? result.stderr.toString('utf8') : '';
	if (status !== 0 && !allowFailure)
		throw new Error(`Git command failed (${status}): ${stderr.trim() || 'git ' + args.join(' ')}`);
	return { status, stdout, stderr };
}

export function resolveTemplateCheckout(raw) {
	if (typeof raw !== 'string' || raw.trim() === '')
		throw new Error('--template requires a path to a trusted local template git checkout.');
	const abs = resolve(raw);
	let stat;
	try {
		stat = statSync(abs);
	} catch {
		throw new Error(`Template checkout does not exist: ${abs}`);
	}
	if (!stat.isDirectory()) throw new Error(`Template checkout is not a directory: ${abs}`);
	const probe = runGit(abs, ['rev-parse', '--git-dir'], { allowFailure: true });
	if (probe.status !== 0) throw new Error(`Template path is not a git checkout: ${abs}`);
	const bare =
		runGit(abs, ['rev-parse', '--is-bare-repository']).stdout.toString().trim() === 'true';
	let root = abs;
	if (!bare) {
		const top = runGit(abs, ['rev-parse', '--show-toplevel']).stdout.toString().trim();
		if (!top) throw new Error(`Template checkout has no working tree root: ${abs}`);
		root = resolve(top);
		if (realpathSync(root) !== realpathSync(abs))
			throw new Error(`Template path must be the root of a git checkout: ${abs}`);
	}
	return { root, realRoot: realpathSync(root) };
}

export function resolveCommit(root, rev, label) {
	if (typeof rev !== 'string' || !/^[0-9a-fA-F]{4,64}$/.test(rev))
		throw new Error(`${label} must be a hexadecimal commit SHA.`);
	const result = runGit(root, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`], {
		allowFailure: true
	});
	if (result.status !== 0)
		throw new Error(`${label} was not found as a commit in the template checkout: ${rev}`);
	return result.stdout.toString().trim();
}

export function listTree(root, commit) {
	const output = runGit(root, ['ls-tree', '-r', '-z', '-l', commit]).stdout.toString('utf8');
	const tree = new Map();
	for (const record of output.split('\0')) {
		if (!record) continue;
		const separator = record.indexOf('\t');
		if (separator < 0) throw new Error('Unexpected git ls-tree output.');
		const meta = record.slice(0, separator).trim().split(/\s+/);
		if (meta.length !== 4) throw new Error('Unexpected git ls-tree entry.');
		const path = validateRepoPath(record.slice(separator + 1));
		const [mode, type, oid, size] = meta;
		tree.set(path, { mode, type, oid, size: Number(size) });
	}
	return tree;
}

export function readBlob(root, oid) {
	if (!/^[0-9a-f]{40,64}$/.test(oid)) throw new Error('Unexpected git blob id.');
	return runGit(root, ['cat-file', 'blob', oid]).stdout;
}

// Avoid starting Git for each changed file. Keep the per-command buffer bounded
// and verify every header and delimiter before comparing bytes to local files.
export function readBlobBatch(root, entries) {
	return readBlobs(
		entries,
		(input) => runGit(root, ['cat-file', '--batch'], { input }).stdout,
		(entry) => readBlob(root, entry.oid)
	);
}

export function ancestry(root, source, target) {
	if (source === target)
		return { sourceEqualsTarget: true, sourceIsAncestor: true, mergeBase: source };
	const isAncestor = runGit(root, ['merge-base', '--is-ancestor', source, target], {
		allowFailure: true
	});
	if (isAncestor.status !== 0 && isAncestor.status !== 1)
		throw new Error(
			`Git merge-base failed (${isAncestor.status}): ${isAncestor.stderr.trim() || 'unknown error'}`
		);
	const base = runGit(root, ['merge-base', source, target], { allowFailure: true });
	return {
		sourceEqualsTarget: false,
		sourceIsAncestor: isAncestor.status === 0,
		mergeBase: base.status === 0 ? base.stdout.toString().trim() : null
	};
}

export function generatePatch(root, source, target, paths) {
	if (paths.length === 0) return Buffer.alloc(0);
	const args = [
		'-c',
		'diff.noprefix=false',
		'-c',
		'diff.mnemonicPrefix=false',
		'-c',
		'core.quotePath=false',
		'diff',
		'--binary',
		'--full-index',
		'--no-renames',
		'--no-ext-diff',
		'--no-textconv',
		'--no-color',
		'--src-prefix=a/',
		'--dst-prefix=b/',
		source,
		target,
		'--',
		...paths.map((path) => `:(literal)${path}`)
	];
	return runGit(root, args).stdout;
}

export function applyPatch(projectDir, { patch, patchFile, check = false, reverse = false }) {
	const args = ['-c', 'core.autocrlf=false', 'apply', '--whitespace=nowarn'];
	if (check) args.push('--check');
	if (reverse) args.push('--reverse');
	if (patchFile) args.push(patchFile);
	else args.push('-');
	return runGit(projectDir, args, {
		input: patchFile ? undefined : patch,
		allowFailure: true,
		// Never discover an unrelated parent repository around a non-git target project.
		env: { GIT_CEILING_DIRECTORIES: dirname(projectDir) }
	});
}
