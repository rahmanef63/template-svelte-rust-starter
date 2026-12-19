<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import type { McpReview } from '../assistant-state';

	let {
		review,
		mcpBusy,
		mcpError,
		toolOutput,
		onConfirm,
		onCancel,
		onStop
	}: {
		review: McpReview | null;
		mcpBusy: boolean;
		mcpError: string;
		toolOutput: string;
		onConfirm: () => void;
		onCancel: () => void;
		onStop: () => void;
	} = $props();
</script>

{#if review}<div
		class="space-y-3 rounded-xl border p-4"
		role="region"
		aria-label="Confirm tool call"
	>
		<h3 class="font-semibold">Confirm this tool call</h3>
		<p class="text-sm break-words">Server: {review.alias} · Tool: {review.tool}</p>
		<pre class="max-h-64 overflow-auto text-xs break-all whitespace-pre-wrap">{JSON.stringify(
				review.arguments,
				null,
				2
			)}</pre>
		<p class="text-sm text-muted-foreground">
			This calls the remote service and may change external data. Approval applies to this call
			only.
		</p>
		<div class="flex flex-wrap gap-2">
			<Button class="min-h-11" onclick={onConfirm}>Confirm and execute once</Button><Button
				class="min-h-11"
				variant="outline"
				onclick={onCancel}
			>
				Cancel review
			</Button>
		</div>
	</div>{/if}
{#if mcpBusy}<div class="flex flex-wrap items-center gap-3">
		<p role="status" class="text-sm">Waiting for the remote server…</p>
		<Button class="min-h-11" variant="outline" onclick={onStop}>Stop request</Button>
	</div>{/if}
{#if mcpError}<p role="alert" class="text-sm text-destructive">{mcpError}</p>{/if}
{#if toolOutput}<div class="space-y-2">
		<h3 class="font-medium">Tool result</h3>
		<p class="text-xs text-muted-foreground">
			Remote output is untrusted data. Review it before using it in another action.
		</p>
		<pre
			class="max-h-96 overflow-auto rounded-lg border p-3 text-xs break-all whitespace-pre-wrap">{toolOutput}</pre>
	</div>{/if}
