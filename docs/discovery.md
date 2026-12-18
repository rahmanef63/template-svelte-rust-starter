# Search and AI discovery

The starter keeps indexing opt-in. A clean clone is `noindex` until an explicit origin
and production flag are set, and only pages registered as public are listed in the
sitemap. `src/lib/config/metadata.ts` is the single source for crawler documents and
page robots decisions; `/guide` explains the starter profiles at a public, session-free
route when it is registered.

## What ships

| Surface          | Source                              | Behavior                                                                                                                                                                                                           |
| ---------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Page metadata    | `src/lib/config/metadata.ts`        | `seoSettings` validates `PUBLIC_SITE_URL`, `PUBLIC_SEO_INDEXABLE`, verification tokens and bot policies. `pageMetadata` builds social URLs and page labels.                                                        |
| Canonical/og:url | `src/lib/config/metadata.ts`        | `pageCanonical` returns one absolute canonical/`og:url` only for indexable entries in `PUBLIC_PAGES` on 2xx production responses; no query or hash. Preview, 404, `/apps/*` and other private routes emit neither. |
| Robots meta      | `src/routes/+layout.svelte`         | Emits `index,follow` only when `pageIndexable` is true: indexing is enabled, the response is 2xx, `meta.indexable` is not `false`, and the path is public.                                                         |
| `/robots.txt`    | `src/routes/robots.txt/+server.ts`  | Always allows crawling so crawlers can read `noindex`. Adds `OAI-SearchBot` and `GPTBot` directives when configured, and `Sitemap:` only when indexing is on.                                                      |
| `/sitemap.xml`   | `src/routes/sitemap.xml/+server.ts` | Lists only indexable entries from `PUBLIC_PAGES` when `PUBLIC_SEO_INDEXABLE=true` and an origin is set; otherwise the `<urlset>` is empty.                                                                         |
| `/guide`         | `src/routes/guide/+page.*`          | Public guide with local `meta` (`indexable: true`) and escaped JSON-LD matching the visible profile comparison, steps and references.                                                                              |

Demo screens under `/apps/*`, auth and API routes stay out of `PUBLIC_PAGES` and remain
`noindex` without canonical or `og:url`. Preview deployments and 404 responses also omit
canonical and `og:url` even when `PUBLIC_SITE_URL` is set. Register public routes in `src/lib/config/public-pages.ts`; the root layout
server load must also treat public pages as session-free so they do not read auth
sessions or send `private, no-store` headers.

## Indexing prerequisites

Set these values in the runtime environment (see [environment.md](environment.md)):

- `PUBLIC_SITE_URL`: HTTPS origin without path, query or fragment; loopback HTTP is
  accepted only for local development. It is the canonical and sitemap origin.
- `PUBLIC_SEO_INDEXABLE=true`: enable only for the public production deployment.
  `false` keeps pages `noindex` and leaves the sitemap empty. `true` without
  `PUBLIC_SITE_URL` throws during validation.
- `PUBLIC_GOOGLE_SITE_VERIFICATION` and `PUBLIC_BING_SITE_VERIFICATION`: plain
  verification token values, not HTML tags. They render as `google-site-verification`
  and `msvalidate.01` meta tags.
- `PUBLIC_TWITTER_SITE`: optional `@handle` for Twitter/X metadata.
- `PUBLIC_SEO_OAI_SEARCHBOT` and `PUBLIC_SEO_GPTBOT_TRAINING`: `allow`, `disallow` or
  `inherit` (default). `inherit` adds no bot-specific block and keeps the wildcard
  `Allow: /` policy; training is never blocked by default.
- `PUBLIC_POSTHOG_ENABLED` (and `PUBLIC_POSTHOG_KEY`): optional pageview analytics.
  PostHog sends pageviews only when explicitly enabled; autocapture, replay and person
  profiles stay disabled.

Preview deployments should keep `PUBLIC_SEO_INDEXABLE=false`. Verification tokens are
public meta content, not credentials; keep private keys and tokens in server-only
settings instead.

