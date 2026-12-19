interface EditableControlLike {
	tagName?: unknown;
	type?: unknown;
	name?: unknown;
	disabled?: unknown;
	readOnly?: unknown;
	isContentEditable?: unknown;
	value?: unknown;
	textContent?: unknown;
	innerText?: unknown;
	checked?: unknown;
	defaultChecked?: unknown;
	defaultValue?: unknown;
	selectedIndex?: unknown;
	multiple?: unknown;
	options?: unknown;
	form?: unknown;
	ownerDocument?: unknown;
	isConnected?: unknown;
	closest?: (selector: string) => unknown;
	hasAttribute?: (name: string) => boolean;
}

export function isEditableFormTarget(target: unknown): boolean {
	if (!target || typeof target !== 'object') return false;
	const element = target as EditableControlLike;
	if (typeof element.tagName !== 'string') return false;
	if (element.disabled === true || element.readOnly === true) return false;
	const tag = element.tagName.toUpperCase();
	if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
	if (tag === 'INPUT') {
		const inputType = typeof element.type === 'string' ? element.type.toLowerCase() : 'text';
		return !['button', 'submit', 'reset', 'image', 'hidden'].includes(inputType);
	}
	return element.isContentEditable === true;
}

function isManagedEditableTarget(target: unknown): boolean {
	if (!target || typeof target !== 'object') return false;
	const element = target as EditableControlLike;
	try {
		if (typeof element.closest === 'function' && element.closest('[data-pwa-managed]')) return true;
		if (typeof element.hasAttribute === 'function' && element.hasAttribute('data-pwa-managed')) {
			return true;
		}
	} catch {
		// Detached or synthetic targets fall through to normal tracking.
	}
	return false;
}

interface RadioGroupKey {
	name: string;
	scope: unknown;
}

function radioGroupKey(target: unknown): RadioGroupKey | null {
	if (!target || typeof target !== 'object') return null;
	const element = target as EditableControlLike;
	if (typeof element.tagName !== 'string' || element.tagName.toUpperCase() !== 'INPUT') return null;
	if (typeof element.type !== 'string' || element.type.toLowerCase() !== 'radio') return null;
	if (typeof element.name !== 'string' || element.name.length === 0) return null;
	return { name: element.name, scope: element.form ?? element.ownerDocument ?? null };
}

/**
 * Compares an editable control with its initial/default state so reverting a
 * checkbox, radio, select or input back to its default clears the dirty flag.
 */
export function isEditableChangeDirty(target: unknown): boolean {
	if (!isEditableFormTarget(target) || !target || typeof target !== 'object') return false;
	const element = target as EditableControlLike;
	const tag = (element.tagName as string).toUpperCase();
	if (tag === 'INPUT') {
		const inputType = typeof element.type === 'string' ? element.type.toLowerCase() : 'text';
		if (inputType === 'checkbox' || inputType === 'radio') {
			if (typeof element.checked === 'boolean') {
				const defaultChecked =
					typeof element.defaultChecked === 'boolean' ? element.defaultChecked : false;
				return element.checked !== defaultChecked;
			}
			if (typeof element.value === 'string') return element.value.length > 0;
			return true;
		}
		if (typeof element.value === 'string') {
			if (typeof element.defaultValue === 'string') {
				return element.value !== element.defaultValue;
			}
			return element.value.length > 0;
		}
		return true;
	}
	if (tag === 'TEXTAREA') {
		if (typeof element.value === 'string') {
			if (typeof element.defaultValue === 'string') {
				return element.value !== element.defaultValue;
			}
			return element.value.length > 0;
		}
		return true;
	}
	if (tag === 'SELECT') {
		const options = element.options;
		if (
			options &&
			typeof options === 'object' &&
			typeof (options as ArrayLike<unknown>).length === 'number' &&
			typeof element.selectedIndex === 'number'
		) {
			const list = Array.from(
				options as ArrayLike<{ defaultSelected?: unknown; selected?: unknown }>
			);
			if (element.multiple === true) {
				return list.some(
					(option) => Boolean(option?.selected) !== Boolean(option?.defaultSelected)
				);
			}
			let defaultIndex = list.findIndex((option) => option?.defaultSelected === true);
			if (defaultIndex === -1) defaultIndex = 0;
			return element.selectedIndex !== defaultIndex;
		}
		if (typeof element.value === 'string') return element.value.length > 0;
		return true;
	}
	if (typeof element.value === 'string') return element.value.length > 0;
	if (typeof element.textContent === 'string') return element.textContent.length > 0;
	if (typeof element.innerText === 'string') return element.innerText.length > 0;
	return true;
}

