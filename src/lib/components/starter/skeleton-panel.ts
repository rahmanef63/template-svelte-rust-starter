// Pure helpers for the reusable starter skeleton/loading panel.
export const SKELETON_PANEL_STATES = ['loading', 'empty', 'error', 'success'] as const;

export type SkeletonPanelState = (typeof SKELETON_PANEL_STATES)[number];

export const DEFAULT_SKELETON_MIN_HEIGHT = '12rem';
export const DEFAULT_SKELETON_LABEL = 'Loading content';
export const DEFAULT_RETRY_LABEL = 'Try again';
export const DEFAULT_SKELETON_ROWS = 3;
export const MAX_SKELETON_ROWS = 8;

const CSS_LENGTH_PATTERN = /^(?:\d+(?:\.\d+)?(?:rem|em|px|vh|dvh|%)|auto)$/;

/** Keep reserved space as a safe CSS length so a loading panel cannot collapse. */
export function resolveSkeletonMinHeight(value?: string | null): string {
	const candidate = value?.trim();
	return candidate && CSS_LENGTH_PATTERN.test(candidate) ? candidate : DEFAULT_SKELETON_MIN_HEIGHT;
}

/** Clamp skeleton row counts to a bounded range. */
export function resolveSkeletonRows(value?: number | null): number {
	if (value === undefined || value === null || !Number.isFinite(value)) {
		return DEFAULT_SKELETON_ROWS;
	}
	return Math.min(MAX_SKELETON_ROWS, Math.max(1, Math.trunc(value)));
}

/** Accessible announcement for the loading state; other states render their own content. */
export function skeletonStatusLabel(label?: string | null): string {
	return label?.trim() || DEFAULT_SKELETON_LABEL;
}

/** Stable list of row keys for keyed skeleton iteration. */
export function skeletonRowIndexes(rows?: number | null): number[] {
	return Array.from({ length: resolveSkeletonRows(rows) }, (_, index) => index);
}

export function skeletonPanelBusy(state: SkeletonPanelState): boolean {
	return state === 'loading';
}
