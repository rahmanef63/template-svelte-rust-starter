<script lang="ts">
	import type { Snippet } from 'svelte';
	import { cn } from '#lib/utils.ts';

	let {
		children,
		label,
		desktopGrid = true,
		class: className
	}: {
		children: Snippet;
		label: string;
		desktopGrid?: boolean;
		class?: string;
	} = $props();
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<section
	class={cn('app-horizontal-rail', className)}
	data-desktop-grid={desktopGrid ? 'true' : 'false'}
	aria-label={label}
	tabindex="0"
>
	{@render children()}
</section>
