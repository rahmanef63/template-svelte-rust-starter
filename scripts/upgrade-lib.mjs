// Core inspection, path validation and patch orchestration for scripts/upgrade.mjs.
// Target projects are treated as plain directories: local modifications are detected by
// content hash against the source commit blob, so a project does not need its own git repo.
import { generatorInputs } from './generator-inputs.mjs';
import { createHash } from 'node:crypto';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import {
	ancestry,
	generatePatch,
	listTree,
	readBlob,
	readBlobBatch,
	resolveCommit,
	resolveTemplateCheckout
} from './upgrade-git.mjs';
import {
	isBrandPath,
	isExcludedPath,
	isGeneratedTranslationPath,
	isLockfilePath,
	isMigrationPath,
	isPathRelevant,
	isReducedGeneratedPath,
	scopeForOrigin,
	validateOrigin,
	validateRepoPath
} from './upgrade-scope.mjs';

const MAX_PATCH_BYTES = 64 * 1024 * 1024;

export class UpgradeError extends Error {
	constructor(message, exitCode = 2) {
		super(message);
		this.name = 'UpgradeError';
		this.exitCode = exitCode;
	}
}

function sha256(data) {
	return createHash('sha256').update(data).digest('hex');
}

function isInside(parent, child) {
	const rel = relative(parent, child);
	return rel === '' || (!rel.startsWith('..' + sep) && rel !== '..' && !isAbsolute(rel));
}

function lstatSafe(path) {
	try {
		return lstatSync(path);
	} catch (error) {
		if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null;
		throw new UpgradeError(`Cannot inspect path ${path}: ${error.message}`);
	}
}

export function validateProjectDir(raw) {
	if (typeof raw !== 'string' || raw.trim() === '')
		throw new UpgradeError('--project requires a path to the generated project directory.');
	const abs = resolve(raw);
	let stat;
	try {
		stat = statSync(abs);
	} catch {
		throw new UpgradeError(`Project directory does not exist: ${abs}`);
	}
	if (!stat.isDirectory()) throw new UpgradeError(`Project path is not a directory: ${abs}`);
	return { root: abs, realRoot: realpathSync(abs) };
}

// Walks every path segment with lstat so symlinked components are never followed.
export function inspectLocalEntry(projectRoot, relPath) {
	const segments = validateRepoPath(relPath).split('/');
	let current = projectRoot;
	for (let index = 0; index < segments.length; index += 1) {
		current = join(current, segments[index]);
		if (!isInside(projectRoot, current)) return { state: 'missing', abs: null };
		const stat = lstatSafe(current);
		if (!stat) return { state: 'missing', abs: null };
		if (stat.isSymbolicLink())
			return { state: 'symlink', abs: null, linkAt: segments.slice(0, index + 1).join('/') };
		if (index < segments.length - 1) {
			if (!stat.isDirectory()) return { state: 'other', abs: null };
			continue;
		}
		if (stat.isFile()) return { state: 'file', abs: current, size: stat.size };
		if (stat.isDirectory()) return { state: 'directory', abs: current };
		return { state: 'other', abs: current };
	}
	return { state: 'missing', abs: null };
}

function inspectLocal(projectRoot, relPath) {
	const entry = inspectLocalEntry(projectRoot, relPath);
	if (entry.state !== 'file') return entry;
	return { state: 'file', size: entry.size, hash: sha256(readFileSync(entry.abs)) };
}

// Deliberately narrow subset of npm ranges used by the starter. No consumer imports.
function stableNode(text) {
	if (!/^[1-9]\d{0,15}\.(0|[1-9]\d{0,15})\.(0|[1-9]\d{0,15})$/.test(text)) return null;
	const parts = text.split('.').map(Number);
	return parts.every(Number.isSafeInteger) ? parts : null;
}

