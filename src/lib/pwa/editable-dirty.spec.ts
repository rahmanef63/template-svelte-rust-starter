import { describe, expect, it } from 'vitest';
import {
	EditableDirtyTracker,
	isEditableChangeDirty,
	isEditableFormTarget
} from './editable-dirty';

describe('EditableDirtyTracker baseline and classification', () => {
	it('tracks input/checkbox/select and reverts only when the value matches default', () => {
		const tracker = new EditableDirtyTracker();
		const text = { tagName: 'INPUT', type: 'text', value: 'initial', defaultValue: 'initial' };
		tracker.handleInput(text);
		expect(tracker.dirty).toBe(false);
		text.value = 'edited';
		tracker.handleInput(text);
		expect(tracker.dirty).toBe(true);
		text.value = 'initial';
		tracker.handleInput(text);
		expect(tracker.dirty).toBe(false);

		const checkbox = { tagName: 'INPUT', type: 'checkbox', checked: false, defaultChecked: false };
		checkbox.checked = true;
		tracker.handleInput(checkbox);
		expect(tracker.dirty).toBe(true);
		checkbox.checked = false;
		tracker.handleInput(checkbox);
		expect(tracker.dirty).toBe(false);

		const select = {
			tagName: 'SELECT',
			value: 'a',
			selectedIndex: 0,
			options: [
				{ defaultSelected: true, selected: true },
				{ defaultSelected: false, selected: false }
			]
		};
		select.value = 'b';
		select.selectedIndex = 1;
		select.options[0].selected = false;
		select.options[1].selected = true;
		tracker.handleInput(select);
		expect(tracker.dirty).toBe(true);
		select.value = 'a';
		select.selectedIndex = 0;
		select.options[0].selected = true;
		select.options[1].selected = false;
		tracker.handleInput(select);
		expect(tracker.dirty).toBe(false);
	});

	it('reconciles radio groups using the event target the browser actually changes', () => {
		const tracker = new EditableDirtyTracker();
		const scope = {};
		const defaultRadio = {
			tagName: 'INPUT',
			type: 'radio',
			name: 'plan',
			form: scope,
			value: 'starter',
			checked: true,
			defaultChecked: true
		};
		const otherRadio = {
			tagName: 'INPUT',
			type: 'radio',
			name: 'plan',
			form: scope,
			value: 'team',
			checked: false,
			defaultChecked: false
		};
		tracker.handleInput(defaultRadio);
		expect(tracker.dirty).toBe(false);
		defaultRadio.checked = false;
		otherRadio.checked = true;
		tracker.handleInput(otherRadio);
		expect(tracker.dirty).toBe(true);
		expect(isEditableChangeDirty(otherRadio)).toBe(true);
		defaultRadio.checked = true;
		otherRadio.checked = false;
		tracker.handleInput(defaultRadio);
		expect(tracker.dirty).toBe(false);

		const separateScope = {};
		const otherGroup = { ...otherRadio, form: separateScope, checked: true };
		tracker.handleInput(otherGroup);
		expect(tracker.dirty).toBe(true);
		otherGroup.checked = false;
		tracker.handleInput(otherGroup);
		expect(tracker.dirty).toBe(false);
	});

	it('ignores managed targets and clears dirty when a form resets', () => {
		const tracker = new EditableDirtyTracker();
		const managed = {
			tagName: 'TEXTAREA',
			value: 'draft',
			defaultValue: '',
			closest: (selector: string) => (selector === '[data-pwa-managed]' ? {} : null)
		};
		tracker.handleInput(managed);
		expect(tracker.dirty).toBe(false);

		const normal = { tagName: 'TEXTAREA', value: 'draft', defaultValue: '' };
		tracker.handleInput(normal);
		tracker.setExternalDirty(true);
		expect(tracker.dirty).toBe(true);
		normal.value = '';
		tracker.prune();
		expect(tracker.dirty).toBe(true);
		tracker.setExternalDirty(false);
		expect(tracker.dirty).toBe(false);
	});
});

describe('EditableDirtyTracker pruning and composition', () => {
	it('prunes detached and programmatically cleared targets', () => {
		const tracker = new EditableDirtyTracker();
		const field = {
			tagName: 'INPUT',
			type: 'text',
			value: 'draft',
			defaultValue: '',
			isConnected: true
		};
		tracker.handleInput(field);
		expect(tracker.dirty).toBe(true);
		field.isConnected = false;
		tracker.prune();
		expect(tracker.dirty).toBe(false);

		field.isConnected = true;
		field.value = 'draft';
		tracker.handleInput(field);
		field.value = '';
		expect(tracker.dirty).toBe(true);
		tracker.prune();
		expect(tracker.dirty).toBe(false);
	});

	it('keeps IME composition dirty until composition ends and evaluates the result', () => {
		const tracker = new EditableDirtyTracker();
		const input = { tagName: 'INPUT', type: 'text', value: '', defaultValue: '' };
		tracker.compositionStart(input);
		expect(tracker.dirty).toBe(true);
		tracker.handleInput(input);
		expect(tracker.dirty).toBe(true);
		tracker.compositionEnd(input);
		expect(tracker.dirty).toBe(false);

		tracker.compositionStart(input);
		input.value = '漢字';
		tracker.compositionEnd(input);
		expect(tracker.dirty).toBe(true);
		input.value = '';
		tracker.handleInput(input);
		expect(tracker.dirty).toBe(false);
	});

	it('tracks contenteditable only while it has content', () => {
		const tracker = new EditableDirtyTracker();
		const editable = { tagName: 'DIV', isContentEditable: true, textContent: '' };
		expect(isEditableFormTarget(editable)).toBe(true);
		tracker.handleInput(editable);
		expect(tracker.dirty).toBe(false);
		editable.textContent = 'draft text';
		tracker.handleInput(editable);
		expect(tracker.dirty).toBe(true);
		editable.textContent = '';
		tracker.handleInput(editable);
		expect(tracker.dirty).toBe(false);
	});
});
