# Staging integration tests

Opt-in, callable staging acceptance for OAuth A/B, public Convex status, read-only
Convex notes isolation, DeepSeek 1214 streaming/stop and read-only MCP flows. The runner
adds **no dependencies**, changes no runtime route or MCP allowlist, and never prints
tokens, cookies, identities, note bodies, markers, generated text or response error
bodies.

- Entrypoint: [scripts/staging-run.mjs](../scripts/staging-run.mjs)
- Core helpers and checks: [scripts/staging-core.mjs](../scripts/staging-core.mjs)
- Isolated localhost fixtures: [scripts/staging-fixtures.mjs](../scripts/staging-fixtures.mjs)
- Focused tests: [tests/staging-runner.test.ts](../tests/staging-runner.test.ts)

## Evidence levels

| Level                         | What it does                                                                                                                                                                                   | What it does not prove                                                                                          |
| ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| `live-staging` (`STAGING_*`)  | Sends bounded HTTP requests to one explicit allowlisted HTTPS staging origin; uses real MCP SDK for discovery/read-only status; optionally runs read-only `notes:list` for two seeded accounts | Interactive OAuth consent, provider dashboard state, production behavior, write isolation                       |
| `fixture-local` (`--fixture`) | Runs the same runner against loopback HTTP fixtures: an HTTP streaming provider, a real official MCP SDK server/client across localhost, OAuth/Convex/notes fixtures                           | Real staging deployment, real Google/WorkOS/DeepSeek provider, real Convex deployment or real remote MCP server |
| Deterministic unit tests      | Config refusal, redirect/allowlist guards, response bounds, redaction, report parsing, negative smoke checks and the live notes isolation branch against loopback fixtures                     | Any external account, network, browser consent or staging data                                                  |

Fixture reports set `mode: "fixture-local"`, `evidenceKind: "fixture-local"` and
`liveClaim: false`. Never present a fixture or unit result as live staging acceptance.

## Commands

Package scripts are wired:

- `bun run test:staging` — `node scripts/staging-run.mjs` (live needs explicit staging env; otherwise exits `3` UNTESTED).
- `bun run test:staging:fixture` — `node scripts/staging-run.mjs --fixture --json`.

```sh
# Local validation only (no external network, no credentials needed):
node --check scripts/staging-core.mjs
node --check scripts/staging-fixtures.mjs
node --check scripts/staging-run.mjs
bunx vitest run tests/staging-runner.test.ts
bun run test:staging:fixture

# Live staging (operator supplies secrets only through environment references):
STAGING_BASE_URL="https://staging.example.test" \
STAGING_ALLOWED_ORIGINS="https://staging.example.test,https://example-staging-123.convex.cloud" \
STAGING_CONVEX_URL="https://example-staging-123.convex.cloud" \
  node scripts/staging-run.mjs --build "$(git rev-parse --short HEAD)"
```

For live notes isolation, also supply `STAGING_AUTH_COOKIE_A`,
`STAGING_AUTH_COOKIE_B`, `STAGING_NOTES_MARKER_A` and `STAGING_NOTES_MARKER_B` from the
staging environment/secret references (never as CLI flags). A CI fixture job can run
`bun run test:staging:fixture` and `bunx vitest run tests/staging-runner.test.ts`; do
not put staging secrets in CI or commit `--json` reports containing operational
metadata.

## Configuration and environment names

CLI flags override environment values. `--help` prints the full option list. There is no
production fallback: `PUBLIC_SITE_URL`, `ORIGIN` and `PUBLIC_CONVEX_URL` are never used
as staging targets.

