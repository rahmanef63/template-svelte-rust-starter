<script lang="ts">
	import { browser } from '$app/env';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { PwaController } from './controller.ts';
	import type { PwaGuard } from './guard.ts';
	import { createBrowserRuntime } from './runtime.ts';
	import {
		selectConnectivityNotice,
		selectInstallCta,
		selectUpdateToast,
		type PwaState
	} from './state.ts';

	let { enabled = false, guard = null }: { enabled: boolean; guard?: PwaGuard | null } = $props();

	let snapshot = $state<PwaState | null>(null);
	let controller: PwaController | null = null;

	const toast = $derived(snapshot ? selectUpdateToast(snapshot) : null);
	const installCta = $derived(snapshot ? selectInstallCta(snapshot) : null);
	const promptInstallCta = $derived(installCta?.kind === 'prompt' ? installCta : null);
	const iosInstallCta = $derived(installCta?.kind === 'ios' ? installCta : null);
	const connectivity = $derived(snapshot ? selectConnectivityNotice(snapshot) : null);

	$effect(() => {
		const active = enabled === true;
		if (!browser || !active) {
			snapshot = null;
			controller = null;
			return;
		}
		const runtime = createBrowserRuntime({ prod: import.meta.env.PROD === true });
		if (!runtime.prod) {
			snapshot = null;
			controller = null;
			return;
		}
		const nextController = new PwaController({ enabled: true, runtime, guard });
		controller = nextController;
		snapshot = nextController.getState();
		const unsubscribe = nextController.subscribe((state) => {
			snapshot = state;
		});
		nextController.start();
		return () => {
			unsubscribe();
			nextController.stop();
			if (controller === nextController) controller = null;
		};
	});

	$effect(() => {
		if (connectivity?.kind !== 'online' || !controller) return;
		const activeController = controller;
		const timer = window.setTimeout(() => activeController.dismissConnectivityNotice(), 5000);
		return () => window.clearTimeout(timer);
	});

	function handleReload(): void {
		if (!controller || !snapshot) return;
		if (snapshot.needsReload) controller.requestReload();
		else controller.activateUpdate();
	}

	function handleLater(): void {
		controller?.dismissUpdate();
	}

	function handleInstall(): void {
		const pending = controller?.promptInstall();
		if (pending) pending.catch(() => undefined);
	}

	function handleDismissInstall(): void {
		controller?.dismissInstall();
	}
</script>

{#if snapshot && (toast || promptInstallCta || iosInstallCta || connectivity)}
	<div
		class="pointer-events-none fixed inset-x-0 bottom-0 z-40 flex flex-col items-center gap-2 p-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] sm:items-end sm:pr-4"
		data-testid="pwa-controls"
	>
		{#if connectivity}
			<section
				role="status"
				aria-live="polite"
				class="pointer-events-auto w-full max-w-sm rounded-xl border bg-card p-3 text-sm text-card-foreground shadow-lg"
				data-testid="pwa-connectivity-notice"
				data-state={connectivity.kind}
				aria-label={connectivity.kind === 'offline' ? 'Offline status' : 'Connection restored'}
			>
				<p class="leading-6">{connectivity.message}</p>
			</section>
		{/if}

		{#if toast}
			<section
				role="status"
				aria-live="polite"
				class="pointer-events-auto w-full max-w-sm rounded-xl border bg-card p-4 text-card-foreground shadow-lg"
				data-testid="pwa-update-toast"
				data-state={toast.kind}
				aria-label="App update"
			>
				<p class="text-sm leading-6">{toast.message}</p>
				<div class="mt-3 flex flex-wrap gap-2">
					<Button
						type="button"
						size="lg"
						class="min-h-11 px-4"
						data-testid="pwa-reload-button"
						disabled={!toast.canReload}
						onclick={handleReload}
					>
						{toast.reloadLabel}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="lg"
						class="min-h-11 px-4"
						data-testid="pwa-later-button"
						disabled={!toast.canDismiss}
						onclick={handleLater}
					>
						{toast.laterLabel}
					</Button>
				</div>
			</section>
		{/if}

		{#if promptInstallCta}
			<section
				class="pointer-events-auto w-full max-w-sm rounded-xl border bg-card p-4 text-card-foreground shadow-lg"
				data-testid="pwa-install-cta"
				data-state="prompt"
				aria-label={promptInstallCta.title}
			>
				<p class="text-sm font-medium">{promptInstallCta.title}</p>
				<p class="mt-1 text-sm leading-6 text-muted-foreground">{promptInstallCta.message}</p>
				<div class="mt-3 flex flex-wrap gap-2">
					<Button
						type="button"
						size="lg"
						class="min-h-11 px-4"
						data-testid="pwa-install-button"
						onclick={handleInstall}
					>
						{promptInstallCta.installLabel}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="lg"
						class="min-h-11 px-4"
						data-testid="pwa-install-dismiss"
						onclick={handleDismissInstall}
					>
						{promptInstallCta.dismissLabel}
					</Button>
				</div>
			</section>
		{:else if iosInstallCta}
			<section
				class="pointer-events-auto w-full max-w-sm rounded-xl border bg-card p-4 text-card-foreground shadow-lg"
				data-testid="pwa-ios-install"
				data-state="ios"
				aria-label={iosInstallCta.title}
			>
				<p class="text-sm font-medium">{iosInstallCta.title}</p>
				<p class="mt-1 text-sm leading-6 text-muted-foreground">{iosInstallCta.message}</p>
				<div class="mt-3 flex">
					<Button
						type="button"
						variant="outline"
						size="lg"
						class="min-h-11 px-4"
						data-testid="pwa-ios-dismiss"
						onclick={handleDismissInstall}
					>
						{iosInstallCta.dismissLabel}
					</Button>
				</div>
			</section>
		{/if}
	</div>
{/if}
