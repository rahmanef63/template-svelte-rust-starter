import { expect, test, vi } from 'vitest';
import { readPublishedPage } from './cms';

const key = { slug: 'welcome', locale: 'id-ID' };
const row = {
	...key,
	tenant: 'site-a',
	status: 'published',
	title: 'Selamat datang',
	body: 'Halo',
	internal: 'private'
};

test('CMS is off without a reader and rejects request-supplied tenant and invalid keys before lookup', async () => {
	expect(await readPublishedPage('site-a', key)).toEqual({ status: 'disabled' });
	const read = vi.fn(async () => row);
	for (const bad of [
		{ ...key, tenant: 'site-b' },
		{ ...key, slug: '../x' },
		{ ...key, slug: 'a'.repeat(129) },
		{ ...key, locale: 'id ID' },
		null
	]) {
		expect(await readPublishedPage('site-a', bad, read)).toEqual({ status: 'invalid' });
	}
	expect(await readPublishedPage('', key, read)).toEqual({ status: 'invalid' });
	expect(read).not.toHaveBeenCalled();
});

test('only the allowlisted published text crosses the adapter boundary', async () => {
	const read = vi.fn(async () => row);
	const result = await readPublishedPage('site-a', key, read);
	expect(read).toHaveBeenCalledWith({ ...key, tenant: 'site-a' });
	expect(result).toEqual({ status: 'ok', page: { ...key, title: row.title, body: row.body } });
});

test.each([
	{ tenant: 'site-b' },
	{ slug: 'private' },
	{ locale: 'en' },
	{ status: 'draft' },
	{ status: 'scheduled' },
	{ body: 'x'.repeat(32001) },
	{ title: ' ' },
	{ body: 42 }
])('does not disclose mismatched, unpublished or malformed content %#', async (change) => {
	expect(await readPublishedPage('site-a', key, async () => ({ ...row, ...change }))).toEqual({
		status: 'missing'
	});
});

test('a missing row stays indistinguishable from a draft and provider errors stay private', async () => {
	expect(await readPublishedPage('site-a', key, async () => null)).toEqual({ status: 'missing' });
	expect(
		await readPublishedPage('site-a', key, async () => {
			throw new Error('private details');
		})
	).toEqual({ status: 'unavailable' });
});
