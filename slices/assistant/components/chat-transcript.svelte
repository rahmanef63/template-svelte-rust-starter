<script lang="ts">
	import type { ChatMessage } from '../contracts';

	let { messages, chatBusy }: { messages: ChatMessage[]; chatBusy: boolean } = $props();
</script>

{#if messages.length}<ol aria-label="Conversation" class="space-y-3">
		{#each messages as message, index (index)}<li class="min-w-0 rounded-lg border p-3">
				<p class="mb-1 text-xs font-semibold text-muted-foreground">
					{message.role === 'user' ? 'You' : 'Assistant'}
				</p>
				<p class="text-sm wrap-anywhere whitespace-pre-wrap">
					{#if message.content}
						{message.content}
					{:else if message.role === 'assistant' && chatBusy && index === messages.length - 1}
						Waiting for response…
					{:else if message.role === 'assistant'}
						No text was returned.
					{/if}
				</p>
			</li>{/each}
	</ol>{/if}
