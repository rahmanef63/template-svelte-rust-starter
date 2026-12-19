export type PwaGuardKind = 'dirty' | 'busy';

export interface PwaGuardHandle {
	set(active: boolean): void;
	release(): void;
}

type GuardEntry = {
	kind: PwaGuardKind;
	active: boolean;
};

/**
 * Minimal external work signal for PWA update guards. Components hold a token
 * for as long as they own unsaved work or a running operation and release it
 * on save/cancel/unmount/identity change. No drafts, values or tokens enter it.
 */
export class PwaGuard {
	private readonly entries = new Map<object, GuardEntry>();
	private readonly subscribers = new Set<() => void>();

	hold(kind: PwaGuardKind): PwaGuardHandle {
		const owner = {};
		this.entries.set(owner, { kind, active: false });
		return {
			set: (active: boolean) => this.update(owner, active === true),
			release: () => this.release(owner)
		};
	}

	isDirty(): boolean {
		return this.anyActive('dirty');
	}

	isBusy(): boolean {
		return this.anyActive('busy');
	}

	subscribe(listener: () => void): () => void {
		this.subscribers.add(listener);
		return () => {
			this.subscribers.delete(listener);
		};
	}

	private anyActive(kind: PwaGuardKind): boolean {
		for (const entry of this.entries.values()) {
			if (entry.kind === kind && entry.active) return true;
		}
		return false;
	}

	private update(owner: object, active: boolean): void {
		const entry = this.entries.get(owner);
		if (!entry || entry.active === active) return;
		entry.active = active;
		this.notify();
	}

	private release(owner: object): void {
		const entry = this.entries.get(owner);
		if (!entry) return;
		const wasActive = entry.active;
		this.entries.delete(owner);
		if (wasActive) this.notify();
	}

	private notify(): void {
		for (const listener of [...this.subscribers]) {
			try {
				listener();
			} catch {
				// A failing subscriber must not stop other guards from updating.
			}
		}
	}
}
