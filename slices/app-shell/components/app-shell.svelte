<script lang="ts">
	import { onMount, type Component } from 'svelte';
	import { navigating } from '$app/state';
	import FileText from '@lucide/svelte/icons/file-text';
	import MessageSquare from '@lucide/svelte/icons/message-square';
	import { LoadingState } from '#lib/components/app-ui/index.ts';
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import Activity from '@lucide/svelte/icons/activity';
	import Settings from '@lucide/svelte/icons/settings';
	import { appConfig } from '#lib/config/app.ts';
	import { assets } from '../../../assets.config';
	import ChevronsUpDown from '@lucide/svelte/icons/chevrons-up-down';
	import Check from '@lucide/svelte/icons/check';
	import ChevronRight from '@lucide/svelte/icons/chevron-right';
	import { resolve } from '$app/paths';
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { APP_REGISTRY, getApp, type AppSlug } from '../registry';
	import type { FeatureIcon } from '../types';
	import { observeShellViewport } from '../viewport';

	let { activeSlug, screen: Screen }: { activeSlug: AppSlug; screen: Component } = $props();
	let ready = $state(false);
	let scrollRegion = $state<HTMLElement | null>(null);
	let shellHeight = $state<number | null>(null);
	let shellOffsetTop = $state(0);
	onMount(() => {
		ready = true;
		return observeShellViewport(window, (viewport) => {
			shellHeight = viewport.height;
			shellOffsetTop = viewport.offsetTop;
		});
	});
	const activeApp = $derived(getApp(activeSlug) ?? APP_REGISTRY[0]);
	const scrollRouteKey = $derived(`${activeSlug}:${navigating.to?.url.pathname ?? ''}`);
	let lastScrollRouteKey = '';
	$effect(() => {
		if (!scrollRegion || lastScrollRouteKey === scrollRouteKey) return;
		lastScrollRouteKey = scrollRouteKey;
		scrollRegion.scrollTop = 0;
	});
	const icons = {
		dashboard: LayoutDashboard,
		activity: Activity,
		settings: Settings,
		notes: FileText,
		assistant: MessageSquare
	} as const;
	const loadingLabel = $derived(
		`Loading ${getApp(navigating.to?.params?.slug ?? '')?.label ?? 'page'}`
	);
	const workspaces = [
		{ id: 'starter', label: 'Starter workspace' },
		{ id: 'preview', label: 'Preview workspace' }
	] as const;
	let workspaceId = $state<(typeof workspaces)[number]['id']>('starter');
	const workspace = $derived(workspaces.find((item) => item.id === workspaceId) ?? workspaces[0]);

	function iconFor(icon: FeatureIcon) {
		return icons[icon];
	}

	function focusContent(event: MouseEvent) {
		if (!scrollRegion) return;
		event.preventDefault();
		scrollRegion.focus();
		scrollRegion.scrollTop = 0;
	}
</script>

<div
	class="app-shell relative flex h-dvh w-full overflow-hidden bg-background"
	style:height={shellHeight === null ? undefined : `${shellHeight}px`}
	style:transform={shellOffsetTop > 0 ? `translate3d(0, ${shellOffsetTop}px, 0)` : undefined}
