#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	EXIT,
	StagingConfigError,
	USAGE,
	createFixtureStagingConfig,
	formatCliConfigError,
	formatStagingReport,
	redactSecrets,
	resolveRunConfig,
	runStagingAcceptance,
	safeErrorSummary,
	secretValuesFromEnv
} from './staging-core.mjs';
import { startStagingFixtures } from './staging-fixtures.mjs';

export { EXIT, runStagingAcceptance };

export async function runFixture(options = {}) {
	const fixtures = await startStagingFixtures({ authProfile: options.authProfile });
	try {
		const config = createFixtureStagingConfig(fixtures, options);
		const report = await runStagingAcceptance(config, fixtures.env, {
			fetchImpl: options.fetchImpl
		});
		return {
			report,
			secrets: secretValuesFromEnv(fixtures.env),
			fixtureState: fixtures.state
		};
	} finally {
		await fixtures.close();
	}
}

export async function main(argv = process.argv.slice(2), env = process.env) {
	let config;
	try {
		config = resolveRunConfig(argv, env);
	} catch (error) {
		console.error(formatCliConfigError(error));
		return error instanceof StagingConfigError && error.code === 'no-target'
			? EXIT.NO_TARGET
			: EXIT.INVALID_CONFIG;
	}
	if (config.help) {
		process.stdout.write(`${USAGE}\n`);
		return EXIT.PASS;
	}

	let report;
	let secrets = secretValuesFromEnv(env);
	try {
		if (config.mode === 'fixture-local') {
			const fixtures = await startStagingFixtures({ authProfile: config.authProfile });
			try {
				secrets = [...secrets, ...secretValuesFromEnv(fixtures.env)];
				const fixtureConfig = createFixtureStagingConfig(fixtures, config);
				report = await runStagingAcceptance(fixtureConfig, fixtures.env);
			} finally {
				await fixtures.close();
			}
		} else {
			report = await runStagingAcceptance(config, env);
		}
	} catch (error) {
		console.error(`FAIL: staging runner ended unexpectedly (${safeErrorSummary(error)}).`);
		return EXIT.FAIL;
	}

	const rawOutput = config.json ? JSON.stringify(report, null, 2) : formatStagingReport(report);
	const output = redactSecrets(rawOutput, secrets);
	process.stdout.write(`${output}\n`);
	if (report.exitCode !== EXIT.PASS) {
		const statuses = report.cases
			.filter((item) => item.status !== 'PASS')
			.map((item) => `${item.id}=${item.status}`)
			.join(', ');
		console.error(
			`STAGING ACCEPTANCE ${statusLabel(report.exitCode)} (exit ${report.exitCode}): ${statuses}`
		);
	}
	return report.exitCode;
}

function statusLabel(code) {
	switch (code) {
		case EXIT.PASS:
			return 'PASS';
		case EXIT.FAIL:
			return 'FAIL';
		case EXIT.BLOCKED:
			return 'BLOCKED';
		case EXIT.INVALID_CONFIG:
			return 'UNTESTED_INVALID_CONFIG';
		case EXIT.NO_TARGET:
			return 'UNTESTED_NO_TARGET';
		default:
			return 'UNTESTED';
	}
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	try {
		process.exitCode = await main();
	} catch (error) {
		console.error(`FAIL: staging runner error (${safeErrorSummary(error)}).`);
		process.exitCode = EXIT.FAIL;
	}
}