function checkNodePin(projectRoot, rawPin, targetManifest) {
	const manual = {
		status: 'manual',
		warning:
			'Excluded .node-version from the patch. Check the target pin and local package.json engines.node manually.'
	};
	if (!rawPin) return manual;
	const target = rawPin.toString('utf8').trim();
	const pin = stableNode(target);
	if (!pin) return manual;
	let range;
	try {
		if (targetManifest) {
			if (targetManifest.size > 1024 * 1024) return manual;
			range = JSON.parse(readBlob(targetManifest.root, targetManifest.oid).toString('utf8'))
				?.engines?.node;
		} else {
			const manifest = inspectLocalEntry(projectRoot, 'package.json');
			if (manifest.state !== 'file' || manifest.size > 1024 * 1024) return manual;
			range = JSON.parse(readFileSync(manifest.abs, 'utf8'))?.engines?.node;
		}
	} catch {
		return manual;
	}
	if (typeof range !== 'string' || range.length > 256) return manual;
	const alternatives = range.split('||').map((part) => part.trim());
	if (alternatives.length > 16) return manual;
	let matches = false;
	// Validate every alternative, even after a match. A positive-major caret stops at
	// the next major and includes its lower bound.
	for (const part of alternatives) {
		const caret = part.startsWith('^');
		const floor = stableNode(caret ? part.slice(1) : part);
		if (!floor) return manual;
		if (part === target) matches = true;
		if (
			caret &&
			pin[0] === floor[0] &&
			(pin[1] > floor[1] || (pin[1] === floor[1] && pin[2] >= floor[2]))
		)
			matches = true;
	}
	const engines = alternatives.join(' || ');
	if (matches) return { status: 'compatible', target, engines };
	return {
		status: 'incompatible',
		target,
		engines,
		warning: `Excluded .node-version ${target} from the patch. Local package.json engines.node ${engines} excludes this pin.`
	};
}

export function readOrigin(project) {
	const local = inspectLocalEntry(project.realRoot, 'starter-origin.json');
	if (local.state !== 'file')
		throw new UpgradeError(
			`starter-origin.json is missing or not a regular file in project: ${project.realRoot}`
		);
	let parsed;
	try {
		parsed = JSON.parse(readFileSync(local.abs, 'utf8'));
	} catch (error) {
		throw new UpgradeError(`starter-origin.json is not valid JSON: ${error.message}`);
	}
	try {
		return validateOrigin(parsed);
	} catch (error) {
		throw new UpgradeError(error.message);
	}
}

function isRegularEntry(entry) {
	return Boolean(
		entry && entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755')
	);
}

function isSymlinkEntry(entry) {
	return Boolean(entry && entry.mode === '120000');
}

function brandReason(path) {
	if (path === '.github/workflows/ci.yml') return 'generated workflow is profile-specific';
	if (path === 'starter-origin.json') return 'origin metadata is project-specific';
	if (path === 'src/lib/config/app.ts' || path === 'src/lib/config/product.ts')
		return 'product branding/config path';
	if (path === 'assets.config.ts' || path.startsWith('static/brand/')) return 'brand asset path';
	if (path === 'README.md' || path.startsWith('docs/')) return 'documentation/brand path';
	return 'environment example requires manual review';
}

function conflictReason(local) {
	if (local.state === 'missing') return 'changed upstream but missing locally';
	if (local.state === 'symlink') return 'local path is a symlink; symlinks are never followed';
	if (local.state !== 'file') return 'local path is not a regular file';
	return 'locally modified and changed upstream';
}

