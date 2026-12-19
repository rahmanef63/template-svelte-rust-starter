import { afterEach, expect, test, vi } from 'vitest';
import {
	HTTP_METHODS,
	MAX_BUILD_ID_LENGTH,
	MAX_DURATION_MS,
	MAX_IN_FLIGHT_LIMIT,
	MAX_REQUEST_ID_LENGTH,
	MAX_ROUTE_ID_LENGTH,
	UNMATCHED_ROUTE,
	createConsoleEventSink,
	createMemoryEventSink,
	createNoopEventSink,
	createObservabilityDispatcher,
	isAllowlistedRouteId,
	sanitizeRequestEvent,
	type RequestEventSink,
	type RequestObservabilityEvent
} from '../src/lib/server/observability/index';

const base = {
	routeId: '/apps/[slug]',
	buildId: '1.0.0',
	durationMs: 42.4,
	status: 200,
	requestId: '7f1c0a3e-1b2c-4d5e-8f90-123456789abc',
	method: 'GET'
};

const secrets = {
	url: 'https://app.example/auth/callback?code=secret-code#token',
	path: '/auth/callback?code=secret-code',
	query: '?token=secret-token&email=person@example.com',
	body: 'private request payload',
	headers: { authorization: 'Bearer secret-token', cookie: 'session=secret-cookie' },
	cookies: 'session=secret-cookie',
	token: 'secret-token',
	authorization: 'Bearer secret-token',
	email: 'person@example.com',
	error: new Error('provider-secret-key')
};

function deferred() {
	let resolve!: () => void;
	const promise = new Promise<void>((done) => {
		resolve = done;
	});
	return { promise, resolve };
}

function captureConsole() {
	return {
		info: vi.spyOn(console, 'info').mockImplementation(() => {}),
		log: vi.spyOn(console, 'log').mockImplementation(() => {}),
		warn: vi.spyOn(console, 'warn').mockImplementation(() => {}),
		error: vi.spyOn(console, 'error').mockImplementation(() => {}),
		debug: vi.spyOn(console, 'debug').mockImplementation(() => {})
	};
}

afterEach(() => {
	vi.restoreAllMocks();
});

test('sanitize rebuilds only allowlisted fields and strips sensitive extras', () => {
	const clean = sanitizeRequestEvent({ ...base, ...secrets });
	expect(clean).toEqual({
		routeId: '/apps/[slug]',
		buildId: '1.0.0',
		durationMs: 42,
		status: 200,
		requestId: '7f1c0a3e-1b2c-4d5e-8f90-123456789abc',
		method: 'GET'
	});
	expect(Object.keys(clean ?? {})).toEqual([
		'routeId',
		'buildId',
		'durationMs',
		'status',
		'requestId',
		'method'
	]);
	const serialized = JSON.stringify(clean);
	expect(serialized).not.toMatch(
		/secret|person@example|provider-secret-key|private request payload|Bearer|session=/
	);

	const withoutMethod = sanitizeRequestEvent({
		routeId: '/',
		buildId: '1.0.0',
		durationMs: 0,
		status: 204,
		requestId: 'server-correlation'
	});
	expect(withoutMethod).toEqual({
		routeId: '/',
		buildId: '1.0.0',
		durationMs: 0,
		status: 204,
		requestId: 'server-correlation'
	});
	expect(Object.keys(withoutMethod ?? {})).toEqual([
		'routeId',
		'buildId',
		'durationMs',
		'status',
		'requestId'
	]);

	for (const method of ['TRACE', 'CONNECT', 'get', 'GET /secret', 'GET\r\n']) {
		const event = sanitizeRequestEvent({ ...base, method });
		expect(event).not.toHaveProperty('method');
	}
	for (const method of HTTP_METHODS) {
		expect(sanitizeRequestEvent({ ...base, method })?.method).toBe(method);
	}

	for (const routeId of [null, undefined]) {
		expect(sanitizeRequestEvent({ ...base, routeId })?.routeId).toBe(UNMATCHED_ROUTE);
	}
	for (const input of [null, undefined, [], 'string', 42, new Error('secret')]) {
		expect(sanitizeRequestEvent(input)).toBeNull();
	}
});

