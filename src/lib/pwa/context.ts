import { getContext } from 'svelte';
import type { PwaGuard } from './guard.ts';

export const PWA_GUARD_CONTEXT_KEY = Symbol('pwa-guard');

export function getPwaGuard(): PwaGuard | null {
	try {
		return getContext<PwaGuard | null>(PWA_GUARD_CONTEXT_KEY) ?? null;
	} catch {
		return null;
	}
}