function classifyEntry(
	path,
	change,
	local,
	localModified,
	matchesTarget,
	sourceEntry,
	targetEntry,
	scope
) {
	const flags = {
		brandPath: isBrandPath(path),
		lockfile: isLockfilePath(path),
		migration: isMigrationPath(path),
		generatedTranslation: isGeneratedTranslationPath(path),
		generatedPath: !scope.full && isReducedGeneratedPath(path)
	};
	let classification;
	let reason;
	if (flags.lockfile) {
		classification = 'lockfile';
		reason = 'lockfile is preserved by products and never auto-merged';
	} else if (flags.brandPath) {
		classification = 'custom';
		reason = brandReason(path);
	} else if (flags.generatedPath) {
		classification = 'custom';
		reason = 'generated per profile/slug; manual review required';
	} else if (flags.migration) {
		classification = 'migration';
		reason = 'backend schema or migration requires manual review';
	} else if (flags.generatedTranslation) {
		classification = 'generated';
		reason = 'locale/translation file must be reviewed or regenerated';
	} else if (localModified) {
		classification = 'conflict';
		reason = conflictReason(local);
	} else if (change === 'added') {
		if (isRegularEntry(targetEntry)) {
			classification = 'new';
			reason = 'added upstream and missing locally';
		} else {
			classification = 'custom';
			reason = 'non-regular upstream file is never auto-applied';
		}
	} else if (change === 'deleted') {
		classification = 'deleted';
		reason =
			local.state === 'missing'
				? 'deleted upstream and already absent locally'
				: 'deleted upstream; local removal is manual';
	} else if (!isRegularEntry(sourceEntry) || !isRegularEntry(targetEntry)) {
		classification = 'custom';
		reason = 'symlink, submodule or non-regular file requires manual review';
	} else {
		classification = 'safe';
		reason = 'upstream changed and local file matches source';
	}
	return {
		path,
		change,
		classification,
		local: local.state,
		localModified,
		matchesTarget,
		patchable: classification === 'safe' || classification === 'new',
		reason,
		...flags
	};
}

