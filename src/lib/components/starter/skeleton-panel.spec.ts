import { describe, expect, it } from 'vitest';
import {
	DEFAULT_SKELETON_LABEL,
	DEFAULT_SKELETON_MIN_HEIGHT,
	DEFAULT_SKELETON_ROWS,
	MAX_SKELETON_ROWS,
	resolveSkeletonMinHeight,
	resolveSkeletonRows,
	skeletonPanelBusy,
	skeletonRowIndexes,
	skeletonStatusLabel
} from './skeleton-panel.ts';

describe('starter skeleton panel helpers', () => {
	it('keeps reserved space as a safe CSS length', () => {
		expect(resolveSkeletonMinHeight('16rem')).toBe('16rem');
		expect(resolveSkeletonMinHeight(' 240px ')).toBe('240px');
		expect(resolveSkeletonMinHeight('auto')).toBe('auto');
		expect(resolveSkeletonMinHeight('calc(100vh - 4rem)')).toBe(DEFAULT_SKELETON_MIN_HEIGHT);
		expect(resolveSkeletonMinHeight('red; background: url(x)')).toBe(DEFAULT_SKELETON_MIN_HEIGHT);
		expect(resolveSkeletonMinHeight(undefined)).toBe(DEFAULT_SKELETON_MIN_HEIGHT);
	});

	it('clamps skeleton row counts to a bounded range', () => {
		expect(resolveSkeletonRows(4)).toBe(4);
		expect(resolveSkeletonRows(0)).toBe(1);
		expect(resolveSkeletonRows(-5)).toBe(1);
		expect(resolveSkeletonRows(100)).toBe(MAX_SKELETON_ROWS);
		expect(resolveSkeletonRows(2.9)).toBe(2);
		expect(resolveSkeletonRows(Number.NaN)).toBe(DEFAULT_SKELETON_ROWS);
		expect(resolveSkeletonRows(undefined)).toBe(DEFAULT_SKELETON_ROWS);
	});

	it('returns keyed row indexes and an accessible loading label', () => {
		expect(skeletonRowIndexes(3)).toEqual([0, 1, 2]);
		expect(skeletonRowIndexes(0)).toEqual([0]);
		expect(skeletonStatusLabel('Loading notes')).toBe('Loading notes');
		expect(skeletonStatusLabel('  ')).toBe(DEFAULT_SKELETON_LABEL);
		expect(skeletonStatusLabel()).toBe(DEFAULT_SKELETON_LABEL);
	});

	it('marks only the loading state as busy', () => {
		expect(skeletonPanelBusy('loading')).toBe(true);
		expect(skeletonPanelBusy('empty')).toBe(false);
		expect(skeletonPanelBusy('error')).toBe(false);
		expect(skeletonPanelBusy('success')).toBe(false);
	});
});
