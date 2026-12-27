import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const repository = 'rahmanef63/template-svelte-rust-starter';
const ownerEmail = '71124675+rahmanef63@users.noreply.github.com';
const wrongIdentity = /^(?:(?:[0-9]+\+)?rahman|7253657\+[^@]+)@users\.noreply\.github\.com$/i;
const objectId = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;

function git(args) {
	const result = spawnSync('git', args, { encoding: 'utf8' });
	if (result.status !== 0) throw new Error('Git could not read the required identity or history.');
	return result.stdout.trim();
}

function preflight() {
	if (git(['rev-parse', '--is-inside-work-tree']) !== 'true') {
		throw new Error('Run this preflight from the repository working tree.');
	}
	if (git(['config', '--bool', '--get', 'user.useConfigOnly']) !== 'true') {
		throw new Error('Set user.useConfigOnly=true for this repository before committing.');
	}
	for (const key of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
		const ident = git(['var', key]);
		const email = /^.+ <([^<>\n]+)> [0-9]+ [+-][0-9]{4}$/.exec(ident)?.[1];
		if (email !== ownerEmail) {
			throw new Error(key + ' does not resolve to the documented maintainer noreply address.');
		}
	}
	console.log('Commit identity preflight passed for the upstream maintainer.');
}

function checkPullRequest(event) {
	if (event?.repository?.full_name !== repository) return 'Skipped: not the upstream repository.';
	const pr = event.pull_request;
	if (!pr?.user?.type || !pr?.head?.repo?.id || !pr?.base?.repo?.id) {
		throw new Error('Missing pull request account or repository metadata.');
	}
	if (pr.user.login === 'dependabot[bot]' && pr.user.id === 49699333) {
		return 'Skipped: Dependabot.';
	}
	if (pr.user.type !== 'User') return 'Skipped: non-human pull request.';
	if (pr.head.repo.id !== pr.base.repo.id) return 'Skipped: fork pull request.';

	const { base, head } = pr;
	if (
		typeof base.sha !== 'string' ||
		typeof head.sha !== 'string' ||
		!objectId.test(base.sha) ||
		!objectId.test(head.sha)
	) {
		throw new Error('Missing or invalid pull request commit IDs.');
	}
	if (git(['rev-parse', '--is-shallow-repository']) !== 'false') {
		throw new Error('Full Git history is required; check out with fetch-depth: 0.');
	}

	const rows = git(['log', '--format=%H%x00%ae%x00%ce', base.sha + '..' + head.sha, '--']);
	const commits = rows ? rows.split('\n') : [];
	let failed = false;
	for (const row of commits) {
		const [sha, author, committer] = row.split('\0');
		if (!objectId.test(sha) || !author || !committer) {
			throw new Error('Cannot read author and committer for a new pull request commit.');
		}
		const fields = [];
		if (wrongIdentity.test(author.trim())) fields.push('author');
		if (wrongIdentity.test(committer.trim())) fields.push('committer');
		if (fields.length) {
			console.error(sha.slice(0, 12) + ': wrong GitHub attribution in ' + fields.join(' and '));
			failed = true;
		}
	}
	if (failed) {
		throw new Error('Correct the identity for the new branch commits; do not rewrite main.');
	}
	return 'Checked ' + commits.length + ' new commit(s) for the known misattribution.';
}

try {
	const [mode, eventFile] = process.argv.slice(2);
	if (mode === 'preflight' && !eventFile) preflight();
	else if (mode === 'pull-request' && eventFile) {
		let event;
		try {
			event = JSON.parse(readFileSync(eventFile, 'utf8'));
		} catch {
			throw new Error('Could not read the pull request event JSON.');
		}
		console.log(checkPullRequest(event));
	} else {
		throw new Error(
			'Usage: node .github/scripts/commit-identity.mjs preflight|pull-request [event]'
		);
	}
} catch (error) {
	console.error(error instanceof Error ? error.message : 'Commit identity check failed.');
	process.exitCode = 1;
}
