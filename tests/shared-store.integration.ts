import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { hashQuotaKey } from '../src/lib/server/limits/quota';
import { createMcpAuditEvent } from '../src/lib/server/mcp/audit';
import type { McpAuditEvent } from '../src/lib/server/mcp/contracts';
import { createMcpPrincipal } from '../src/lib/server/mcp/identity';
import { createExecutionKey } from '../src/lib/server/mcp/ledger';

type WorkerError = { name: string; message: string; code?: string };
type WorkerResponse = { ok: true; value: unknown } | { ok: false; error: WorkerError };
type ExecuteAttempt =
	{ outcome: 'resolved'; output: unknown } | { outcome: 'rejected'; error: WorkerError };
type ExecuteResult = {
	key: string;
	results: ExecuteAttempt[];
	dispatchCount: number;
	injectedFaultCount: number;
	protocolCalls: string[];
	auditEvents: McpAuditEvent[];
	record: { key?: string; status?: string; reasonCode?: string } | null;
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const workerPath = path.join(import.meta.dirname, 'shared-store.worker.ts');
const bridgePath = path.join(import.meta.dirname, 'shared-store-redis-bridge.mjs');

let bridgeProcess: ChildProcess | undefined;

function startBridge(redisUrl: string, token: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bridgePath], {
			env: {
				...process.env,
				REDIS_URL: redisUrl,
				BRIDGE_HOST: '127.0.0.1',
				BRIDGE_PORT: '0',
				BRIDGE_TOKEN: token
			},
			stdio: ['ignore', 'pipe', 'pipe']
		});
		bridgeProcess = child;
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => {
			child.kill('SIGTERM');
			reject(new Error(`bridge did not start: ${stderr.slice(0, 400)}`));
		}, 5_000);
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
			const match = stdout.match(/listening (http:\/\/[^\s]+)/);
			if (match) {
				clearTimeout(timer);
				resolve(match[1]);
			}
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.on('exit', (code) => {
			if (!stdout.includes('listening')) {
				clearTimeout(timer);
				reject(new Error(`bridge exited with ${code}: ${stderr.slice(0, 400)}`));
			}
		});
	});
}

function runWorker(
	job: Record<string, unknown>,
	env: Record<string, string>
): Promise<WorkerResponse> {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [workerPath], {
			env: { ...process.env, ...env },
			stdio: ['pipe', 'pipe', 'pipe']
		});
		let stdout = '';
		let stderr = '';
		child.stdout.on('data', (chunk: Buffer) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', reject);
		child.on('close', (code) => {
			if (code !== 0) {
				reject(new Error(`worker exited with ${code}: ${stderr.slice(0, 500)}`));
				return;
			}
			try {
				resolve(JSON.parse(stdout) as WorkerResponse);
			} catch {
				reject(new Error(`worker returned invalid JSON: ${stdout.slice(0, 200)}`));
			}
		});
		child.stdin.end(JSON.stringify(job));
	});
}

