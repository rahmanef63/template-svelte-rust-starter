// Action pins mirror .github/workflows/ci.yml. Node follows `node-version-file:
// .node-version` in every job so generated apps track their own runtime.
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0';
const SETUP_BUN = 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0';

const INSTALL_AUDIT = 'taiki-e/install-action@fa9a24974447b01f323a039fb99616ba813a2037 # v2.91.10';

const profiles: readonly string[] = ['site', 'data', 'rust', 'demo'];

export function profileCi(profile: 'site' | 'data' | 'rust' | 'demo'): string {
	if (!profiles.includes(profile)) throw new Error(`Unsupported CI profile: ${String(profile)}`);
	const hasBackend = profile === 'rust' || profile === 'demo';
	const lines = [
		'name: CI',
		'',
		'on:',
		'  push:',
		'    branches: [main]',
		'  pull_request:',
		'  workflow_dispatch:',
		'',
		'permissions:',
		'  contents: read',
		'',
		'concurrency:',
		'  group: ci-${{ github.ref }}',
		'  cancel-in-progress: true',
		'',
		'jobs:',
		'  verify:',
		'    runs-on: ubuntu-latest',
		`    timeout-minutes: ${profile === 'demo' ? 35 : 25}`,
		'    steps:',
		`      - uses: ${CHECKOUT}`,
		'        with:',
		'          persist-credentials: false',
		'      # Match the ci.yml verify job: the app .node-version selects Node.',
		`      - uses: ${SETUP_NODE}`,
		'        with:',
		'          node-version-file: .node-version',
		`      - uses: ${SETUP_BUN}`,
		'        with:',
		'          bun-version-file: package.json',
		'      - run: bun install --frozen-lockfile',
		'      - run: bun audit'
	];
	if (hasBackend) {
		lines.push(
			`      - uses: ${INSTALL_AUDIT}`,
			'        with:',
			'          tool: cargo-audit@0.23.0',
			'      - run: cargo audit --file backend/Cargo.lock',
			'      - run: cargo fmt --check --manifest-path backend/Cargo.toml',
			'      - run: cargo clippy --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings',
			'      - run: bun run test:api'
		);
	}
	lines.push(
		'      - run: bun run verify',
		'      - run: bun run build',
		'        env:',
		'          DEPLOY_TARGET: cloudflare',
		"          CLOUDFLARE_VITE_FORCE_LOCAL: 'true'",
		"          CF_SEND_TELEMETRY: 'false'"
	);
	if (profile === 'demo') {
		lines.push(
			'      - run: node scripts/check-convex-tree.mjs',
			'      # Demo only: downloading three Playwright browsers and OS dependencies costs several minutes and a large download per run.',
			'      - run: bunx playwright install --with-deps chromium firefox webkit',
			'      - run: bun run test:e2e',
			'      - run: bun run test:dev',
			'      - run: bun run test:pwa'
		);
	} else {
		lines.push('      - run: bun run test:smoke');
	}
	return lines.join('\n') + '\n';
}
