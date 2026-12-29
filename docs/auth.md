# Sign-in and private notes

Choose one provider per deployment. Authentication starts disabled. Each Convex owner is identified by verified issuer and subject. Switching provider creates a different identity even when emails match. Plan a verified migration and have users sign in again after upgrading to 1.0.

## WorkOS AuthKit

1. Register the exact `PUBLIC_SITE_URL` origin plus `/auth/callback` in [WorkOS](https://workos.com/docs/authkit). Use the default per-client issuer and RS256. Legacy and custom issuers are unsupported.
2. On the web server set `AUTH_ENABLED=true`, `AUTH_PROVIDER=workos`, `AUTH_PROFILE=workos`, `AUTH_CLIENT_ID` to the WorkOS `client_` identifier and `AUTH_CLIENT_SECRET` to the matching environment API key. Set the same site origin and session secret format described below.
3. Set only the matching client ID in Convex as `AUTH_CLIENT_ID` and deploy the auth config. The `client_` prefix selects the [AuthKit JWT verifier](https://docs.convex.dev/auth/authkit/). Never copy the WorkOS API key to the browser.
4. Open `/auth/login`. The server checks state and PKCE, verifies the token signature, issuer, expiry and client ID, and uses the access token for Convex. Sign-out clears local cookies. The hosted WorkOS session can persist. Configure provider logout in your product for shared devices.

WorkOS [applications can share one issuer](https://workos.com/docs/authkit/applications#access-token-claims).
Use the default application of one environment with its standard issuer. The
[Convex verifier](https://docs.convex.dev/auth/advanced/custom-jwt) authenticates
the token and issuer. Both SvelteKit and private note functions require the signed
`client_id` to match the default app. Missing and mismatched claims deny access.
Google uses its configured audience. Old Better Auth sessions without a mapped
Google subject must sign in again.

Private notes belong to one verified issuer and subject. Products with organizations
must check current membership and scope indexes and every read and write to that
organization. A workspace label or matching email cannot authorize access. Test users
in two organizations, revoked members and direct backend mutations before activation.

## Google options

The starter includes a Google OpenID Connect flow and a small private Convex notes
feature. `AUTH_ENABLED=false` is the default: a fresh clone needs no Google credentials.
The application has one user identity per Google subject; it does not implement teams,
roles, account linking, invitations or an account-deletion workflow.

## Enable Google

1. Create a Google OAuth **web application** client for your own project. Configure its
   consent screen, audience and test users. Register the exact redirect URI
   `https://your-domain.example/auth/callback`; local development may use
   `http://localhost:5173/auth/callback`. This template cannot provision your consent
   screen, verified domain or credentials.
2. Set these values on the **SvelteKit server**. See the [local](../.env.example)
   and [Vercel](../.env.vercel.example) examples for formats and sources.

   | Variable              | Value                                        |
   | --------------------- | -------------------------------------------- |
   | `AUTH_ENABLED`        | `true`                                       |
   | `AUTH_PROVIDER`       | `google` (default)                           |
   | `AUTH_CLIENT_ID`      | Your Google web client ID                    |
   | `AUTH_CLIENT_SECRET`  | Its client secret                            |
   | `AUTH_SESSION_SECRET` | 32 random bytes encoded as base64url         |
   | `PUBLIC_SITE_URL`     | The exact application origin, without a path |
   | `PUBLIC_CONVEX_URL`   | Your own Convex deployment URL               |

   Generate a different random key per environment. All-zero keys and noncanonical
   encodings are rejected. Correct invalid keys before rollout and plan for sign-in
   again when rotating them. Run this in a private terminal.

   ```sh
   bun -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
   ```

3. Set the same `AUTH_CLIENT_ID` on the **Convex deployment** using the
   [Convex environment example](../.env.convex.example), then deploy its functions.
   Convex needs the public client identifier to verify the token's audience; it does
   **not** need the Google client secret or application session key. Without this ID,
   `src/convex/auth.config.ts` exports an empty provider list. Removing the frontend
   flag alone does not remove a provider already configured in Convex.
   Convex throws on an absent variable in auth configuration; the config catches only
   that specific missing-ID error. Other configuration errors still fail deployment.
4. Open `/apps/notes`, sign in, create a note, edit it, and delete it. Use a second Google
   account to confirm that the first account's notes remain inaccessible. An invalid
   deployment/client ID should show a connection/sign-in failure, not private data.

## Runtime boundary

`openid-client` performs OIDC discovery, code exchange, PKCE, state and nonce checks.
Explicit non-repudiation checks verify the ID-token signature against Google's JWKS;
the library also validates issuer, audience and expiry. The issuer is fixed to
`https://accounts.google.com`; URLs supplied by browsers cannot select a provider.

The login transaction lives in a ten-minute encrypted cookie. The callback consumes it
and exchanges the code using its PKCE verifier. The session is a `jose` A256GCM-encrypted
cookie with `HttpOnly`, `SameSite=Lax`, `/` path and `Secure` on HTTPS. Production names
use the `__Host-` prefix; HTTP cookies are allowed only on local loopback origins.
Origin validation uses `PUBLIC_SITE_URL`, never an untrusted incoming host as configuration.

The session lasts at most **one hour from sign-in**. A refresh token, when Google returns
one, renews an expiring ID token without extending that absolute application limit.
Google does not return a refresh token on every sign-in. An oversized refresh token is
omitted to keep the encrypted cookie below 3,800 characters; the user signs in again
when the ID token expires. A failed refresh clears the session. Forced refresh requests
use the refresh credential when available; otherwise a still-valid ID token is returned.
There is no long-lived refresh-token database.

`#lib/server/auth/session.ts` exposes:

- `readSession(event)`: `null` or `{ subject, tokenIdentifier, email?, expiresAt }`.
  `email` is present only when verified by Google; authorization uses stable subject
  identity, never an editable email address. `expiresAt` is Unix milliseconds.
- `requireSession(event)`: the same safe shape, or a 401 response.
- `getConvexToken(event, { forceRefreshToken? })`: an ID token or `null`, for the Convex
  client/server connection. Do not log it or serialize it into layout/page data.

`getConvexAuthSnapshot(event, { forceRefreshToken? })` returns `{ idToken, tokenIdentifier }`
from one server-side session snapshot (including Better Auth profile); `getConvexToken`
remains a thin wrapper returning only the token. Better Auth maps Google's verified
`sub` into a server-side `googleSubject` user field through the official
`mapProfileToUser`/`user.additionalFields` options; `/auth/token` compares that session
identity from `getSession` before calling `getAccessToken`, so an A→B cookie swap is
rejected before provider token refresh. Older Better Auth cookies without that field
fail closed through the post-snapshot identity check.

The Better Auth public surface is deliberately limited to `GET /api/auth/callback/google`
plus the starter's own `/auth/login`, `/auth/logout` and `/auth/token` routes; the generic
Better Auth catch-all, `update-user` and `get-access-token` endpoints are not mounted.
`googleSubject` uses `input: true` because the installed SDK's
`parseAdditionalUserInputFromProviderProfile` drops fields marked `input: false` (Better
Auth's normal guidance for non-user fields) before `mapProfileToUser` reaches the user
record. `readBetterAuth` verifies the Google ID token signature, issuer, audience, expiry
and requires the verified `sub` claim to match `session.user.googleSubject`; identity
never comes from a user-supplied field in the mounted routes. Hazard: mounting a generic
Better Auth handler/`update-user` path would let a signed-in user try to submit
`googleSubject` (with `input: true`); adding such a handler requires a new trusted
server-only field strategy and must close that route first. `POST /auth/token` accepts optional
`forceRefreshToken` and `expectedTokenIdentifier` values from the configured origin and
returns an uncached `{ idToken, tokenIdentifier }` response (both `null` when signed out
or expired). If `expectedTokenIdentifier` does not match the snapshot identity, the route
returns 409 `{ "error": "session-mismatch" }` without an ID token. The browser helper
`createConvexTokenFetcher` sends the tab session's expected identity with the request and
requires a matching response identity at resolution time; mismatches, late responses for
an old identity, malformed/expired responses, logout and disabled auth return `null`
before a token reaches Convex. The expected identifier is only a client-side binding
check: authorization remains the server session snapshot and Convex JWT verification, and
the client never asserts an identity to gain access. The browser passes the accepted token
to the Convex auth client in memory. The refresh token remains in the encrypted HttpOnly
cookie. `POST /auth/logout` requires the same origin and clears the cookies. There is
no GET logout endpoint. The layout keys account-scoped UI and PWA controls by
`tokenIdentifier`, so an A→B switch remounts app screens, releases notes drafts/guards and
cannot apply one account's token or draft to the other.

## Private Convex example

`src/convex/notes.ts` implements `list`, `create`, `update` and `remove`. Every operation
authenticates on the backend. The owner comes from `ctx.auth.getUserIdentity()` and is
stored as `tokenIdentifier`; no API accepts an owner ID supplied by the browser.
Updates and deletions check ownership again after reading the record. Missing and
other-user IDs return the same error.

The `by_owner` index bounds reads to 100 notes per account. Each note contains 1–2,000
trimmed characters. The list omits the owner field from its response. This intentionally
small example needs pagination and a product-specific quota policy if those limits change.

## Verification and limits

The tests exercise the actual OIDC library against a local mocked discovery/token/JWKS
transport with signed test keys: PKCE exchange, invalid state/nonce/signature/audience/
expiry, refresh and subject mismatch. Cookie and route tests cover encryption, expiry,
one-use browser transactions, refresh failure, oversized credentials, origin enforcement
and disabled defaults. `convex-test` checks anonymous denial, owner isolation, validators,
CRUD and quotas. These tests are not a real Google consent or deployed multi-account test.

Stateless sign-out clears this browser's session; it does not revoke Google's consent,
log out other devices or invalidate previously copied cookies. A copied Google ID token
remains acceptable to Convex until its own expiry, which can outlast the application
session after renewal. Rotating `AUTH_SESSION_SECRET` invalidates application cookies,
not already-issued Google tokens. Clearing local state or rejecting late/mismatched
responses cannot revoke a token that was already issued or cancel a mutation already sent
in flight; that mutation may still commit server-side. A product needing immediate global
logout, account suspension or device revocation needs a revocable server session or
authorization design and corresponding backend checks before launch.

Sources: [Google OIDC](https://developers.google.com/identity/openid-connect/openid-connect),
[openid-client](https://github.com/panva/openid-client),
[Convex custom OIDC](https://docs.convex.dev/auth/advanced/custom-auth),
[Convex test harness](https://docs.convex.dev/testing/convex-test).

## Better Auth profile

Set `AUTH_PROFILE=better-auth` alongside the existing Google client ID, secret, app origin and session secret. Register `/api/auth/callback/google` on that origin. Better Auth performs Google sign-in and the starter uses Google's verified ID token with the existing Convex issuer and audience. Google subjects still own notes. Sessions are encrypted, stateless, and expire after 30 minutes. Each profile uses separate cookies. A profile change requires signing in again.
