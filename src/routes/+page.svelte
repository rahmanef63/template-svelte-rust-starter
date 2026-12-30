<script lang="ts">
	import { APP_REGISTRY } from '#features/app-shell';
	import { resolve } from '$app/paths';
	import Activity from '@lucide/svelte/icons/activity';
	import ArrowRight from '@lucide/svelte/icons/arrow-right';
	import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
	import FileText from '@lucide/svelte/icons/file-text';
	import LayoutDashboard from '@lucide/svelte/icons/layout-dashboard';
	import MessageSquare from '@lucide/svelte/icons/message-square';
	import Settings from '@lucide/svelte/icons/settings';
	import StarterSectionBlock from '#lib/components/starter/section-block.svelte';
	import {
		buildStarterLandingModel,
		hasStarterMeta,
		isExternalLink
	} from '#lib/components/starter/landing-model.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { appConfig } from '#lib/config/app.ts';
	import { productConfig } from '#lib/config/product.ts';

	const model = buildStarterLandingModel(productConfig, appConfig.landing);
	const firstAppHref = resolve('/apps/[slug]', { slug: APP_REGISTRY[0].slug });
	const docsHref = 'https://svelte.dev/docs/ai/overview';
	const icons = {
		dashboard: LayoutDashboard,
		activity: Activity,
		settings: Settings,
		notes: FileText,
		assistant: MessageSquare
	} as const;
</script>

