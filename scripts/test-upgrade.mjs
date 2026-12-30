import { parsePatchPaths } from './upgrade-lib.mjs';
import { readBlobs } from './git-blobs.mjs';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	readlinkSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { exampleEnvs } from './example-envs.mjs';

const cliPath = resolve(fileURLToPath(new URL('./upgrade.mjs', import.meta.url)));
const root = mkdtempSync(join(tmpdir(), 'starter-upgrade-'));
const gitEnv = {
	...process.env,
	// TMPDIR may be inside another checkout. Only discover Git roots in this fixture.
	GIT_CEILING_DIRECTORIES: root,
	GIT_CONFIG_GLOBAL: devNull,
	GIT_CONFIG_NOSYSTEM: '1',
	GIT_TERMINAL_PROMPT: '0'
};

function sha256(data) {
	return createHash('sha256').update(data).digest('hex');
}

function writeFile(base, relPath, content) {
	const target = join(base, relPath);
	mkdirSync(dirname(target), { recursive: true });
	writeFileSync(target, content);
}

function git(cwd, ...args) {
	return execFileSync(
		'git',
		['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args],
		{ cwd, env: gitEnv, encoding: 'utf8' }
	).trim();
}

function commitAll(repo, message) {
	git(repo, 'add', '-A');
	git(repo, 'commit', '--quiet', '-m', message);
	return git(repo, 'rev-parse', 'HEAD');
}

function snapshot(directory) {
	const result = {};
	function walk(current, base) {
		for (const name of readdirSync(current).sort()) {
			const full = join(current, name);
			const rel = base ? base + '/' + name : name;
			const stat = lstatSync(full);
			if (stat.isSymbolicLink()) result[rel] = 'symlink:' + readlinkSync(full);
			else if (stat.isDirectory()) walk(full, rel);
			else if (stat.isFile()) result[rel] = 'file:' + sha256(readFileSync(full));
			else result[rel] = 'other';
		}
	}
	walk(directory, '');
	return result;
}

function runCli(args) {
	return spawnSync(process.execPath, [cliPath, ...args], {
		encoding: 'utf8',
		env: { ...process.env, ...gitEnv },
		timeout: 30_000
	});
}

function runJson(args) {
	const result = runCli([...args, '--json']);
	let data;
	try {
		data = JSON.parse(result.stdout);
	} catch {
		throw new Error(
			`Expected JSON stdout for args ${args.join(' ')} (status ${result.status}).\nstdout: ${result.stdout}\nstderr: ${result.stderr}`
		);
	}
	return { ...result, data };
}

function byPath(report) {
	return new Map(report.entries.map((entry) => [entry.path, entry]));
}

function expectFailure(result, pattern) {
	assert.notEqual(result.status, 0, `Expected failure, got status 0.\nstdout: ${result.stdout}`);
	if (pattern) assert.match(result.stderr, pattern);
}

function createOrigin(source, profile, installed, extra = {}) {
	return {
		source,
		starterVersion: '1.0.0',
		generator: 3,
		profile,
		slug: 'fixture-app',
		installed,
		lastMigration: null,
		...extra
	};
}

function createMainTemplate() {
	const repo = join(root, 'template-main');
	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '--quiet');
	git(repo, 'remote', 'add', 'origin', 'https://127.0.0.1:9/never.git');
	const sourceFiles = {
		LICENSE: 'MIT\n',
		'.gitignore': 'node_modules\n',
		'.node-version': '24\n',
		'src/app.html': '<html>source</html>\n',
		'src/app.d.ts': 'export {};\n',
		'src/hooks.server.ts': 'export const handle = "source";\n',
		'src/lib/server/security-headers.ts': 'export const csp = "source";\n',
		'src/lib/server/observability/index.ts': 'export const events = "source";\n',
		'src/lib/version.ts': 'export const version = "source";\n',
		'src/routes/api/csp-report/+server.ts': 'export const POST = "source";\n',
		'AGENTS.md': '# source agents\n',
		'docs/code-map.md': '# source code map\n',
		'adapters.js': 'export default "source";\n',
		'tsconfig.json': '{"source":true}\n',
		'cloudflare.config.ts': 'export default { worker: "source" };\n',
		'version.json': '{"version":"0.1.0"}\n',
		'src/lib/helper.ts': 'export const helper = 1;\n',
		'src/lib/config/app.ts': 'export const appConfig = { name: "source" };\n',
		'src/lib/config/metadata.ts': 'export const metadata = 1;\n',
		'assets.config.ts': 'export default "assets-source";\n',
		'README.md': '# source readme\n',
		'docs/guide.md': '# source guide\n',
		'src/routes/+page.svelte': '<h1>source</h1>\n',
		'src/lib/conflict.ts': 'export const conflict = "source";\n',
		'src/lib/deleted.ts': 'export const deleted = true;\n',
		'src/locales/en.json': '{"hello":"source"}\n',
		'src/convex/schema.ts': 'export default { schema: 1 };\n',
		'src/convex/starter.ts': 'export const starter = 1;\n',
		'backend/src/api.rs': 'pub fn api() { source(); }\n',
		'backend/src/schema.rs': 'pub struct SchemaSource;\n',
		'backend/Cargo.lock': 'version = 1\n',
		'bun.lock': 'lock = "source"\n',
		'package.json': '{"name":"source"}\n',
		'src/env.ts': 'export const env = "source";\n',
		'.github/workflows/ci.yml': 'name: source\n',
		'.github/other.yml': 'name: other-source\n',
		'.env.local': 'SECRET=source\n',
		'.mso/state.json': '{"source":true}\n',
		'.agent/state.json': '{"source":true}\n',
		'.env.example': 'EXAMPLE=source\n'
	};
	for (const [path, content] of Object.entries(sourceFiles)) writeFile(repo, path, content);
	const source = commitAll(repo, 'source baseline');

	writeFile(repo, 'src/hooks.server.ts', 'export const handle = "target";\n');
	writeFile(repo, 'src/lib/server/observability/index.ts', 'export const events = "target";\n');
	writeFile(repo, 'src/lib/version.ts', 'export const version = "target";\n');
	writeFile(repo, 'src/routes/api/csp-report/+server.ts', 'export const POST = "target";\n');
	writeFile(repo, 'AGENTS.md', '# target agents\n');
	writeFile(repo, 'docs/code-map.md', '# target code map\n');
	writeFile(repo, 'src/lib/helper.ts', 'export const helper = 2;\n');
	writeFile(repo, 'src/lib/config/app.ts', 'export const appConfig = { name: "target" };\n');
	writeFile(repo, 'assets.config.ts', 'export default "assets-target";\n');
	writeFile(repo, 'README.md', '# target readme\n');
	writeFile(repo, 'docs/guide.md', '# target guide\n');
	writeFile(repo, 'src/routes/+page.svelte', '<h1>target</h1>\n');
	writeFile(repo, 'src/lib/conflict.ts', 'export const conflict = "target";\n');
	rmSync(join(repo, 'src/lib/deleted.ts'));
	writeFile(repo, 'src/lib/new.ts', 'export const fresh = true;\n');
	writeFile(repo, 'src/locales/en.json', '{"hello":"target"}\n');
	writeFile(repo, 'src/convex/schema.ts', 'export default { schema: 2 };\n');
	writeFile(repo, 'src/convex/migrations/001.ts', 'export const migration = 1;\n');
	writeFile(repo, 'src/convex/starter.ts', 'export const starter = 2;\n');
	writeFile(repo, 'backend/src/api.rs', 'pub fn api() { target(); }\n');
	writeFile(repo, 'backend/src/schema.rs', 'pub struct SchemaTarget;\n');
	writeFile(repo, 'backend/Cargo.lock', 'version = 2\n');
	writeFile(repo, 'bun.lock', 'lock = "target"\n');
	writeFile(repo, 'package.json', '{"name":"target"}\n');
	writeFile(repo, 'src/env.ts', 'export const env = "target";\n');
	writeFile(repo, '.github/workflows/ci.yml', 'name: target\n');
	writeFile(repo, '.github/other.yml', 'name: other-target\n');
	writeFile(repo, '.env.local', 'SECRET=target\n');
	writeFile(repo, '.mso/state.json', '{"target":true}\n');
	writeFile(repo, '.agent/state.json', '{"target":true}\n');
	for (const path of exampleEnvs) writeFile(repo, path, 'EXAMPLE=target\n');
	for (const path of ['nested/.env.example', '.dev.vars.local', '.env.private/bun.lock'])
		writeFile(repo, path, 'PRIVATE_FIXTURE=excluded\n');
	const target = commitAll(repo, 'target baseline');
	return { repo, source, target, sourceFiles };
}

