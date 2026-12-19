import { ConvexError } from 'convex/values';

export type NoteId = string;

export type NotesState = {
	body: string;
	editing: NoteId | null;
	pending: boolean;
	failure: string;
	message: string;
	/** Reactive revision bumped when the edit baseline changes. */
	version: number;
};

export type NotesMutations = {
	create(body: string): Promise<unknown>;
	update(id: NoteId, body: string): Promise<unknown>;
	remove(id: NoteId): Promise<unknown>;
};

export type NotesFlowOptions = {
	state: NotesState;
	mutations: NotesMutations;
	confirmDelete?: () => boolean;
};

export const NOTE_GENERIC_FAILURE =
	'The note could not be changed. Check your connection and try again.';
export const NOTE_UNSAVED_WARNING = 'Discard unsaved note changes?';

export function initialNotesState(): NotesState {
	return { body: '', editing: null, pending: false, failure: '', message: '', version: 0 };
}

export function noteFailureMessage(cause: unknown): string {
	return cause instanceof ConvexError && typeof cause.data === 'string'
		? cause.data
		: NOTE_GENERIC_FAILURE;
}

export function createNotesFlow({
	state,
	mutations,
	confirmDelete = () => true
}: NotesFlowOptions) {
	let baseline = '';
	let epoch = 0;
	let disposed = false;

	function clear() {
		state.body = '';
		state.editing = null;
		state.pending = false;
		state.failure = '';
		state.message = '';
		state.version = 0;
		baseline = '';
	}

	function isCurrent(token: number) {
		return !disposed && token === epoch;
	}

	function invalidate() {
		epoch += 1;
		clear();
	}

	function dispose() {
		if (disposed) return;
		disposed = true;
		invalidate();
	}

	function startEdit(id: NoteId, body: string): boolean {
		if (disposed || state.pending) return false;
		state.editing = id;
		state.body = body;
		state.failure = '';
		state.message = '';
		baseline = body;
		state.version += 1;
		return true;
	}

	function cancelEdit() {
		if (state.pending) return;
		clear();
	}

	function isDirty() {
		// Reading version makes baseline-only changes reactive for Svelte effects.
		void state.version;
		return state.body !== baseline;
	}

	function shouldWarnBeforeLeave() {
		return state.pending || isDirty();
	}

	async function save(): Promise<'skipped' | 'saved' | 'failed' | 'stale'> {
		if (disposed || state.pending) return 'skipped';
		const body = state.body;
		if (!body.trim()) return 'skipped';
		const token = epoch;
		const id = state.editing;
		state.pending = true;
		state.failure = '';
		state.message = '';
		try {
			if (id !== null) await mutations.update(id, body);
			else await mutations.create(body);
			if (!isCurrent(token)) return 'stale';
			clear();
			state.message = 'Note saved.';
			return 'saved';
		} catch (cause) {
			if (!isCurrent(token)) return 'stale';
			state.failure = noteFailureMessage(cause);
			return 'failed';
		} finally {
			if (isCurrent(token)) state.pending = false;
		}
	}

	async function remove(id: NoteId): Promise<'skipped' | 'deleted' | 'failed' | 'stale'> {
		if (disposed || state.pending) return 'skipped';
		if (!confirmDelete()) return 'skipped';
		const token = epoch;
		state.pending = true;
		state.failure = '';
		state.message = '';
		try {
			await mutations.remove(id);
			if (!isCurrent(token)) return 'stale';
			if (state.editing === id) clear();
			state.message = 'Note deleted.';
			return 'deleted';
		} catch (cause) {
			if (!isCurrent(token)) return 'stale';
			state.failure = noteFailureMessage(cause);
			return 'failed';
		} finally {
			if (isCurrent(token)) state.pending = false;
		}
	}

	return {
		startEdit,
		cancelEdit,
		save,
		remove,
		invalidate,
		dispose,
		isDirty,
		shouldWarnBeforeLeave
	};
}

export type NotesFlow = ReturnType<typeof createNotesFlow>;
