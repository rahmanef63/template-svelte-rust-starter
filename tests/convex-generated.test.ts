import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';

test('the release check rejects both untracked and staged generated files without printing data', () => {
	const cwd = mkdtempSync(join(tmpdir(), 'convex-tree-'));
	try {
		const env = { ...process.env, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' };
		const git = (...args: string[]) => execFileSync('git', args, { cwd, env });
		const check = () =>
			spawnSync(process.execPath, [resolve('scripts/check-convex-tree.mjs')], {
				cwd,
				env,
				encoding: 'utf8'
			});
		git('init', '--quiet');
		expect(check().status).toBe(0);
		const dir = join(cwd, 'src/convex/_generated');
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'api.js'), 'synthetic-content');
		for (const staged of [false, true]) {
			if (staged) git('add', 'src/convex/_generated/api.js');
			const result = check();
			expect(result.status).toBe(1);
			expect(result.stderr).toContain('Convex generated files');
			expect(result.stdout + result.stderr).not.toContain('synthetic-content');
		}
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
});

test('generated Convex API covers every tracked function module', () => {
	const declaration = readFileSync('src/convex/_generated/api.d.ts', 'utf8');
	const actual = Array.from(
		declaration.matchAll(/import type \* as \w+ from ["']\.\.\/(.+)\.js["']/g),
		(match) => match[1]
	).sort();
	const expected = readdirSync('src/convex', { recursive: true, encoding: 'utf8' })
		.map((path) => path.replaceAll('\\', '/'))
		.filter(
			(path) =>
				!path.startsWith('_') &&
				!['schema.ts', 'auth.config.ts', 'http.ts', 'crons.ts'].includes(path) &&
				/\.[jt]s$/.test(path) &&
				!path.endsWith('.d.ts')
		)
		.map((path) => path.slice(0, -3))
		.sort();
	expect(actual).toEqual(expected);
});