test('validation rejects unsafe routes, invalid status, non-numeric duration and bad identifiers', () => {
	expect(isAllowlistedRouteId('/')).toBe(true);
	expect(isAllowlistedRouteId('/apps/[slug]')).toBe(true);
	expect(isAllowlistedRouteId('/(group)/guide')).toBe(true);
	expect(isAllowlistedRouteId('/robots.txt')).toBe(true);
	expect(isAllowlistedRouteId('/a/../b')).toBe(false);
	for (const routeId of [
		'',
		'no-leading-slash',
		'//double',
		'/auth/callback?code=secret',
		'/auth/callback#token',
		'/auth/%2e%2e',
		'/a b',
		'/a\n',
		'/' + 'a'.repeat(MAX_ROUTE_ID_LENGTH)
	]) {
		expect(isAllowlistedRouteId(routeId), JSON.stringify(routeId)).toBe(false);
		expect(sanitizeRequestEvent({ ...base, routeId })).toBeNull();
	}

	for (const status of [99, 600, 200.5, NaN, Infinity, '200', null]) {
		expect(sanitizeRequestEvent({ ...base, status })).toBeNull();
	}
	expect(sanitizeRequestEvent({ ...base, status: 100 })?.status).toBe(100);
	expect(sanitizeRequestEvent({ ...base, status: 599 })?.status).toBe(599);

	for (const durationMs of [-1, -0.1, NaN, Infinity, -Infinity, '12', null]) {
		expect(sanitizeRequestEvent({ ...base, durationMs })).toBeNull();
	}
	expect(sanitizeRequestEvent({ ...base, durationMs: 0 })?.durationMs).toBe(0);
	expect(sanitizeRequestEvent({ ...base, durationMs: 12.6 })?.durationMs).toBe(13);
	expect(sanitizeRequestEvent({ ...base, durationMs: MAX_DURATION_MS + 10_000 })?.durationMs).toBe(
		MAX_DURATION_MS
	);
	expect(sanitizeRequestEvent({ ...base, durationMs: Number.MAX_SAFE_INTEGER })?.durationMs).toBe(
		MAX_DURATION_MS
	);

	for (const buildId of [
		'',
		'a'.repeat(MAX_BUILD_ID_LENGTH + 1),
		'1.0.0\n',
		'bad id',
		'../1.0.0',
		'-1.0.0',
		null
	]) {
		expect(sanitizeRequestEvent({ ...base, buildId })).toBeNull();
	}
	for (const buildId of ['1.0.0', 'v1.2.3+abc', 'abc123', 'build_01']) {
		expect(sanitizeRequestEvent({ ...base, buildId })?.buildId).toBe(buildId);
	}

	for (const requestId of [
		'',
		'a'.repeat(MAX_REQUEST_ID_LENGTH + 1),
		'request/slash',
		'request?token=x',
		'request\n',
		'id with space',
		null
	]) {
		expect(sanitizeRequestEvent({ ...base, requestId })).toBeNull();
	}
	expect(sanitizeRequestEvent({ ...base, requestId: 'server-correlation' })?.requestId).toBe(
		'server-correlation'
	);
});

