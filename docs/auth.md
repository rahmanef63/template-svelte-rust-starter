# Google sign-in and private notes

Sign-in is optional. Choose `AUTH_PROFILE=google-oidc` (the default) or
`AUTH_PROFILE=better-auth` and enable `AUTH_ENABLED=true`. Create a Google OAuth
web client with a consent screen and register one redirect URI on the configured
`PUBLIC_SITE_URL`.

| Profile     | Callback path               |
| ----------- | --------------------------- |
| Google OIDC | `/auth/callback`            |
| Better Auth | `/api/auth/callback/google` |

On SvelteKit, set `AUTH_CLIENT_ID`, `AUTH_CLIENT_SECRET`, and a unique
`AUTH_SESSION_SECRET` generated from 32 random bytes encoded as base64url.
Set `RUST_API_URL` and a separate `RUST_API_TOKEN` generated the same way.
Give the Rust process the matching `RUST_API_TOKEN` via its environment.
Use a separate client, keys and SQLite database per environment.

```sh
bun -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

The default OIDC flow verifies the Google signature, issuer and audience and binds
the code exchange with state, nonce and PKCE. The application encrypts its
HttpOnly session cookie and limits it to one hour. Better Auth uses its own
encrypted stateless session with a 30-minute limit and verifies the same Google
subject. Switching profiles requires a new sign-in. Google tokens remain on the
server side.

The browser calls the same-origin notes routes. SvelteKit verifies the session
and checks the configured Origin header on writes. It sends the verified Google
identity to Rust with a server credential. The Rust API checks that credential
and scopes SQLite queries to the identity before reading or changing a note.
Each account can keep up to 100 notes of 2,000 characters each. Sign-out clears
the current browser's cookies.

The automated suite uses signed fixtures and checks cross-account isolation,
write origin and persistence. Google consent and real accounts can be exercised
after configuring a dedicated OAuth client.
