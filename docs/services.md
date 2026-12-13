# Choose services by workload

[Quick start](../README.md) · [Auth](auth.md) · [Email](integrations.md) · [Environment](environment.md) · [Hosting](deployment.md)

Start with the smallest profile that handles your first user story. The **demo** contains the adapters below. The **data** generator creates a lean Convex example, without the demo's login or email code.

## Three ways to launch

- **Public website** — Generate `site`. Use static assets where possible, Workers for dynamic routes and optional Web Analytics. Skip login, a database and outbound mail.
- **Realtime app** — Start from `demo`. Connect Convex, choose Better Auth with Google or WorkOS AuthKit, send transactional email with Resend and measure one activation event with PostHog after consent. Omit the Rust service until you have a separate workload.
- **Cloudflare hosting and operations** — Use `DEPLOY_TARGET=cloudflare`, Workers, Turnstile, Web Analytics, Email Routing and Email Sending. Add R2 for large files and Queues for background delivery only when needed. Convex remains the sole application database. Store object ownership, delivery state and access rules there. Identity still uses Google or WorkOS. Deploy native Axum separately if needed.

## Included in the demo

Free allowances checked 13 December 2026. Plan terms can change. Set alerts, cap spend where available and load-test with representative requests before selecting a paid plan. Domains and third-party model usage can cost extra.

| Need      | Starting choice                                                                                                                      | When to reconsider                                                                                                                                                                                           |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Data      | [Convex Free](https://www.convex.dev/pricing) includes 1M function calls, 0.5 GB database and 1 GB file storage                      | Check indexes, subscription fan-out, bandwidth and action time before upgrading                                                                                                                              |
| Login     | [Better Auth](https://www.better-auth.com/) with Google for app-managed sign-in, or direct Google OIDC                               | Choose [WorkOS AuthKit](https://workos.com/pricing) for hosted login, first 1M active users free. Budget separately for enterprise SSO and directory sync                                                    |
| Email     | [Resend](https://resend.com/pricing) offers 3,000 transactional emails/month with a 100/day cap                                      | [Cloudflare Email Sending](https://developers.cloudflare.com/changelog/post/2026-11-24-email-sending-workers-free/) supports verified destinations on Free. Sending to arbitrary users requires Workers Paid |
| Analytics | [PostHog](https://posthog.com/pricing) includes 1M product events/month. Only optional pageviews are wired                           | Avoid personal data in URLs. Keep replay disabled until the product has a privacy review                                                                                                                     |
| Hosting   | [Workers Free](https://developers.cloudflare.com/workers/platform/pricing/) allows 100,000 requests/day and 10 ms CPU per invocation | Test SSR CPU and compressed bundle size. Use the Node container on existing infrastructure for heavier workloads                                                                                             |

## Optional extensions

These require setup or application code. No additional dependency is installed.

- [Turnstile](https://developers.cloudflare.com/turnstile/plans/) — protect public forms. Verify the token on the server and check hostname and action before writing to Convex. Keep rate limits.
- [Web Analytics](https://developers.cloudflare.com/web-analytics/) — free traffic and performance insights for a public site. Choose one pageview collector to avoid duplicate measurement.
- [Email Routing](https://developers.cloudflare.com/email-routing/) — forward a support alias to a verified mailbox. Review existing MX records before changing mail routing.
- [R2 Standard](https://developers.cloudflare.com/r2/pricing/) — 10 GB-month included. Authorize each upload, use expiring URLs and check object size and type before publishing.
- [Queues](https://developers.cloudflare.com/queues/platform/pricing/) — 10,000 operations/day on Free. A write, read and delete count separately. Deduplicate using a Convex delivery record.
- [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/) — 10,000 neurons/day. Add a server adapter with per-user budgets, explicit consent and a fallback when quota runs out.
- [Lighthouse](https://developer.chrome.com/docs/lighthouse/overview/) and [axe-core](https://github.com/dequelabs/axe-core) — run locally for performance and accessibility. Also test keyboard use and reduced motion manually.

## Before inviting users

Use a separate staging deployment and synthetic accounts. Sign in as two users, verify isolation, sign out and test expiry. Send one message to a controlled recipient and reconcile the provider outcome. Inspect browser requests for unintended analytics. Set quota alerts and test the disabled state for each service.
