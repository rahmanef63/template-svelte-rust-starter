<script lang="ts">
	import './layout.css';
	import { appConfig } from '#lib/config/app.ts';
	import { assets, assetMimeType } from '../../assets.config';
	import { pageCanonical, pageIndexable, pageMetadata, seoSettings } from '#lib/config/metadata.ts';
	import { afterNavigate } from '$app/navigation';
	import { capturePageview } from '#lib/analytics.ts';
	import { page } from '$app/state';
	import * as env from '$app/env/public';
	import { setupConvex, setupAuth } from 'convex-svelte';
	import { PwaControls } from '#lib/pwa/index.ts';
	import { onMount } from 'svelte';
	import { templateVersion } from '#lib/version.ts';
	import { registerStarterWebMcp } from '../../tooling/agents/webmcp-starter.ts';
	import { initWebVitalsFromEnv } from '#lib/performance/index.ts';
	import type { LayoutProps } from './$types';

	let { children, data }: LayoutProps = $props();
	onMount(() => {
		const vitals = initWebVitalsFromEnv(env, {
			report: (metric) => {
				// Sanitized local metrics; products may replace this with their own collector.
				window.dispatchEvent(new CustomEvent('starter:vital', { detail: metric }));
			}
		});
		return () => vitals.stop();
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
	});
	const convexUrl = env.PUBLIC_CONVEX_URL;
	if (convexUrl) {
		setupConvex(convexUrl);
		setupAuth(() => ({
			isLoading: false,
			isAuthenticated: Boolean(data.auth.session),
			fetchAccessToken: async ({ forceRefreshToken }) => {
				if (!data.auth.session) return null;
				try {
					const response = await fetch('/auth/token', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify({ forceRefreshToken }),
						signal: AbortSignal.timeout(15_000)
					});
					if (!response.ok) return null;
					const result: unknown = await response.json();
					return result &&
						typeof result === 'object' &&
						'idToken' in result &&
						typeof result.idToken === 'string'
						? result.idToken
						: null;
				} catch {
					return null;
				}
			}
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
	<PwaControls enabled={env.PUBLIC_PWA_ENABLED === 'true'} />
{/key}
