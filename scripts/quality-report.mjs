#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	QUALITY_REPORT_USAGE,
	QualityReportError,
	formatQualityReportMarkdown,
	loadQualityReport,
	parseQualityReportArgs,
	writeQualityArtifacts
} from './quality-report-lib.mjs';

/**
 * @typedef {{
 *   stdout?: { write(chunk: string): unknown };
 *   stderr?: { write(chunk: string): unknown };
 * }} QualityCliIo
 */

/**
 * @param {string[]} [argv]
 * @param {Record<string, string | undefined>} [env]
 * @param {QualityCliIo} [io]
 * @returns {number}
 */
export function runQualityReportCli(argv = process.argv.slice(2), env = process.env, io = {}) {
	const stdout = io.stdout ?? process.stdout;
	const stderr = io.stderr ?? process.stderr;
	try {
		const options = parseQualityReportArgs(argv, env);
		if (options.help) {
			stdout.write(`${QUALITY_REPORT_USAGE}\n`);
			return 0;
		}
		const report = loadQualityReport(options);
		let artifacts = null;
		if (!options.noArtifact && options.artifactDir) {
			artifacts = writeQualityArtifacts(options.artifactDir, report);
		}
		if (options.json) {
			stdout.write(`${JSON.stringify(report, null, 2)}\n`);
		} else {
			stdout.write(formatQualityReportMarkdown(report));
			if (artifacts) {
				stdout.write(`\nArtifacts: ${artifacts.jsonPath} ${artifacts.markdownPath}\n`);
			}
		}
		if (!report.ok) {
			stderr.write(`QUALITY REPORT FAILED: ${report.failures.join('; ')}\n`);
		}
		return report.exitCode;
	} catch (error) {
		const message =
			error instanceof QualityReportError
				? error.message
				: error instanceof Error
					? error.message
					: String(error);
		stderr.write(`QUALITY REPORT ERROR: ${message}\n`);
		return 2;
	}
}

const isMain =
	process.argv[1] &&
	realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
if (isMain) {
	process.exitCode = runQualityReportCli();
}