/**
 * Owns editable dirty targets, IME composition and the external guard flag.
 * Radio groups reconcile by name/scope, and pruning drops detached or reverted
 * targets before activation/reload checks.
 */
export class EditableDirtyTracker {
	private readonly dirtyTargets = new Set<object>();
	private readonly composingTargets = new Set<object>();
	private externalDirty = false;

	get dirty(): boolean {
		return this.externalDirty || this.dirtyTargets.size > 0 || this.composingTargets.size > 0;
	}

	handleInput(target: unknown): void {
		if (!this.accepts(target)) return;
		this.applyTarget(target);
	}

	compositionStart(target: unknown): void {
		if (!this.accepts(target)) return;
		this.composingTargets.add(target);
		this.dirtyTargets.add(target);
	}

	compositionEnd(target: unknown): void {
		if (!target || typeof target !== 'object' || isManagedEditableTarget(target)) return;
		this.composingTargets.delete(target);
		if (!isEditableFormTarget(target)) return;
		this.applyTarget(target);
	}

	reset(): void {
		this.dirtyTargets.clear();
		this.composingTargets.clear();
	}

	setDirty(dirty: boolean): boolean {
		if (!dirty) {
			this.dirtyTargets.clear();
			this.composingTargets.clear();
		}
		this.externalDirty = dirty === true;
		return this.externalDirty;
	}

	setExternalDirty(dirty: boolean): void {
		this.externalDirty = dirty === true;
	}

	prune(): void {
		if (this.dirtyTargets.size === 0 && this.composingTargets.size === 0) return;
		for (const target of [...this.dirtyTargets]) {
			if (this.composingTargets.has(target)) continue;
			const element = target as { isConnected?: unknown };
			if (element.isConnected === false) {
				this.dirtyTargets.delete(target);
				this.composingTargets.delete(target);
				continue;
			}
			if (!isEditableFormTarget(target) || !isEditableChangeDirty(target)) {
				this.dirtyTargets.delete(target);
			}
		}
		for (const target of [...this.composingTargets]) {
			const element = target as { isConnected?: unknown };
			if (element.isConnected === false) {
				this.composingTargets.delete(target);
				this.dirtyTargets.delete(target);
			}
		}
	}

	clear(): void {
		this.dirtyTargets.clear();
		this.composingTargets.clear();
		this.externalDirty = false;
	}

	private accepts(target: unknown): target is object {
		return (
			Boolean(target) &&
			typeof target === 'object' &&
			isEditableFormTarget(target) &&
			!isManagedEditableTarget(target)
		);
	}

	private applyTarget(target: object): void {
		const group = radioGroupKey(target);
		if (group) {
			// A browser dispatches change on the newly checked radio; drop stale
			// siblings in the same group before evaluating the new selection.
			for (const tracked of [...this.dirtyTargets]) {
				const trackedGroup = radioGroupKey(tracked);
				if (
					trackedGroup &&
					trackedGroup.name === group.name &&
					trackedGroup.scope === group.scope
				) {
					this.dirtyTargets.delete(tracked);
				}
			}
		}
		if (this.composingTargets.has(target) || isEditableChangeDirty(target)) {
			this.dirtyTargets.add(target);
		} else {
			this.dirtyTargets.delete(target);
		}
	}
}
