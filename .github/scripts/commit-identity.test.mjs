import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('./commit-identity.mjs', import.meta.url));
const ownerEmail = '71124675+rahmanef63@users.noreply.github.com';
const otherEmail = 'contributor@example.com';
const wrongEmail = '7253657+rahman@users.noreply.github.com';
const upstream = 'rahmanef63/template-svelte-rust-starter';

function createFixture(t) {
	const cwd = mkdtempSync(join(tmpdir(), 'commit-identity-'));
	t.after(() => rmSync(cwd, { recursive: true, force: true }));
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))
	);
	Object.assign(env, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' });
	const run = (command, args, override) =>
		spawnSync(command, args, { cwd, env: { ...env, ...override }, encoding: 'utf8' });
	const git = (...args) => {
		const result = run('git', args);
		assert.equal(result.status, 0, result.stderr);
		return result.stdout.trim();
	};
	git('init', '-q', '--template=');
	git('config', 'user.name', 'Fixture Maintainer');
	git('config', 'user.email', ownerEmail);
	git('config', 'user.useConfigOnly', 'true');

	const commit = (author = ownerEmail, committer = ownerEmail) => {
		const result = run(
			'git',
			['-c', 'commit.gpgSign=false', 'commit', '-qm', 'Fixture', '--allow-empty'],
			{
				GIT_AUTHOR_EMAIL: author,
				GIT_COMMITTER_EMAIL: committer
			}
		);
		assert.equal(result.status, 0, result.stderr);
		return git('rev-parse', 'HEAD');
	};
	const event = join(cwd, 'event.json');
	const check = (base, head, update = () => {}) => {
		const record = {
			repository: { full_name: upstream },
			pull_request: {
				user: { type: 'User', login: 'fixture', id: 1 },
				base: { sha: base, repo: { id: 1 } },
				head: { sha: head, repo: { id: 1 } }
			}
		};
		update(record);
		writeFileSync(event, JSON.stringify(record));
		return run(process.execPath, [guard, 'pull-request', event]);
	};
	const preflight = (override) => run(process.execPath, [guard, 'preflight'], override);
	return { git, commit, check, preflight };
}

test('accepts the explicit, effective maintainer preflight', (t) => {
	assert.equal(createFixture(t).preflight().status, 0);
});

test('preflight requires user.useConfigOnly', (t) => {
	const { git, preflight } = createFixture(t);
	git('config', 'user.useConfigOnly', 'false');
	const result = preflight();
	assert.equal(result.status, 1);
	assert.match(result.stderr, /user\.useConfigOnly/);
});

test('preflight rejects separately overridden author and committer without printing emails', (t) => {
	const { preflight } = createFixture(t);
	for (const field of ['AUTHOR', 'COMMITTER']) {
		const result = preflight({ ['GIT_' + field + '_EMAIL']: wrongEmail });
		assert.equal(result.status, 1);
		assert.match(result.stderr, new RegExp('GIT_' + field + '_IDENT'));
		assert.ok(!result.stderr.includes(wrongEmail));
	}
});

test('ignores commits already on the base and allows other legitimate contributors', (t) => {
	const { commit, check } = createFixture(t);
	const base = commit(wrongEmail, wrongEmail);
	const head = commit(otherEmail, 'noreply@github.com');
	const result = check(base, head);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Checked 1 new commit/);
});

test('checks unique side-branch ancestry when main has advanced', (t) => {
	const { git, commit, check } = createFixture(t);
	const common = commit(wrongEmail, wrongEmail);
	git('branch', 'topic', common);
	const base = commit();
	git('checkout', '-q', 'topic');
	const head = commit(otherEmail, otherEmail);
	const result = check(base, head);
	assert.equal(result.status, 0, result.stderr);
	assert.match(result.stdout, /Checked 1 new commit/);
});

test('detects known noreply forms on either field and reports each bad commit without emails', (t) => {
	const { commit, check } = createFixture(t);
	const base = commit();
	const a = commit(wrongEmail, ownerEmail);
	const b = commit(ownerEmail, 'rahman@users.noreply.github.com');
	const head = commit('7253657+old-handle@users.noreply.github.com', wrongEmail);
	const result = check(base, head);
	assert.equal(result.status, 1);
	for (const sha of [a, b, head]) assert.ok(result.stderr.includes(sha.slice(0, 12)));
	assert.match(result.stderr, /author and committer/);
	assert.ok(!result.stderr.includes('@'));
});

test('forks, Dependabot, and other repositories are exempt', (t) => {
	const { check } = createFixture(t);
	for (const update of [
		(event) => {
			event.pull_request.head.repo.id = 2;
		},
		(event) => {
			event.pull_request.user = { type: 'Bot', login: 'dependabot[bot]', id: 49699333 };
		},
		(event) => {
			event.repository.full_name = 'someone/downstream';
		}
	]) {
		const result = check('', '', update);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /Skipped/);
	}
});

test('invalid or missing same-repository commit IDs fail closed', (t) => {
	const { commit, check } = createFixture(t);
	const base = commit();
	assert.match(check(base, '').stderr, /invalid pull request commit IDs/);
	assert.equal(check(base, 'a'.repeat(40)).status, 1);
});
