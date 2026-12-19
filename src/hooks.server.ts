import type { Handle, HandleServerError } from '@sveltejs/kit/hooks';
import { appConfig } from '#lib/config/app.ts';
import * as privateEnv from '$app/env/private';
import * as publicEnv from '$app/env/public';
import {
	applySecurityHeaders,
	resolveSecurityHeadersConfig
} from '#lib/server/security-headers.ts';
import {
	createConsoleEventSink,
	createObservabilityDispatcher
} from '#lib/server/observability/index.ts';
import { templateVersion } from '#lib/version.ts';
import { configureQuotaLimiter } from '#lib/server/limits/registry.ts';
import { configureMcpRuntime } from '#lib/server/mcp/runtime.ts';
import { configureSharedStoreFromEnv } from '#lib/server/shared-store/wiring.ts';

if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i.test(appConfig.locale)) {
	throw new Error('Set a valid language tag in appConfig.locale.');
}

const requestEvents = createObservabilityDispatcher({
	sink: createConsoleEventSink(),
	timeoutMs: 250,
	maxInFlight: 16
});

configureSharedStoreFromEnv(privateEnv, {
	configureQuota: configureQuotaLimiter,
	configureMcp: configureMcpRuntime
});

export const handle: Handle = async ({ event, resolve }) => {
	event.locals.requestId = crypto.randomUUID();
	const startedAt = performance.now();
	const response = await resolve(event, {
		transformPageChunk: ({ html }) => html.replace('%app.locale%', appConfig.locale)
	});
	applySecurityHeaders(response.headers, {
		pathname: event.url.pathname,
		protocol: event.url.protocol,
		hostname: event.url.hostname,
		requestId: event.locals.requestId,
		config: resolveSecurityHeadersConfig({ ...privateEnv, ...publicEnv })
	});
	requestEvents.record({
		routeId: event.route.id,
		buildId: templateVersion,
		durationMs: performance.now() - startedAt,
		status: response.status,
		requestId: event.locals.requestId,
		method: event.request.method
	});
	return response;
};

export const handleError: HandleServerError = ({ event, kind }) => {
	if (kind !== 'unknown') return;
	const status = 500;
	const id = event.locals.requestId ?? crypto.randomUUID();
	// Provider exceptions may contain credentials or request payloads. Log only correlation data.
	console.error('request_failed', {
		id,
		status,
		method: event.request.method,
		route: event.route.id
	});
	return { message: 'Something went wrong. Please try again.', id };
};