| Setting                        | CLI                    | Environment                                        | Rules                                                                                                                                                                                                               |
| ------------------------------ | ---------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Staging origin                 | `--base-url`           | `STAGING_BASE_URL`                                 | Required for live. Exact `https` origin, no path/query/fragment/wildcard/credentials. Must match the allowlist.                                                                                                     |
| Exact allowlist                | `--allowed-origins`    | `STAGING_ALLOWED_ORIGINS`                          | Required for live. Comma-separated exact `https` origins. No wildcard, prefix or suffix matching.                                                                                                                   |
| Staging Convex origin          | `--convex-url`         | `STAGING_CONVEX_URL`                               | Optional. Exact `https` origin and must also be in `STAGING_ALLOWED_ORIGINS`. Required for live Convex status and live notes isolation.                                                                             |
| Auth profile                   | `--auth-profile`       | `STAGING_AUTH_PROFILE`                             | `google-oidc` (default), `better-auth` or `workos`. Used to verify the fixed login redirect host.                                                                                                                   |
| Request deadline               | `--timeout-ms`         | `STAGING_TIMEOUT_MS`                               | Integer 500–60000 ms, default 10000.                                                                                                                                                                                |
| Response/body bound            | `--max-response-bytes` | `STAGING_MAX_RESPONSE_BYTES`                       | Integer 4096–4194304 bytes, default 524288.                                                                                                                                                                         |
| Build label                    | `--build`              | `STAGING_BUILD`                                    | Safe label stored in the report, default `unknown`.                                                                                                                                                                 |
| Auth cookie A / B (secret)     | —                      | `STAGING_AUTH_COOKIE_A`, `STAGING_AUTH_COOKIE_B`   | Full `Cookie` header values for two dedicated staging test identities. Used for OAuth checks and live read-only notes isolation. Values are never printed.                                                          |
| Notes isolation marker A / B   | —                      | `STAGING_NOTES_MARKER_A`, `STAGING_NOTES_MARKER_B` | Required for live notes isolation. Distinct, non-substring markers pre-seeded in one staging note for account A and one for account B (each within 2,000 characters). Values are never printed, reported or logged. |
| Capability credential (secret) | —                      | `CAPABILITY_ACCESS_TOKEN`                          | Reuses the existing env reference. Operator bearer for staging `/api/ai/config` and `/api/mcp/tools`.                                                                                                               |
| MCP server token (secret)      | —                      | `MCP_SERVER_TOKEN`                                 | Reuses the existing env reference. Bearer for staging `/api/mcp/server`.                                                                                                                                            |
| Live AI opt-in                 | —                      | `STAGING_ENABLE_LIVE_AI`                           | Must be exactly `true` before `/api/ai/chat` is called. Otherwise AI cases are `BLOCKED`.                                                                                                                           |
| DeepSeek BYOK key (secret)     | —                      | `STAGING_AI_API_KEY`                               | Only used if staging advertises exact `deepseek-v4.1-flash:1214`. Never printed.                                                                                                                                    |
| Remote MCP alias               | —                      | `STAGING_MCP_ALIAS`                                | Optional when staging advertises exactly one alias; otherwise required.                                                                                                                                             |
| Remote MCP token (secret)      | —                      | `STAGING_MCP_REMOTE_TOKEN`                         | Credential forwarded only to staging `/api/mcp/tools` for the configured alias. Never printed.                                                                                                                      |
| Safe read tool name            | —                      | `STAGING_MCP_SAFE_TOOL`                            | Must be allowlisted in discovery and pass the read-only name guard; otherwise no execute request is sent.                                                                                                           |
| Live MCP read opt-in           | —                      | `STAGING_ENABLE_LIVE_MCP_READ`                     | Must be exactly `true` before `/api/mcp/tools` execute is called. Otherwise the safe-read case is `BLOCKED`.                                                                                                        |

Existing env references are reused where they exist (`CAPABILITY_ACCESS_TOKEN`,
`MCP_SERVER_TOKEN`); staging-only values use explicit `STAGING_*` names. Marker/cookie/
credential values are read only from the process environment (never from flags) and are
redacted from final output as a defense-in-depth measure. Reports list configured env
**names** only. Do not write values into docs, logs, issues or committed files.

