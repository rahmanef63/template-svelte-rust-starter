<script lang="ts">
	import { onMount } from 'svelte';

	export type SegmentItem = { id: string; label: string };

	let {
		items,
		value = $bindable(),
		label,
		onChange
	}: {
		items: readonly SegmentItem[];
		value: string;
		label: string;
		onChange?: (id: string) => void;
	} = $props();
	let ready = $state(false);
	onMount(() => {
		ready = true;
	});

	// Native buttons remain individual Tab stops. Moving focus never commits a change.
	function navigate(event: KeyboardEvent & { currentTarget: HTMLButtonElement }) {
		if (event.isComposing || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey)
			return;
		const button = event.currentTarget;
		const group = button.parentElement;
		if (!group || !['Home', 'End', 'ArrowRight', 'ArrowLeft'].includes(event.key)) return;
		const buttons = Array.from(
			group.querySelectorAll<HTMLButtonElement>(':scope > button:enabled')
		);
		const index = buttons.indexOf(button);
		if (index < 0) return;
		const forward = (event.key === 'ArrowRight') !== (getComputedStyle(button).direction === 'rtl');
		const next =
			event.key === 'Home'
				? 0
				: event.key === 'End'
					? buttons.length - 1
					: (index + (forward ? 1 : -1) + buttons.length) % buttons.length;
		event.preventDefault();
		buttons[next]?.focus();
	}

	function select(id: string) {
		value = id;
		onChange?.(id);
	}
</script>

<div class="app-segmented-control" role="group" aria-label={label}>
	{#each items as item (item.id)}
		<button
			type="button"
			disabled={!ready}
			aria-pressed={value === item.id}
			onkeydown={navigate}
			onclick={() => select(item.id)}
		>
			{item.label}
		</button>
	{/each}
</div>