export function inspectUpgrade(
	{ project: projectInput, template: templateInput, targetSha },
	options = {}
) {
	const project = validateProjectDir(projectInput);
	const origin = readOrigin(project);
	const template = resolveTemplateCheckout(templateInput);
	const sourceSha = resolveCommit(
		template.root,
		origin.source,
		'Source SHA from starter-origin.json'
	);
	const targetShaResolved = resolveCommit(
		template.root,
		targetSha,
		'Target SHA (--target-sha/--to)'
	);
	const relation = ancestry(template.root, sourceSha, targetShaResolved);
	const scope = scopeForOrigin(origin);
	const sourceTree = listTree(template.root, sourceSha);
	const targetTree = listTree(template.root, targetShaResolved);
	const blobHashes = new Map();
	const requested = new Map();
	const changes = [];
	const changedGeneratorInputs = [];
	const allPaths = new Set([...sourceTree.keys(), ...targetTree.keys()]);
	const entries = [];
	for (const path of [...allPaths].sort()) {
		const sourceEntry = sourceTree.get(path) ?? null;
		const targetEntry = targetTree.get(path) ?? null;
		if (
			sourceEntry &&
			targetEntry &&
			sourceEntry.oid === targetEntry.oid &&
			sourceEntry.mode === targetEntry.mode
		)
			continue;
		if (generatorInputs.includes(path) || (scope.full && path === '.github/visual-approvals.json'))
			changedGeneratorInputs.push(path);
		if (!isPathRelevant(path, scope)) continue;
		const change = !sourceEntry
			? 'added'
			: !targetEntry
				? 'deleted'
				: sourceEntry.type !== targetEntry.type ||
					  isSymlinkEntry(sourceEntry) !== isSymlinkEntry(targetEntry)
					? 'typechange'
					: 'modified';
		const local = inspectLocal(project.realRoot, path);
		changes.push({ path, sourceEntry, targetEntry, change, local });
		if (local.state === 'file') {
			for (const entry of [sourceEntry, targetEntry]) {
				if (entry?.type === 'blob' && entry.size === local.size) requested.set(entry.oid, entry);
			}
		}
	}
	for (const [entry, bytes] of readBlobBatch(template.root, requested.values()))
		blobHashes.set(entry.oid, sha256(bytes));
	for (const { path, sourceEntry, targetEntry, change, local } of changes) {
		let localModified;
		if (sourceEntry) {
			if (change === 'deleted' && local.state === 'missing') localModified = false;
			else
				localModified =
					local.state !== 'file' ? true : local.hash !== blobHashes.get(sourceEntry.oid);
		} else {
			localModified = local.state !== 'missing';
		}
		const matchesTarget = Boolean(
			local.state === 'file' &&
			targetEntry &&
			isRegularEntry(targetEntry) &&
			local.hash === blobHashes.get(targetEntry.oid)
		);
		entries.push(
			classifyEntry(
				path,
				change,
				local,
				localModified,
				matchesTarget,
				sourceEntry,
				targetEntry,
				scope
			)
		);
	}

	const counts = {
		safe: 0,
		custom: 0,
		migration: 0,
		generated: 0,
		new: 0,
		deleted: 0,
		conflict: 0,
		lockfile: 0,
		total: entries.length
	};
	for (const entry of entries) counts[entry.classification] += 1;
	// Keep the structural classification and counts independent of runtime eligibility.
	const nodePin = entries.find((entry) => entry.path === '.node-version' && entry.patchable);
	let nodeCompatibility;
	if (nodePin) {
		const pinEntry = targetTree.get(nodePin.path);
		const target = pinEntry.size <= 64 ? readBlob(template.root, pinEntry.oid) : null;
		nodeCompatibility = checkNodePin(project.realRoot, target);
		const manifest = entries.find((entry) => entry.path === 'package.json' && entry.patchable);
		if (manifest && nodeCompatibility.status === 'compatible') {
			const proposed = checkNodePin(project.realRoot, target, {
				...targetTree.get(manifest.path),
				root: template.root
			});
			if (proposed.status !== 'compatible') {
				nodeCompatibility = {
					...proposed,
					warning:
						'Review .node-version and the proposed package.json engines.node together before applying.'
				};
			}
		}
		nodePin.patchable = nodeCompatibility.status === 'compatible';
		if (manifest && !nodePin.patchable) manifest.patchable = false;
	}
	const patchable = entries.filter((entry) => entry.patchable).map((entry) => entry.path);
	const excluded = entries.filter((entry) => !entry.patchable).map((entry) => entry.path);
	const report = {
		version: 1,
		project: project.root,
		template: template.root,
		origin,
		requestedTargetSha: targetSha,
		sourceSha,
		targetSha: targetShaResolved,
		ancestry: relation,
		scope,
		counts,
		patchable,
		excluded,
		entries
	};
	if (options.warnings && !relation.sourceEqualsTarget && !relation.sourceIsAncestor)
		report.warnings = [
			'Source SHA is not an ancestor of the target SHA; review the tree diff carefully.'
		];
	if (changedGeneratorInputs.length) {
		(report.warnings ??= []).push(
			'Generator inputs changed (' +
				changedGeneratorInputs.join(', ') +
				'). Compare fresh sibling outputs from trusted source and target checkouts using the same profile and slug. Review generated files manually, including CI.'
		);
	}
	if (nodeCompatibility) report.nodeCompatibility = nodeCompatibility;
	if (nodeCompatibility?.warning) (report.warnings ??= []).push(nodeCompatibility.warning);
	return report;
}

export function buildPatch(report) {
	if (report.patchable.length === 0 && report.nodeCompatibility?.warning)
		throw new UpgradeError(report.nodeCompatibility.warning, 1);
	if (report.patchable.length === 0) return Buffer.alloc(0);
	return generatePatch(report.template, report.sourceSha, report.targetSha, report.patchable);
}

function assertNoTraversal(raw, label) {
	if (typeof raw !== 'string' || raw.trim() === '')
		throw new UpgradeError(`${label} requires a path.`);
	if (raw.includes('\0')) throw new UpgradeError(`${label} must not contain NUL bytes.`);
	if (raw.split(/[\\/]/).includes('..'))
		throw new UpgradeError(`${label} must not contain '..' traversal segments.`);
}