async function main() {
	let storeUrl = process.env.SHARED_STORE_URL?.trim() || '';
	let storeToken = process.env.SHARED_STORE_TOKEN || '';
	if (!storeUrl) {
		const redisUrl = process.env.SHARED_STORE_REDIS_URL?.trim();
		if (!redisUrl) {
			console.error(
				'Set SHARED_STORE_URL (and optional SHARED_STORE_TOKEN/SHARED_STORE_PREFIX), or set SHARED_STORE_REDIS_URL to auto-start the local bridge fixture.'
			);
			process.exit(2);
		}
		storeToken = storeToken || 'synthetic-fixture-token';
		storeUrl = await startBridge(redisUrl, storeToken);
	}
	const env: Record<string, string> = {
		SHARED_STORE_URL: storeUrl,
		SHARED_STORE_TOKEN: storeToken
	};
	const worker = (job: Record<string, unknown>) => runWorker(job, env);
	const workerOk = async <T = unknown>(job: Record<string, unknown>): Promise<T> => {
		const response = await worker(job);
		if (!response.ok)
			throw new Error(
				`Expected worker success, got ${response.error.name}: ${response.error.message}`
			);
		return response.value as T;
	};
	const workerError = async (job: Record<string, unknown>): Promise<WorkerError> => {
		const response = await worker(job);
		if (response.ok) throw new Error('Expected worker failure, got success.');
		return response.error;
	};
	const attemptError = (result: ExecuteResult): string => {
		const first = result.results[0];
		if (!first || first.outcome === 'resolved') return 'resolved';
		return first.error.code ? `${first.error.name}:${first.error.code}` : first.error.name;
	};

	const requested = (process.env.SHARED_STORE_PREFIX || 'starter')
		.toLowerCase()
		.replace(/[^a-z0-9_-]/g, '-')
		.replace(/^[^a-z0-9]+/, '');
	const base = `${(requested || 'starter').slice(0, 36)}${Date.now().toString(36)}${process.pid.toString(36)}`;
	const prefixFor = (suffix: string) => `${base}-${suffix}`;
	const operator = createMcpPrincipal('operator', 'synthetic-integration-operator-token');
	const connection = 'test';

	let checks = 0;
	const scenarios: Array<[string, () => Promise<void>]> = [
		[
			'quota atomic race across four processes and real-time window expiry',
			async () => {
				const prefix = prefixFor('q1');
				const key = hashQuotaKey('operator', 'synthetic-integration-principal');
				const startAt = Date.now() + 700;
				const responses = await Promise.all(
					Array.from({ length: 4 }, () =>
						workerOk<Array<Record<string, unknown>>>({
							action: 'quota-race',
							config: { prefix },
							key,
							limit: 20,
							windowMs: 60_000,
							count: 15,
							startAt
						})
					)
				);
				const decisions = responses.flat();
				assert.equal(decisions.length, 60);
				const allowed = decisions.filter((decision) => decision.allowed === true);
				const denied = decisions.filter((decision) => decision.allowed === false);
				assert.equal(allowed.length, 20);
				assert.equal(denied.length, 40);
				assert.deepEqual(
					allowed.map((decision) => Number(decision.remaining)).sort((a, b) => a - b),
					Array.from({ length: 20 }, (_, index) => index)
				);
				const resetAt = Number(allowed[0].resetAt);
				assert.ok(Number.isSafeInteger(resetAt) && resetAt > Date.now());
				for (const decision of decisions) assert.equal(Number(decision.resetAt), resetAt);
				for (const decision of denied) {
					assert.equal(decision.remaining, 0);
					assert.ok(Number(decision.retryAfterSeconds) >= 1);
				}
				checks++;

				const expiryKey = hashQuotaKey('session', 'synthetic-expiry-principal');
				await workerOk({
					action: 'quota-race',
					config: { prefix },
					key: expiryKey,
					limit: 2,
					windowMs: 250,
					count: 2
				});
				const deniedNow = await workerOk<Record<string, unknown>>({
					action: 'quota-consume',
					config: { prefix },
					key: expiryKey,
					limit: 2,
					windowMs: 250
				});
				assert.equal(deniedNow.allowed, false);
				const resetBefore = Number(deniedNow.resetAt);
				await sleep(450);
				const fresh = await workerOk<Record<string, unknown>>({
					action: 'quota-consume',
					config: { prefix },
					key: expiryKey,
					limit: 2,
					windowMs: 250
				});
				assert.equal(fresh.allowed, true);
				assert.equal(fresh.remaining, 1);
				assert.ok(Number(fresh.resetAt) > resetBefore);
				checks++;
			}
		],
		[
			'duplicate claim, owner/tool/argument digest separation and cross-process finish',
			async () => {
				const prefix = prefixFor('l1');
				const canonical = createExecutionKey(operator.id, connection, 'write_note', { b: 2, a: 1 });
				assert.equal(
					canonical,
					createExecutionKey(operator.id, connection, 'write_note', { a: 1, b: 2 })
				);
				const beginJob = {
					action: 'ledger-begin',
					config: { prefix },
					key: canonical,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				};
				const started = await workerOk<Record<string, unknown>>(beginJob);
				assert.equal(started.status, 'started');
				assert.match(String(started.leaseToken), /^[0-9a-f]{32}$/);
				const concurrent = await workerOk<Record<string, unknown>>(beginJob);
				assert.equal(concurrent.status, 'conflict');
				assert.equal(concurrent.executionRef, canonical.slice(0, 16));

				const mismatchOwner = await workerError({
					...beginJob,
					principalId: 'sha256:' + '0'.repeat(64)
				});
				assert.equal(mismatchOwner.name, 'McpRuntimeUnavailableError');
				assert.match(mismatchOwner.message, /identity mismatch/);
				const mismatchTool = await workerError({ ...beginJob, tool: 'other_tool' });
				assert.equal(mismatchTool.name, 'McpRuntimeUnavailableError');

				const otherKeys = [
					createExecutionKey('sha256:' + '1'.repeat(64), connection, 'write_note', { a: 1, b: 2 }),
					createExecutionKey(operator.id, 'other-connection', 'write_note', { a: 1, b: 2 }),
					createExecutionKey(operator.id, connection, 'other_tool', { a: 1, b: 2 }),
					createExecutionKey(operator.id, connection, 'write_note', { a: 1, b: 3 })
				];
				for (const key of otherKeys) assert.notEqual(key, canonical);
				assert.equal(new Set(otherKeys).size, 4);
				for (const key of otherKeys) {
					const result = await workerOk<Record<string, unknown>>({
						...beginJob,
						key,
						principalId: key === otherKeys[0] ? 'sha256:' + '1'.repeat(64) : operator.id,
						connection: key === otherKeys[1] ? 'other-connection' : connection,
						tool: key === otherKeys[2] ? 'other_tool' : 'write_note'
					});
					assert.equal(result.status, 'started');
				}
				const canonicalAgain = await workerOk<Record<string, unknown>>(beginJob);
				assert.equal(canonicalAgain.status, 'conflict');

				const wrongToken = await workerError({
					action: 'ledger-complete',
					config: { prefix },
					key: canonical,
					leaseToken: 'f'.repeat(32)
				});
				assert.equal(wrongToken.name, 'McpRuntimeUnavailableError');
				assert.match(wrongToken.message, /lease token/);
				await workerOk({
					action: 'ledger-complete',
					config: { prefix },
					key: canonical,
					leaseToken: started.leaseToken
				});
				const duplicate = await workerOk<Record<string, unknown>>(beginJob);
				assert.equal(duplicate.status, 'duplicate');
				const read = await workerOk<Record<string, unknown>>({
					action: 'ledger-read',
					config: { prefix },
					key: canonical
				});
				assert.equal(read.status, 'succeeded');
				checks++;
			}
		],
		[
			'finish lease token consistency, cancel-before-submit and unknown outcome',
			async () => {
				const prefix = prefixFor('l2');
				const key = createExecutionKey(operator.id, connection, 'write_note', { step: 'token' });
				const begin = async (jobKey: string) =>
					workerOk<Record<string, unknown>>({
						action: 'ledger-begin',
						config: { prefix },
						key: jobKey,
						principalId: operator.id,
						connection,
						tool: 'write_note'
					});
				const started = await begin(key);
				const token = String(started.leaseToken);
				const assertSubmitted = async () =>
					assert.equal(
						(
							await workerOk<Record<string, unknown>>({
								action: 'ledger-read',
								config: { prefix },
								key
							})
						).status,
						'submitted'
					);
				for (const job of [
					{ action: 'ledger-complete', config: { prefix }, key },
					{ action: 'ledger-complete', config: { prefix }, key, leaseToken: '' },
					{ action: 'ledger-uncertain', config: { prefix }, key, reasonCode: 'call-failed' },
					{
						action: 'ledger-uncertain',
						config: { prefix },
						key,
						reasonCode: 'call-failed',
						leaseToken: ''
					},
					{ action: 'ledger-cancel', config: { prefix }, key },
					{ action: 'ledger-cancel', config: { prefix }, key, leaseToken: '' }
				]) {
					const missing = await workerError(job);
					assert.equal(missing.name, 'McpRuntimeUnavailableError');
					assert.match(missing.message, /leaseToken/);
					await assertSubmitted();
				}
				assert.equal(
					(
						await workerError({
							action: 'ledger-complete',
							config: { prefix },
							key,
							leaseToken: '0'.repeat(32)
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				await assertSubmitted();
				assert.equal(
					(
						await workerError({
							action: 'ledger-uncertain',
							config: { prefix },
							key,
							reasonCode: 'call-failed',
							leaseToken: '0'.repeat(32)
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				await assertSubmitted();
				assert.equal(
					(
						await workerError({
							action: 'ledger-cancel',
							config: { prefix },
							key,
							leaseToken: '0'.repeat(32)
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				await assertSubmitted();
				await workerOk({ action: 'ledger-cancel', config: { prefix }, key, leaseToken: token });
				assert.equal(
					await workerOk({
						action: 'ledger-read',
						config: { prefix },
						key
					}),
					null
				);
				const restarted = await begin(key);
				assert.equal(restarted.status, 'started');
				const restartedToken = String(restarted.leaseToken);
				assert.notEqual(restartedToken, token);
				for (const job of [
					{ action: 'ledger-complete', config: { prefix }, key, leaseToken: token },
					{
						action: 'ledger-uncertain',
						config: { prefix },
						key,
						reasonCode: 'call-failed',
						leaseToken: token
					},
					{ action: 'ledger-cancel', config: { prefix }, key, leaseToken: token }
				]) {
					const stale = await workerError(job);
					assert.equal(stale.name, 'McpRuntimeUnavailableError');
					assert.match(stale.message, /lease token/);
					await assertSubmitted();
				}
				await workerOk({
					action: 'ledger-complete',
					config: { prefix },
					key,
					leaseToken: restartedToken
				});
				assert.equal(
					(
						await workerOk<Record<string, unknown>>({
							action: 'ledger-read',
							config: { prefix },
							key
						})
					).status,
					'succeeded'
				);

				const uncertainKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'uncertain'
				});
				const claim = await begin(uncertainKey);
				assert.equal(
					(
						await workerError({
							action: 'ledger-uncertain',
							config: { prefix },
							key: uncertainKey,
							reasonCode: 'call-failed',
							leaseToken: '0'.repeat(32)
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				assert.equal(
					(
						await workerOk<Record<string, unknown>>({
							action: 'ledger-read',
							config: { prefix },
							key: uncertainKey
						})
					).status,
					'submitted'
				);
				await workerOk({
					action: 'ledger-uncertain',
					config: { prefix },
					key: uncertainKey,
					reasonCode: 'call-failed',
					leaseToken: claim.leaseToken
				});
				const uncertainRecord = await workerOk<Record<string, unknown>>({
					action: 'ledger-read',
					config: { prefix },
					key: uncertainKey
				});
				assert.equal(uncertainRecord.status, 'uncertain');
				assert.equal(uncertainRecord.reasonCode, 'call-failed');
				const replay = await begin(uncertainKey);
				assert.equal(replay.status, 'uncertain');
				for (const completeJob of [
					{ action: 'ledger-complete', config: { prefix }, key: uncertainKey },
					{
						action: 'ledger-complete',
						config: { prefix },
						key: uncertainKey,
						leaseToken: claim.leaseToken
					}
				]) {
					assert.equal((await workerError(completeJob)).name, 'McpRuntimeUnavailableError');
				}
				await workerOk({
					action: 'ledger-uncertain',
					config: { prefix },
					key: uncertainKey,
					reasonCode: 'call-failed',
					leaseToken: claim.leaseToken
				});
				assert.equal(
					(
						await workerOk<Record<string, unknown>>({
							action: 'ledger-read',
							config: { prefix },
							key: uncertainKey
						})
					).status,
					'uncertain'
				);

				const succeededKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'succeeded'
				});
				const succeededClaim = await begin(succeededKey);
				await workerOk({
					action: 'ledger-complete',
					config: { prefix },
					key: succeededKey,
					leaseToken: succeededClaim.leaseToken
				});
				await workerOk({
					action: 'ledger-complete',
					config: { prefix },
					key: succeededKey,
					leaseToken: succeededClaim.leaseToken
				});
				const wrongTokenAfterComplete = await workerError({
					action: 'ledger-complete',
					config: { prefix },
					key: succeededKey,
					leaseToken: '0'.repeat(32)
				});
				assert.equal(wrongTokenAfterComplete.name, 'McpRuntimeUnavailableError');
				await workerOk({
					action: 'ledger-uncertain',
					config: { prefix },
					key: succeededKey,
					reasonCode: 'late-failure',
					leaseToken: succeededClaim.leaseToken
				});
				assert.equal(
					(
						await workerOk<Record<string, unknown>>({
							action: 'ledger-read',
							config: { prefix },
							key: succeededKey
						})
					).status,
					'succeeded'
				);
				checks++;
			}
		],
		[
			'crash/restart lease expiry becomes uncertain and retention TTL bounds records',
			async () => {
				const prefix = prefixFor('l3');
				const leaseConfig = { prefix, leaseMs: 250, executionRetentionMs: 10_000 };
				const crashedKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'crashed'
				});
				const crashed = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: leaseConfig,
					key: crashedKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				assert.equal(crashed.status, 'started');
				await sleep(450);
				const afterCrash = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: leaseConfig,
					key: crashedKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				assert.equal(afterCrash.status, 'uncertain');
				const record = await workerOk<Record<string, unknown>>({
					action: 'ledger-read',
					config: leaseConfig,
					key: crashedKey
				});
				assert.equal(record.status, 'uncertain');
				assert.equal(record.reasonCode, 'lease-expired');
				assert.equal(
					(
						await workerError({
							action: 'ledger-complete',
							config: leaseConfig,
							key: crashedKey,
							leaseToken: crashed.leaseToken
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				const repeat = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: leaseConfig,
					key: crashedKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				assert.equal(repeat.status, 'uncertain');

				const staleCancelPrefix = prefixFor('l5');
				const staleConfig = {
					prefix: staleCancelPrefix,
					leaseMs: 150,
					executionRetentionMs: 5_000
				};
				const directExpireKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'complete-after-lease-expiry'
				});
				const directClaim = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: leaseConfig,
					key: directExpireKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				await sleep(350);
				const expiredComplete = await workerError({
					action: 'ledger-complete',
					config: leaseConfig,
					key: directExpireKey,
					leaseToken: directClaim.leaseToken
				});
				assert.equal(expiredComplete.name, 'McpRuntimeUnavailableError');
				assert.match(expiredComplete.message, /lease expired/i);
				const directRecord = await workerOk<Record<string, unknown>>({
					action: 'ledger-read',
					config: leaseConfig,
					key: directExpireKey
				});
				assert.equal(directRecord.status, 'uncertain');
				assert.equal(directRecord.reasonCode, 'lease-expired');
				const directReplay = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: leaseConfig,
					key: directExpireKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				assert.equal(directReplay.status, 'uncertain');
				assert.equal(
					(
						await workerError({
							action: 'ledger-complete',
							config: leaseConfig,
							key: directExpireKey,
							leaseToken: directClaim.leaseToken
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				assert.equal(
					(
						await workerOk<Record<string, unknown>>({
							action: 'ledger-read',
							config: leaseConfig,
							key: directExpireKey
						})
					).status,
					'uncertain'
				);

				const staleKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'stale-cancel'
				});
				const staleClaim = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: staleConfig,
					key: staleKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				await sleep(250);
				assert.equal(
					(
						await workerError({
							action: 'ledger-cancel',
							config: staleConfig,
							key: staleKey
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				await workerOk({
					action: 'ledger-cancel',
					config: staleConfig,
					key: staleKey,
					leaseToken: staleClaim.leaseToken
				});
				const staleRecord = await workerOk<Record<string, unknown>>({
					action: 'ledger-read',
					config: staleConfig,
					key: staleKey
				});
				assert.equal(staleRecord.status, 'uncertain');
				assert.equal(staleRecord.reasonCode, 'lease-expired');

				const ttlPrefix = prefixFor('l4');
				const ttlConfig = { prefix: ttlPrefix, leaseMs: 150, executionRetentionMs: 1_000 };
				const ttlKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'retention-ttl'
				});
				const ttlClaim = await workerOk<Record<string, unknown>>({
					action: 'ledger-begin',
					config: ttlConfig,
					key: ttlKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				await workerOk({
					action: 'ledger-complete',
					config: ttlConfig,
					key: ttlKey,
					leaseToken: ttlClaim.leaseToken
				});
				await sleep(1_300);
				assert.equal(
					await workerOk({
						action: 'ledger-read',
						config: ttlConfig,
						key: ttlKey
					}),
					null
				);
				checks++;
			}
		],
		[
			'audit is redacted, bounded across processes and preserves allowlisted order',
			async () => {
				const prefix = prefixFor('a1');
				const config = { prefix, maxAuditEvents: 3, auditRetentionMs: 60_000 };
				const makeEvent = (index: number, outcome: string, tool: string) =>
					createMcpAuditEvent(
						{
							principal: operator,
							connection,
							tool,
							operation: 'execute',
							access: 'write',
							outcome: outcome as McpAuditEvent['outcome'],
							reasonCode: 'submitted',
							executionRef: createExecutionKey(operator.id, connection, tool, { index }).slice(
								0,
								16
							),
							durationMs: index
						},
						1_700_000_000_000 + index
					);
				const events = [
					makeEvent(0, 'submitted', 'tool_zero'),
					makeEvent(1, 'succeeded', 'tool_one'),
					makeEvent(2, 'failed', 'tool_two'),
					makeEvent(3, 'denied', 'tool_three'),
					makeEvent(4, 'uncertain', 'tool_four')
				];
				await workerOk({ action: 'audit-record', config, event: events[0] });
				await workerOk({
					action: 'audit-record',
					config,
					event: {
						...events[1],
						arguments: { apiKey: 'synthetic-audit-secret-argument' },
						token: 'synthetic-audit-secret-token'
					}
				});
				await workerOk({ action: 'audit-record', config, event: events[2] });
				await workerOk({ action: 'audit-record', config, event: events[3] });
				await workerOk({
					action: 'audit-record',
					config,
					event: {
						...events[4],
						authorization: 'Bearer synthetic-audit-secret-authorization'
					}
				});
				const snapshot = await workerOk<McpAuditEvent[]>({
					action: 'audit-snapshot',
					config
				});
				assert.equal(snapshot.length, 3);
				assert.deepEqual(
					snapshot.map((event) => event.tool),
					['tool_two', 'tool_three', 'tool_four']
				);
				const serialized = JSON.stringify(snapshot);
				for (const secret of [
					'synthetic-audit-secret-argument',
					'synthetic-audit-secret-token',
					'synthetic-audit-secret-authorization',
					'synthetic-integration-operator-token'
				])
					assert.ok(!serialized.includes(secret));
				for (const event of snapshot) {
					assert.deepEqual(Object.keys(event).sort(), [
						'access',
						'at',
						'connection',
						'durationMs',
						'executionRef',
						'operation',
						'outcome',
						'principalId',
						'principalKind',
						'reasonCode',
						'tool',
						'version'
					]);
				}
				const limited = await workerOk<McpAuditEvent[]>({
					action: 'audit-snapshot',
					config,
					snapshotLimit: 2
				});
				assert.equal(limited.length, 2);
				const invalid = await workerError({
					action: 'audit-record',
					config,
					event: { ...events[0], principalId: 'raw-token' }
				});
				assert.equal(invalid.name, 'TypeError');
				const stillBounded = await workerOk<McpAuditEvent[]>({
					action: 'audit-snapshot',
					config
				});
				assert.equal(stillBounded.length, 3);
				checks++;
			}
		],
		[
			'finish backend errors fail closed through the application path with real Redis',
			async () => {
				const prefix = prefixFor('f2');
				const key = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'finish-backend-error'
				});
				const beginJob = {
					action: 'ledger-begin',
					config: { prefix },
					key,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				};
				const claim = await workerOk<Record<string, unknown>>(beginJob);
				assert.equal(claim.status, 'started');
				const assertSubmitted = async () =>
					assert.equal(
						(
							await workerOk<Record<string, unknown>>({
								action: 'ledger-read',
								config: { prefix },
								key
							})
						).status,
						'submitted'
					);
				if (storeToken) {
					const wrongTokenConfig = { prefix, token: 'synthetic-wrong-token' };
					for (const job of [
						{
							action: 'ledger-complete',
							config: wrongTokenConfig,
							key,
							leaseToken: claim.leaseToken
						},
						{
							action: 'ledger-uncertain',
							config: wrongTokenConfig,
							key,
							reasonCode: 'call-failed',
							leaseToken: claim.leaseToken
						},
						{
							action: 'ledger-cancel',
							config: wrongTokenConfig,
							key,
							leaseToken: claim.leaseToken
						}
					]) {
						const failure = await workerError(job);
						assert.equal(failure.name, 'McpRuntimeUnavailableError');
						assert.ok(!failure.message.includes('synthetic-wrong-token'));
						assert.ok(!failure.message.includes(String(claim.leaseToken)));
						assert.ok(!failure.message.includes(key));
						await assertSubmitted();
					}
				}
				const offlineConfig = { prefix, url: 'http://127.0.0.1:1', timeoutMs: 300 };
				for (const job of [
					{
						action: 'ledger-complete',
						config: offlineConfig,
						key,
						leaseToken: claim.leaseToken
					},
					{
						action: 'ledger-uncertain',
						config: offlineConfig,
						key,
						reasonCode: 'call-failed',
						leaseToken: claim.leaseToken
					},
					{
						action: 'ledger-cancel',
						config: offlineConfig,
						key,
						leaseToken: claim.leaseToken
					}
				]) {
					const failure = await workerError(job);
					assert.equal(failure.name, 'McpRuntimeUnavailableError');
					assert.ok(!failure.message.includes(String(claim.leaseToken)));
					await assertSubmitted();
				}
				await workerOk({
					action: 'ledger-complete',
					config: { prefix },
					key,
					leaseToken: claim.leaseToken
				});
				assert.equal(
					(
						await workerOk<Record<string, unknown>>({
							action: 'ledger-read',
							config: { prefix },
							key
						})
					).status,
					'succeeded'
				);
				checks++;
			}
		],
		[
			'executeRemoteTool claims once across parallel and independent processes with real shared ledger',
			async () => {
				const prefix = prefixFor('x1');
				const config = { prefix, leaseMs: 5_000, executionRetentionMs: 60_000 };
				const tool = 'write_note';
				const args = { text: 'cross-process race mutation' };
				const startAt = Date.now() + 700;
				const jobs = Array.from({ length: 3 }, () => ({
					action: 'execute-tool',
					config,
					tool,
					args,
					remoteDelayMs: 250,
					startAt
				}));
				const results = await Promise.all(jobs.map((job) => workerOk<ExecuteResult>(job)));
				const expectedKey = createExecutionKey(operator.id, connection, tool, args);
				for (const result of results) {
					assert.equal(result.key, expectedKey);
					assert.equal(
						result.protocolCalls.filter((call) => call === 'POST:tools/call').length,
						result.dispatchCount
					);
				}
				const resolved = results.filter((result) => result.results[0].outcome === 'resolved');
				const rejected = results.filter((result) => result.results[0].outcome === 'rejected');
				assert.equal(resolved.length, 1);
				assert.equal(rejected.length, 2);
				for (const result of rejected) {
					const attempt = result.results[0];
					assert.equal(attempt.outcome, 'rejected');
					if (attempt.outcome !== 'rejected') throw new Error('Expected rejection.');
					assert.equal(attempt.error.name, 'McpExecutionConflictError');
					assert.equal(attempt.error.code, 'conflict');
					assert.equal(result.dispatchCount, 0);
				}
				assert.equal(resolved[0].dispatchCount, 1);
				assert.equal(
					results.reduce((total, result) => total + result.dispatchCount, 0),
					1
				);
				assert.equal(resolved[0].record?.status, 'succeeded');
				const audit = await workerOk<McpAuditEvent[]>({
					action: 'audit-snapshot',
					config,
					snapshotLimit: 50
				});
				assert.equal(audit.filter((event) => event.outcome === 'succeeded').length, 1);
				assert.equal(audit.filter((event) => event.outcome === 'submitted').length, 1);
				assert.equal(audit.filter((event) => event.outcome === 'conflict').length, 2);

				const duplicate = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args
				});
				assert.equal(duplicate.dispatchCount, 0);
				assert.equal(duplicate.results[0].outcome, 'rejected');
				if (duplicate.results[0].outcome !== 'rejected')
					throw new Error('Expected duplicate rejection.');
				assert.equal(duplicate.results[0].error.name, 'McpExecutionConflictError');
				assert.equal(duplicate.results[0].error.code, 'duplicate');
				assert.equal(duplicate.record?.status, 'succeeded');

				const racePrefix = prefixFor('x2');
				const raceConfig = { prefix: racePrefix, leaseMs: 5_000, executionRetentionMs: 60_000 };
				const raceArgs = { text: 'same-process parallel race mutation' };
				const race = await workerOk<ExecuteResult>({
					action: 'execute-tool-race',
					config: raceConfig,
					tool,
					args: raceArgs,
					remoteDelayMs: 250
				});
				assert.equal(race.results.length, 2);
				const raceResolved = race.results.filter((attempt) => attempt.outcome === 'resolved');
				const raceRejected = race.results.filter((attempt) => attempt.outcome === 'rejected');
				assert.equal(raceResolved.length, 1);
				assert.equal(raceRejected.length, 1);
				if (raceRejected[0].outcome !== 'rejected')
					throw new Error('Expected parallel conflict rejection.');
				assert.equal(raceRejected[0].error.name, 'McpExecutionConflictError');
				assert.equal(raceRejected[0].error.code, 'conflict');
				assert.equal(race.dispatchCount, 1);
				assert.equal(race.record?.status, 'succeeded');
				const raceReplay = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config: raceConfig,
					tool,
					args: raceArgs
				});
				assert.equal(raceReplay.dispatchCount, 0);
				assert.equal(raceReplay.results[0].outcome, 'rejected');
				if (raceReplay.results[0].outcome !== 'rejected')
					throw new Error('Expected race replay rejection.');
				assert.equal(raceReplay.results[0].error.code, 'duplicate');
				console.log(
					`  evidence: executeRemoteTool cross-process dispatch=${results.reduce((total, result) => total + result.dispatchCount, 0)} outcomes=${results.map(attemptError).join(',')} record=${resolved[0].record?.status}; replay dispatch=${duplicate.dispatchCount} outcome=${attemptError(duplicate)}; same-process race dispatch=${race.dispatchCount} outcomes=${race.results.map((attempt) => (attempt.outcome === 'rejected' ? attempt.error.code : 'resolved')).join(',')} replayDispatch=${raceReplay.dispatchCount} outcome=${attemptError(raceReplay)}`
				);
				checks++;
			}
		],
		[
			'executeRemoteTool finish backend failure after dispatch becomes uncertain/fail-closed without redispatch across processes',
			async () => {
				const prefix = prefixFor('x3');
				const config = { prefix, leaseMs: 600, executionRetentionMs: 20_000 };
				const tool = 'write_note';
				const args = { text: 'finish backend failure 401' };
				const first = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args,
					finishFault: 'http-401'
				});
				assert.equal(first.dispatchCount, 1);
				assert.equal(first.injectedFaultCount, 1);
				assert.equal(first.protocolCalls.filter((call) => call === 'POST:tools/call').length, 1);
				assert.equal(first.results[0].outcome, 'rejected');
				if (first.results[0].outcome !== 'rejected')
					throw new Error('Expected finish failure rejection.');
				assert.equal(first.results[0].error.name, 'McpRuntimeUnavailableError');
				assert.match(first.results[0].error.message, /could not record a completed call/);
				assert.equal(first.record?.status, 'submitted');
				assert.deepEqual(
					first.auditEvents.map((event) => event.outcome),
					['submitted', 'uncertain']
				);
				assert.equal(first.auditEvents.at(-1)?.reasonCode, 'ledger-complete-failed');

				const immediateReplay = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args
				});
				assert.equal(immediateReplay.dispatchCount, 0);
				assert.equal(immediateReplay.results[0].outcome, 'rejected');
				if (immediateReplay.results[0].outcome !== 'rejected')
					throw new Error('Expected conflict rejection.');
				assert.equal(immediateReplay.results[0].error.name, 'McpExecutionConflictError');
				assert.equal(immediateReplay.results[0].error.code, 'conflict');
				assert.equal(immediateReplay.record?.status, 'submitted');

				await sleep(850);
				const afterLease = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args
				});
				assert.equal(afterLease.dispatchCount, 0);
				assert.equal(afterLease.results[0].outcome, 'rejected');
				if (afterLease.results[0].outcome !== 'rejected')
					throw new Error('Expected lease-expired uncertain rejection.');
				assert.equal(afterLease.results[0].error.name, 'McpExecutionConflictError');
				assert.equal(afterLease.results[0].error.code, 'uncertain');
				assert.equal(afterLease.record?.status, 'uncertain');
				assert.equal(afterLease.record?.reasonCode, 'lease-expired');

				const uncertainReplay = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args
				});
				assert.equal(uncertainReplay.dispatchCount, 0);
				assert.equal(uncertainReplay.results[0].outcome, 'rejected');
				if (uncertainReplay.results[0].outcome !== 'rejected')
					throw new Error('Expected uncertain replay rejection.');
				assert.equal(uncertainReplay.results[0].error.code, 'uncertain');
				assert.equal(uncertainReplay.record?.status, 'uncertain');
				assert.equal(
					[first, immediateReplay, afterLease, uncertainReplay].reduce(
						(total, result) => total + result.dispatchCount,
						0
					),
					1
				);
				const audit = await workerOk<McpAuditEvent[]>({
					action: 'audit-snapshot',
					config,
					snapshotLimit: 50
				});
				assert.equal(
					audit.filter((event) => event.reasonCode === 'ledger-complete-failed').length,
					1
				);
				assert.equal(audit.filter((event) => event.outcome === 'conflict').length, 1);
				assert.ok(audit.filter((event) => event.outcome === 'uncertain').length >= 3);

				const wrongPrefix = prefixFor('x4');
				const wrongConfig = { prefix: wrongPrefix, leaseMs: 5_000, executionRetentionMs: 20_000 };
				const wrongArgs = { text: 'finish wrong token failure' };
				const wrong = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config: wrongConfig,
					tool,
					args: wrongArgs,
					finishFault: 'wrong-token'
				});
				assert.equal(wrong.dispatchCount, 1);
				assert.equal(wrong.results[0].outcome, 'rejected');
				if (wrong.results[0].outcome !== 'rejected')
					throw new Error('Expected wrong token finish rejection.');
				assert.equal(wrong.results[0].error.name, 'McpRuntimeUnavailableError');
				assert.match(wrong.results[0].error.message, /could not record a completed call/);
				assert.equal(wrong.record?.status, 'submitted');
				assert.equal(wrong.auditEvents.at(-1)?.outcome, 'uncertain');
				assert.equal(wrong.auditEvents.at(-1)?.reasonCode, 'ledger-complete-failed');
				const wrongReplay = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config: wrongConfig,
					tool,
					args: wrongArgs
				});
				assert.equal(wrongReplay.dispatchCount, 0);
				assert.equal(wrongReplay.results[0].outcome, 'rejected');
				if (wrongReplay.results[0].outcome !== 'rejected')
					throw new Error('Expected wrong token replay rejection.');
				assert.equal(wrongReplay.results[0].error.code, 'conflict');
				assert.equal(wrongReplay.record?.status, 'submitted');
				console.log(
					`  evidence: finish 401 dispatch=${first.dispatchCount} outcome=${attemptError(first)} record=${first.record?.status} auditLast=${first.auditEvents.at(-1)?.outcome}/${first.auditEvents.at(-1)?.reasonCode}; immediateReplay dispatch=${immediateReplay.dispatchCount} outcome=${attemptError(immediateReplay)}; afterLease dispatch=${afterLease.dispatchCount} outcome=${attemptError(afterLease)} record=${afterLease.record?.status}/${afterLease.record?.reasonCode}; uncertainReplay dispatch=${uncertainReplay.dispatchCount} outcome=${attemptError(uncertainReplay)}; wrongToken dispatch=${wrong.dispatchCount} outcome=${attemptError(wrong)} record=${wrong.record?.status} replayDispatch=${wrongReplay.dispatchCount} outcome=${attemptError(wrongReplay)}`
				);
				checks++;
			}
		],
		[
			'executeRemoteTool complete after lease expiry leaves shared record uncertain and never redispatches',
			async () => {
				const prefix = prefixFor('x5');
				const config = { prefix, leaseMs: 250, executionRetentionMs: 20_000 };
				const tool = 'write_note';
				const args = { text: 'lease expiry during remote call' };
				const first = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args,
					remoteDelayMs: 500
				});
				assert.equal(first.dispatchCount, 1);
				assert.equal(first.injectedFaultCount, 0);
				assert.equal(first.results[0].outcome, 'rejected');
				if (first.results[0].outcome !== 'rejected')
					throw new Error('Expected lease expiry finish rejection.');
				assert.equal(first.results[0].error.name, 'McpRuntimeUnavailableError');
				assert.match(first.results[0].error.message, /could not record a completed call/);
				assert.equal(first.record?.status, 'uncertain');
				assert.equal(first.record?.reasonCode, 'lease-expired');
				assert.deepEqual(
					first.auditEvents.map((event) => event.outcome),
					['submitted', 'uncertain']
				);
				assert.equal(first.auditEvents.at(-1)?.reasonCode, 'ledger-complete-failed');
				const replay = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args
				});
				assert.equal(replay.dispatchCount, 0);
				assert.equal(replay.results[0].outcome, 'rejected');
				if (replay.results[0].outcome !== 'rejected')
					throw new Error('Expected uncertain replay rejection.');
				assert.equal(replay.results[0].error.name, 'McpExecutionConflictError');
				assert.equal(replay.results[0].error.code, 'uncertain');
				assert.equal(replay.record?.status, 'uncertain');
				assert.equal(replay.record?.reasonCode, 'lease-expired');
				assert.equal(first.dispatchCount + replay.dispatchCount, 1);
				console.log(
					`  evidence: finish after lease expiry dispatch=${first.dispatchCount} outcome=${attemptError(first)} record=${first.record?.status}/${first.record?.reasonCode} auditLast=${first.auditEvents.at(-1)?.outcome}/${first.auditEvents.at(-1)?.reasonCode}; replayDispatch=${replay.dispatchCount} outcome=${attemptError(replay)} record=${replay.record?.status}/${replay.record?.reasonCode}`
				);
				checks++;
			}
		],
		[
			'executeRemoteTool cancel-before-submit releases claim and remote failure marks uncertain without redispatch',
			async () => {
				const prefix = prefixFor('x6');
				const config = { prefix, leaseMs: 5_000, executionRetentionMs: 20_000 };
				const tool = 'write_note';
				const args = { text: 'abort before submit shared ledger' };
				const aborted = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args,
					remoteMode: 'abort-before-submit'
				});
				assert.equal(aborted.dispatchCount, 0);
				assert.equal(aborted.results[0].outcome, 'rejected');
				assert.equal(aborted.record, null);
				assert.deepEqual(aborted.auditEvents, []);
				const afterAbort = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config,
					tool,
					args
				});
				assert.equal(afterAbort.dispatchCount, 1);
				assert.equal(afterAbort.results[0].outcome, 'resolved');
				assert.equal(afterAbort.record?.status, 'succeeded');

				const failPrefix = prefixFor('x7');
				const failConfig = { prefix: failPrefix, leaseMs: 5_000, executionRetentionMs: 20_000 };
				const failArgs = { text: 'remote transport failure shared ledger' };
				const failed = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config: failConfig,
					tool,
					args: failArgs,
					remoteMode: 'transport-error'
				});
				assert.equal(failed.dispatchCount, 1);
				assert.equal(failed.results[0].outcome, 'rejected');
				if (failed.results[0].outcome !== 'rejected')
					throw new Error('Expected transport failure rejection.');
				assert.equal(failed.results[0].error.name, 'McpExecutionConflictError');
				assert.equal(failed.results[0].error.code, 'uncertain');
				assert.equal(failed.record?.status, 'uncertain');
				assert.equal(failed.record?.reasonCode, 'call-failed');
				assert.deepEqual(
					failed.auditEvents.map((event) => event.outcome),
					['submitted', 'uncertain']
				);
				assert.equal(failed.auditEvents.at(-1)?.reasonCode, 'call-failed');
				const failedReplay = await workerOk<ExecuteResult>({
					action: 'execute-tool',
					config: failConfig,
					tool,
					args: failArgs
				});
				assert.equal(failedReplay.dispatchCount, 0);
				assert.equal(failedReplay.results[0].outcome, 'rejected');
				if (failedReplay.results[0].outcome !== 'rejected')
					throw new Error('Expected failed replay rejection.');
				assert.equal(failedReplay.results[0].error.code, 'uncertain');
				assert.equal(failedReplay.record?.status, 'uncertain');
				assert.equal(failed.dispatchCount + failedReplay.dispatchCount, 1);
				console.log(
					`  evidence: cancel-before-submit dispatch=${aborted.dispatchCount} record=null auditCount=${aborted.auditEvents.length}; afterCancel dispatch=${afterAbort.dispatchCount} outcome=${attemptError(afterAbort)} record=${afterAbort.record?.status}; transportFailure dispatch=${failed.dispatchCount} outcome=${attemptError(failed)} record=${failed.record?.status}/${failed.record?.reasonCode} auditLast=${failed.auditEvents.at(-1)?.outcome}/${failed.auditEvents.at(-1)?.reasonCode}; replayDispatch=${failedReplay.dispatchCount} outcome=${attemptError(failedReplay)} record=${failedReplay.record?.status}`
				);
				checks++;
			}
		],
		[
			'fail closed on invalid config, unreachable endpoint and wrong token without fallback',
			async () => {
				const key = hashQuotaKey('operator', 'synthetic-fail-closed');
				const ledgerKey = createExecutionKey(operator.id, connection, 'write_note', {
					step: 'fail-closed'
				});
				const event = createMcpAuditEvent(
					{
						principal: operator,
						connection,
						tool: 'write_note',
						operation: 'execute',
						access: 'write',
						outcome: 'submitted',
						reasonCode: 'submitted'
					},
					1_700_000_000_000
				);
				const badConfig = await workerError({
					action: 'quota-consume',
					config: { url: 'http://not-loopback.example' },
					key,
					limit: 1,
					windowMs: 1_000
				});
				assert.equal(badConfig.name, 'SharedStoreConfigError');
				const offline = {
					url: 'http://127.0.0.1:1',
					timeoutMs: 300,
					token: 'synthetic-offline-token'
				};
				const quotaOffline = await workerError({
					action: 'quota-consume',
					config: offline,
					key,
					limit: 1,
					windowMs: 1_000
				});
				assert.equal(quotaOffline.name, 'QuotaUnavailableError');
				for (const secret of ['synthetic-offline-token', key])
					assert.ok(!quotaOffline.message.includes(secret));
				const ledgerOffline = await workerError({
					action: 'ledger-begin',
					config: offline,
					key: ledgerKey,
					principalId: operator.id,
					connection,
					tool: 'write_note'
				});
				assert.equal(ledgerOffline.name, 'McpRuntimeUnavailableError');
				for (const secret of ['synthetic-offline-token', ledgerKey, operator.id])
					assert.ok(!ledgerOffline.message.includes(secret));
				assert.equal(
					(
						await workerError({
							action: 'audit-record',
							config: offline,
							event
						})
					).name,
					'McpRuntimeUnavailableError'
				);
				if (storeToken) {
					const wrongToken = { token: 'synthetic-wrong-token' };
					assert.equal(
						(
							await workerError({
								action: 'quota-consume',
								config: wrongToken,
								key,
								limit: 1,
								windowMs: 1_000
							})
						).name,
						'QuotaUnavailableError'
					);
					assert.equal(
						(
							await workerError({
								action: 'ledger-begin',
								config: wrongToken,
								key: ledgerKey,
								principalId: operator.id,
								connection,
								tool: 'write_note'
							})
						).name,
						'McpRuntimeUnavailableError'
					);
					assert.equal(
						(
							await workerError({
								action: 'audit-record',
								config: wrongToken,
								event
							})
						).name,
						'McpRuntimeUnavailableError'
					);
				}
				checks++;
			}
		]
	];

	for (const [name, scenario] of scenarios) {
		await scenario();
		console.log(`ok - ${name}`);
	}
	console.log(
		`shared-store integration passed: ${scenarios.length} scenarios (${checks} sub-checks) against ${storeUrl}`
	);
}

try {
	await main();
} finally {
	if (bridgeProcess) {
		bridgeProcess.kill('SIGTERM');
		await new Promise((resolve) => {
			const timer = setTimeout(resolve, 500);
			bridgeProcess?.once('exit', () => {
				clearTimeout(timer);
				resolve(undefined);
			});
		});
	}
}
