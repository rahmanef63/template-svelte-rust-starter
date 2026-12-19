// Pure public-route helpers with zero imports. Reduced profiles can copy this file as-is.

export interface PublicPage {
	readonly path: string;
	readonly indexable?: boolean;
}

export type PublicPageInput = string | PublicPage;

export interface ResolvedPublicPage {
	readonly path: string;
	readonly indexable: boolean;
}

// Add real public product pages here. Demo app routes, auth and API paths stay unlisted.
export const PUBLIC_PAGES: readonly PublicPage[] = Object.freeze([
	Object.freeze({ path: '/' }),
	Object.freeze({ path: '/guide' })
]);

const PRIVATE_PATH_PREFIXES = ['/api', '/auth', '/apps'] as const;
const ERROR_PATHS = new Set(['/error', '/404', '/500']);
const CRAWLER_DOCUMENT_PATHS = new Set(['/robots.txt', '/sitemap.xml']);
const SAFE_PATH_CHARACTER = /^[A-Za-z0-9\-._~!$&'()*+,;=:@]$/;

function hasControlCharacter(value: string) {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code <= 0x1f || code === 0x7f) return true;
	}
	return false;
}

export function escapeXml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&apos;');
}

export function normalizePublicPath(value: string): string {
	if (typeof value !== 'string' || value.length === 0)
		throw new Error('Public page path must be a non-empty string.');
	if (hasControlCharacter(value) || value.includes(' '))
		throw new Error('Public page path must not contain whitespace or control characters.');
	if (!value.startsWith('/'))
		throw new Error('Public page path must start with "/" and stay on this origin.');
	if (value.startsWith('//'))
		throw new Error('Public page path must not reference an external host.');
	if (value.includes('\\') || value.includes('://'))
		throw new Error('Public page path must not contain backslashes or an external host.');
	if (/[?#]/.test(value)) throw new Error('Public page path must not contain a query or fragment.');
	const segments: string[] = [];
	for (const raw of value.split('/').slice(1)) {
		if (!raw) continue;
		let decoded: string;
		try {
			decoded = decodeURIComponent(raw);
		} catch {
			throw new Error('Public page path contains invalid percent-encoding.');
		}
		if (decoded === '.' || decoded === '..')
			throw new Error('Public page path must not contain dot segments.');
		if (/[/\\]/.test(decoded) || hasControlCharacter(decoded))
			throw new Error('Public page path must not contain separators or control characters.');
		let encoded = '';
		for (const character of decoded) {
			if (SAFE_PATH_CHARACTER.test(character)) {
				encoded += character;
				continue;
			}
			try {
				encoded += encodeURIComponent(character);
			} catch {
				throw new Error('Public page path contains an invalid character.');
			}
		}
		segments.push(encoded);
	}
	return segments.length ? `/${segments.join('/')}` : '/';
}

function isDeniedNormalizedPath(path: string) {
	if (ERROR_PATHS.has(path) || CRAWLER_DOCUMENT_PATHS.has(path)) return true;
	if (PRIVATE_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)))
		return true;
	return path
		.split('/')
		.slice(1)
		.some((segment) => segment.startsWith('_') || segment.startsWith('+'));
}

export function isDeniedPublicPath(pathname: string) {
	let path: string;
	try {
		path = normalizePublicPath(pathname);
	} catch {
		return true;
	}
	return isDeniedNormalizedPath(path);
}

export function resolvePublicPages(
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
): readonly ResolvedPublicPage[] {
	if (!Array.isArray(pages))
		throw new Error('Public pages must be an array of paths or page entries.');
	const seen = new Set<string>();
	const resolved: ResolvedPublicPage[] = [];
	for (const entry of pages) {
		const rawPath = typeof entry === 'string' ? entry : entry?.path;
		if (typeof rawPath !== 'string')
			throw new Error('Public page entries must be a path string or an object with a path.');
		const path = normalizePublicPath(rawPath);
		if (isDeniedNormalizedPath(path))
			throw new Error(`Public page path cannot expose a private or error route: ${path}`);
		if (seen.has(path)) continue;
		seen.add(path);
		const indexable = typeof entry === 'string' ? true : entry.indexable !== false;
		resolved.push(Object.freeze({ path, indexable }));
	}
	return Object.freeze(resolved);
}

export function publicPagePath(
	pathname: string,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
): string | undefined {
	if (isDeniedPublicPath(pathname)) return undefined;
	const path = normalizePublicPath(pathname);
	return resolvePublicPages(pages).find((page) => page.path === path && page.indexable)?.path;
}

export function isPublicPage(
	pathname: string,
	pages: readonly PublicPageInput[] = PUBLIC_PAGES
): boolean {
	return publicPagePath(pathname, pages) !== undefined;
}
