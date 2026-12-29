import { execFileSync } from 'node:child_process';
function run(command, args, target = 'vercel') {
	execFileSync(command, args, {
		stdio: 'inherit',
		env: {
			...process.env,
			DEPLOY_TARGET: target,
			WRANGLER_SEND_METRICS: 'false',
			CF_SEND_TELEMETRY: 'false',
			CLOUDFLARE_VITE_FORCE_LOCAL: 'true'
		}
	});
}
const manifest = ['--manifest-path', 'backend/Cargo.toml'];
run('bun', ['install', '--frozen-lockfile']);
run('bun', ['audit']);
run('cargo', ['audit', '--file', 'backend/Cargo.lock']);
run('cargo', ['fmt', '--check', ...manifest]);
run('cargo', ['clippy', '--locked', ...manifest, '--all-targets', '--', '-D', 'warnings']);
for (const script of [
	'test:api',
	'test:upgrade',
	'test:recovery',
	'test:staging:fixture',
	'verify',
	'test:e2e',
	'test:dev',
	'test:pwa',
	'test:profiles'
])
	run('bun', ['run', script]);
run('git', ['diff', '--exit-code', '--', 'src/convex/_generated']);
run('bun', ['run', 'build'], 'node');
run('node', ['scripts/smoke-node.mjs'], 'node');
run('node', ['scripts/smoke-rust.mjs'], 'node');
run('node', ['scripts/test-smoke-rust.mjs'], 'node');
run('bun', ['run', 'build', '--mode', 'starter-smoke'], 'cloudflare');
run('node', ['scripts/smoke-cloudflare.mjs'], 'cloudflare');
run('bun', ['run', 'cf', 'deploy', '--dry-run'], 'cloudflare');
