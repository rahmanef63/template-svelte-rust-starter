import { z } from 'zod';

const tenantId = z
	.string()
	.min(1)
	.max(64)
	.regex(/^[a-z0-9][a-z0-9_-]*$/);
const pageKey = z.strictObject({
	slug: z
		.string()
		.min(1)
		.max(128)
		.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
	locale: z
		.string()
		.max(16)
		.regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/)
});
const publishedPage = z.object({
	...pageKey.shape,
	tenant: tenantId,
	status: z.literal('published'),
	title: z.string().trim().min(1).max(160),
	body: z.string().max(32000)
});

export type PublicPageReader = (
	scope: Readonly<z.infer<typeof pageKey> & { tenant: string }>
) => Promise<unknown>;

// The caller binds a trusted tenant on the server. A reader also has to enforce
// publication and scope at its data source. No reader means no network access.
export async function readPublishedPage(tenant: string, input: unknown, read?: PublicPageReader) {
	if (!read) return { status: 'disabled' } as const;
	const key = pageKey.safeParse(input);
	if (!tenantId.safeParse(tenant).success || !key.success) return { status: 'invalid' } as const;
	const { slug, locale } = key.data;
	try {
		const row = publishedPage.safeParse(await read(Object.freeze({ tenant, slug, locale })));
		if (
			!row.success ||
			row.data.tenant !== tenant ||
			row.data.slug !== slug ||
			row.data.locale !== locale
		)
			return { status: 'missing' } as const;
		const { title, body } = row.data;
		return { status: 'ok', page: { slug, locale, title, body } } as const;
	} catch {
		return { status: 'unavailable' } as const;
	}
}
