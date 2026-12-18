// Synthetic-only backup/restore recovery drill. It creates small fixtures in an OS
// temp directory, never reads environment credentials or production backups, and
// removes the temp directory unless --keep is passed.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, posix, resolve, sep } from 'node:path';

const BACKUP_FORMAT = 'starter-recovery-backup';
const SUPPORTED_SCHEMA_VERSION = 1;
const MANIFEST_FILE = 'manifest.json';
const SCHEMA_MARKER_FILE = 'metadata/schema.json';
const OWNERSHIP_FILE = 'metadata/ownership.json';
const MAX_FILES = 64;
const MAX_FILE_BYTES = 1024 * 1024;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;

const USAGE = [
	'Usage: node scripts/recovery-drill.mjs [--keep] [--help]',
	'',
	'Runs a synthetic backup, validation, restore and negative-test drill in a new',
	'OS temp directory. No credentials, network or production backups are used.',
	'',
	'  --keep   keep the temp directory and print its path for inspection',
	'  --help   show this help'
].join('\n');

let passedChecks = 0;

function ok(message) {
	passedChecks += 1;
	console.log(`PASS ${message}`);
}

function fail(message) {
	throw new Error(message);
}

function isPlainObject(value) {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function matchesFully(pattern, value) {
	const match = pattern.exec(value);
	return match !== null && match.index === 0 && match[0] === value;
}

function sha256(buffer) {
	return createHash('sha256').update(buffer).digest('hex');
}

function hasControlCharacter(value) {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

function isSafeOwnerField(value) {
	return (
		typeof value === 'string' &&
		value.trim().length > 0 &&
		value.length <= 128 &&
		!hasControlCharacter(value)
	);
}

function assertBackupPath(relativePath, context) {
	if (typeof relativePath !== 'string' || relativePath.length === 0)
		fail(`${context} path must be a non-empty relative path.`);
	if (relativePath.length > 200) fail(`${context} path exceeds 200 characters.`);
	if (relativePath.includes('\0')) fail(`${context} path contains a NUL byte.`);
	if (relativePath.includes('\\'))
		fail(`Unsafe ${context} path (backslash not allowed): ${JSON.stringify(relativePath)}.`);
	if (relativePath.startsWith('/') || /^[A-Za-z]:/.test(relativePath))
		fail(
			`Unsafe ${context} path (absolute paths are not allowed): ${JSON.stringify(relativePath)}.`
		);
	const segments = relativePath.split('/');
	if (segments.some((segment) => segment === '' || segment === '.' || segment === '..'))
		fail(
			`Rejected path traversal or non-canonical ${context} path: ${JSON.stringify(relativePath)}.`
		);
	if (posix.normalize(relativePath) !== relativePath)
		fail(`Rejected non-canonical ${context} path: ${JSON.stringify(relativePath)}.`);
}

function resolveInside(root, relativePath) {
	const rootResolved = resolve(root);
	const target = resolve(rootResolved, ...relativePath.split('/'));
	if (target !== rootResolved && !target.startsWith(`${rootResolved}${sep}`))
		fail(`Rejected path outside backup root: ${JSON.stringify(relativePath)}.`);
	return target;
}

function readJson(root, relativePath, label) {
	const target = resolveInside(root, relativePath);
	if (!existsSync(target)) fail(`${label} is missing: expected ${relativePath} in the backup set.`);
	let stat;
	try {
		stat = lstatSync(target);
	} catch (error) {
		fail(`Unable to inspect ${label} at ${relativePath}: ${errorMessage(error)}.`);
	}
	if (stat.isSymbolicLink() || !stat.isFile())
		fail(`${label} must be a regular file: ${relativePath}.`);
	let text;
	try {
		text = readFileSync(target, 'utf8');
	} catch (error) {
		fail(`Unable to read ${label} at ${relativePath}: ${errorMessage(error)}.`);
	}
	try {
		return JSON.parse(text);
	} catch {
		fail(`${label} contains invalid JSON: ${relativePath}.`);
	}
}

function errorMessage(error) {
	return error instanceof Error ? error.message : String(error);
}

function validateManifestFile(root) {
	const manifest = readJson(root, MANIFEST_FILE, 'Backup manifest');
	if (!isPlainObject(manifest)) fail('Backup manifest must be a JSON object.');
	if (manifest.format !== BACKUP_FORMAT)
		fail(
			`Unsupported backup format ${JSON.stringify(manifest.format)} (expected "${BACKUP_FORMAT}").`
		);
	if (manifest.schemaVersion !== SUPPORTED_SCHEMA_VERSION)
		fail(
			`Unsupported schema version ${JSON.stringify(manifest.schemaVersion)} (supported: ${SUPPORTED_SCHEMA_VERSION}).`
		);
	if (typeof manifest.createdAt !== 'string' || manifest.createdAt.length === 0)
		fail('Backup manifest is missing createdAt.');
	if (
		!isPlainObject(manifest.owner) ||
		!isSafeOwnerField(manifest.owner.ownerId) ||
		!isSafeOwnerField(manifest.owner.tenantId)
	)
		fail('Backup manifest is missing valid owner metadata (ownerId and tenantId).');
	if (!Array.isArray(manifest.files) || manifest.files.length === 0)
		fail('Backup manifest must list at least one file.');
	if (manifest.files.length > MAX_FILES)
		fail(`Backup manifest lists too many files (maximum ${MAX_FILES}).`);

	const seen = new Set();
	const entries = manifest.files.map((entry, index) => {
		if (!isPlainObject(entry)) fail(`Backup manifest files[${index}] must be an object.`);
		const context = `manifest files[${index}]`;
		assertBackupPath(entry.path, context);
		if (entry.path === MANIFEST_FILE)
			fail('Backup manifest must not list itself as a backup file.');
		if (seen.has(entry.path))
			fail(`Backup manifest contains a duplicate file path: ${entry.path}.`);
		seen.add(entry.path);
		if (!Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || entry.bytes > MAX_FILE_BYTES)
			fail(`Backup manifest has an invalid byte size for ${entry.path}.`);
		if (typeof entry.sha256 !== 'string' || !matchesFully(SHA256_PATTERN, entry.sha256))
			fail(`Backup manifest has an invalid SHA-256 digest for ${entry.path}.`);
		return { path: entry.path, bytes: entry.bytes, sha256: entry.sha256 };
	});
	return { manifest, entries };
}

function validateSchemaMarkerFile(root, manifest) {
	const marker = readJson(root, SCHEMA_MARKER_FILE, 'Schema version marker');
	if (!isPlainObject(marker)) fail('Schema version marker must be a JSON object.');
	if (marker.format !== BACKUP_FORMAT)
		fail(
			`Schema version marker format mismatch: expected "${BACKUP_FORMAT}", got ${JSON.stringify(marker.format)}.`
		);
	if (marker.schemaVersion !== manifest.schemaVersion)
		fail(
			`Schema version marker mismatch: marker has ${JSON.stringify(marker.schemaVersion)}, manifest has ${JSON.stringify(manifest.schemaVersion)}.`
		);
	if (marker.schemaVersion !== SUPPORTED_SCHEMA_VERSION)
		fail(
			`Unsupported schema version ${JSON.stringify(marker.schemaVersion)} in schema marker (supported: ${SUPPORTED_SCHEMA_VERSION}).`
		);
}

function validateOwnershipFile(root, manifest) {
	const ownership = readJson(root, OWNERSHIP_FILE, 'Ownership metadata');
	if (!isPlainObject(ownership)) fail('Ownership metadata must be a JSON object.');
	if (!isSafeOwnerField(ownership.ownerId)) fail('Ownership metadata is missing a valid ownerId.');
	if (!isSafeOwnerField(ownership.tenantId))
		fail('Ownership metadata is missing a valid tenantId.');
	if (
		ownership.ownerId !== manifest.owner.ownerId ||
		ownership.tenantId !== manifest.owner.tenantId
	)
		fail('Ownership metadata does not match the manifest owner metadata.');
	if (!Array.isArray(ownership.acl) || ownership.acl.length === 0 || ownership.acl.length > 64)
		fail('Ownership metadata must contain a bounded non-empty acl list.');
	for (const [index, grant] of ownership.acl.entries()) {
		if (
			!isPlainObject(grant) ||
			!isSafeOwnerField(grant.principal) ||
			!isSafeOwnerField(grant.role)
		)
			fail(`Ownership metadata acl[${index}] is invalid.`);
	}
}

function validateBackupSet(root) {
	const { manifest, entries } = validateManifestFile(root);
	validateSchemaMarkerFile(root, manifest);
	validateOwnershipFile(root, manifest);
	const files = [];
	let totalBytes = 0;
	for (const entry of entries) {
		const target = resolveInside(root, entry.path);
		let stat;
		try {
			stat = lstatSync(target);
		} catch {
			fail(`Backup file is missing: ${entry.path}.`);
		}
		if (stat.isSymbolicLink() || !stat.isFile())
			fail(`Backup file must be a regular file (symlinks are not allowed): ${entry.path}.`);
		if (stat.size !== entry.bytes)
			fail(
				`Integrity check failed: size mismatch for ${entry.path} (expected ${entry.bytes} bytes, got ${stat.size}).`
			);
		const data = readFileSync(target);
		const digest = sha256(data);
		if (digest !== entry.sha256)
			fail(
				`Integrity check failed: hash mismatch for ${entry.path} (expected ${entry.sha256}, got ${digest}).`
			);
		files.push({ path: entry.path, bytes: entry.bytes, sha256: entry.sha256, data });
		totalBytes += data.length;
	}
	return { manifest, entries, files, totalBytes };
}

function listRelativeFiles(root, prefix = '') {
	const files = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
		if (entry.isDirectory()) files.push(...listRelativeFiles(join(root, entry.name), relative));
		else files.push(relative);
	}
	return files.sort();
}

function restoreBackupSet(sourceRoot, targetRoot) {
	const validated = validateBackupSet(sourceRoot);
	const manifestBytes = readFileSync(resolveInside(sourceRoot, MANIFEST_FILE));
	const targetResolved = resolve(targetRoot);

	if (existsSync(targetResolved)) {
		const stat = lstatSync(targetResolved);
		if (stat.isSymbolicLink() || !stat.isDirectory())
			fail(`Restore target is not a directory: ${targetRoot}.`);
		const existing = readdirSync(targetResolved);
		if (existing.length > 0)
			fail(
				`Restore target is not empty; refusing to overwrite existing files: ${existing.slice(0, 3).join(', ')}.`
			);
	} else {
		mkdirSync(targetResolved, { recursive: true, mode: 0o700 });
	}

	try {
		writeFileSync(join(targetResolved, MANIFEST_FILE), manifestBytes, {
			flag: 'wx',
			mode: 0o600
		});
	} catch (error) {
		if (error && error.code === 'EEXIST')
			fail(`Refusing to overwrite existing file during restore: ${MANIFEST_FILE}.`);
		throw error;
	}

	for (const file of validated.files) {
		const target = resolveInside(targetResolved, file.path);
		mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
		try {
			writeFileSync(target, file.data, { flag: 'wx', mode: 0o600 });
		} catch (error) {
			if (error && error.code === 'EEXIST')
				fail(`Refusing to overwrite existing file during restore: ${file.path}.`);
			throw error;
		}
	}

	const restored = validateBackupSet(targetResolved);
	for (const [index, file] of validated.files.entries()) {
		const restoredFile = restored.files[index];
		if (!restoredFile || restoredFile.path !== file.path)
			fail(`Restored manifest entries do not match the backup: ${file.path}.`);
		if (Buffer.compare(restoredFile.data, file.data) !== 0)
			fail(`Restored file is not byte-for-byte identical: ${file.path}.`);
		if (file.path.endsWith('.json')) {
			const sourceJson = JSON.parse(file.data.toString('utf8'));
			const restoredJson = JSON.parse(restoredFile.data.toString('utf8'));
			try {
				assert.deepEqual(restoredJson, sourceJson);
			} catch {
				fail(`Restored JSON data differs from the backup: ${file.path}.`);
			}
		}
	}
	const restoredManifest = readFileSync(resolveInside(targetResolved, MANIFEST_FILE));
	if (Buffer.compare(restoredManifest, manifestBytes) !== 0)
		fail('Restored manifest is not byte-for-byte identical.');

	const expectedPaths = [MANIFEST_FILE, ...validated.files.map((file) => file.path)].sort();
	const actualPaths = listRelativeFiles(targetResolved);
	try {
		assert.deepEqual(actualPaths, expectedPaths);
	} catch {
		fail(
			`Restored file list differs from the backup (expected: ${expectedPaths.join(', ')}; got: ${actualPaths.join(', ')}).`
		);
	}

	if (
		restored.manifest.owner.ownerId !== validated.manifest.owner.ownerId ||
		restored.manifest.owner.tenantId !== validated.manifest.owner.tenantId
	)
		fail('Restored ownership metadata was not preserved.');

	return {
		files: validated.files.length,
		bytes: validated.totalBytes,
		schemaVersion: restored.manifest.schemaVersion,
		owner: restored.manifest.owner
	};
}

function createSyntheticBackup(root) {
	const owner = { ownerId: 'synthetic-owner-0001', tenantId: 'synthetic-tenant-0001' };
	const schemaMarker = {
		format: BACKUP_FORMAT,
		schemaVersion: SUPPORTED_SCHEMA_VERSION,
		backupId: 'synthetic-drill-0001'
	};
	const ownership = {
		ownerId: owner.ownerId,
		tenantId: owner.tenantId,
		acl: [{ principal: owner.ownerId, role: 'owner' }]
	};
	const notes = [
		{ id: 'note-0001', body: 'synthetic recovery drill note one', updatedAt: 1767225600000 },
		{ id: 'note-0002', body: 'synthetic recovery drill note two', updatedAt: 1767225601000 }
	];
	const settings = { theme: 'system', locale: 'en', synthetic: true };
	const payload = Buffer.concat([
		Buffer.from('starter-recovery-drill-synthetic-binary:', 'utf8'),
		Buffer.from(Array.from({ length: 256 }, (_, index) => index))
	]);
	const rawFiles = [
		[SCHEMA_MARKER_FILE, Buffer.from(`${JSON.stringify(schemaMarker, null, '\t')}\n`)],
		[OWNERSHIP_FILE, Buffer.from(`${JSON.stringify(ownership, null, '\t')}\n`)],
		['data/notes.json', Buffer.from(`${JSON.stringify(notes, null, '\t')}\n`)],
		['data/settings.json', Buffer.from(`${JSON.stringify(settings, null, '\t')}\n`)],
		['data/payload.bin', payload]
	];

	mkdirSync(root, { recursive: true, mode: 0o700 });
	const entries = [];
	for (const [relativePath, buffer] of rawFiles) {
		assertBackupPath(relativePath, 'synthetic file');
		const target = resolveInside(root, relativePath);
		mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
		writeFileSync(target, buffer, { mode: 0o600 });
		entries.push({ path: relativePath, bytes: buffer.length, sha256: sha256(buffer) });
	}
	const manifest = {
		format: BACKUP_FORMAT,
		schemaVersion: SUPPORTED_SCHEMA_VERSION,
		createdAt: '2026-01-01T00:00:00.000Z',
		owner,
		files: entries
	};
	writeFileSync(join(root, MANIFEST_FILE), `${JSON.stringify(manifest, null, '\t')}\n`, {
		mode: 0o600
	});
	return manifest;
}

function cloneBackup(root, name) {
	const target = join(root, `case-${name}`);
	cpSync(join(root, 'backup'), target, { recursive: true });
	return target;
}

function rehashManifestEntry(backupDir, relativePath) {
	const manifestPath = join(backupDir, MANIFEST_FILE);
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	const data = readFileSync(resolveInside(backupDir, relativePath));
	const entry = manifest.files.find((candidate) => candidate.path === relativePath);
	assert.ok(entry, `fixture manifest must contain ${relativePath}`);
	entry.bytes = data.length;
	entry.sha256 = sha256(data);
	writeFileSync(manifestPath, `${JSON.stringify(manifest, null, '\t')}\n`);
}

function expectFailure(label, pattern, callback) {
	let caught;
	try {
		callback();
	} catch (error) {
		caught = error;
	}
	if (!caught) fail(`Negative check "${label}" unexpectedly succeeded.`);
	const message = errorMessage(caught);
	if (!pattern.test(message))
		fail(`Negative check "${label}" failed with an unexpected message: ${message}`);
	ok(`negative: ${label}: ${message}`);
}

function runNegativeChecks(root, validBackupDir) {
	const corrupted = cloneBackup(root, 'corrupted-bytes');
	const payloadPath = join(corrupted, 'data', 'payload.bin');
	const payload = readFileSync(payloadPath);
	payload[0] ^= 0xff;
	writeFileSync(payloadPath, payload);
	const corruptedTarget = join(root, 'restore-corrupted');
	expectFailure(
		'corrupted bytes/hash mismatch rejected',
		/hash mismatch for data\/payload\.bin/,
		() => restoreBackupSet(corrupted, corruptedTarget)
	);
	assert.equal(existsSync(corruptedTarget), false, 'corrupted restore must not create target');
	ok('corrupted restore left no target directory behind');

	const missingManifest = cloneBackup(root, 'missing-manifest');
	rmSync(join(missingManifest, MANIFEST_FILE));
	expectFailure('missing manifest rejected', /backup manifest is missing/i, () =>
		validateBackupSet(missingManifest)
	);

	const missingOwnership = cloneBackup(root, 'missing-ownership');
	rmSync(join(missingOwnership, OWNERSHIP_FILE));
	expectFailure('missing ownership metadata rejected', /ownership metadata is missing/i, () =>
		validateBackupSet(missingOwnership)
	);

	const missingFile = cloneBackup(root, 'missing-file');
	rmSync(join(missingFile, 'data', 'settings.json'));
	expectFailure(
		'missing backup file rejected',
		/backup file is missing: data\/settings\.json/i,
		() => validateBackupSet(missingFile)
	);

	const wrongSchema = cloneBackup(root, 'wrong-schema');
	const wrongManifestPath = join(wrongSchema, MANIFEST_FILE);
	const wrongManifest = JSON.parse(readFileSync(wrongManifestPath, 'utf8'));
	wrongManifest.schemaVersion = 99;
	writeFileSync(wrongManifestPath, `${JSON.stringify(wrongManifest, null, '\t')}\n`);
	expectFailure('wrong schema version rejected', /unsupported schema version 99/i, () =>
		validateBackupSet(wrongSchema)
	);

	const markerMismatch = cloneBackup(root, 'marker-mismatch');
	const markerPath = join(markerMismatch, SCHEMA_MARKER_FILE);
	const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
	marker.schemaVersion = 2;
	writeFileSync(markerPath, `${JSON.stringify(marker, null, '\t')}\n`);
	rehashManifestEntry(markerMismatch, SCHEMA_MARKER_FILE);
	expectFailure('schema marker mismatch rejected', /schema version marker mismatch/i, () =>
		validateBackupSet(markerMismatch)
	);

	const ownershipMismatch = cloneBackup(root, 'ownership-mismatch');
	const ownershipPath = join(ownershipMismatch, OWNERSHIP_FILE);
	const ownership = JSON.parse(readFileSync(ownershipPath, 'utf8'));
	ownership.ownerId = 'synthetic-owner-other';
	writeFileSync(ownershipPath, `${JSON.stringify(ownership, null, '\t')}\n`);
	rehashManifestEntry(ownershipMismatch, OWNERSHIP_FILE);
	expectFailure('ownership metadata mismatch rejected', /ownership metadata does not match/i, () =>
		validateBackupSet(ownershipMismatch)
	);

	const traversalPaths = [
		'../escape.txt',
		'/absolute.txt',
		'data/../../escape.txt',
		'data\\..\\escape.txt'
	];
	for (const [index, badPath] of traversalPaths.entries()) {
		const traversal = cloneBackup(root, `traversal-${index}`);
		const traversalManifestPath = join(traversal, MANIFEST_FILE);
		const traversalManifest = JSON.parse(readFileSync(traversalManifestPath, 'utf8'));
		traversalManifest.files.push({
			path: badPath,
			bytes: 0,
			sha256: '0'.repeat(64)
		});
		writeFileSync(traversalManifestPath, `${JSON.stringify(traversalManifest, null, '\t')}\n`);
		const traversalTarget = join(root, `restore-traversal-${index}`);
		expectFailure(
			`path traversal entry ${JSON.stringify(badPath)} rejected`,
			/(?:path traversal|unsafe|absolute|non-canonical).*path/i,
			() => restoreBackupSet(traversal, traversalTarget)
		);
		assert.equal(
			existsSync(traversalTarget),
			false,
			'traversal restore must not create a target directory'
		);
	}
	assert.equal(existsSync(join(root, 'escape.txt')), false, 'traversal must not write escape file');
	ok('path traversal entries were rejected before any restore write');

	const overwriteTarget = join(root, 'restore-overwrite');
	mkdirSync(join(overwriteTarget, 'data'), { recursive: true, mode: 0o700 });
	writeFileSync(join(overwriteTarget, 'data', 'notes.json'), 'keep-me\n');
	expectFailure(
		'restore refuses non-empty target (overwrite safety)',
		/restore target is not empty|refusing to overwrite/i,
		() => restoreBackupSet(validBackupDir, overwriteTarget)
	);
	assert.equal(
		readFileSync(join(overwriteTarget, 'data', 'notes.json'), 'utf8'),
		'keep-me\n',
		'existing target file must remain unchanged'
	);
	assert.equal(existsSync(join(overwriteTarget, MANIFEST_FILE)), false);
	assert.deepEqual(
		listRelativeFiles(overwriteTarget),
		['data/notes.json'],
		'failed overwrite restore must not add files'
	);
	ok('overwrite attempt left the existing target file and tree unchanged');

	const secondRestoreTarget = join(root, 'restored');
	const notesBefore = readFileSync(join(secondRestoreTarget, 'data', 'notes.json'));
	expectFailure(
		'second restore into populated target rejected',
		/restore target is not empty|refusing to overwrite/i,
		() => restoreBackupSet(validBackupDir, secondRestoreTarget)
	);
	assert.ok(
		Buffer.compare(notesBefore, readFileSync(join(secondRestoreTarget, 'data', 'notes.json'))) ===
			0,
		'second restore must preserve restored files'
	);
	ok('second restore into populated target preserved existing restored files');
}

function runDrill(args) {
	const root = mkdtempSync(join(tmpdir(), 'starter-recovery-drill-'));
	let exitCode = 0;
	try {
		console.log(`[recovery-drill] synthetic temp root: ${root}`);
		const backupDir = join(root, 'backup');
		const restoredDir = join(root, 'restored');
		const manifest = createSyntheticBackup(backupDir);
		ok(
			`created synthetic backup set (schema v${manifest.schemaVersion}, ${manifest.files.length} files)`
		);
		const validated = validateBackupSet(backupDir);
		ok(
			`validated manifest, schema marker, ownership metadata and ${validated.files.length} integrity hashes`
		);
		const restored = restoreBackupSet(backupDir, restoredDir);
		ok(
			`restored to isolated target with byte-for-byte/JSON integrity (${restored.files} files, ${restored.bytes} bytes)`
		);
		const restoredOwnership = JSON.parse(readFileSync(join(restoredDir, OWNERSHIP_FILE), 'utf8'));
		assert.equal(restoredOwnership.ownerId, manifest.owner.ownerId);
		assert.equal(restoredOwnership.tenantId, manifest.owner.tenantId);
		assert.equal(restored.schemaVersion, manifest.schemaVersion);
		ok('ownership metadata and schema version preserved after restore');
		runNegativeChecks(root, backupDir);
		console.log(`[recovery-drill] PASS (${passedChecks} checks)`);
	} catch (error) {
		exitCode = 1;
		console.error(`[recovery-drill] FAIL: ${errorMessage(error)}`);
	} finally {
		if (args.keep) console.log(`[recovery-drill] kept synthetic artifacts: ${root}`);
		else rmSync(root, { recursive: true, force: true });
	}
	return exitCode;
}

function parseArgs(argv) {
	const parsed = { keep: false, help: false };
	for (const arg of argv) {
		if (arg === '--keep') parsed.keep = true;
		else if (arg === '--help' || arg === '-h') parsed.help = true;
		else throw new Error(`Unknown option: ${arg}. Run with --help for usage.`);
	}
	return parsed;
}

try {
	const args = parseArgs(process.argv.slice(2));
	if (args.help) console.log(USAGE);
	else process.exitCode = runDrill(args);
} catch (error) {
	console.error(`[recovery-drill] FAIL: ${errorMessage(error)}`);
	process.exitCode = 1;
}