function createProjectFromFiles(directory, files, origin, { overrides = {}, extra = {} } = {}) {
	mkdirSync(directory, { recursive: true });
	for (const [path, content] of Object.entries(files)) writeFile(directory, path, content);
	for (const [path, content] of Object.entries(overrides)) writeFile(directory, path, content);
	for (const [path, content] of Object.entries(extra)) writeFile(directory, path, content);
	writeFile(directory, 'starter-origin.json', JSON.stringify(origin, null, 2) + '\n');
	return directory;
}

function pick(sourceFiles, paths) {
	return Object.fromEntries(paths.map((path) => [path, sourceFiles[path]]));
}

function createSafeTemplate() {
	const repo = join(root, 'template-safe');
	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '--quiet');
	git(repo, 'remote', 'add', 'origin', 'https://127.0.0.1:9/never.git');
	const sourceFiles = {
		LICENSE: 'MIT\n',
		'src/hooks.server.ts': 'export const handle = "source";\n',
		'src/app.html': '<html>source</html>\n',
		'src/lib/custom-only.ts': 'export const custom = "source";\n',
		'src/lib/keep.ts': 'export const keep = "source";\n',
		'bun.lock': 'lock = "source"\n'
	};
	for (const [path, content] of Object.entries(sourceFiles)) writeFile(repo, path, content);
	const source = commitAll(repo, 'safe source');
	writeFile(repo, 'src/hooks.server.ts', 'export const handle = "target";\n');
	writeFile(repo, 'src/lib/new-safe.ts', 'export const fresh = true;\n');
	const target = commitAll(repo, 'safe target');
	return { repo, source, target, sourceFiles };
}

function createDivergedTemplate() {
	const repo = join(root, 'template-diverged');
	mkdirSync(repo, { recursive: true });
	git(repo, 'init', '--quiet');
	writeFile(repo, 'LICENSE', 'MIT\n');
	writeFile(repo, 'src/hooks.server.ts', 'base\n');
	const base = commitAll(repo, 'base');
	const mainBranch = git(repo, 'symbolic-ref', '--short', 'HEAD');
	writeFile(repo, 'src/hooks.server.ts', 'source\n');
	const source = commitAll(repo, 'source branch');
	git(repo, 'checkout', '--quiet', '-b', 'other', base);
	writeFile(repo, 'src/hooks.server.ts', 'target\n');
	writeFile(repo, 'src/lib/other.ts', 'other\n');
	const target = commitAll(repo, 'other branch');
	git(repo, 'checkout', '--quiet', mainBranch);
	return { repo, source, target, base };
}

const passed = [];
function test(name, fn) {
	try {
		fn();
		passed.push(name);
		console.log(`ok ${passed.length} - ${name}`);
	} catch (error) {
		console.error(`not ok ${passed.length + 1} - ${name}`);
		console.error(error);
		process.exitCode = 1;
	}
}

