import { readdirSync, readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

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
