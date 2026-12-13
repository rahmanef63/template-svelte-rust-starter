import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';

const root = mkdtempSync(join(tmpdir(), 'starter-'));
try {
	for (const profile of ['site', 'data', 'rust', 'demo']) {
		const first = join(root, profile);
		const generate = (where, write = true) =>
			execFileSync(
				'bun',
				['run', 'scaffold', profile, 'fixture', where, ...(write ? ['--write'] : [])],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
		const preview = generate(first, false);
		assert(!existsSync(first));
		assert.deepEqual(generate(first), preview);
		const second = first + '-copy';
		generate(second);
		for (const line of preview.toString().trim().split('\n')) {
			const path = line.slice(2);
			assert.deepEqual(readFileSync(join(first, path)), readFileSync(join(second, path)), path);
		}
		writeFileSync(join(second, 'custom.txt'), 'custom');
		const brand = join(second, 'src/lib/config/app.ts');
		const data = join(second, 'fixture-data.json');
		writeFileSync(brand, 'custom brand');
		writeFileSync(data, '[1,2,3]');
		const target = join(second, 'src/app.html');
		const original = readFileSync(target);
		const git = (...args) => execFileSync('git', args, { cwd: second });
		git('init', '--quiet');
		git('add', 'src/app.html');
		const patch = Buffer.concat([original, Buffer.from('<!-- patch -->')]);
		writeFileSync(target, patch);
		const diff = git('diff', '--', 'src/app.html');
		git('restore', '--worktree', 'src/app.html');
		execFileSync('git', ['apply', '--check', '-'], { cwd: second, input: diff });
		execFileSync('git', ['apply', '-'], { cwd: second, input: diff });
		assert.deepEqual(readFileSync(target), patch);
		execFileSync('git', ['apply', '--reverse', '-'], { cwd: second, input: diff });
		assert.deepEqual(readFileSync(target), original);
		assert.throws(() => generate(second));
		assert.equal(readFileSync(brand, 'utf8'), 'custom brand');
		assert.equal(readFileSync(data, 'utf8'), '[1,2,3]');
		assert.equal(readFileSync(join(second, 'custom.txt'), 'utf8'), 'custom');
		const run = (...args) => execFileSync('bun', args, { cwd: first, stdio: 'inherit' });
		if (profile !== 'demo') {
			assert(!existsSync(join(first, 'src/routes/apps')));
			assert.equal(existsSync(join(first, 'backend')), profile === 'rust');
			assert.equal(existsSync(join(first, 'src/convex')), profile === 'data');
			if (profile === 'site')
				assert.deepEqual(
					JSON.parse(readFileSync(join(first, 'package.json'), 'utf8')).dependencies,
					{}
				);
			run('install', '--lockfile-only', '--ignore-scripts');
		}
		run('install', '--frozen-lockfile', '--linker', 'isolated');
		run('run', 'check');
		run('run', 'build');
	}
} finally {
	rmSync(root, { force: true, recursive: true });
}
