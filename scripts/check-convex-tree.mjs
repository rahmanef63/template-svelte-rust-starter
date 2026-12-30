import { execFileSync } from 'node:child_process';

// Check the index and new files too. Never print generated file contents.
const changes = execFileSync(
	'git',
	['status', '--porcelain=v1', '--untracked-files=all', '--', 'src/convex/_generated'],
	{ encoding: 'utf8' }
);
if (changes) {
	console.error('Convex generated files differ from the committed tree. Review and commit them.');
	process.exitCode = 1;
}