`--fixture` does not read staging targets or credentials from the environment; it
generates ephemeral synthetic in-memory secrets, sessions and markers for its loopback
servers.

## Per-case behavior

| Case id                       | Live behavior                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Fixture behavior                                                                                                                                                                                                                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth-login-redirect`        | `GET /auth/login` with `redirect: manual`; expects redirect to the fixed provider host for the selected profile; never follows it                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Loopback app returns a matching fixed-host redirect                                                                                                                                                                                                                                                            |
| `oauth-ab-sessions`           | `POST /auth/token` for cookies A/B; checks both return tokens (`cache-control: no-store`), distinct signed-in `tokenIdentifier` (`issuer                                                                                                                                                                                                                                                                                                                                                                                                                                            | subject`) values, 409 `session-mismatch` for cross-identity and stale expected identifiers. Never prints identities/tokens                                                                                                                                                                                     | Synthetic A/B sessions exercise the same comparisons |
| `oauth-refresh`               | `POST /auth/token` with `forceRefreshToken: true` and expected identity; requires a usable token with unchanged identity                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Synthetic refresh counter returns a new token with the same identity                                                                                                                                                                                                                                           |
| `oauth-logout`                | Rejects foreign-origin logout (403), checks session survives, calls `POST /auth/logout` with origin, expects 303 + cleared cookies + signed-out null token                                                                                                                                                                                                                                                                                                                                                                                                                          | Loopback logout emits cookie deletion and 303                                                                                                                                                                                                                                                                  |
| `convex-public-status`        | `POST {STAGING_CONVEX_URL}/api/query` for `starter:status` only; validates `ok`, `stack`, `version`. No mutation endpoint is called                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Loopback fixture answers the same query shape                                                                                                                                                                                                                                                                  |
| `convex-isolation`            | Read-only live isolation: reuses `STAGING_AUTH_COOKIE_A/B` with `/auth/token` to obtain ID tokens in memory, then sends separate `POST /api/query` calls for `notes:list` (`args {}`, `format: convex_encoded_json`, `Authorization: Bearer <idToken>`). PASS requires A's list to contain marker A and not marker B, and B's list to contain marker B and not marker A. FAIL if either account sees the other marker. BLOCKED when cookies, Convex URL, distinct markers, usable tokens/query endpoint or a pre-seeded marker is missing. Never creates, updates or removes notes. | Synthetic local notes behavior: A creates/lists, B cannot list/update/remove and gets the same not-found shape as a missing note, A's note survives, A cleans up. The fixture `/api/query` also supports authenticated `notes:list` for unit-testing the live branch locally with pre-seeded A/B marker notes. |
| `ai-deepseek-1214-stream`     | Requires staging config to advertise exact `deepseek-v4.1-flash:1214`, `STAGING_AI_API_KEY`, and `STAGING_ENABLE_LIVE_AI=true`; otherwise `BLOCKED`. No fallback model. Validates bounded NDJSON text + done and no error/key echo                                                                                                                                                                                                                                                                                                                                                  | Loopback HTTP app relays bounded NDJSON from a separate loopback HTTP streaming provider                                                                                                                                                                                                                       |
| `ai-deepseek-1214-stop`       | Same opt-in gate; aborts after the first text event and records only booleans/latency                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | Aborts mid-stream; fixture provider observes the disconnect                                                                                                                                                                                                                                                    |
| `mcp-server-discovery-status` | Official MCP SDK client connects to `/api/mcp/server` with `MCP_SERVER_TOKEN`; expects only `starter_status` (`readOnlyHint: true`), calls it, and confirms unauthenticated requests get 401                                                                                                                                                                                                                                                                                                                                                                                        | Loopback app runs a real official MCP SDK status server                                                                                                                                                                                                                                                        |
| `mcp-tools-list`              | Uses staging `/api/ai/config` for MCP aliases, then `POST /api/mcp/tools` `action: "list"`; returns only sanitized tool names/count and checks no credential echo                                                                                                                                                                                                                                                                                                                                                                                                                   | Loopback app uses the real official MCP SDK client against a real localhost MCP SDK server                                                                                                                                                                                                                     |
| `mcp-tools-safe-read`         | Requires discovery, allowlisted tool, `isSafeReadToolName`, and `STAGING_ENABLE_LIVE_MCP_READ=true`; then executes only that read-only tool with `{}`; no retries or mutation tools                                                                                                                                                                                                                                                                                                                                                                                                 | Executes the fixture read-only tool; the fixture write probe stays uncalled and is asserted by tests                                                                                                                                                                                                           |

### Live read-only notes isolation details

`src/convex/notes.ts` defines `list` as a query with `args {}` returning notes owned by
`identity.tokenIdentifier`; `create`, `update` and `remove` are mutations and are never
called by this runner. For live staging:

1. Resolve `idToken` for accounts A and B in memory through the existing
   `POST /auth/token` flow using `STAGING_AUTH_COOKIE_A` and `STAGING_AUTH_COOKIE_B`.
2. Send `POST {STAGING_CONVEX_URL}/api/query` twice with body
   `{ path: "notes:list", format: "convex_encoded_json", args: [{}] }` and each
   account's `Authorization: Bearer <idToken>`.
3. Compare note bodies in memory against `STAGING_NOTES_MARKER_A` and
   `STAGING_NOTES_MARKER_B`. Only booleans/counts enter the report; note bodies, tokens,
   identities and marker values are never printed.

Result rules:

- `PASS`: A sees A marker and not B marker; B sees B marker and not A marker.
- `FAIL` (`marker-cross-visible`): either account's list contains the other account's
  marker. This is an isolation failure even if the account's own marker is absent.
- `BLOCKED` (`notes-marker-not-provided`, `notes-markers-not-distinct`,
  `auth-cookie-not-provided`, `convex-url-not-configured`, `auth-disabled`,
  `session-token-unavailable`, `notes-query-unavailable`, `seed-marker-missing`): a
  prerequisite is missing, tokens/query could not be used, or one/both pre-seeded marker
  notes were not found. A missing seed is not a pass, and no mutation is attempted.
- No path in this check sends `/api/mutation` or any create/update/remove call.

## Status and exit codes

Each case is `PASS`, `FAIL`, `BLOCKED` or `UNTESTED` with a safe summary and check-level
booleans. A prerequisite missing on an otherwise configured staging target is `BLOCKED`;
`UNTESTED` is used when no target is configured or a run cannot be evaluated. Neither is
ever converted into `PASS`.

| Exit | Meaning                                                  |
| ---- | -------------------------------------------------------- |
| 0    | All cases `PASS` (live staging or explicit fixture mode) |
| 1    | Any case `FAIL`                                          |
| 2    | Invalid configuration; prints `UNTESTED: invalid config` |
| 3    | No explicit staging target; prints `UNTESTED: no target` |
| 4    | At least one case `BLOCKED` (no case `FAIL`)             |
| 5    | At least one case `UNTESTED`                             |

Priority when mixed: `FAIL` (1) > `BLOCKED` (4) > `UNTESTED` (5). `--json` emits the
`staging-acceptance/v1` report; `parseStagingReport` in the core module validates schema,
case statuses, summary counts, `PASS` cases with failed checks and exit-code consistency.

## Live staging prerequisites and limits

- A staging deployment of the tested commit on an exact HTTPS origin with matching
  `PUBLIC_SITE_URL`/`ORIGIN`; no production data or credentials.
- Two dedicated staging test users signed in through the selected auth profile, with
  their browser `Cookie` headers supplied only via `STAGING_AUTH_COOKIE_A` and
  `STAGING_AUTH_COOKIE_B`. Interactive OAuth consent and callback completion remain
  manual prerequisites; the runner verifies token/refresh/logout routes using those
  sessions.
- `STAGING_CONVEX_URL` pointing at the staging Convex deployment, allowlisted. For live
  notes isolation, pre-seed one note for account A whose body contains
  `STAGING_NOTES_MARKER_A` and one note for account B whose body contains
  `STAGING_NOTES_MARKER_B`; markers must be distinct, non-substring values and are read
  only from env. The runner only calls read-only Convex queries (`starter:status` and
  `notes:list`) and never mutates staging or production data.
- The stock app has no DeepSeek adapter. Leave live AI disabled. A product must
  implement and review a dedicated `deepseek` provider before staging can advertise
  `deepseek-v4.1-flash:1214` under that exact provider ID. Do not list the model
  under another provider or send its key there. Live requests can incur charges.
  Loopback fixtures use a synthetic provider and key only.
- MCP server/client flags and allowlists must already be configured on staging. The
  runner does not add allowlist entries or runtime hosts. `starter_status` is the only
  status tool. For `/api/mcp/tools`, choose a genuinely read-only allowlisted tool via
  `STAGING_MCP_SAFE_TOOL`; the name guard rejects obvious mutation verbs but is a guard,
  not an authorization proof. The server route's confirmation/permission checks remain
  the authority. Aborted/failed tool calls are never retried.
- All requests use `redirect: manual` (redirects refused except the two explicit
  redirect-status checks), per-request timeouts and bounded bodies. Staging capability
  routes retain their process-local 20 requests/minute limits; keep runs spaced and
  avoid parallel staging runs with the same credentials.

## Fixture details

`--fixture` starts three isolated `127.0.0.1` ephemeral-port servers in-process:

1. **Fixture app**: `/auth/login`, `/auth/token`, `/auth/logout`, `/api/ai/config`,
   `/api/ai/chat`, `/api/mcp/server`, `/api/mcp/tools`, `/api/query` (both
   `starter:status` and authenticated `notes:list`), and synthetic `/fixture/notes/*`
   ownership behavior. It requires the synthetic capability/token values generated for
   the run and seeds one marker note per fixture account.
2. **Fixture provider**: a separate HTTP server that streams synthetic NDJSON text
   slowly enough for the abort check and verifies the synthetic key and exact model.
3. **Fixture MCP server**: a real official `@modelcontextprotocol/sdk` `McpServer` over
   `WebStandardStreamableHTTPServerTransport`, with a read-only tool, a mutation probe
   and a hidden tool. The fixture app reaches it over localhost through a test-only
   `StreamableHTTPClientTransport` adapter; the runtime MCP host allowlist is untouched.

The fixture-local CLI path exercises the synthetic notes behavior. Unit tests also build
a live-mode config against the loopback fixture to exercise the real `notes:list` live
isolation branch: PASS with seeded A/B markers, FAIL when a marker is cross-visible,
BLOCKED on missing markers/cookies/seed or unavailable query endpoint, and redaction of
markers/tokens from the report. Local tests assert that the runner never calls the
fixture write probe, hidden tool or Convex mutation endpoint, that the streaming provider
observes the abort, and that report output contains none of the synthetic secrets,
markers or identities.

## Risks and follow-ups

- Real OAuth consent, real provider streaming, real Convex staging behavior and real
  remote MCP server behavior remain staging/manual work; local fixtures do not replace
  them.
- Live `convex-isolation` is strictly read-only and depends on pre-seeded A/B staging
  notes and marker env values; it does not verify create/update/remove behavior, which
  remains product/staging manual work needing explicit authorization.
- The MCP safe-tool name guard is heuristic; an operator can still point it at a tool
  whose name looks read-only but mutates. Review the remote tool contract before setting
  `STAGING_MCP_SAFE_TOOL` and `STAGING_ENABLE_LIVE_MCP_READ=true`.
- Staging session cookies, note markers and BYOK/operator/MCP credentials must be
  provisioned and rotated in the staging secret store, never committed or pasted into
  reports.
