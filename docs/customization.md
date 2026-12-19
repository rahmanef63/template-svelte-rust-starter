# Product customization

`src/lib/config/product.ts` is the small, dependency-free product skeleton. It derives
its defaults from `src/lib/config/app.ts` and `assets.config.ts`; do not copy brand
names, origins, asset paths or sample copy into a second constants file. `appConfig`
still owns the full application identity, colors and landing copy, so existing callers
and tests stay compatible. `ProductConfigInput` accepts `appConfig` directly through
`defineProductConfig(appConfig)`.

## What is configurable

| Field                           | Default                       | Notes                                                                                                                                                                                                                                                                                     |
| ------------------------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`, `locale`, `description` | `appConfig` values            | Required plain text. `locale` must be a valid language tag.                                                                                                                                                                                                                               |
| `publicOrigin`                  | `{ env: 'PUBLIC_SITE_URL' }`  | Declares which `PUBLIC_*` environment variable supplies the origin. Environment remains authoritative; no origin is invented from code or request headers.                                                                                                                                |
| `author`                        | omitted                       | Optional real `{ name, url? }`. `url` is HTTPS (or loopback HTTP locally) without credentials.                                                                                                                                                                                            |
| `source`                        | omitted                       | Optional real `{ label, url }` for a source repository or reference.                                                                                                                                                                                                                      |
| `lastUpdated`                   | omitted                       | Optional real calendar date in `YYYY-MM-DD` form.                                                                                                                                                                                                                                         |
| `brandAssets`                   | paths from `assets.config.ts` | Optional local root-relative references keyed by catalog asset (`favicon`, `logo`, `appleIcon`, `appIcon`, `maskableIcon`, `socialImage`, `hero`, `emptyState`). Pass `null` or `{}` to omit all references; a partial object replaces the default set and includes only the listed keys. |
| `sections`                      | omitted                       | Optional slots from `PRODUCT_SECTION_SLOTS` (`hero`, `features`, `faq`, `cta`). Each slot is `{ eyebrow?, title, description?, action?: { label, url } }`.                                                                                                                                |

Absent optional fields are omitted from the normalized object, not filled with sample
clients, statistics, testimonials, links or placeholder copy. Validation rejects empty
or oversized text, HTML angle brackets, control characters, unknown slots/assets,
unsafe URLs (`javascript:`, `data:`, `//host`, credentials, non-loopback HTTP, relative
`..` paths) and invalid dates. Section action URLs may be local root-relative paths
(`/apps/...`, `/pricing`) or safe external HTTP(S) URLs.

## Consuming the skeleton

```ts
import {
	productConfig,
	resolveProductOrigin,
	productIdentity,
	isSampleProductConfig,
	assertProductionProductConfig
} from '#lib/config/product';

productConfig.name; // string
productIdentity(productConfig); // { name, locale, description } — also safe to spread into appConfig derivation
resolveProductOrigin(env, productConfig); // validated origin from productConfig.publicOrigin.env, or undefined
isSampleProductConfig(productConfig); // true while the untouched starter identity remains
assertProductionProductConfig(productConfig, env); // throws on sample identity or missing origin when env is supplied
```

`defineProductConfig(input)` returns a validated `ProductConfig` and accepts an
`appConfig`-shaped object (including extra fields such as `themeColor` or `landing`).
Use `defineProductConfig({ ...base, ...overrides })` when a product needs explicit
override values in tests or tooling.

## Check production identity explicitly

`assertProductionProductConfig` is opt-in. It throws when the name or description is
still the starter identity, so a preview or development build can keep sample branding
until the product is ready. When an environment record is passed, it also requires the
authoritative origin named by `publicOrigin.env` and validates it like `siteOrigin`:
HTTPS origin without path/query/fragment/credentials; HTTP is allowed only for
`localhost`, `127.0.0.1` or `[::1]`. Optional author, source, date and sections are
never required and never fabricated.

## One-file replacement example

To customize the starter, replace **one file**, `src/lib/config/app.ts`, with the
complete object below (fill in only real product values; delete optional keys that do
not apply). Product defaults pick up the identity and the optional product fields
automatically, and existing callers of `appConfig` keep working.

```ts
// src/lib/config/app.ts
export const appConfig = {
	name: 'Acme Atlas',
	shortName: 'Atlas',
	description: 'Inventory planning for small workshops.',
	locale: 'en',
	themeColor: '#171717',
	backgroundColor: '#fafafa',
	tagline: 'Workshop inventory',
	landing: {
		badge: 'Inventory planning',
		title: 'Know what to build next.',
		description: 'Track parts and orders in one workspace.',
		action: 'Open workspace'
	},
	// Optional product fields. Leave out anything that is not real.
	author: { name: 'Acme Workshop Tools', url: 'https://acme.example/' },
	source: { label: 'Source repository', url: 'https://github.com/acme/atlas' },
	lastUpdated: '2026-02-28',
	brandAssets: { logo: '/brand/logo.svg' },
	sections: {
		hero: {
			eyebrow: 'Inventory planning',
			title: 'Know what to build next.',
			description: 'Track parts and orders in one workspace.'
		}
	}
} as const;
```

After changing brand identity or assets, follow [assets.md](assets.md) to regenerate
the manifest and prompts, and follow [environment.md](environment.md) for
`PUBLIC_SITE_URL` and indexing. Never put secrets, user records, fake clients or
unreviewed links in this public configuration.
