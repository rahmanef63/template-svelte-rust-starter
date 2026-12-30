<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import type { ProductSection } from '#lib/config/product.ts';
	import { isExternalLink } from './landing-model.ts';

	let {
		id,
		section,
		tone = 'default'
	}: {
		id: string;
		section: ProductSection;
		tone?: 'default' | 'muted';
	} = $props();

	const titleId = $derived(`${id}-title`);
</script>

<section
	{id}
	aria-labelledby={titleId}
	class={tone === 'muted' ? 'border-b border-border/70 bg-muted/40' : 'border-b border-border/70'}
>
	<div class="mx-auto w-full max-w-6xl px-4 py-12 sm:px-6 sm:py-16 lg:px-8">
		<div class="max-w-3xl space-y-4">
			{#if section.eyebrow}
				<p class="text-sm font-medium text-muted-foreground">{section.eyebrow}</p>
			{/if}
			<h2
				id={titleId}
				class="text-2xl font-semibold tracking-tight text-balance break-words sm:text-3xl"
			>
				{section.title}
			</h2>
			{#if section.description}
				<p class="text-base leading-relaxed text-pretty break-words text-muted-foreground">
					{section.description}
				</p>
			{/if}
			{#if section.action}
				{const action = $derived(section.action)}
				<div class="pt-2">
					<Button
						href={action.url}
						variant={tone === 'muted' ? 'default' : 'outline'}
						size="lg"
						class="h-11 max-w-full text-left whitespace-normal"
						rel={isExternalLink(action.url) ? 'external noopener noreferrer' : undefined}
					>
						<span class="break-words">{action.label}</span>
					</Button>
				</div>
			{/if}
		</div>
	</div>
</section>
