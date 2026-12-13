import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';

test('example runtime keys are declared and server secrets stay private', () => {
	const source = readFileSync('src/env.ts', 'utf8');
	for (const file of ['.env.example', '.env.vercel.example']) {
		const keys = Array.from(readFileSync(file, 'utf8').matchAll(/^([A-Z_0-9]+)=/gm), (m) => m[1]);
		expect(keys).toContain('CLOUDFLARE_EMAIL_TOKEN');
		for (const key of keys) {
			const declaration = source.split('\n').find((line) => line.trimStart().startsWith(key + ':'));
			expect(declaration, key).toBeDefined();
			expect(declaration?.includes('public: true'), key).toBe(key.startsWith('PUBLIC_'));
		}
	}
});
