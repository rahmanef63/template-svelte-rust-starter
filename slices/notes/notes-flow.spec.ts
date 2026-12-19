import { describe, expect, it, vi } from 'vitest';
import { ConvexError } from 'convex/values';
import {
	NOTE_GENERIC_FAILURE,
	createNotesFlow,
	initialNotesState,
	noteFailureMessage
} from './notes-flow';

function deferred<T>() {
	let resolve!: (value: T | PromiseLike<T>) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setup() {
	const state = initialNotesState();
	const create = vi.fn(async (): Promise<unknown> => 'note-1');
	const update = vi.fn(async (): Promise<null> => null);
	const remove = vi.fn(async (): Promise<null> => null);
	const confirmDelete = vi.fn(() => true);
	const flow = createNotesFlow({ state, mutations: { create, update, remove }, confirmDelete });
	return { state, create, update, remove, confirmDelete, flow };
}

describe('notes save flow', () => {
	it('skips empty drafts, preserves a failed create, and succeeds on retry', async () => {
		const { state, create, flow } = setup();
		create
			.mockRejectedValueOnce(new ConvexError('This example allows up to 100 notes per account.'))
			.mockResolvedValueOnce('note-1');

		expect(await flow.save()).toBe('skipped');
		expect(create).not.toHaveBeenCalled();
		expect(flow.shouldWarnBeforeLeave()).toBe(false);

		state.body = '   ';
		expect(await flow.save()).toBe('skipped');
		expect(create).not.toHaveBeenCalled();

		state.body = 'Private draft';
		expect(flow.shouldWarnBeforeLeave()).toBe(true);
		expect(await flow.save()).toBe('failed');
		expect(create).toHaveBeenCalledTimes(1);
		expect(state).toMatchObject({
			body: 'Private draft',
			editing: null,
			pending: false,
			failure: 'This example allows up to 100 notes per account.',
			message: ''
		});

		expect(await flow.save()).toBe('saved');
		expect(create).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenLastCalledWith('Private draft');
		expect(state).toMatchObject({
			body: '',
			editing: null,
			pending: false,
			failure: '',
			message: 'Note saved.'
		});
		expect(flow.shouldWarnBeforeLeave()).toBe(false);
	});

	it('retries an edit against the same note after a failure', async () => {
		const { state, update, flow } = setup();
		update.mockRejectedValueOnce(new ConvexError('Note not found.')).mockResolvedValueOnce(null);

		flow.startEdit('note-a', 'Original');
		expect(flow.isDirty()).toBe(false);
		state.body = 'Revised';
		expect(await flow.save()).toBe('failed');
		expect(update).toHaveBeenCalledWith('note-a', 'Revised');
		expect(state).toMatchObject({
			body: 'Revised',
			editing: 'note-a',
			pending: false,
			failure: 'Note not found.',
			message: ''
		});

		expect(await flow.save()).toBe('saved');
		expect(update).toHaveBeenCalledTimes(2);
		expect(state).toMatchObject({
			body: '',
			editing: null,
			failure: '',
			message: 'Note saved.'
		});
	});

	it('ignores double submit and concurrent delete while a save is pending', async () => {
		const { state, create, confirmDelete, flow } = setup();
		const pending = deferred<string>();
		create.mockImplementation(() => pending.promise);

		state.body = 'Draft';
		const first = flow.save();
		expect(state.pending).toBe(true);
		expect(await flow.save()).toBe('skipped');
		expect(await flow.remove('note-a')).toBe('skipped');
		expect(create).toHaveBeenCalledTimes(1);
		expect(confirmDelete).not.toHaveBeenCalled();

		pending.resolve('note-1');
		expect(await first).toBe('saved');
		expect(state.pending).toBe(false);
		expect(state.message).toBe('Note saved.');
	});

	it('blocks cancel edit and note switching while a save is pending', async () => {
		const { state, update, flow } = setup();
		const pending = deferred<null>();
		update.mockImplementation(() => pending.promise);

		flow.startEdit('note-a', 'Hello');
		state.body = 'Changed';
		const saving = flow.save();
		flow.cancelEdit();
		expect(flow.startEdit('note-b', 'Other')).toBe(false);
		expect(state).toMatchObject({
			editing: 'note-a',
			body: 'Changed',
			pending: true
		});

		pending.resolve(null);
		expect(await saving).toBe('saved');
		expect(state).toMatchObject({ editing: null, body: '', pending: false });
	});
});

describe('notes identity, sign-out and late responses', () => {
	it('clears drafts and ignores a delayed save result after auth invalidation', async () => {
		const { state, create, flow } = setup();
		const pending = deferred<string>();
		create.mockImplementation(() => pending.promise);

		state.body = 'Old identity draft';
		const saving = flow.save();
		expect(state.pending).toBe(true);

		flow.invalidate();
		expect(state).toEqual(initialNotesState());
		expect(flow.shouldWarnBeforeLeave()).toBe(false);

		pending.resolve('note-1');
		expect(await saving).toBe('stale');
		expect(state).toEqual(initialNotesState());

		state.body = 'New identity draft';
		expect(await flow.save()).toBe('saved');
		expect(create).toHaveBeenCalledTimes(2);
		expect(create).toHaveBeenLastCalledWith('New identity draft');
	});

	it('does not let a late result from account A clear account B draft after switch', async () => {
		const { state, create, flow } = setup();
		const pending = deferred<string>();
		create.mockImplementationOnce(() => pending.promise);

		state.body = 'Alice private draft';
		const aliceSave = flow.save();
		flow.invalidate();
		expect(state).toEqual(initialNotesState());
		state.body = 'Bob private draft';
		expect(flow.shouldWarnBeforeLeave()).toBe(true);
		pending.resolve('alice-note');
		expect(await aliceSave).toBe('stale');
		expect(state.body).toBe('Bob private draft');
		expect(flow.isDirty()).toBe(true);
	});

	it('ignores a delayed failure after sign-out without showing old errors', async () => {
		const { state, update, flow } = setup();
		const pending = deferred<null>();
		update.mockImplementation(() => pending.promise);

		flow.startEdit('note-a', 'Original');
		state.body = 'Changed';
		const saving = flow.save();
		flow.invalidate();
		pending.reject(new ConvexError('Note not found.'));

		expect(await saving).toBe('stale');
		expect(state).toEqual(initialNotesState());
		expect(state.failure).toBe('');
	});

	it('clears the draft and drops late results when the route disposes the editor', async () => {
		const { state, create, flow } = setup();
		const pending = deferred<string>();
		create.mockImplementation(() => pending.promise);

		state.body = 'Unsaved draft';
		expect(flow.shouldWarnBeforeLeave()).toBe(true);
		const saving = flow.save();
		flow.dispose();
		expect(state).toEqual(initialNotesState());

		pending.resolve('note-1');
		expect(await saving).toBe('stale');
		expect(state).toEqual(initialNotesState());
		expect(flow.shouldWarnBeforeLeave()).toBe(false);

		state.body = 'After dispose';
		expect(await flow.save()).toBe('skipped');
		expect(create).toHaveBeenCalledTimes(1);
	});

	it('keeps drafts and invalidation isolated between independent editor instances', async () => {
		const first = setup();
		const second = setup();

		first.flow.startEdit('note-a', 'First tab');
		first.state.body = 'First tab changed';
		second.state.body = 'Second tab draft';
		expect(first.flow.shouldWarnBeforeLeave()).toBe(true);
		expect(second.flow.isDirty()).toBe(true);

		first.flow.invalidate();
		expect(first.state.body).toBe('');
		expect(second.state.body).toBe('Second tab draft');
		expect(second.flow.isDirty()).toBe(true);
	});
});

describe('notes unsaved changes and failed deletes', () => {
	it('tracks unsaved edits across edit, cancel and successful save', async () => {
		const { state, flow } = setup();

		expect(flow.startEdit('note-a', 'Hello')).toBe(true);
		expect(flow.isDirty()).toBe(false);
		expect(flow.shouldWarnBeforeLeave()).toBe(false);

		state.body = 'Hello world';
		expect(flow.isDirty()).toBe(true);
		expect(flow.shouldWarnBeforeLeave()).toBe(true);

		flow.cancelEdit();
		expect(state).toMatchObject({ body: '', editing: null });
		expect(flow.shouldWarnBeforeLeave()).toBe(false);

		state.body = '  draft with spaces  ';
		expect(flow.shouldWarnBeforeLeave()).toBe(true);
		state.body = '   ';
		expect(flow.shouldWarnBeforeLeave()).toBe(true);
		state.body = '';
		expect(flow.shouldWarnBeforeLeave()).toBe(false);
	});

	it('bumps its reactive version when startEdit changes only the baseline', () => {
		const { state, flow } = setup();
		state.body = 'Existing note body';
		expect(flow.isDirty()).toBe(true);
		expect(flow.startEdit('note-a', 'Existing note body')).toBe(true);
		expect(flow.isDirty()).toBe(false);
		expect(state.version).toBe(1);
		expect(flow.shouldWarnBeforeLeave()).toBe(false);
		flow.cancelEdit();
		expect(state.version).toBe(0);
	});

	it('does not optimistically clear drafts on failed delete and resets only the deleted edited note', async () => {
		const { state, remove, confirmDelete, flow } = setup();
		const pendingDelete = deferred<null>();
		remove
			.mockImplementationOnce(() => pendingDelete.promise)
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(null);

		flow.startEdit('note-a', 'Editable');
		state.body = 'Editable changed';
		const deleting = flow.remove('note-a');
		expect(confirmDelete).toHaveBeenCalledTimes(1);
		expect(state).toMatchObject({
			editing: 'note-a',
			body: 'Editable changed',
			pending: true,
			message: ''
		});

		pendingDelete.reject(new ConvexError('Note not found.'));
		expect(await deleting).toBe('failed');
		expect(state).toMatchObject({
			editing: 'note-a',
			body: 'Editable changed',
			pending: false,
			failure: 'Note not found.'
		});

		expect(await flow.remove('note-a')).toBe('deleted');
		expect(state).toMatchObject({
			editing: null,
			body: '',
			pending: false,
			failure: '',
			message: 'Note deleted.'
		});

		state.body = 'New draft in progress';
		expect(await flow.remove('note-b')).toBe('deleted');
		expect(state).toMatchObject({ body: 'New draft in progress', message: 'Note deleted.' });
	});

	it('does not call remove when delete confirmation is declined', async () => {
		const { state, remove, confirmDelete, flow } = setup();
		confirmDelete.mockReturnValueOnce(false);

		expect(await flow.remove('note-a')).toBe('skipped');
		expect(remove).not.toHaveBeenCalled();
		expect(state).toMatchObject({ pending: false, message: '', failure: '' });
	});

	it('shows string ConvexError data and falls back for unknown failures', () => {
		expect(noteFailureMessage(new ConvexError('Note not found.'))).toBe('Note not found.');
		expect(noteFailureMessage(new ConvexError({ code: 'unexpected' }))).toBe(NOTE_GENERIC_FAILURE);
		expect(noteFailureMessage(new Error('offline'))).toBe(NOTE_GENERIC_FAILURE);
		expect(noteFailureMessage(null)).toBe(NOTE_GENERIC_FAILURE);
	});
});
