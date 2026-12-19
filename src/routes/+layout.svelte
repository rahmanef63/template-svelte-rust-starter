<script lang="ts">
	import './layout.css';
	import { appConfig } from '#lib/config/app.ts';
	import { assets, assetMimeType } from '../../assets.config';
	import { pageCanonical, pageIndexable, pageMetadata, seoSettings } from '#lib/config/metadata.ts';
	import { afterNavigate } from '$app/navigation';
	import { capturePageview } from '#lib/analytics.ts';
	import { page } from '$app/state';
	import { dev } from '$app/env';
	import * as env from '$app/env/public';
	import { setupConvex, setupAuth } from 'convex-svelte';
	import { createConvexTokenFetcher } from '#lib/auth-token.ts';
	import { PwaGuard } from '#lib/pwa/guard.ts';
	import { PWA_GUARD_CONTEXT_KEY } from '#lib/pwa/context.ts';
	import { PwaControls } from '#lib/pwa/index.ts';
	import { onMount, setContext } from 'svelte';
	import { templateVersion } from '#lib/version.ts';
	import { registerStarterWebMcp } from '../../tooling/agents/webmcp-starter.ts';
	import type { VitalsPipelineSession } from '#lib/performance/pipeline.ts';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();
	let vitals: VitalsPipelineSession | undefined;
	const vitalsEnabled = env.PUBLIC_PERF_VITALS_ENABLED === 'true';
	const vitalsDiagnosticEnabled = dev === true && env.PUBLIC_PERF_VITALS_DIAGNOSTIC === 'true';
	onMount(() => {
		let stopped = false;
		let stopDiagnostic: (() => void) | undefined;
		const loadVitals = async () => {
			if (!vitalsEnabled) return;
			// Optional RUM code is fetched only when the public flag is on; default-off pages
			// never request the pipeline or web-vitals observer chunks.
			const { initVitalsPipelineFromEnv } = await import('#lib/performance/pipeline.ts');
			if (stopped) return;
			vitals = initVitalsPipelineFromEnv(env, {
				// Explicit product/consent-manager gate; default is off without this attribute.
				consent: () => document.documentElement.dataset.perfVitalsConsent === 'granted',
				routeId: () => page.route.id
			});
		};
		const loadDiagnostic = async () => {
			if (!vitalsDiagnosticEnabled) return;
			const { initVitalsDiagnostic } = await import('#lib/performance/diagnostic.ts');
			if (stopped) return;
			const diagnostic = initVitalsDiagnostic({
				dev,
				env,
				buildId: templateVersion,
				update: 'unknown'
			});
			stopDiagnostic = () => diagnostic.stop();
		};
		if (vitalsEnabled) void loadVitals().catch(() => undefined);
		if (vitalsDiagnosticEnabled) void loadDiagnostic().catch(() => undefined);
		return () => {
			stopped = true;
			stopDiagnostic?.();
			vitals?.stop();
		};
	});
	onMount(() => {
		if (env.PUBLIC_WEBMCP_ENABLED !== 'true') return;
		const registration = registerStarterWebMcp({
			enabled: true,
			metadata: {
				name: appConfig.name,
				version: templateVersion,
				description: appConfig.description
			}
		});
		return () => registration.dispose();
	});
	afterNavigate(({ to }) => {
		if (to) capturePageview(env, to.url, to.route.id).catch(() => {});
		if (vitals) vitals.flush().catch(() => undefined);
	});
	const pwaGuard = new PwaGuard();
	setContext(PWA_GUARD_CONTEXT_KEY, pwaGuard);
	const fetchAccessToken = createConvexTokenFetcher({
		getExpectedTokenIdentifier: () => data.auth.session?.tokenIdentifier ?? null
	});
	const convexUrl = env.PUBLIC_CONVEX_URL;
	if (convexUrl) {
		setupConvex(convexUrl);
		setupAuth(() => ({
			isLoading: false,
			isAuthenticated: Boolean(data.auth.session),
			fetchAccessToken
		}));
	}
	const seo = seoSettings(env);
	const pageMeta = $derived(page.error ? { title: `${page.status}` } : page.data.meta);
	const indexable = $derived(pageIndexable(seo, pageMeta, page.status, page.url.pathname));
	// Canonical and og:url are rendered only for public, indexable pages in production.
	const canonical = $derived(pageCanonical(seo, pageMeta, page.status, page.url.pathname));
	const metadata = $derived(pageMetadata(pageMeta, page.url.pathname, seo.origin));
</script>

<svelte:head>
	<title>{metadata.title}</title>
	<meta name="description" content={metadata.description} />
	<link rel="icon" type={assetMimeType(assets.favicon.path)} href={assets.favicon.path} />
	<link rel="apple-touch-icon" href={assets.appleIcon.path} />
	<link rel="manifest" href="/site.webmanifest" />
	<meta name="theme-color" content={appConfig.themeColor} />
	<meta name="robots" content={indexable ? 'index,follow' : 'noindex,nofollow'} />
	{#if canonical}<link rel="canonical" href={canonical} /><meta
			property="og:url"
			content={canonical}
		/>{/if}
	<meta property="og:type" content="website" />
	<meta property="og:site_name" content={appConfig.name} />
	<meta property="og:title" content={metadata.title} />
	<meta property="og:description" content={metadata.description} />
	<meta property="og:image" content={metadata.image} />
	<meta property="og:image:width" content={String(assets.socialImage.width)} />
	<meta property="og:image:height" content={String(assets.socialImage.height)} />
	<meta property="og:image:alt" content={`${appConfig.name} preview`} />
	<meta name="twitter:card" content="summary_large_image" />
	<meta name="twitter:title" content={metadata.title} />
	<meta name="twitter:description" content={metadata.description} />
	<meta name="twitter:image" content={metadata.image} />
	{#if seo.twitterSite}<meta name="twitter:site" content={seo.twitterSite} />{/if}
	{#if seo.googleVerification}<meta
			name="google-site-verification"
			content={seo.googleVerification}
		/>{/if}
	{#if seo.bingVerification}<meta name="msvalidate.01" content={seo.bingVerification} />{/if}
</svelte:head>
{@render children()}
{#key data.auth.session?.tokenIdentifier}
	<PwaControls enabled={env.PUBLIC_PWA_ENABLED === 'true'} guard={pwaGuard} />
{/key}