test('memory, noop and custom sinks are injectable and receive only sanitized events', async () => {
	const memory = createMemoryEventSink();
	const dispatcher = createObservabilityDispatcher({ sink: memory });
	expect(dispatcher.record({ ...base, ...secrets })).toBe(true);
	expect(
		dispatcher.record({ ...base, routeId: '/auth/callback', status: 302, method: undefined })
	).toBe(true);
	expect(dispatcher.stats()).toEqual({ accepted: 2, delivered: 2, dropped: 0, inFlight: 0 });
	await dispatcher.flush();
	expect(dispatcher.stats()).toEqual({ accepted: 2, delivered: 2, dropped: 0, inFlight: 0 });
	expect(memory.snapshot()).toHaveLength(2);
	for (const event of memory.snapshot()) {
		expect(Object.keys(event)).not.toContain('query');
		expect(JSON.stringify(event)).not.toMatch(/secret|person@example|provider-secret-key/);
	}

	const bounded = createMemoryEventSink({ maxEvents: 2 });
	const boundedDispatcher = createObservabilityDispatcher({ sink: bounded });
	for (const status of [200, 201, 202]) {
		expect(boundedDispatcher.record({ ...base, status })).toBe(true);
	}
	await boundedDispatcher.flush();
	expect(bounded.snapshot().map((event) => event.status)).toEqual([201, 202]);
	const snapshot = bounded.snapshot();
	(snapshot[0] as { status: number }).status = 500;
	expect(bounded.snapshot()[0]?.status).toBe(201);
	bounded.clear();
	expect(bounded.snapshot()).toEqual([]);

	const received: RequestObservabilityEvent[] = [];
	const custom: RequestEventSink = {
		kind: 'custom-test',
		record(event) {
			received.push(event);
		}
	};
	const customDispatcher = createObservabilityDispatcher({ sink: custom });
	expect(
		customDispatcher.record({
			...base,
			routeId: null,
			durationMs: MAX_DURATION_MS + 99,
			status: 503,
			...secrets
		})
	).toBe(true);
	await customDispatcher.flush();
	expect(received).toEqual([
		{
			routeId: UNMATCHED_ROUTE,
			buildId: '1.0.0',
			durationMs: MAX_DURATION_MS,
			status: 503,
			requestId: base.requestId,
			method: 'GET'
		}
	]);

	const noop = createNoopEventSink();
	expect(noop.kind).toBe('noop');
	expect(() => noop.record(received[0]!)).not.toThrow();
	const noopDispatcher = createObservabilityDispatcher({ sink: noop });
	expect(noopDispatcher.record(base)).toBe(true);
	await noopDispatcher.flush();
	expect(noopDispatcher.stats()).toEqual({ accepted: 1, delivered: 1, dropped: 0, inFlight: 0 });

	expect(() => createMemoryEventSink({ maxEvents: 0 })).toThrow(TypeError);
	expect(() =>
		memory.record({ ...base, routeId: '/bad?token=secret' } as RequestObservabilityEvent)
	).toThrow(TypeError);
	expect(() => createObservabilityDispatcher({ sink: { kind: '', record: () => {} } })).toThrow(
		TypeError
	);
	expect(() => createObservabilityDispatcher({ sink: noop, timeoutMs: 0 })).toThrow(TypeError);
	expect(() =>
		createObservabilityDispatcher({ sink: noop, maxInFlight: MAX_IN_FLIGHT_LIMIT + 1 })
	).toThrow(TypeError);
});

test('console sink emits one allowlisted JSON line and never logs secrets or invalid events', () => {
	const capture = captureConsole();
	const lines: string[] = [];
	const sink = createConsoleEventSink({ write: (line) => lines.push(line) });
	expect(sink.kind).toBe('console');
	sink.record({ ...base, ...secrets } as unknown as RequestObservabilityEvent);
	expect(lines).toHaveLength(1);
	const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
	expect(parsed).toEqual({
		routeId: '/apps/[slug]',
		buildId: '1.0.0',
		durationMs: 42,
		status: 200,
		requestId: base.requestId,
		method: 'GET'
	});
	expect(lines[0]).not.toMatch(
		/secret|person@example|provider-secret-key|private request payload|Bearer|session=/
	);
	for (const spy of Object.values(capture)) expect(spy).not.toHaveBeenCalled();

	sink.record({ ...base, routeId: '/auth/callback?code=secret-code' } as RequestObservabilityEvent);
	expect(lines).toHaveLength(1);

	const defaultConsole = createConsoleEventSink();
	defaultConsole.record({ ...base, ...secrets } as unknown as RequestObservabilityEvent);
	expect(capture.info).toHaveBeenCalledOnce();
	const logged = String(capture.info.mock.calls[0]?.[0] ?? '');
	expect(logged).not.toMatch(/secret|person@example|provider-secret-key|private request payload/);
	expect(Object.keys(JSON.parse(logged))).toEqual([
		'routeId',
		'buildId',
		'durationMs',
		'status',
		'requestId',
		'method'
	]);
	expect(capture.log).not.toHaveBeenCalled();
	expect(capture.warn).not.toHaveBeenCalled();
	expect(capture.error).not.toHaveBeenCalled();
	expect(capture.debug).not.toHaveBeenCalled();
});

