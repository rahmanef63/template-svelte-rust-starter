// Keep filenames out of Git's line protocol and bound both memory and process count.
// The callbacks preserve each caller's existing Git environment and large-file limit.
/**
 * @template {{oid: string, size: number}} T
 * @param {Iterable<T>} entries
 * @param {(input: string) => Buffer} readBatch
 * @param {(entry: T) => Buffer} readLarge
 * @returns {Generator<[T, Buffer]>}
 */
export function* readBlobs(entries, readBatch, readLarge) {
	const limit = 8 * 1024 * 1024;
	/** @type {T[]} */
	const batch = [];
	let bytes = 0;
	/** @returns {Generator<[T, Buffer]>} */
	function* flush() {
		if (!batch.length) return;
		const output = readBatch(batch.map(({ oid }) => oid + '\n').join(''));
		let offset = 0;
		for (const entry of batch) {
			const { oid, size } = entry;
			const end = output.indexOf(10, offset);
			const next = end + 1 + size;
			if (
				end < 0 ||
				output.toString('ascii', offset, end) !== oid + ' blob ' + size ||
				output[next] !== 10
			)
				throw new Error('Unexpected Git blob framing.');
			yield [entry, output.subarray(end + 1, next)];
			offset = next + 1;
		}
		if (offset !== output.length) throw new Error('Unexpected trailing Git blob data.');
		batch.length = 0;
		bytes = 0;
	}
	for (const entry of entries) {
		if (
			!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(entry.oid) ||
			!Number.isSafeInteger(entry.size) ||
			entry.size < 0
		)
			throw new Error('Expected a committed Git blob.');
		if (bytes + entry.size > limit || batch.length === 256) yield* flush();
		if (entry.size > limit) {
			yield [entry, readLarge(entry)];
			continue;
		}
		batch.push(entry);
		bytes += entry.size;
	}
	yield* flush();
}
