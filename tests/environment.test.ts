import { expect, test } from 'vitest';
import * as environmentModule from '../scripts/check-env-examples.lib.mjs';

interface EnvError {
	code: string;
	file: string;
	line?: number;
	key?: string;
	message: string;
}

interface EnvCheckResult {
	ok: boolean;
	files: string[];
	errors: EnvError[];
}

interface EnvExamplesModule {
	validateEnvExamples: (root: string, options?: { checkTrackable?: boolean }) => EnvCheckResult;
}

const envExamples = environmentModule as unknown as EnvExamplesModule;

test('repository examples satisfy declared env keys, public/private flags and credential rules', () => {
	const result = envExamples.validateEnvExamples(process.cwd(), { checkTrackable: false });
	expect(result.files).toEqual(expect.arrayContaining(['.env.example', '.env.vercel.example']));
	expect(result.errors).toEqual([]);
	expect(result.ok).toBe(true);
});