function assertOutsideProject(abs, project, label, kind = 'target project') {
	for (const root of [project.root, project.realRoot])
		if (isInside(root, abs)) throw new UpgradeError(`Refusing ${label} inside ${kind}: ${abs}`);
	const stat = lstatSafe(abs);
	if (stat?.isSymbolicLink()) throw new UpgradeError(`Refusing symlink ${label} path: ${abs}`);
	let ancestor = existsSync(abs) ? abs : dirname(abs);
	while (!existsSync(ancestor)) {
		const parent = dirname(ancestor);
		if (parent === ancestor) break;
		ancestor = parent;
	}
	const realAncestor = realpathSync(ancestor);
	const projected = resolve(realAncestor, relative(ancestor, abs));
	for (const root of [project.root, project.realRoot])
		for (const candidate of [realAncestor, projected])
			if (isInside(root, candidate))
				throw new UpgradeError(`Refusing ${label} path that resolves inside ${kind}: ${abs}`);
}

export function validateOutputPath(raw, project, template) {
	assertNoTraversal(raw, '--output');
	if (/[\\/]$/.test(raw)) throw new UpgradeError('--output must be a file path, not a directory.');
	const abs = resolve(raw);
	assertOutsideProject(abs, project, '--output');
	if (template)
		assertOutsideProject(
			abs,
			{ root: template, realRoot: realpathSync(template) },
			'--output',
			'template checkout'
		);
	const stat = lstatSafe(abs);
	if (stat) {
		if (stat.isSymbolicLink()) throw new UpgradeError(`Refusing symlink --output path: ${abs}`);
		if (stat.isDirectory())
			throw new UpgradeError(`--output must be a file path, not a directory: ${abs}`);
		if (stat.nlink > 1) throw new UpgradeError('Refusing a hard-linked --output path.');
		if (!stat.isFile()) throw new UpgradeError(`--output must be a regular file path: ${abs}`);
	}
	return abs;
}

export function validatePatchPath(raw, project) {
	assertNoTraversal(raw, '--patch');
	const abs = resolve(raw);
	assertOutsideProject(abs, project, '--patch');
	const stat = lstatSafe(abs);
	if (!stat) throw new UpgradeError(`Patch file does not exist: ${abs}`);
	if (stat.isSymbolicLink()) throw new UpgradeError(`Refusing symlink --patch path: ${abs}`);
	if (!stat.isFile()) throw new UpgradeError(`Patch path is not a regular file: ${abs}`);
	if (stat.size === 0) throw new UpgradeError(`Patch file is empty: ${abs}`);
	if (stat.size > MAX_PATCH_BYTES)
		throw new UpgradeError(`Patch file exceeds ${MAX_PATCH_BYTES} bytes: ${abs}`);
	const real = realpathSync(abs);
	for (const root of [project.root, project.realRoot])
		if (isInside(root, real))
			throw new UpgradeError(`Refusing --patch inside target project: ${abs}`);
	return abs;
}