>
	<a href="#app-content" class="app-skip-link" onclick={focusContent}>Skip to content</a>
	<aside class="app-sidebar hidden w-64 shrink-0 flex-col border-r bg-card/70 lg:flex">
		<a href={resolve('/')} class="flex min-h-12 items-center gap-3 rounded-xl px-2">
			<img src={assets.logo.path} alt="" width="36" height="36" class="size-9 rounded-xl" />
			<span class="min-w-0">
				<strong class="block truncate text-sm">{appConfig.shortName}</strong><span
					class="block truncate text-xs text-muted-foreground"
				>
					{appConfig.tagline}
				</span>
			</span>
			<span class="sr-only">home</span>
		</a>
		<div class="mt-4 rounded-xl border bg-muted/30 px-3 py-3">
			<p class="text-xs font-semibold">{workspace.label}</p>
			<p class="mt-1 text-xs text-muted-foreground">Workspace utility stays outside breadcrumbs.</p>
		</div>
		<nav aria-label="Apps" class="mt-5 flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
			{#each APP_REGISTRY as item (item.slug)}
				{const Icon = $derived(iconFor(item.icon))}
				<Button
					href={`/apps/${item.slug}`}
					variant={item.slug === activeSlug ? 'secondary' : 'ghost'}
					class="h-11 w-full justify-start gap-3 px-3"
					aria-current={item.slug === activeSlug ? 'page' : undefined}
				>
					<Icon class="size-4" /><span class="truncate">{item.label}</span>
				</Button>
			{/each}
		</nav>
		<div class="rounded-xl border bg-muted/40 p-3 text-xs text-muted-foreground">
			Root slices → dynamic route → registry SSOT.
		</div>
	</aside>

	<main class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
		<header class="app-topbar">
			<nav aria-label="Feature breadcrumb" class="app-breadcrumb">
				<ol>
					<li class="app-breadcrumb-workspace max-w-28 truncate text-muted-foreground sm:max-w-44">
						{workspace.label}
					</li>
					<li aria-hidden="true" class="shrink-0 text-muted-foreground">
						<ChevronRight class="size-3.5" />
					</li>
					<li aria-current="page" class="app-breadcrumb-current min-w-0">
						<h1 class="truncate">{activeApp.label}</h1>
					</li>
				</ol>
			</nav>

			<DropdownMenu.Root>
				<DropdownMenu.Trigger
					disabled={!ready}
					class="app-workspace-trigger"
					aria-label={`Switch workspace: ${workspace.label}`}
				>
					<span class="hidden max-w-28 truncate sm:block">{workspace.label}</span>
					<ChevronsUpDown class="size-4 shrink-0" />
				</DropdownMenu.Trigger>
				<DropdownMenu.Content
					align="end"
					class="max-h-[var(--bits-dropdown-menu-content-available-height,calc(100dvh-1rem))] max-w-[calc(100vw-1rem)] min-w-[min(13rem,calc(100vw-1rem))]"
				>
					<DropdownMenu.Label>Workspace</DropdownMenu.Label>
					{#each workspaces as item (item.id)}
						<DropdownMenu.Item onclick={() => (workspaceId = item.id)}>
							<span class="min-w-0 flex-1">{item.label}</span>
							{#if item.id === workspaceId}<Check class="size-4" />{/if}
						</DropdownMenu.Item>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</header>

		<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
		<section
			id="app-content"
			bind:this={scrollRegion}
			data-app-scroll
			class="app-content-scroll"
			aria-label="App content"
			tabindex="0"
			aria-busy={Boolean(navigating.to)}
		>
			{#if navigating.to}<LoadingState label={loadingLabel} />{/if}
			<div hidden={Boolean(navigating.to)}>
				{#key activeSlug}
					<svelte:boundary>
						<Screen />
						{#snippet failed(_error, reset)}
							<div role="alert" class="space-y-3">
								<p>This section could not be displayed.</p>
								<Button onclick={reset}>Try again</Button>
							</div>
						{/snippet}
					</svelte:boundary>
				{/key}
			</div>
		</section>
	</main>

	<nav
		aria-label="Mobile app dock"
		class="app-mobile-dock absolute inset-x-0 bottom-0 z-40 border-t bg-background/95 backdrop-blur lg:hidden"
	>
		{#each APP_REGISTRY as item (item.slug)}
			{const Icon = $derived(iconFor(item.icon))}
			<Button
				href={`/apps/${item.slug}`}
				variant="ghost"
				class="min-h-16 min-w-0 flex-col gap-1 rounded-xl px-1 {item.slug === activeSlug
					? 'bg-muted text-foreground'
					: 'text-muted-foreground'}"
				aria-current={item.slug === activeSlug ? 'page' : undefined}
			>
				<Icon class="size-5" /><span class="max-w-full truncate text-[11px]">{item.label}</span>
			</Button>
		{/each}
	</nav>
</div>
