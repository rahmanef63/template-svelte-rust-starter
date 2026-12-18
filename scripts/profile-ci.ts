// Action pins mirror .github/workflows/ci.yml. Node follows the verify job's
// `node-version-file: .node-version` (22.24.0) instead of the profiles job's
// literal 24.24.0 so generated apps track their own .node-version.
const CHECKOUT = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1';
const SETUP_NODE = 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0';
const SETUP_BUN = 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6 # v2.2.0';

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
		'      - run: bun install --frozen-lockfile'
	];
	if (hasBackend) {
		lines.push(
			'      - run: cargo fmt --check --manifest-path backend/Cargo.toml',
			'      - run: cargo clippy --locked --manifest-path backend/Cargo.toml --all-targets -- -D warnings',
			'      - run: bun run test:api'
		);
	}
	lines.push('      - run: bun run verify');
	if (profile === 'demo') {
		lines.push(
			'      # Demo only: downloading three Playwright browsers and OS dependencies costs several minutes and a large download per run.',
			'      - run: bunx playwright install --with-deps chromium firefox webkit',
			'      - run: bun run test:e2e',
			'      - run: bun run test:dev'
		);
	} else {
		lines.push('      - run: bun run test:smoke');
	}
	return lines.join('\n') + '\n';
}