export function parsePatchPaths(patchText) {
	if (typeof patchText !== 'string' || patchText.trim() === '')
		throw new UpgradeError('Patch is empty.');
	// Iterate nonempty lines without allocating an array proportional to newline count.
	const lines = patchText.matchAll(/[^\r\n]+/g);
	let inHunk = false;
	const paths = [];
	const seen = new Set();
	let current = null;
	for (const [line] of lines) {
		if (line.startsWith('diff --git ')) {
			inHunk = false;
			const rest = line.slice('diff --git '.length);
			if (!rest.startsWith('a/'))
				throw new UpgradeError('Unsupported patch header (expected a/ and b/ prefixes).');
			// Identical a/ and b/ paths place the delimiter exactly at the midpoint,
			// including names containing spaces or additional " b/" fragments.
			const middle = (rest.length - 1) / 2;
			const found = rest.slice(2, middle);
			if (
				!Number.isInteger(middle) ||
				!rest.startsWith(' b/', middle) ||
				found !== rest.slice(middle + 3)
			)
				throw new UpgradeError('Unsupported patch header (renames or mismatched paths).');
			try {
				validateRepoPath(found);
			} catch (error) {
				throw new UpgradeError(`Unsafe patch path: ${error.message}`);
			}
			if (seen.has(found)) throw new UpgradeError(`Patch touches a path more than once: ${found}`);
			seen.add(found);
			paths.push(found);
			current = found;
			continue;
		}
		if (line.startsWith('@@ ') || line === 'GIT binary patch') inHunk = true;
		if (inHunk) continue;
		if (/^(rename|copy) (from|to) /.test(line))
			throw new UpgradeError('Patch renames and copies are not supported.');
		const mode = /^(new file mode|new mode|deleted file mode|old mode) ([0-7]+)$/.exec(line);
		if (mode && mode[2] !== '100644' && mode[2] !== '100755')
			throw new UpgradeError(`Patch uses unsupported file mode ${mode[2]}.`);
		if (line.startsWith('--- ') || line.startsWith('+++ ')) {
			const value = line.slice(4).split('\t')[0];
			if (value === '/dev/null') continue;
			const prefix = line.startsWith('--- ') ? 'a/' : 'b/';
			if (!value.startsWith(prefix))
				throw new UpgradeError(`Unsupported patch file header: ${line}`);
			const path = value.slice(2);
			try {
				validateRepoPath(path);
			} catch (error) {
				throw new UpgradeError(`Unsafe patch path: ${error.message}`);
			}
			if (!seen.has(path) || current !== path)
				throw new UpgradeError(`Patch header path does not match its diff entry: ${path}`);
		}
	}
	if (paths.length === 0) throw new UpgradeError('Patch has no git diff entries.');
	return paths;
}

export function protectedPathReason(path) {
	if (path === '.git' || path.startsWith('.git/')) return 'git internal path';
	if (isLockfilePath(path)) return 'lockfile';
	if (isBrandPath(path)) return 'custom/brand or generated path';
	if (isMigrationPath(path)) return 'migration or schema path';
	if (isGeneratedTranslationPath(path)) return 'generated translation path';
	if (isExcludedPath(path)) return 'private or excluded path';
	return null;
}

export function assertManifestApplySafe(report) {
	if (report.excluded.length === 0) return;
	if (report.nodeCompatibility?.warning)
		throw new UpgradeError(`Refusing --apply. ${report.nodeCompatibility.warning}`, 1);
	const summary = Object.entries(report.counts)
		.filter(([key]) => key !== 'safe' && key !== 'new' && key !== 'total' && report.counts[key] > 0)
		.map(([key, value]) => `${key}=${value}`)
		.join(', ');
	throw new UpgradeError(
		`Refusing --apply: manifest contains non-patchable upstream changes (${summary}). Review the report and port those files manually; only safe/new changes are auto-applicable.`,
		1
	);
}

export function validatePatchPaths(patchPaths, report, { action }) {
	for (const path of patchPaths) {
		const protectedReason = protectedPathReason(path);
		if (protectedReason)
			throw new UpgradeError(
				`Refusing ${action} of protected path (${protectedReason}): ${path}`,
				1
			);
	}
	const reverse = action === 'reverse-check' || action === 'reverse-apply';
	const allowed = new Set(
		reverse
			? report.entries
					.filter(
						(entry) =>
							['safe', 'new', 'conflict'].includes(entry.classification) &&
							entry.change !== 'deleted' &&
							!protectedPathReason(entry.path)
					)
					.map((entry) => entry.path)
			: report.patchable
	);
	for (const path of patchPaths)
		if (!allowed.has(path))
			throw new UpgradeError(
				`Patch touches a path outside the allowed ${reverse ? 'reversible' : 'safe/new'} set: ${path}`,
				1
			);
	return patchPaths;
}

// Use the same bytes for validation, dry run and apply. Never reopen a reviewed file.
// A reviewed subset is valid only if the exact diff for those paths is reproducible.
export function validatePatch(buffer, report, { action, saved = true }) {
	const paths = parsePatchPaths(buffer.toString('utf8'));
	validatePatchPaths(paths, report, { action });
	if (saved) {
		const expected = generatePatch(report.template, report.sourceSha, report.targetSha, paths);
		if (!buffer.equals(expected))
			throw new UpgradeError(
				'Saved patch differs from the trusted source-to-target diff. Regenerate it and review the changes.',
				1
			);
	}
	return paths;
}