## Google Search Console

1. Add the production origin as a Search Console property (Domain or URL-prefix).
2. Choose the HTML tag verification method, copy only the `content` value into
   `PUBLIC_GOOGLE_SITE_VERIFICATION`, deploy, and confirm the meta tag appears in the
   page source.
3. With `PUBLIC_SITE_URL` and `PUBLIC_SEO_INDEXABLE=true` set, open **Sitemaps** and
   submit `https://<origin>/sitemap.xml`. Confirm the sitemap lists `/` and `/guide`
   from the registered `PUBLIC_PAGES` list.
4. Use **URL Inspection** on the canonical `/` and `/guide` URLs to check index
   status, crawl errors and canonical selection. Request indexing after meaningful
   content changes; reindexing timing is controlled by Google.
5. Use **Performance** to track queries and pages. Filter by page to compare
   impressions, clicks, click-through rate and average position for `/guide` against
   `/`, and inspect **Links** for external citations. Export or annotate those views
   when you need a record of changes.

## Bing Webmaster Tools

1. Add the production site in Bing Webmaster Tools and verify it with the HTML meta
   tag. Put the token in `PUBLIC_BING_SITE_VERIFICATION` so the layout emits
   `<meta name="msvalidate.01" ...>`.
2. Submit `https://<origin>/sitemap.xml` under **Sitemaps**.
3. Review **Search Performance** for queries, pages, impressions and clicks, and use
   URL Inspection or Site Explorer to check indexing and inbound links. Bing may import
   data from Google Search Console if you choose to connect it, but it is a separate
   property to verify and monitor.

## Tracking citations and AI referrals

There is no built-in search or AI citation dashboard. Treat citation tracking as
measurement outside the app:

- Record whether `/` and `/guide` are indexed in Search Console and Bing, and watch
  which queries and pages produce impressions and clicks over time.
- Review landing pages and referrers in your analytics or hosting access logs. Search
  and AI surfaces often strip referrer details, so combine referrer data with Search
  Console and Bing reports rather than relying on one source.
- Use UTM parameters on links you publish yourself so analytics can attribute those
  sessions. Do not add tracking parameters to canonical URLs or sitemap entries.
- Check assistants and search summaries manually with representative questions, and
  record the date and quoted answer when a page is cited. A robots directive controls
  crawling only for crawlers that honor it; it does not guarantee inclusion or citation.
- `robots.txt` is not access control. Private data must stay behind authentication and
  ownership checks, never behind a `Disallow` line.

AI crawler policy lives in `PUBLIC_SEO_OAI_SEARCHBOT` (for `OAI-SearchBot`) and
`PUBLIC_SEO_GPTBOT_TRAINING` (for `GPTBot`), rendered by `robotsDocument` in
`src/lib/config/metadata.ts`. Changing these flags does not change page content or
indexing by other crawlers.

## Optional `llms.txt`

`llms.txt` is an optional community convention for giving LLM tools a short Markdown
overview and links to your public pages. It is not a search-engine standard and no
major provider guarantees fetching or citing it. The starter does not generate one;
`robots.txt`, robots meta tags, the sitemap and the visible page content remain the
authoritative discovery controls.

If you choose to add one, place a static file at `static/llms.txt` so it is served at
`/llms.txt`. Keep it public, concise and consistent with the visible pages:

```md
# Your product

> One sentence describing the public product.

## Pages

- [Home](https://example.com/): What the product does and who it is for.
- [Choose a starter profile](https://example.com/guide): Compare the site, data, rust and demo profiles.

## Notes

- Link only canonical public URLs built from `PUBLIC_SITE_URL`.
```

Replace `https://example.com` with your real origin and replace the sample text with
your product's facts. Never include secrets, private routes, unlisted admin paths or
claims that are not visible on the linked pages. Update or remove the file when those
pages change, and check `/llms.txt` after deployment. It is a plain-text helper, not an
indexable page in the starter sitemap.