<div class="flex min-h-dvh w-full flex-col overflow-x-clip bg-background">
	<header class="border-b border-border/70">
		<div
			class="mx-auto flex w-full max-w-6xl items-center justify-between gap-3 px-4 py-2.5 sm:px-6 lg:px-8"
		>
			<div class="flex min-w-0 items-center gap-2.5">
				{#if model.brand.logo}
					<img
						src={model.brand.logo}
						alt=""
						width="32"
						height="32"
						class="size-8 shrink-0 rounded-lg"
					/>
				{/if}
				<span class="min-w-0">
					<span class="block truncate text-sm font-semibold tracking-tight">
						{model.brand.name}
					</span>
					{#if appConfig.tagline}
						<span class="hidden text-xs text-muted-foreground sm:block">{appConfig.tagline}</span>
					{/if}
				</span>
			</div>
			<a
				href="#starter-features"
				class="inline-flex min-h-11 shrink-0 items-center rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
			>
				Screens
			</a>
		</div>
	</header>

	<main class="flex-1">
		<section aria-labelledby="starter-title" class="border-b border-border/70">
			<div
				class="mx-auto grid w-full max-w-6xl gap-10 px-4 py-12 sm:px-6 sm:py-16 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)] lg:items-center lg:gap-14 lg:px-8 lg:py-24"
			>
				<div class="max-w-2xl min-w-0 space-y-6">
					<p class="text-sm font-medium break-words text-muted-foreground">{model.hero.eyebrow}</p>
					<div class="space-y-4">
						<h1
							id="starter-title"
							class="text-3xl leading-[1.1] font-semibold tracking-tight text-balance break-words sm:text-5xl lg:text-6xl"
						>
							{model.hero.title}
						</h1>
						<p
							class="max-w-xl text-base leading-relaxed text-pretty break-words text-muted-foreground sm:text-lg"
						>
							{model.hero.description}
						</p>
					</div>
					<div class="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-center">
						<Button href={firstAppHref} size="lg" class="h-11 w-full px-4 sm:w-auto">
							{model.hero.primaryActionLabel}
							<ArrowRight class="size-4" aria-hidden="true" />
						</Button>
						{#if model.hero.configuredAction}
							{const action = $derived(model.hero.configuredAction)}
							<Button
								href={action.url}
								variant="outline"
								size="lg"
								class="h-11 max-w-full px-4 whitespace-normal sm:w-auto"
								rel={isExternalLink(action.url) ? 'external noopener noreferrer' : undefined}
							>
								<span class="break-words">{action.label}</span>
							</Button>
						{/if}
						<Button href={docsHref} variant="outline" size="lg" class="h-11 w-full px-4 sm:w-auto">
							Svelte AI docs
						</Button>
					</div>
				</div>
				{#if model.brand.heroImage}
					<figure class="min-w-0 lg:justify-self-end">
						<img
							src={model.brand.heroImage}
							alt=""
							width="1600"
							height="900"
							class="aspect-video w-full rounded-xl border border-border bg-muted object-cover"
						/>
					</figure>
				{/if}
			</div>
		</section>

		<section
			id="starter-features"
			aria-labelledby="starter-features-title"
			class="border-b border-border/70"
		>
			<div
				class="mx-auto grid w-full max-w-6xl gap-8 px-4 py-12 sm:px-6 sm:py-16 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-14 lg:px-8"
			>
				<div class="max-w-2xl min-w-0 space-y-3">
					{#if model.features.eyebrow}
						<p class="text-sm font-medium break-words text-muted-foreground">
							{model.features.eyebrow}
						</p>
					{/if}
					<h2
						id="starter-features-title"
						class="text-2xl font-semibold tracking-tight text-balance break-words sm:text-3xl"
					>
						{model.features.title}
					</h2>
					{#if model.features.description}
						<p class="text-base leading-relaxed text-pretty break-words text-muted-foreground">
							{model.features.description}
						</p>
					{/if}
					{#if model.features.action}
						{const action = $derived(model.features.action)}
						<div class="pt-2">
							<Button
								href={action.url}
								variant="outline"
								size="lg"
								class="h-11 max-w-full whitespace-normal"
								rel={isExternalLink(action.url) ? 'external noopener noreferrer' : undefined}
							>
								<span class="break-words">{action.label}</span>
							</Button>
						</div>
					{/if}
				</div>

				<nav aria-label="Starter screens" class="min-w-0">
					<ul
						class="divide-y divide-border overflow-hidden rounded-xl border border-border bg-card"
					>
						{#each APP_REGISTRY as item (item.slug)}
							{const Icon = $derived(icons[item.icon])}
							<li class="min-w-0">
								<a
									href={resolve('/apps/[slug]', { slug: item.slug })}
									class="group flex min-h-11 items-start gap-3 px-4 py-4 transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-inset sm:px-5"
								>
									<span
										aria-hidden="true"
										class="mt-0.5 grid size-9 shrink-0 place-items-center rounded-lg border border-border bg-muted/60 text-foreground"
									>
										<Icon class="size-4" />
									</span>
									<span class="min-w-0 flex-1 space-y-1">
										<span class="flex items-center justify-between gap-2">
											<span class="text-sm font-semibold break-words">{item.label}</span>
											<ArrowUpRight
												class="size-4 shrink-0 text-muted-foreground transition-transform motion-safe:group-hover:translate-x-0.5 motion-safe:group-hover:-translate-y-0.5"
												aria-hidden="true"
											/>
										</span>
										<span
											class="block text-sm leading-relaxed text-pretty break-words text-muted-foreground"
										>
											{item.description}
										</span>
									</span>
								</a>
							</li>
						{/each}
					</ul>
				</nav>
			</div>
		</section>

		{#if model.faq}
			<StarterSectionBlock id="starter-faq" section={model.faq} />
		{/if}

		{#if model.cta}
			<StarterSectionBlock id="starter-cta" section={model.cta} tone="muted" />
		{/if}
	</main>

	<footer>
		<div
			class="mx-auto flex w-full max-w-6xl flex-col gap-3 px-4 py-7 text-sm text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:gap-6 sm:px-6 lg:px-8"
		>
			<div class="flex min-w-0 items-center gap-2">
				{#if model.brand.logo}
					<img
						src={model.brand.logo}
						alt=""
						width="20"
						height="20"
						class="size-5 shrink-0 rounded"
					/>
				{/if}
				<span class="truncate font-medium text-foreground">{model.brand.name}</span>
			</div>
			{#if hasStarterMeta(model.meta)}
				<ul class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
					{#if model.meta.author}
						{const author = $derived(model.meta.author)}
						<li class="min-w-0 break-words">
							<span>By</span>
							{#if author.url}
								<a
									href={author.url}
									rel="external noopener noreferrer"
									class="inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
								>
									{author.name}
								</a>
							{:else}
								<span class="text-foreground">{author.name}</span>
							{/if}
						</li>
					{/if}
					{#if model.meta.source}
						<li class="min-w-0 break-words">
							<a
								href={model.meta.source.url}
								rel="external noopener noreferrer"
								class="inline-flex min-h-11 items-center rounded-sm underline-offset-4 hover:text-foreground hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
							>
								{model.meta.source.label}
							</a>
						</li>
					{/if}
					{#if model.meta.lastUpdated}
						<li class="min-w-0">
							Updated
							<time datetime={model.meta.lastUpdated.iso}>{model.meta.lastUpdated.label}</time>
						</li>
					{/if}
				</ul>
			{/if}
		</div>
	</footer>
</div>
