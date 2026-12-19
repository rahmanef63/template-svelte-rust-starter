const DEFAULT_PEER_DIRTY_TTL_MS = 90_000;

/**
 * Tracks dirty peer tabs with a bounded age so crashed/frozen tabs cannot block
 * updates forever while live dirty tabs keep refreshing their entry.
 */
export class PeerDirtyTracker {
	private readonly seenAt = new Map<string, number>();

	constructor(
		private readonly now: () => number,
		private readonly ttlMs = DEFAULT_PEER_DIRTY_TTL_MS
	) {}

	get size(): number {
		return this.seenAt.size;
	}

	mark(tabId: string): void {
		this.seenAt.set(tabId, this.now());
	}

	clear(tabId: string): void {
		this.seenAt.delete(tabId);
	}

	prune(): boolean {
		if (this.seenAt.size === 0) return false;
		const now = this.now();
		let removed = false;
		for (const [tabId, seen] of [...this.seenAt]) {
			if (now - seen > this.ttlMs) {
				this.seenAt.delete(tabId);
				removed = true;
			}
		}
		return removed;
	}

	clearAll(): void {
		this.seenAt.clear();
	}
}
