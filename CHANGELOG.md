# Changelog

## Unreleased

- Add opt-in offline support, mobile editing fixes, a public guide and search metadata tests.
- Include a code map for agents, opt-in live checks, shared storage and protocol examples.
- Keep staging build settings separate from the live QA runner in `.env.live-qa.example`.

- Document provider key sources and add platform examples for web, build and service settings.
- Keep generated projects free of private env files and test example defaults.
- Wait for the on-demand request while the pending navigation message is visible.

- Register the private Cloudflare email token and test environment examples against the runtime schema.
- Generate WorkOS setup steps for both staging and production.
- Remove unused Sheet and Separator components and the empty root alias. Use `#lib/*` for library imports.

## 1.0.0 — 2026-12-13

- Generate a site, Convex data app, Rust service or full demo with SvelteKit 3.
- Choose WorkOS AuthKit alongside the existing Google OIDC and Better Auth profiles. Sessions now bind to the provider and client. Existing users must sign in again.
- Choose Cloudflare Email Sending or Resend. External services stay off by default.
- Add a service cost guide, contribution templates and redacted history checks.
- Upgrade from 0.2 by matching the pinned toolchain, reinstalling with the frozen lockfile and reviewing [provider setup](docs/services.md). Keep the original issuer to preserve note ownership.
