import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { expect, test, vi } from 'vitest';
import { variables } from '../src/env';

// Inspect the declarations without resolving any values from the runner's environment.
vi.mock('@sveltejs/kit/env', () => ({ defineEnvVars: (definitions: unknown) => definitions }));

const web = ['.env.example', '.env.vercel.example'];
const platforms = [
	'.env.node.example',
	'.env.rust.example',
	'.env.cloudflare.example',
	'.dev.vars.example',
	'.env.ci.example',
	'.env.preview.example',
	'.env.staging.example',
	'.env.production.example'
];
const privateField = /_(?:KEY|SECRET|TOKEN|PASSWORD|CLIENT_ID|VERIFICATION|JSON|CREDENTIALS)$/;
const jsonExample = /^\s*#\s*(?:Example\s+)?((?:AI_MODELS_JSON|MCP_SERVERS_JSON)\s*=\s*.+)$/i;

function checkAssignments(source: string) {
	const env = parseEnv(source);
	const seen = new Set<string>();
	for (const [, key] of source.matchAll(/^[ \t]*(?:export[ \t]+)?(\w+)[ \t]*=/gm)) {
		if (seen.has(key)) throw new Error('Duplicate assignment for ' + key);
		seen.add(key);
	}
	for (const [key, value] of Object.entries(env)) {
		if (privateField.test(key) && value) {
			throw new Error('Expected blank ' + key);
		}
		if (/(?:_ENABLED|_INDEXABLE)$/.test(key) && value !== 'false') {
			throw new Error('Expected disabled ' + key);
		}
	}
	return Object.keys(env).sort();
}

test('only PUBLIC_ runtime variables are browser-visible', () => {
	expect(variables).toHaveProperty('CLOUDFLARE_EMAIL_TOKEN');
	for (const [key, definition] of Object.entries(variables)) {
		const isPublic = 'public' in definition && definition.public === true;
		expect(isPublic, key).toBe(key.startsWith('PUBLIC_'));
	}
});

test.each([...web, '.env.convex.example', ...platforms])('%s has safe defaults', (file) => {
	const source = readFileSync(file, 'utf8');
	const keys = checkAssignments(source);
	expect(source.trim()).not.toBe('');
	if (web.includes(file)) expect(keys).toEqual(Object.keys(variables).sort());
	if (file === '.env.convex.example') expect(keys).toEqual(['AUTH_CLIENT_ID']);

	for (const line of source.split(/\r?\n/)) {
		const example = line.match(jsonExample);
		if (!example) continue;
		const [value] = Object.values(parseEnv(example[1]));
		if (value) expect(() => JSON.parse(value)).not.toThrow();
	}
});

test.each(['AUTH_CLIENT_SECRET', 'PUBLIC_POSTHOG_KEY', 'CONVEX_DEPLOY_KEY'])(
	'rejects a populated %s without printing the credential',
	(key) => {
		const template = key + '=\n';
		expect(checkAssignments(template)).toEqual([key]);
		const populated = key + '="synthetic-only"';
		expect(() => checkAssignments(populated)).toThrow('Expected blank ' + key);
	}
);

test('duplicate keys and enabled integrations fail validation', () => {
	expect(() => checkAssignments('PORT=1\nPORT=2')).toThrow('Duplicate assignment');
	expect(() => checkAssignments('AI_ENABLED=true')).toThrow('Expected disabled');
});
