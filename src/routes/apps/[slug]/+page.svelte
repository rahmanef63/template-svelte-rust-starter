<script lang="ts">
	import { AppShell } from '#features/app-shell';
	import type { PageProps } from './$types';
	let { data }: PageProps = $props();
</script>

{#key data.auth.session?.tokenIdentifier}
	<AppShell activeSlug={data.slug} screen={data.screen} />
{/key}
