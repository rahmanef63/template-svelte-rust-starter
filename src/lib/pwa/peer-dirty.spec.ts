import { describe, expect, it } from 'vitest';
import { PeerDirtyTracker } from './peer-dirty';

describe('PeerDirtyTracker', () => {
	it('tracks peer freshness and expires only entries past the TTL', () => {
		let now = 1_000;
		const tracker = new PeerDirtyTracker(() => now);
		expect(tracker.prune()).toBe(false);
		tracker.mark('tab-a');
		tracker.mark('tab-b');
		expect(tracker.size).toBe(2);
		now += 90_000;
		expect(tracker.prune()).toBe(false);
		now += 1;
		expect(tracker.prune()).toBe(true);
		expect(tracker.size).toBe(0);
	});

	it('refreshes live tabs, clears individual peers and supports teardown', () => {
		let now = 0;
		const tracker = new PeerDirtyTracker(() => now);
		tracker.mark('tab-a');
		tracker.mark('tab-b');
		now = 50_000;
		tracker.mark('tab-a');
		now = 90_001;
		expect(tracker.prune()).toBe(true);
		expect(tracker.size).toBe(1);
		tracker.clear('tab-a');
		expect(tracker.size).toBe(0);
		tracker.mark('tab-c');
		tracker.clearAll();
		expect(tracker.size).toBe(0);
	});
});
