import { ESLint, Linter } from 'eslint';
import { resolve } from 'node:path';
import ts from 'typescript-eslint';
import { expect, test } from 'vitest';
import { runtimeBoundary, sliceBoundary } from '../../../scripts/eslint-boundaries.mjs';

const runtimeLinter = new Linter();
function boundaries(code: string, filename = 'src/lib/example.ts') {
	return runtimeLinter.verify(
		code,
		{
			files: ['**/*.ts'],
			languageOptions: { parser: ts.parser },
			plugins: {
				starter: { rules: { runtime: runtimeBoundary, slices: sliceBoundary } }
			},
			rules: { 'starter/runtime': 'error', 'starter/slices': 'error' }
		},
		{ filename: resolve(filename) }
	);
}

test('browser boundaries reject private imports, re-exports and literal dynamic imports', () => {
	for (const code of [
		"import { env } from '$env/dynamic/private';",
		"export { secret } from '$lib/server/secrets';",
		"export * from './secrets.server';",
		"await import('./server/integrations/email');",
		'await import(`$lib/server/integrations/email`);',
		"import { read } from '$app/server';",
		"import { env } from '$app/env/private';",
		"import { readFile } from 'node:fs/promises';",
		"import { readFile } from 'fs/promises';",
		"import raw from '$lib/server/secrets.ts?raw';"
	]) {
		const messages = boundaries(code);
		expect(messages, code).toHaveLength(1);
		expect(messages[0].ruleId, code).toBe('starter/runtime');
	}
});

test('server modules and erased type imports remain usable', () => {
	for (const [code, filename] of [
		["import { env } from '$env/dynamic/private';", 'src/hooks.server.ts'],
		["import { env } from '$env/static/private';", 'src/routes/example/+server.ts'],
		["import { env } from '$env/dynamic/private';", 'src/routes/example/+page.server.ts'],
		["import { createHash } from 'node:crypto';", 'src/lib/server/example.ts'],
		["import type { Session } from '$lib/server/session';", 'src/lib/example.ts'],
		["import { type Session } from '$lib/server/session';", 'src/lib/example.ts'],
		["export type { Session } from '$lib/server/session';", 'src/lib/example.ts'],
		["import { env } from '$env/dynamic/public';", 'src/lib/example.ts'],
		["import { name } from './config/app';", 'src/lib/example.ts']
	]) {
		expect(boundaries(code, filename), code).toEqual([]);
	}
});

test('slice rules allow lazy own-screen imports and barrels but reject lazy cross-slice internals', () => {
	expect(
		boundaries("await import('./components/screen.svelte');", 'slices/settings/index.ts')
	).toEqual([]);
	expect(boundaries("await import('$features/dashboard');", 'slices/settings/index.ts')).toEqual(
		[]
	);
	for (const code of [
		"await import('$features/dashboard/components/screen.svelte');",
		'await import(`../dashboard/components/screen.svelte`);',
		"export * from '../dashboard/components/screen.svelte';"
	]) {
		expect(boundaries(code, 'slices/settings/index.ts')[0]?.ruleId, code).toBe('starter/slices');
	}
});

// Use real project paths so the actual flat config and TypeScript project service run.
// lintText changes only ESLint's in-memory input; it never replaces these source files.
const eslint = new ESLint();
async function lint(code: string, filePath = 'src/lib/config/metadata.ts') {
	const [result] = await eslint.lintText(code, { filePath });
	expect(
		result.messages.filter((message) => message.fatal),
		code
	).toEqual([]);
	return result.messages.map((message) => message.ruleId);
}

// The first type-aware fixture initializes TypeScript on a cold CI runner.
test('actual project config detects floating promises, async callbacks and incomplete unions', async () => {
	expect(await lint('Promise.resolve(1);')).toContain('@typescript-eslint/no-floating-promises');
	expect(await lint('void Promise.resolve(1);')).toContain(
		'@typescript-eslint/no-floating-promises'
	);
	expect(await lint('[1].forEach(async () => { await Promise.resolve(); });')).toContain(
		'@typescript-eslint/no-misused-promises'
	);
	expect(
		await lint(
			"export function label(state: 'pending' | 'paid') { switch (state) { case 'pending': return 'Pending'; } }"
		)
	).toContain('@typescript-eslint/switch-exhaustiveness-check');
	expect(
		await lint(
			"export async function run() { await Promise.resolve(); }\nexport function label(state: 'pending' | 'paid') { switch (state) { case 'pending': return 'Pending'; case 'paid': return 'Paid'; } }"
		)
	).toEqual([]);
}, 60_000);

test('authored Svelte scripts receive typed async checks and raw HTML is rejected', async () => {
	const file = 'slices/settings/components/settings-screen.svelte';
	expect(
		await lint('<script lang="ts">Promise.resolve(1);</script><p>Example</p>', file)
	).toContain('@typescript-eslint/no-floating-promises');
	expect(
		await lint(
			'<script lang="ts">let { content }: { content: string } = $props();</script><div>{@html content}</div>',
			file
		)
	).toContain('svelte/no-at-html-tags');
	expect(
		await lint(
			'<script lang="ts">let { content }: { content: string } = $props();</script><p>{content}</p>',
			file
		)
	).toEqual([]);
});

test('Svelte snippets allow explicit unused arguments without ignoring unused local variables', async () => {
	const file = 'slices/app-shell/components/app-shell.svelte';
	expect(
		await lint(
			'<svelte:boundary><p>Example</p>{#snippet failed(_error, reset)}<button onclick={reset}>Retry</button>{/snippet}</svelte:boundary>',
			file
		)
	).toEqual([]);
	expect(await lint('<script lang="ts">const _unused = 1;</script><p>Example</p>', file)).toContain(
		'@typescript-eslint/no-unused-vars'
	);
});