export function readPatchFile(abs) {
	const buffer = readFileSync(abs);
	if (buffer.length === 0) throw new UpgradeError(`Patch file is empty: ${abs}`);
	return buffer;
}

export function writePatchFile(abs, patch) {
	if (!patch || patch.length === 0)
		throw new UpgradeError('No safe or new upstream changes to write into a patch.', 1);
	mkdirSync(dirname(abs), { recursive: true });
	writeFileSync(abs, patch);
}

export function formatMarkdown(report, extra = {}) {
	const lines = [];
	lines.push('# Upgrade inspection');
	lines.push('');
	lines.push(`- Project: \`${report.project}\``);
	lines.push(`- Template checkout: \`${report.template}\``);
	lines.push(
		`- Origin: profile \`${report.origin.profile}\`, slug \`${report.origin.slug}\`, starterVersion \`${report.origin.starterVersion ?? 'unknown'}\`, generator \`${report.origin.generator ?? 'unknown'}\``
	);
	lines.push(`- Source SHA: \`${report.sourceSha}\``);
	lines.push(`- Target SHA: \`${report.targetSha}\``);
	const relation = report.ancestry.sourceEqualsTarget
		? 'source equals target'
		: report.ancestry.sourceIsAncestor
			? `source is an ancestor of target (merge-base \`${report.ancestry.mergeBase}\`)`
			: `source is NOT an ancestor of target (merge-base \`${report.ancestry.mergeBase ?? 'none'}\`)`;
	lines.push(`- Ancestry: ${relation}`);
	lines.push(
		`- Scope: ${report.scope.mode} manifest for profile \`${report.scope.profile}\` (convex=${report.scope.convex}, rust=${report.scope.rust})`
	);
	if (report.warnings?.length)
		for (const warning of report.warnings) lines.push(`- Warning: ${warning}`);
	lines.push('');
	lines.push('## Summary');
	lines.push('');
	lines.push('| Classification | Count |');
	lines.push('| --- | --- |');
	for (const key of [
		'safe',
		'new',
		'custom',
		'migration',
		'generated',
		'deleted',
		'conflict',
		'lockfile',
		'total'
	])
		lines.push(`| ${key} | ${report.counts[key]} |`);
	lines.push('');
	const sections = [
		['safe', 'Safe unmodified files'],
		['new', 'New upstream files missing locally'],
		['conflict', 'Conflicts (local modification + upstream change)'],
		['custom', 'Custom/brand or generated paths (manual review)'],
		['migration', 'Migrations and backend schema (manual review)'],
		['generated', 'Generated translations (manual review)'],
		['deleted', 'Deleted upstream (manual review, never auto-deleted)'],
		['lockfile', 'Lockfiles (never auto-merged)']
	];
	for (const [classification, heading] of sections) {
		const entries = report.entries.filter((entry) => entry.classification === classification);
		if (entries.length === 0) continue;
		lines.push(`## ${heading}`);
		lines.push('');
		for (const entry of entries) {
			const details = [entry.change, entry.reason];
			if (classification === 'safe' || classification === 'new')
				details.push(entry.patchable ? 'patchable' : 'excluded for Node runtime review');
			if (classification === 'custom' && entry.localModified) details.push('locally modified');
			if (entry.matchesTarget) details.push('already matches target');
			lines.push(`- \`${entry.path}\` — ${details.join('; ')}`);
		}
		lines.push('');
	}
	if (report.entries.length === 0 && report.ancestry.sourceEqualsTarget) {
		lines.push('No upstream changes: source and target are the same commit.');
		lines.push('');
	}
	if (extra.lines?.length) {
		lines.push('## Action');
		lines.push('');
		for (const line of extra.lines) lines.push(line);
		lines.push('');
	}
	return lines.join('\n');
}
