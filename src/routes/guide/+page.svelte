<script lang="ts">
	import { createRawSnippet } from 'svelte';
	import { resolve } from '$app/paths';
	import { productConfig } from '#lib/config/product.ts';
	import {
		guideAttribution,
		guideContent,
		guideJsonLd,
		jsonLdScriptHtml
	} from '#lib/content/guide.ts';

	const attribution = guideAttribution(productConfig);
	// Svelte leaves literal <script> body text uninterpolated. This raw snippet injects the
	// JSON-LD script built from serializeJsonLd(), which escapes <, >, & and line separators.
	const jsonLdSnippet = createRawSnippet(() => ({
		render: () => jsonLdScriptHtml(guideJsonLd(guideContent, productConfig))
	}));
</script>

<svelte:head>
	{@render jsonLdSnippet()}
</svelte:head>

<main class="mx-auto w-full max-w-4xl px-4 py-10 sm:px-6">
	<article class="space-y-10" aria-labelledby="guide-title">
		<header class="space-y-4">
			<h1 id="guide-title" class="max-w-3xl text-3xl font-semibold tracking-tight sm:text-5xl">
				{guideContent.headline}
			</h1>
			<p class="max-w-3xl text-base text-muted-foreground sm:text-lg">{guideContent.answer}</p>
		</header>

		<section aria-labelledby="guide-compare" class="space-y-4">
			<h2 id="guide-compare" class="text-2xl font-semibold tracking-tight">
				{guideContent.comparisonHeading}
			</h2>
			<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
			<div
				class="overflow-x-auto rounded-xl border border-border focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
				role="region"
				aria-label="Profile comparison"
				tabindex="0"
			>
				<table class="w-full border-collapse text-left text-sm">
					<thead class="bg-muted/50">
						<tr class="border-b border-border">
							<th scope="col" class="px-4 py-3 font-medium">{guideContent.columns.profile}</th>
							<th scope="col" class="px-4 py-3 font-medium">{guideContent.columns.installed}</th>
							<th scope="col" class="px-4 py-3 font-medium">{guideContent.columns.behavior}</th>
						</tr>
					</thead>
					<tbody>
						{#each guideContent.profiles as profile (profile.id)}
							<tr class="border-b border-border align-top last:border-b-0">
								<th scope="row" class="px-4 py-3 font-mono font-medium">{profile.id}</th>
								<td class="px-4 py-3">{profile.installed}</td>
								<td class="px-4 py-3">{profile.behavior}</td>
							</tr>
						{/each}
					</tbody>
				</table>
			</div>
		</section>

		<section aria-labelledby="guide-steps" class="space-y-4">
			<h2 id="guide-steps" class="text-2xl font-semibold tracking-tight">
				{guideContent.stepsHeading}
			</h2>
			<ol class="space-y-4">
				{#each guideContent.steps as step, index (step.title)}
					<li class="rounded-xl border border-border p-4">
						<h3 class="font-medium">
							<span class="mr-2 font-mono text-muted-foreground">{index + 1}.</span>
							{step.title}
						</h3>
						<p class="mt-2 text-sm leading-6 text-muted-foreground">{step.detail}</p>
					</li>
				{/each}
			</ol>
		</section>

		<section aria-labelledby="guide-references" class="space-y-4">
			<h2 id="guide-references" class="text-2xl font-semibold tracking-tight">
				{guideContent.referencesHeading}
			</h2>
			<ul class="space-y-3">
				{#each guideContent.references as reference (reference.path)}
					<li class="text-sm">
						<code class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{reference.path}</code>
						<span class="ml-2 text-muted-foreground">{reference.description}</span>
					</li>
				{/each}
			</ul>
		</section>

		{#if attribution.author || attribution.dateModified}
			<footer
				class="flex flex-wrap gap-x-4 gap-y-1 border-t border-border pt-6 text-sm text-muted-foreground"
			>
				{#if attribution.author}
					<p>
						Written by
						{#if attribution.author.url}
							<a
								href={attribution.author.url}
								rel="external noopener noreferrer"
								class="inline-flex min-h-11 items-center underline underline-offset-4"
							>
								{attribution.author.name}
							</a>
						{:else}
							<span>{attribution.author.name}</span>
						{/if}
					</p>
				{/if}
				{#if attribution.dateModified}
					<p>
						Last updated
						<time datetime={attribution.dateModified}>{attribution.dateModified}</time>
					</p>
				{/if}
			</footer>
		{/if}

		<p class="text-sm">
			<a
				href={resolve('/')}
				class="inline-flex min-h-11 items-center px-1 underline underline-offset-4"
			>
				Back to the starter
			</a>
		</p>
	</article>
</main>