test('no console output occurs by default while creating or recording through non-console sinks', async () => {
	const capture = captureConsole();
	const noopDispatcher = createObservabilityDispatcher({ sink: createNoopEventSink() });
	const memoryDispatcher = createObservabilityDispatcher({ sink: createMemoryEventSink() });
	noopDispatcher.record({ ...base, ...secrets });
	memoryDispatcher.record({ ...base, ...secrets });
	await Promise.all([noopDispatcher.flush(), memoryDispatcher.flush()]);
	for (const spy of Object.values(capture)) expect(spy).not.toHaveBeenCalled();
});

test('throwing and rejecting sinks are isolated and report only bounded drop reasons', async () => {
	const capture = captureConsole();
	const reasons: string[] = [];
	const throwing: RequestEventSink = {
		kind: 'throwing',
		record() {
			throw new Error('provider-secret-key');
		}
	};
	const throwingDispatcher = createObservabilityDispatcher({
		sink: throwing,
		onDrop: (reason) => reasons.push(reason)
	});
	expect(throwingDispatcher.record({ ...base, ...secrets })).toBe(true);
	expect(throwingDispatcher.stats()).toEqual({
		accepted: 1,
		delivered: 0,
		dropped: 1,
		inFlight: 0
	});
	await throwingDispatcher.flush();

	const rejecting: RequestEventSink = {
		kind: 'rejecting',
		async record() {
			await Promise.resolve();
			throw new Error('provider-secret-key');
		}
	};
	const rejectingDispatcher = createObservabilityDispatcher({
		sink: rejecting,
		onDrop: (reason) => reasons.push(reason)
	});
	expect(rejectingDispatcher.record(base)).toBe(true);
	await rejectingDispatcher.flush();
	expect(rejectingDispatcher.stats()).toEqual({
		accepted: 1,
		delivered: 0,
		dropped: 1,
		inFlight: 0
	});
	expect(reasons).toEqual(['rejected', 'rejected']);
	for (const reason of reasons) expect(reason).not.toMatch(/secret|provider-secret-key/);
	for (const spy of Object.values(capture)) expect(spy).not.toHaveBeenCalled();

	const badThenable: RequestEventSink = {
		kind: 'bad-thenable',
		record() {
			return {
				get then() {
					throw new Error('provider-secret-key');
				}
			} as unknown as Promise<void>;
		}
	};
	const badDispatcher = createObservabilityDispatcher({
		sink: badThenable,
		onDrop: (reason) => reasons.push(reason)
	});
	expect(badDispatcher.record(base)).toBe(true);
	await badDispatcher.flush();
	expect(badDispatcher.stats().dropped).toBe(1);
	expect(reasons.at(-1)).toBe('rejected');

	const badCallback = createObservabilityDispatcher({
		sink: throwing,
		onDrop: () => {
			throw new Error('callback-secret');
		}
	});
	expect(() => badCallback.record(base)).not.toThrow();
	await badCallback.flush();
	expect(badCallback.stats()).toEqual({ accepted: 1, delivered: 0, dropped: 1, inFlight: 0 });
	for (const spy of Object.values(capture)) expect(spy).not.toHaveBeenCalled();
});