try {
	const main = createMainTemplate();
	const mainDemo = join(root, 'project-demo');
	createProjectFromFiles(
		mainDemo,
		main.sourceFiles,
		createOrigin(main.source, 'demo', {
			convex: true,
			storage: false,
			analytics: true,
			rust: true,
			demo: true
		}),
		{
			overrides: {
				'src/lib/conflict.ts': 'export const conflict = "local product";\n',
				'src/lib/config/app.ts': 'export const appConfig = { name: "local brand" };\n',
				'.env.local': 'SECRET=local-product\n'
			},
			extra: {
				'src/lib/custom-only.ts': 'export const product = true;\n',
				'.env': 'PRIVATE_LOCAL=1\n'
			}
		}
	);

	test('inspect classifies every category read-only for a demo project without its own git repo', () => {
		const before = snapshot(mainDemo);
		assert.equal(existsSync(join(mainDemo, '.git')), false);
		const result = runJson([
			'inspect',
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.target
		]);
		assert.equal(result.status, 0, result.stderr);
		const report = result.data;
		assert.equal(report.sourceSha, main.source);
		assert.equal(report.targetSha, main.target);
		assert.equal(report.ancestry.sourceIsAncestor, true);
		assert.equal(report.ancestry.sourceEqualsTarget, false);
		assert.equal(report.scope.mode, 'full');
		assert.equal(report.counts.total, report.entries.length);
		const entries = byPath(report);
		for (const path of [
			'src/hooks.server.ts',
			'src/lib/server/observability/index.ts',
			'src/lib/version.ts',
			'src/routes/api/csp-report/+server.ts',
			'src/lib/helper.ts',
			'src/routes/+page.svelte',
			'package.json',
			'src/env.ts',
			'src/convex/starter.ts',
			'backend/src/api.rs'
		]) {
			assert.equal(entries.get(path)?.classification, 'safe', path);
			assert.equal(entries.get(path)?.localModified, false, path);
			assert.equal(entries.get(path)?.patchable, true, path);
		}
		for (const path of [
			'src/lib/config/app.ts',
			'assets.config.ts',
			'README.md',
			'AGENTS.md',
			'docs/guide.md',
			'docs/code-map.md',
			'.github/workflows/ci.yml',
			...exampleEnvs
		]) {
			assert.equal(entries.get(path)?.classification, 'custom', path);
			assert.equal(entries.get(path)?.patchable, false, path);
		}
		assert.equal(entries.get('src/lib/config/app.ts')?.localModified, true);
		for (const path of [
			'src/convex/schema.ts',
			'src/convex/migrations/001.ts',
			'backend/src/schema.rs'
		])
			assert.equal(entries.get(path)?.classification, 'migration', path);
		assert.equal(entries.get('src/locales/en.json')?.classification, 'generated');
		assert.equal(entries.get('src/lib/new.ts')?.classification, 'new');
		assert.equal(entries.get('src/lib/new.ts')?.patchable, true);
		assert.equal(entries.get('src/lib/deleted.ts')?.classification, 'deleted');
		assert.equal(entries.get('src/lib/conflict.ts')?.classification, 'conflict');
		assert.equal(entries.get('src/lib/conflict.ts')?.localModified, true);
		assert.equal(entries.get('src/lib/conflict.ts')?.patchable, false);
		for (const path of ['bun.lock', 'backend/Cargo.lock'])
			assert.equal(entries.get(path)?.classification, 'lockfile', path);
		for (const path of [
			'.github/other.yml',
			'nested/.env.example',
			'.dev.vars.local',
			'.env.private/bun.lock',
			'.env.local',
			'.mso/state.json',
			'.agent/state.json',
			'.env'
		])
			assert.equal(entries.has(path), false, `${path} must be excluded from scope`);
		assert.deepEqual(
			report.patchable.sort(),
			report.entries
				.filter((entry) => entry.classification === 'safe' || entry.classification === 'new')
				.map((entry) => entry.path)
				.sort()
		);
		assert.deepEqual(snapshot(mainDemo), before, 'inspect must not modify the project');
	});

	test('inspect markdown output and --fail-on-conflicts exit code', () => {
		const markdown = runCli(['--project', mainDemo, '--template', main.repo, '--to', main.target]);
		assert.equal(markdown.status, 0, markdown.stderr);
		assert.match(markdown.stdout, /# Upgrade inspection/);
		assert.match(markdown.stdout, /Conflicts/);
		const failing = runCli([
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.target,
			'--fail-on-conflicts',
			'--json'
		]);
		assert.equal(failing.status, 1, failing.stderr);
		assert.equal(JSON.parse(failing.stdout).counts.conflict, 1);
	});

	const mainSite = join(root, 'project-site');
	createProjectFromFiles(
		mainSite,
		pick(main.sourceFiles, [
			'LICENSE',
			'.gitignore',
			'.node-version',
			'src/app.html',
			'src/app.d.ts',
			'src/hooks.server.ts',
			'src/lib/server/security-headers.ts',
			'src/lib/server/observability/index.ts',
			'src/lib/version.ts',
			'src/routes/api/csp-report/+server.ts',
			'AGENTS.md',
			'docs/code-map.md',
			'adapters.js',
			'tsconfig.json',
			'cloudflare.config.ts',
			'version.json',
			'bun.lock',
			'.github/workflows/ci.yml'
		]),
		createOrigin(main.source, 'site', {
			convex: false,
			storage: false,
			analytics: false,
			rust: false,
			demo: false
		}),
		{
			overrides: {
				'package.json': '{"name":"site-fixture"}\n',
				'src/env.ts': 'export const env = "site-fixture";\n',
				'src/lib/config/app.ts': 'export const appConfig = { name: "site-fixture" };\n',
				'src/routes/+page.svelte': '<h1>site-fixture</h1>\n',
				'README.md': '# site-fixture\n'
			}
		}
	);

	test('reduced site scope excludes demo, convex, rust, docs and asset paths', () => {
		const result = runJson([
			'--project',
			mainSite,
			'--template',
			main.repo,
			'--target-sha',
			main.target
		]);
		assert.equal(result.status, 0, result.stderr);
		const report = result.data;
		const entries = byPath(report);
		assert.equal(report.scope.mode, 'reduced');
		assert.deepEqual([...entries.keys()].sort(), [
			'.env.example',
			'.github/workflows/ci.yml',
			'AGENTS.md',
			'README.md',
			'bun.lock',
			'docs/code-map.md',
			'package.json',
			'src/env.ts',
			'src/hooks.server.ts',
			'src/lib/config/app.ts',
			'src/lib/server/observability/index.ts',
			'src/lib/version.ts',
			'src/routes/+page.svelte',
			'src/routes/api/csp-report/+server.ts'
		]);
		assert.equal(entries.get('.env.example')?.classification, 'custom');
		assert.equal(entries.get('.env.example')?.generatedPath, true);
		assert.equal(entries.get('.env.example')?.patchable, false);
		assert.equal(entries.get('src/hooks.server.ts')?.classification, 'custom');
		assert.equal(entries.get('src/lib/version.ts')?.classification, 'safe');
		assert.equal(entries.get('src/lib/server/observability/index.ts')?.classification, 'safe');
		assert.equal(entries.get('src/routes/api/csp-report/+server.ts')?.classification, 'safe');
		assert.equal(entries.get('bun.lock')?.classification, 'lockfile');
		assert.equal(entries.get('src/lib/config/app.ts')?.classification, 'custom');
		assert.equal(entries.get('package.json')?.classification, 'custom');
		assert.equal(entries.get('package.json')?.generatedPath, true);
		assert.equal(entries.get('README.md')?.classification, 'custom');
		assert.equal(entries.get('src/lib/helper.ts'), undefined);
		assert.equal(entries.get('src/convex/schema.ts'), undefined);
		assert.equal(entries.get('backend/src/api.rs'), undefined);
		assert.equal(entries.get('assets.config.ts'), undefined);
		assert.equal(report.counts.conflict, 0);
		const clean = runCli([
			'--project',
			mainSite,
			'--template',
			main.repo,
			'--target-sha',
			main.target,
			'--fail-on-conflicts'
		]);
		assert.equal(clean.status, 0, clean.stderr);
	});

	const mainData = join(root, 'project-data');
	createProjectFromFiles(
		mainData,
		pick(main.sourceFiles, [
			'LICENSE',
			'src/hooks.server.ts',
			'src/convex/schema.ts',
			'src/convex/starter.ts',
			'bun.lock'
		]),
		createOrigin(main.source, 'data', {
			convex: true,
			storage: false,
			analytics: false,
			rust: false,
			demo: false
		}),
		{ overrides: { 'package.json': '{"name":"data-fixture"}\n' } }
	);

	test('data scope includes Convex schema migrations and excludes Rust paths', () => {
		const result = runJson([
			'--project',
			mainData,
			'--template',
			main.repo,
			'--target-sha',
			main.target
		]);
		assert.equal(result.status, 0, result.stderr);
		const entries = byPath(result.data);
		assert.equal(entries.get('src/convex/starter.ts')?.classification, 'safe');
		assert.equal(entries.get('src/convex/schema.ts')?.classification, 'migration');
		assert.equal(entries.get('src/convex/migrations/001.ts')?.classification, 'migration');
		assert.equal(entries.get('bun.lock')?.classification, 'lockfile');
		assert.equal(entries.get('package.json')?.classification, 'custom');
		assert.equal(entries.get('src/hooks.server.ts')?.classification, 'custom');
		assert.equal(entries.get('backend/src/api.rs'), undefined);
		assert.equal(entries.get('backend/Cargo.lock'), undefined);
		assert.equal(entries.get('src/lib/helper.ts'), undefined);
		assert.equal(entries.get('src/lib/new.ts'), undefined);
	});

	const mainRust = join(root, 'project-rust');
	createProjectFromFiles(
		mainRust,
		pick(main.sourceFiles, [
			'LICENSE',
			'src/hooks.server.ts',
			'backend/src/api.rs',
			'backend/src/schema.rs',
			'backend/Cargo.lock',
			'bun.lock'
		]),
		createOrigin(main.source, 'rust', {
			convex: false,
			storage: false,
			analytics: false,
			rust: true,
			demo: false
		})
	);

	test('rust scope includes backend, schema and Cargo.lock but excludes Convex paths', () => {
		const result = runJson([
			'--project',
			mainRust,
			'--template',
			main.repo,
			'--target-sha',
			main.target
		]);
		assert.equal(result.status, 0, result.stderr);
		const entries = byPath(result.data);
		assert.equal(entries.get('backend/src/api.rs')?.classification, 'safe');
		assert.equal(entries.get('backend/src/schema.rs')?.classification, 'migration');
		assert.equal(entries.get('backend/Cargo.lock')?.classification, 'lockfile');
		assert.equal(entries.get('bun.lock')?.classification, 'lockfile');
		assert.equal(entries.get('src/hooks.server.ts')?.classification, 'custom');
		assert.equal(entries.get('src/convex/schema.ts'), undefined);
		assert.equal(entries.get('src/convex/starter.ts'), undefined);
	});

	test('generator changes warn even when the reduced profile has no file patches', () => {
		const repo = join(root, 'template-generator');
		mkdirSync(repo);
		git(repo, 'init', '--quiet');
		writeFile(repo, 'scripts/profile-ci.ts', 'original');
		const source = commitAll(repo, 'initial generator');
		writeFile(repo, 'scripts/profile-ci.ts', 'updated');
		const target = commitAll(repo, 'changed generator');
		const project = join(root, 'project-generator');
		createProjectFromFiles(project, {}, createOrigin(source, 'site', {}));
		const args = ['--project', project, '--template', repo, '--to', target];
		const { data, status } = runJson(args);
		assert.equal(status, 0);
		assert.deepEqual(data.patchable, []);
		assert.match(data.warnings.join(' '), /profile-ci.ts.*sibling/);
		assert.match(runCli(args).stdout, /same profile and slug/);
		writeFile(repo, 'src/routes/+page.server.ts', 'generated');
		const next = commitAll(repo, 'landing page');
		const options = ['--project', project, '--template', repo, '--to', next];
		assert.equal(byPath(runJson(options).data).has('src/routes/+page.server.ts'), false);
		writeFile(
			project,
			'starter-origin.json',
			JSON.stringify(createOrigin(source, 'data', { convex: true }))
		);
		const page = byPath(runJson(options).data).get('src/routes/+page.server.ts');
		assert.equal(page.classification, 'custom');
		assert.equal(page.patchable, false);
		writeFile(repo, '.github/visual-approvals.json', '{}');
		const manifest = commitAll(repo, 'reviewed manifest');
		writeFile(
			project,
			'starter-origin.json',
			JSON.stringify(createOrigin(next, 'demo', { demo: true }))
		);
		const demo = runJson(['--project', project, '--template', repo, '--to', manifest]);
		assert.equal(demo.status, 0);
		assert.deepEqual(demo.data.patchable, []);
		assert.match(demo.data.warnings.join(' '), /visual-approvals.json/);
	});
	const patchDir = join(root, 'patches');
	const demoPatch = join(patchDir, 'demo.patch');

	test('patch output writes only safe/new paths outside the project and leaves project untouched', () => {
		const before = snapshot(mainDemo);
		const result = runJson([
			'patch',
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--to',
			main.target,
			'--output',
			demoPatch
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.data.action.mode, 'patch');
		assert.equal(result.data.action.output, demoPatch);
		assert.deepEqual(result.data.action.patchPaths, result.data.patchable);
		assert.equal(existsSync(demoPatch), true);
		assert.deepEqual(snapshot(mainDemo), before);
		const text = readFileSync(demoPatch, 'utf8');
		assert.match(text, /diff --git a\/src\/hooks\.server\.ts b\/src\/hooks\.server\.ts/);
		assert.match(text, /diff --git a\/src\/lib\/new\.ts b\/src\/lib\/new\.ts/);
		for (const forbidden of [
			...exampleEnvs,
			'src/lib/conflict.ts',
			'bun.lock',
			'backend/Cargo.lock',
			'src/lib/config/app.ts',
			'src/convex/schema.ts',
			'src/locales/en.json',
			'src/lib/deleted.ts',
			'README.md',
			'.env.local',
			'.github/workflows/ci.yml'
		])
			assert.ok(!text.includes(forbidden), `patch must not include ${forbidden}`);
	});

	test('output path validation rejects inside-target, traversal and symlink escapes', () => {
		const before = snapshot(mainDemo);
		for (const [output, pattern] of [
			[join(mainDemo, 'inside.patch'), /inside target project/],
			[join(mainDemo, 'nested', 'inside.patch'), /inside target project/],
			[`${mainDemo}/../escape.patch`, /traversal/],
			['../escape.patch', /traversal/]
		]) {
			const result = runCli([
				'--project',
				mainDemo,
				'--template',
				main.repo,
				'--target-sha',
				main.target,
				'--output',
				output
			]);
			expectFailure(result, pattern);
		}
		assert.equal(existsSync(join(mainDemo, 'inside.patch')), false);
		assert.equal(existsSync(join(root, 'escape.patch')), false);
		assert.equal(existsSync(join(root, '..', 'escape.patch')), false);

		const linkDir = join(root, 'escape-dir');
		symlinkSync(mainDemo, linkDir, 'dir');
		expectFailure(
			runCli([
				'--project',
				mainDemo,
				'--template',
				main.repo,
				'--target-sha',
				main.target,
				'--output',
				join(linkDir, 'sneaky.patch')
			]),
			/inside target project/
		);
		assert.equal(existsSync(join(mainDemo, 'sneaky.patch')), false);

		const linkFile = join(root, 'link-output.patch');
		symlinkSync(join(mainDemo, 'linked.patch'), linkFile);
		expectFailure(
			runCli([
				'--project',
				mainDemo,
				'--template',
				main.repo,
				'--target-sha',
				main.target,
				'--output',
				linkFile
			]),
			/symlink/
		);
		assert.equal(existsSync(join(mainDemo, 'linked.patch')), false);
		assert.deepEqual(snapshot(mainDemo), before);
	});

	test('apply-check validates generated and saved patches without touching the project', () => {
		const before = snapshot(mainDemo);
		const saved = runJson([
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.target,
			'--patch',
			demoPatch,
			'--apply-check'
		]);
		assert.equal(saved.status, 0, saved.stderr);
		assert.equal(saved.data.action.status, 0);
		assert.equal(saved.data.action.reverse, false);
		const generated = runJson([
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.target,
			'--apply-check'
		]);
		assert.equal(generated.status, 0, generated.stderr);
		assert.equal(generated.data.action.patch, 'generated');
		assert.deepEqual(snapshot(mainDemo), before);
	});

	test('apply refuses manifests with conflicts, lockfiles or custom changes', () => {
		const before = snapshot(mainDemo);
		const result = runCli([
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.target,
			'--patch',
			demoPatch,
			'--apply'
		]);
		expectFailure(result, /Refusing --apply/);
		assert.match(result.stderr, /conflict=1/);
		assert.match(result.stderr, /lockfile=2/);
		assert.deepEqual(snapshot(mainDemo), before);
	});

	test('patch path validation rejects inside-target and symlink patch inputs', () => {
		const before = snapshot(mainDemo);
		expectFailure(
			runCli([
				'--project',
				mainDemo,
				'--template',
				main.repo,
				'--target-sha',
				main.target,
				'--patch',
				join(mainDemo, 'starter-origin.json'),
				'--apply-check'
			]),
			/inside target project/
		);
		const linkPatch = join(root, 'link-input.patch');
		symlinkSync(demoPatch, linkPatch);
		expectFailure(
			runCli([
				'--project',
				mainDemo,
				'--template',
				main.repo,
				'--target-sha',
				main.target,
				'--patch',
				linkPatch,
				'--apply-check'
			]),
			/symlink/
		);
		assert.deepEqual(snapshot(mainDemo), before);
	});

	test('no-op target returns read-only inspection and refuses empty patch output', () => {
		const same = runJson([
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.source
		]);
		assert.equal(same.status, 0, same.stderr);
		assert.equal(same.data.ancestry.sourceEqualsTarget, true);
		assert.equal(same.data.entries.length, 0);
		const emptyOutput = join(root, 'patches', 'empty.patch');
		const empty = runCli([
			'--project',
			mainDemo,
			'--template',
			main.repo,
			'--target-sha',
			main.source,
			'--output',
			emptyOutput
		]);
		expectFailure(empty, /No safe or new/);
		assert.equal(existsSync(emptyOutput), false);
	});

	test('upstream deletions already absent locally are reported as deleted, not conflicts', () => {
		const project = join(root, 'project-deleted-absent');
		createProjectFromFiles(
			project,
			pick(main.sourceFiles, ['LICENSE']),
			createOrigin(main.source, 'demo', {
				convex: true,
				storage: false,
				analytics: true,
				rust: true,
				demo: true
			})
		);
		const result = runJson([
			'--project',
			project,
			'--template',
			main.repo,
			'--target-sha',
			main.target
		]);
		assert.equal(result.status, 0, result.stderr);
		const entry = byPath(result.data).get('src/lib/deleted.ts');
		assert.equal(entry.classification, 'deleted');
		assert.equal(entry.local, 'missing');
		assert.equal(entry.localModified, false);
		assert.match(entry.reason, /already absent/);
	});

	test('invalid arguments, SHAs and origins are rejected with exit code 2', () => {
		const cases = [
			[[], /Missing --project/],
			[['--project', mainDemo], /Missing --template/],
			[['--project', mainDemo, '--template', main.repo], /Missing --target-sha/],
			[['--project', mainDemo, '--template', main.repo, '--target-sha', 'HEAD'], /hexadecimal/],
			[['--project', mainDemo, '--template', main.repo, '--target-sha', 'deadbeef'], /Target SHA/],
			[
				[
					'--project',
					mainDemo,
					'--template',
					join(root, 'missing-template'),
					'--target-sha',
					main.target
				],
				/does not exist/
			],
			[
				['--project', mainDemo, '--template', main.repo, '--target-sha', main.target, '--unknown'],
				/Unknown argument/
			],
			[
				[
					'--project',
					mainDemo,
					'--template',
					main.repo,
					'--target-sha',
					main.target,
					'--to',
					main.source
				],
				/disagree/
			],
			[
				['--project', mainDemo, '--template', main.repo, '--target-sha', main.target, '--reverse'],
				/--reverse requires/
			],
			[
				['--project', mainDemo, '--template', main.repo, '--target-sha', main.target, '--apply'],
				/requires --patch/
			],
			[
				[
					'--project',
					mainDemo,
					'--template',
					main.repo,
					'--target-sha',
					main.target,
					'--output',
					demoPatch,
					'--apply-check'
				],
				/cannot be combined/
			]
		];
		for (const [args, pattern] of cases) {
			const result = runCli(args);
			assert.equal(result.status, 2, `${args.join(' ')} -> ${result.status}: ${result.stderr}`);
			assert.match(result.stderr, pattern, args.join(' '));
		}

		const plain = join(root, 'plain-dir');
		mkdirSync(plain);
		expectFailure(
			runCli(['--project', mainDemo, '--template', plain, '--target-sha', main.target]),
			/not a git checkout/
		);
		expectFailure(
			runCli([
				'--project',
				mainDemo,
				'--template',
				join(main.repo, 'src'),
				'--target-sha',
				main.target
			]),
			/root of a git checkout/
		);

		const badOrigin = join(root, 'project-bad-origin');
		createProjectFromFiles(
			badOrigin,
			pick(main.sourceFiles, ['LICENSE']),
			createOrigin('deadbeef', 'site', {
				convex: false,
				storage: false,
				analytics: false,
				rust: false,
				demo: false
			})
		);
		expectFailure(
			runCli(['--project', badOrigin, '--template', main.repo, '--target-sha', main.target]),
			/Source SHA/
		);

		const noOrigin = join(root, 'project-no-origin');
		mkdirSync(noOrigin);
		expectFailure(
			runCli(['--project', noOrigin, '--template', main.repo, '--target-sha', main.target]),
			/starter-origin\.json/
		);

		const invalidJson = join(root, 'project-invalid-json');
		mkdirSync(invalidJson);
		writeFile(invalidJson, 'starter-origin.json', '{not json');
		expectFailure(
			runCli(['--project', invalidJson, '--template', main.repo, '--target-sha', main.target]),
			/not valid JSON/
		);

		const invalidProfile = join(root, 'project-invalid-profile');
		createProjectFromFiles(
			invalidProfile,
			pick(main.sourceFiles, ['LICENSE']),
			createOrigin(main.source, 'unknown', {
				convex: false,
				storage: false,
				analytics: false,
				rust: false,
				demo: false
			})
		);
		expectFailure(
			runCli(['--project', invalidProfile, '--template', main.repo, '--target-sha', main.target]),
			/profile must be site, data, rust or demo/
		);
	});

	const nodeRepo = join(root, 'template-node');
	mkdirSync(nodeRepo);
	git(nodeRepo, 'init', '--quiet');
	writeFile(nodeRepo, 'src/app.html', 'before\n');
	const withoutPin = commitAll(nodeRepo, 'without pin');
	writeFile(nodeRepo, '.node-version', '22.24.0\n');
	const nodeBase = commitAll(nodeRepo, 'old pin');
	writeFile(nodeRepo, '.node-version', '26.15.1\n');
	const pinOnly = commitAll(nodeRepo, 'pin only');
	writeFile(nodeRepo, 'src/app.html', 'after\n');
	const nodeTarget = commitAll(nodeRepo, 'unrelated change');
	const manifest = (node) => JSON.stringify({ engines: { node } });
	const incompatible = manifest('^22.24.0 || ^24.24.0');
	function nodeFixture(pkg, source = nodeBase, target = nodeTarget) {
		const project = mkdtempSync(join(root, 'node-test-'));
		const origin = createOrigin(source, 'rust', { rust: true }, { generator: 2 });
		createProjectFromFiles(project, { 'src/app.html': 'before\n' }, origin);
		if (source !== withoutPin) writeFile(project, '.node-version', '22.24.0\n');
		if (pkg !== undefined) writeFile(project, 'package.json', pkg);
		const args = ['--project', project, '--template', nodeRepo, '--target-sha', target];
		return { project, args };
	}

	test('committed blob batches preserve zero bytes, LF and exact lengths, rejecting malformed output', () => {
		const oid = 'a'.repeat(40);
		const large = () => assert.fail('Unexpected fallback');
		const bytes = Buffer.from([0, 10, 255]);
		const header = Buffer.from(oid + ' blob 3\n');
		const data = Buffer.concat([header, bytes, Buffer.from('\n')]);
		const parse = (output) => Array.from(readBlobs([{ oid, size: 3 }], () => output, large));
		assert.deepEqual(parse(data)[0][1], bytes);
		for (const bad of [data.subarray(0, -1), Buffer.concat([data, bytes]), Buffer.from('bad\n')]) {
			assert.throws(() => parse(bad), /Git blob/);
		}
		const empty = Array.from({ length: 257 }, () => ({ oid, size: 0 }));
		const batches = [];
		const emitted = Array.from(
			readBlobs(
				empty,
				(input) => {
					const count = input.trim().split('\n').length;
					batches.push(count);
					return Buffer.from((oid + ' blob 0\n\n').repeat(count));
				},
				large
			)
		);
		assert.equal(emitted.length, 257);
		assert.deepEqual(batches, [256, 1]);
	});

	test('template sources and their hard links are never output paths', () => {
		const { args } = nodeFixture(manifest('^26.15.1'));
		const original = join(nodeRepo, 'src/app.html');
		const alias = join(patchDir, 'linked-source.patch');
		linkSync(original, alias);
		for (const output of [original, alias, join(nodeRepo, 'new.patch')]) {
			expectFailure(
				runCli(['patch', ...args, '--output', output]),
				/template checkout|hard-linked/
			);
		}
		assert.equal(readFileSync(original, 'utf8'), 'after\n');
	});

	test('saved patch parser separates hunk contents from file headers with bounded paths', () => {
		const header = 'diff --git a/src/a b/x b/src/a b/x\n--- a/src/a b/x\n+++ b/src/a b/x\n';
		assert.deepEqual(
			parsePatchPaths(header + '@@ -1 +1 @@\n--- comment\n+++ comment\n' + '\n'.repeat(100000)),
			['src/a b/x']
		);
		const path = 'x'.repeat(4097);
		assert.throws(
			() => parsePatchPaths('diff --git a/' + path + ' b/' + path + '\n'),
			/Unsafe patch path/
		);
	});

	test('a jointly upgraded demo manifest must also accept the proposed pin', () => {
		const repo = join(root, 'template-pair');
		mkdirSync(repo);
		const original = {
			'.node-version': '22.24.0\n',
			'package.json': manifest('^22.24.0 || ^26.15.1')
		};
		git(repo, 'init', '--quiet');
		for (const [name, body] of Object.entries(original)) writeFile(repo, name, body);
		const source = commitAll(repo, 'old manifest');
		writeFile(repo, '.node-version', '26.15.1\n');
		writeFile(repo, 'package.json', incompatible);
		const target = commitAll(repo, 'inconsistent manifest');
		const project = join(root, 'project-pair');
		createProjectFromFiles(
			project,
			original,
			createOrigin(source, 'demo', {
				demo: true,
				rust: true,
				convex: true,
				storage: false,
				analytics: true
			})
		);
		const args = ['--project', project, '--template', repo, '--target-sha', target];
		const { data } = runJson(args);
		assert.equal(data.nodeCompatibility.status, 'incompatible');
		assert.deepEqual(data.patchable, []);
		assert.deepEqual(data.excluded, ['.node-version', 'package.json']);
	});

	test('rollback refuses repeated context in an untouched source even when Git could match it', () => {
		const repo = join(root, 'template-repeat');
		mkdirSync(repo);
		git(repo, 'init', '--quiet');
		const body = 'start\na\nb\nc\nold\nd\ne\nf\nmiddle\na\nb\nc\nnew\nd\ne\nf\nend\n';
		writeFile(repo, 'src/app.html', body);
		const source = commitAll(repo, 'repeat base');
		writeFile(repo, 'src/app.html', body.replace('old', 'new'));
		const target = commitAll(repo, 'repeat target');
		const project = join(root, 'project-repeat');
		createProjectFromFiles(
			project,
			{ 'src/app.html': body },
			createOrigin(source, 'rust', { rust: true }, { generator: 2 })
		);
		const args = ['--project', project, '--template', repo, '--target-sha', target];
		const file = join(patchDir, 'repeat.patch');
		assert.equal(runCli(['patch', ...args, '--output', file]).status, 0);
		const before = snapshot(project);
		git(project, 'apply', '--reverse', '--check', file);
		for (const mode of ['apply-check', 'apply']) {
			const result = runJson([mode, ...args, '--patch', file, '--reverse']);
			assert.equal(result.status, 1);
			assert.match(result.data.action.stderr, /match the reviewed target/);
			assert.deepEqual(snapshot(project), before);
		}
	});

	test('a safe pin outside consumer engines stays safe but is omitted from the preview', () => {
		const { project, args } = nodeFixture(incompatible);
		const before = snapshot(project);
		const result = runJson(['inspect', ...args]);
		assert.equal(result.status, 0, result.stderr);
		const report = result.data;
		assert.equal(report.counts.safe, 2);
		assert.equal(report.counts.conflict, 0);
		assert.equal(byPath(report).get('.node-version').classification, 'safe');
		assert.equal(byPath(report).get('.node-version').patchable, false);
		assert.equal(report.nodeCompatibility.status, 'incompatible');
		assert.match(
			report.warnings.join(' '),
			/26\.15\.1.*engines\.node.*\^22\.24\.0 \|\| \^24\.24\.0/
		);
		assert.deepEqual(report.excluded, ['.node-version']);
		assert.deepEqual(report.patchable, ['src/app.html']);
		const preview = join(patchDir, 'node-filtered.patch');
		const patch = runJson(['patch', ...args, '--output', preview]);
		assert.deepEqual(patch.data.action.patchPaths, ['src/app.html']);
		assert.doesNotMatch(readFileSync(preview, 'utf8'), /\.node-version/);
		assert.match(runCli(args).stdout, /Warning: .*\.node-version.*engines\.node/);
		assert.deepEqual(snapshot(project), before);
	});

	test('an incompatible pin alone produces no patch and explains the refusal', () => {
		const { args } = nodeFixture(incompatible, nodeBase, pinOnly);
		const output = join(patchDir, 'no-node-only.patch');
		expectFailure(runCli(['patch', ...args, '--output', output]), /engines\.node/);
		assert.equal(existsSync(output), false);
		expectFailure(runCli(['apply-check', ...args]), /engines\.node/);
	});

	test('compatible caret union allows the pin and a stale patch is refused after engines change', () => {
		const { project, args } = nodeFixture(manifest('^24.24.0 || ^26.15.1'));
		const output = join(patchDir, 'node-compatible.patch');
		const { data } = runJson(['patch', ...args, '--output', output]);
		assert.equal(data.nodeCompatibility.status, 'compatible');
		assert.deepEqual(data.patchable, ['.node-version', 'src/app.html']);
		assert.match(readFileSync(output, 'utf8'), /^\+26\.15\.1$/m);
		assert.equal(runCli(['apply-check', ...args, '--patch', output]).status, 0);
		writeFile(project, 'package.json', incompatible);
		const before = snapshot(project);
		expectFailure(runCli(['apply-check', ...args, '--patch', output]), /\.node-version/);
		expectFailure(runCli(['apply', ...args, '--patch', output]), /engines\.node/);
		assert.deepEqual(snapshot(project), before);
	});

	for (const [name, pkg] of [
		['missing package.json', undefined],
		['malformed package.json', '{'],
		['missing engines.node', '{}'],
		['non-string engines.node', manifest(26)],
		['unsupported range', manifest('>=20 <28')],
		['unsupported alternative beside a match', manifest('26.15.1 || latest')]
	]) {
		test(`${name} requires manual Node review`, () => {
			const { args } = nodeFixture(pkg);
			const { data } = runJson(args);
			assert.equal(data.nodeCompatibility.status, 'manual');
			assert.deepEqual(data.patchable, ['src/app.html']);
			assert.match(data.warnings.join(' '), /manual/i);
		});
	}

	test('a symlinked manifest is never used to authorize a new pin', () => {
		const { project, args } = nodeFixture(undefined, withoutPin);
		const outside = join(root, 'outside.json');
		writeFileSync(outside, manifest('26.15.1'));
		symlinkSync(outside, join(project, 'package.json'));
		const { data } = runJson(args);
		assert.equal(data.nodeCompatibility.status, 'manual');
		assert.equal(byPath(data).get('.node-version').classification, 'new');
		assert.deepEqual(data.excluded, ['.node-version']);
	});

	test('exact stable versions match and a higher caret floor excludes a new pin', () => {
		for (const [range, expected] of [
			['26.15.1', true],
			['^26.9.9', true],
			['^26.15.2', false],
			['^26.16.0', false]
		]) {
			const { args } = nodeFixture(manifest(range), withoutPin);
			const { data } = runJson(args);
			assert.equal(data.patchable.includes('.node-version'), expected, range);
		}
	});

	test('saved patch checks both directions against the trusted pin and leaves files intact on refusal', () => {
		const { project, args } = nodeFixture(manifest('^26.15.1'), nodeBase, pinOnly);
		const patch = join(patchDir, 'pin-integrity.patch');
		const before = snapshot(project);
		assert.equal(runCli(['patch', ...args, '--output', patch]).status, 0);
		const original = readFileSync(patch, 'utf8');
		const apply = (mode, ...extra) => runCli([mode, ...args, '--patch', patch, ...extra]);
		function rejectAlteration(from, to, ...flags) {
			const snapshotBefore = snapshot(project);
			const altered = original.replace(from, to);
			assert.notEqual(altered, original);
			writeFileSync(patch, altered);
			for (const mode of ['apply-check', 'apply']) {
				const rejected = apply(mode, ...flags);
				assert.equal(rejected.status, 1, rejected.stderr);
				expectFailure(rejected, /differs from the trusted/);
				assert.deepEqual(snapshot(project), snapshotBefore);
			}
			writeFileSync(patch, original);
		}
		rejectAlteration('+26.15.1', '+26.15.2');
		assert.equal(apply('apply').status, 0);
		assert.equal(readFileSync(join(project, '.node-version'), 'utf8'), '26.15.1\n');
		rejectAlteration('-22.24.0', '-22.24.1', '--reverse');
		assert.equal(apply('apply-check', '--reverse').status, 0);
		assert.equal(apply('apply', '--reverse').status, 0);
		assert.deepEqual(snapshot(project), before);
	});

	test('only bounded, stable positive-major ranges authorize a runtime update', () => {
		const { project, args } = nodeFixture(undefined, nodeBase, pinOnly);
		for (const range of [
			'0.1.0',
			'^0.1.0',
			'26.015.1',
			'26.15.1-beta.2',
			'26.15.1+build',
			'26.15.1 || ',
			'26.15.1 || ^9007199254740992.0.0',
			'^26.9007199254740992.0',
			'1'.repeat(17) + '.0.0',
			'26.15.1'.padEnd(257),
			Array(17).fill('26.15.1').join('||')
		]) {
			writeFile(project, 'package.json', manifest(range));
			const { data } = runJson(args);
			assert.equal(data.nodeCompatibility.status, 'manual', range);
			assert.deepEqual(data.patchable, []);
		}
		for (const range of ['26.15.1'.padEnd(256), Array(16).fill('26.15.1').join('||')]) {
			writeFile(project, 'package.json', manifest(range));
			assert.equal(runJson(args).data.nodeCompatibility.status, 'compatible');
		}
		const pkg = manifest('26.15.1').padEnd(1024 * 1024);
		writeFile(project, 'package.json', pkg);
		assert.equal(runJson(args).data.nodeCompatibility.status, 'compatible');
		writeFile(project, 'package.json', pkg + ' ');
		assert.equal(runJson(args).data.nodeCompatibility.status, 'manual');
	});

	test('oversized raw target pin cannot be hidden by trimming whitespace', () => {
		writeFile(nodeRepo, '.node-version', '26.15.1'.padEnd(65));
		const target = commitAll(nodeRepo, 'oversized pin');
		const { args } = nodeFixture(manifest('26.15.1'), nodeBase, target);
		const { data } = runJson(args);
		assert.equal(data.nodeCompatibility.status, 'manual');
		assert.deepEqual(data.excluded, ['.node-version']);
	});

	test('unsupported target pins need review and local conflicts keep their classification', () => {
		writeFile(nodeRepo, '.node-version', 'lts/*\n');
		writeFile(nodeRepo, 'package.json', '{}\n');
		const target = commitAll(nodeRepo, 'unsupported pin and custom manifest');
		const { project, args } = nodeFixture(incompatible, nodeBase, target);
		const { data } = runJson(args);
		assert.equal(data.nodeCompatibility.status, 'manual');
		assert.equal(byPath(data).get('package.json').classification, 'custom');
		writeFile(project, '.node-version', '24.24.0\n');
		const second = runJson(args).data;
		assert.equal(byPath(second).get('.node-version').classification, 'conflict');
		assert.equal(second.nodeCompatibility, undefined);
		assert.deepEqual(second.patchable, ['src/app.html']);
	});

	const safe = createSafeTemplate();
	const safeDemo = join(root, 'project-safe');
	createProjectFromFiles(
		safeDemo,
		safe.sourceFiles,
		createOrigin(safe.source, 'demo', {
			convex: true,
			storage: false,
			analytics: true,
			rust: true,
			demo: true
		}),
		{
			overrides: {
				'src/lib/custom-only.ts': 'export const custom = "product";\n',
				'bun.lock': 'lock = "product"\n'
			},
			extra: { 'src/lib/product-only.ts': 'export const productOnly = true;\n' }
		}
	);
	const safePatch = join(patchDir, 'safe.patch');

	test('safe fixture generates patch, passes git apply --check, applies and reverses preserving product files', () => {
		const before = snapshot(safeDemo);
		const report = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target
		]);
		assert.equal(report.status, 0, report.stderr);
		assert.deepEqual(report.data.patchable.sort(), ['src/hooks.server.ts', 'src/lib/new-safe.ts']);
		assert.equal(report.data.nodeCompatibility, undefined);
		assert.equal(report.data.excluded.length, 0);
		assert.equal(report.data.counts.conflict, 0);

		const patched = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target,
			'--output',
			safePatch
		]);
		assert.equal(patched.status, 0, patched.stderr);
		assert.equal(existsSync(safePatch), true);
		assert.deepEqual(snapshot(safeDemo), before);

		const check = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target,
			'--patch',
			safePatch,
			'--apply-check'
		]);
		assert.equal(check.status, 0, check.stderr);
		assert.equal(check.data.action.status, 0);
		assert.deepEqual(snapshot(safeDemo), before);

		const apply = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target,
			'--patch',
			safePatch,
			'--apply'
		]);
		assert.equal(apply.status, 0, apply.stderr);
		assert.equal(apply.data.action.applied, true);
		assert.equal(
			readFileSync(join(safeDemo, 'src/hooks.server.ts'), 'utf8'),
			'export const handle = "target";\n'
		);
		assert.equal(
			readFileSync(join(safeDemo, 'src/lib/new-safe.ts'), 'utf8'),
			'export const fresh = true;\n'
		);
		assert.equal(
			readFileSync(join(safeDemo, 'src/lib/custom-only.ts'), 'utf8'),
			'export const custom = "product";\n'
		);
		assert.equal(readFileSync(join(safeDemo, 'bun.lock'), 'utf8'), 'lock = "product"\n');
		assert.equal(existsSync(join(safeDemo, 'src/lib/product-only.ts')), true);
		assert.equal(existsSync(join(safeDemo, '.git')), false);

		const reverseCheck = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target,
			'--patch',
			safePatch,
			'--reverse',
			'--apply-check'
		]);
		assert.equal(reverseCheck.status, 0, reverseCheck.stderr);
		assert.equal(reverseCheck.data.action.reverse, true);
		assert.equal(reverseCheck.data.action.status, 0);

		const rollback = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target,
			'--patch',
			safePatch,
			'--apply',
			'--reverse'
		]);
		assert.equal(rollback.status, 0, rollback.stderr);
		assert.equal(rollback.data.action.applied, true);
		assert.equal(
			readFileSync(join(safeDemo, 'src/hooks.server.ts'), 'utf8'),
			'export const handle = "source";\n'
		);
		assert.equal(existsSync(join(safeDemo, 'src/lib/new-safe.ts')), false);
		assert.equal(
			readFileSync(join(safeDemo, 'src/lib/custom-only.ts'), 'utf8'),
			'export const custom = "product";\n'
		);
		assert.equal(readFileSync(join(safeDemo, 'bun.lock'), 'utf8'), 'lock = "product"\n');
		assert.equal(existsSync(join(safeDemo, 'src/lib/product-only.ts')), true);
	});

	test('reverse apply --check fails safely when the patch is not applied', () => {
		const before = snapshot(safeDemo);
		const result = runJson([
			'--project',
			safeDemo,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target,
			'--patch',
			safePatch,
			'--apply',
			'--reverse'
		]);
		assert.equal(result.status, 1);
		assert.equal(result.data.action.applied, false);
		assert.deepEqual(snapshot(safeDemo), before);
	});

	test('safe fixture rejects protected, unlisted, traversal and symlink-mode patches', () => {
		const before = snapshot(safeDemo);
		const cases = [
			[
				'src/hooks.server.ts',
				'bun.lock',
				'lock = "source"',
				'lock = "hijacked"',
				/protected path \(lockfile\)/
			],
			[
				'src/lib/custom-only.ts',
				'src/lib/custom-only.ts',
				'export const custom = "product";',
				'export const custom = "hijacked";',
				/protected path|outside the allowed/
			],
			[
				'src/hooks.server.ts',
				'src/lib/keep.ts',
				'export const keep = "source";',
				'export const keep = "hijacked";',
				/outside the allowed/
			]
		];
		for (const [oldLabel, path, oldLine, newLine, pattern] of cases) {
			const patchFile = join(
				patchDir,
				`bad-${oldLabel.replace(/\W/g, '-')}-${path.replace(/\W/g, '-')}.patch`
			);
			writeFileSync(
				patchFile,
				`diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${oldLine}\n+${newLine}\n`
			);
			const check = runCli([
				'--project',
				safeDemo,
				'--template',
				safe.repo,
				'--target-sha',
				safe.target,
				'--patch',
				patchFile,
				'--apply-check'
			]);
			expectFailure(check, pattern);
			const apply = runCli([
				'--project',
				safeDemo,
				'--template',
				safe.repo,
				'--target-sha',
				safe.target,
				'--patch',
				patchFile,
				'--apply'
			]);
			expectFailure(apply, pattern);
		}

		const traversalPatch = join(patchDir, 'traversal.patch');
		writeFileSync(
			traversalPatch,
			'diff --git a/../escape.txt b/../escape.txt\n--- a/../escape.txt\n+++ b/../escape.txt\n@@ -1 +1 @@\n-a\n+b\n'
		);
		expectFailure(
			runCli([
				'--project',
				safeDemo,
				'--template',
				safe.repo,
				'--target-sha',
				safe.target,
				'--patch',
				traversalPatch,
				'--apply-check'
			]),
			/Unsafe patch path/
		);

		const symlinkPatch = join(patchDir, 'symlink.patch');
		writeFileSync(
			symlinkPatch,
			'diff --git a/src/lib/link b/src/lib/link\nnew file mode 120000\nindex 0000000..1111111\n--- /dev/null\n+++ b/src/lib/link\n@@ -0,0 +1 @@\n+/etc/passwd\n\\ No newline at end of file\n'
		);
		expectFailure(
			runCli([
				'--project',
				safeDemo,
				'--template',
				safe.repo,
				'--target-sha',
				safe.target,
				'--patch',
				symlinkPatch,
				'--apply-check'
			]),
			/unsupported file mode/
		);
		assert.deepEqual(snapshot(safeDemo), before);
	});

	test('local symlinks are never followed and are classified as conflicts', () => {
		const project = join(root, 'project-symlink');
		createProjectFromFiles(
			project,
			safe.sourceFiles,
			createOrigin(safe.source, 'demo', {
				convex: true,
				storage: false,
				analytics: true,
				rust: true,
				demo: true
			})
		);
		const outside = join(root, 'outside-target.txt');
		writeFileSync(outside, 'export const handle = "target";\n');
		rmSync(join(project, 'src/hooks.server.ts'));
		symlinkSync(outside, join(project, 'src/hooks.server.ts'));
		const result = runJson([
			'--project',
			project,
			'--template',
			safe.repo,
			'--target-sha',
			safe.target
		]);
		assert.equal(result.status, 0, result.stderr);
		const entry = byPath(result.data).get('src/hooks.server.ts');
		assert.equal(entry.classification, 'conflict');
		assert.equal(entry.local, 'symlink');
		assert.match(entry.reason, /symlink/);
		assert.equal(result.data.patchable.includes('src/hooks.server.ts'), false);
	});

	test('diverged source and target report ancestry without failing inspection', () => {
		const diverged = createDivergedTemplate();
		const project = join(root, 'project-diverged');
		createProjectFromFiles(
			project,
			{ LICENSE: 'MIT\n', 'src/hooks.server.ts': 'source\n' },
			createOrigin(diverged.source, 'demo', {
				convex: true,
				storage: false,
				analytics: true,
				rust: true,
				demo: true
			})
		);
		const result = runJson([
			'--project',
			project,
			'--template',
			diverged.repo,
			'--target-sha',
			diverged.target
		]);
		assert.equal(result.status, 0, result.stderr);
		assert.equal(result.data.ancestry.sourceIsAncestor, false);
		assert.equal(result.data.ancestry.sourceEqualsTarget, false);
		assert.equal(result.data.ancestry.mergeBase, diverged.base);
		assert.ok(result.data.warnings.some((warning) => /not an ancestor/.test(warning)));
	});

	test('templates with remotes are never fetched or pushed to and refs stay unchanged', () => {
		for (const [repo, project, target] of [
			[main.repo, mainDemo, main.target],
			[safe.repo, safeDemo, safe.target]
		]) {
			const beforeRefs = git(repo, 'for-each-ref');
			const headBefore = git(repo, 'rev-parse', 'HEAD');
			const result = runCli([
				'--project',
				project,
				'--template',
				repo,
				'--target-sha',
				target,
				'--apply-check'
			]);
			assert.equal(result.status, 0, result.stderr);
			assert.equal(git(repo, 'for-each-ref'), beforeRefs);
			assert.equal(git(repo, 'rev-parse', 'HEAD'), headBefore);
			assert.equal(existsSync(join(repo, '.git', 'FETCH_HEAD')), false);
			assert.match(git(repo, 'remote', '-v'), /127\.0\.0\.1:9\/never\.git/);
		}
	});

	test('help lists usage without requiring arguments', () => {
		const result = runCli(['--help']);
		assert.equal(result.status, 0);
		assert.match(result.stdout, /Usage:/);
		assert.match(result.stdout, /--apply-check/);
		assert.match(result.stdout, /--reverse/);
	});

	console.log(`\n${passed.length} tests passed`);
} finally {
	rmSync(root, { recursive: true, force: true });
}
