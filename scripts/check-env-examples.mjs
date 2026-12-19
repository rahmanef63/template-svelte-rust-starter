#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { formatReport, validateEnvExamples } from './check-env-examples.lib.mjs';

const SCRIPT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `Usage: node scripts/check-env-examples.mjs [--root <dir>] [--json] [--no-trackable]

Validates every .env*.example and .dev.vars.example file in the repository:
- only existing example files are read; populated .env/.dev.vars files are never opened
- active keys must be declared in src/env.ts or in the consumed platform/CLI allowlist
- base web examples must include every src/env.ts key with matching public/private flags
- credential fields stay empty and document official HTTPS links, format hints and scope
- JSON examples parse, flags default off, and example files must not be gitignored

Exit code 0 when all checks pass, 1 when gaps remain.`;

function parseArgs(argv) {
	const options = { root: SCRIPT_ROOT, json: false, checkTrackable: true, help: false };
	for (let index = 0; index < argv.length; index += 1) {
		const arg = argv[index];
		if (arg === '--help' || arg === '-h') options.help = true;
		else if (arg === '--json') options.json = true;
		else if (arg === '--no-trackable') options.checkTrackable = false;
		else if (arg === '--root') {
			const value = argv[index + 1];
			if (!value) throw new Error('--root requires a directory path');
			options.root = path.resolve(value);
			index += 1;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return options;
}

try {
	const options = parseArgs(process.argv.slice(2));
	if (options.help) {
		console.log(USAGE);
		process.exitCode = 0;
	} else {
		const result = validateEnvExamples(options.root, {
			checkTrackable: options.checkTrackable
		});
		if (options.json) console.log(JSON.stringify(result, null, 2));
		else console.log(formatReport(result));
		process.exitCode = result.ok ? 0 : 1;
	}
} catch (error) {
	console.error(
		`Env example check error: ${error instanceof Error ? error.message : String(error)}`
	);
	process.exitCode = 1;
}
