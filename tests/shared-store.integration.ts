import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import path from 'node:path';
import { hashQuotaKey } from '../src/lib/server/limits/quota';
import { createMcpAuditEvent } from '../src/lib/server/mcp/audit';
import type { McpAuditEvent } from '../src/lib/server/mcp/contracts';
import { createMcpPrincipal } from '../src/lib/server/mcp/identity';
import { createExecutionKey } from '../src/lib/server/mcp/ledger';

type WorkerError = { name: string; message: string };
type WorkerResponse = { ok: true; value: unknown } | { ok: false; error: WorkerError };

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