test('slow sinks never block record and settle through timeout or normal completion', async () => {
	const pending = deferred();
	const seen: RequestObservabilityEvent[] = [];
	const slow: RequestEventSink = {
		kind: 'slow',
		record(event) {
			seen.push(event);
			return pending.promise;
		}
	};
	const dispatcher = createObservabilityDispatcher({ sink: slow, timeoutMs: 50 });
	expect(dispatcher.record(base)).toBe(true);
	expect(seen).toHaveLength(1);
	expect(dispatcher.stats()).toEqual({ accepted: 1, delivered: 0, dropped: 0, inFlight: 1 });
	const firstFlush = dispatcher.flush();
	const secondFlush = dispatcher.flush();
	pending.resolve();
	await Promise.all([firstFlush, secondFlush]);
	expect(dispatcher.stats()).toEqual({ accepted: 1, delivered: 1, dropped: 0, inFlight: 0 });

	const reasons: string[] = [];
	const hanging = deferred();
	const hangSink: RequestEventSink = {
		kind: 'hanging',
		record() {
			return hanging.promise;
		}
	};
	const hangDispatcher = createObservabilityDispatcher({
		sink: hangSink,
		timeoutMs: 20,
		onDrop: (reason) => reasons.push(reason)
	});
	expect(hangDispatcher.record(base)).toBe(true);
	expect(hangDispatcher.stats().inFlight).toBe(1);
	await hangDispatcher.flush();
	expect(hangDispatcher.stats()).toEqual({
		accepted: 1,
		delivered: 0,
		dropped: 1,
		inFlight: 0
	});
	expect(reasons).toEqual(['timeout']);
	hanging.resolve();
	await Promise.resolve();
	await Promise.resolve();
	expect(hangDispatcher.stats()).toEqual({
		accepted: 1,
		delivered: 0,
		dropped: 1,
		inFlight: 0
	});
});

test('dispatcher bounds concurrency, drops overflow safely and handles invalid input', async () => {
	const reasons: string[] = [];
	let calls = 0;
	const never = new Promise<void>(() => {});
	const hangingSink: RequestEventSink = {
		kind: 'bounded',
		record() {
			calls += 1;
			return never;
		}
	};
	const dispatcher = createObservabilityDispatcher({
		sink: hangingSink,
		timeoutMs: 25,
		maxInFlight: 2,
		onDrop: (reason) => reasons.push(reason)
	});
	expect(dispatcher.record(base)).toBe(true);
	expect(dispatcher.record({ ...base, status: 201 })).toBe(true);
	expect(dispatcher.record({ ...base, status: 202 })).toBe(false);
	expect(dispatcher.stats()).toEqual({ accepted: 2, delivered: 0, dropped: 1, inFlight: 2 });
	expect(calls).toBe(2);
	expect(reasons).toEqual(['overflow']);
	await dispatcher.flush();
	expect(dispatcher.stats()).toEqual({ accepted: 2, delivered: 0, dropped: 3, inFlight: 0 });
	expect(reasons).toEqual(['overflow', 'timeout', 'timeout']);

	const invalidReasons: string[] = [];
	const memory = createMemoryEventSink();
	const invalidDispatcher = createObservabilityDispatcher({
		sink: memory,
		onDrop: (reason) => invalidReasons.push(reason)
	});
	expect(invalidDispatcher.record({ ...base, routeId: '/auth/callback?code=secret' })).toBe(false);
	expect(invalidDispatcher.record({ ...base, status: 99 })).toBe(false);
	expect(invalidDispatcher.record(null)).toBe(false);
	await invalidDispatcher.flush();
	expect(invalidDispatcher.stats()).toEqual({
		accepted: 0,
		delivered: 0,
		dropped: 3,
		inFlight: 0
	});
	expect(invalidReasons).toEqual(['invalid', 'invalid', 'invalid']);
	expect(memory.snapshot()).toEqual([]);
});
