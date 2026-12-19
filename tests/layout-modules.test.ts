import { expect, test, vi } from 'vitest';
import { load } from '../src/routes/+layout';

const flags = vi.hoisted(() => ({
	PUBLIC_CONVEX_URL: '',
	PUBLIC_PWA_ENABLED: 'false',
	PUBLIC_WEBMCP_ENABLED: 'false'
}));
const runtime = vi.hoisted(() => ({ browser: true, dev: false }));
const loaded = vi.hoisted(() => new Set<string>());

vi.mock('$app/env/public', () => flags);
vi.mock('$app/env', () => runtime);
vi.mock('convex-svelte', () => {
	loaded.add('convex');
	return { setupConvex: vi.fn(), setupAuth: vi.fn() };
});
vi.mock('#lib/pwa/PwaControls.svelte', () => {
	loaded.add('pwa');
	return { default: vi.fn() };
});
vi.mock('../tooling/agents/webmcp-starter.ts', () => {
	loaded.add('webmcp');
	return { registerStarterWebMcp: vi.fn() };
});

const data = { auth: { enabled: false, session: null }, rustConfigured: false };
const loadLayout = () => load({ data } as Parameters<typeof load>[0]);

test('optional layout modules load only when configured for this runtime', async () => {
	const clean = await loadLayout();
	expect(clean).toMatchObject(data);
	expect(loaded.size).toBe(0);

	flags.PUBLIC_WEBMCP_ENABLED = 'true';
	runtime.browser = false;
	expect((await loadLayout()).registerWebMcp).toBeUndefined();
	expect(loaded.size).toBe(0);

	runtime.browser = true;
	runtime.dev = true;
	flags.PUBLIC_PWA_ENABLED = 'true';
	expect((await loadLayout()).PwaControls).toBeUndefined();
	expect([...loaded]).toEqual(['webmcp']);

	runtime.dev = false;
	flags.PUBLIC_CONVEX_URL = 'http://127.0.0.1:3210';
	const layout = await loadLayout();
	expect(layout.convex?.setupConvex).toBeTypeOf('function');
	expect(layout.convex?.setupAuth).toBeTypeOf('function');
	expect(layout.PwaControls).toBeTypeOf('function');
	expect(layout.registerWebMcp).toBeTypeOf('function');
});
