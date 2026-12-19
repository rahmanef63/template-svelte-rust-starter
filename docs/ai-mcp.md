# Optional BYOK chat and MCP

`/apps/assistant` contains real provider chat and a separate, manually operated remote
tool panel. All three capabilities default to disabled, so a clone starts without AI
accounts, API keys or MCP connections. The screen is loaded only when its feature route
opens; provider SDKs and connection settings stay in server modules.

## Access and keys

Set `PUBLIC_SITE_URL` to the exact trusted application origin. Chat and remote-tool
requests require either the [Google session](auth.md) or a private
`CAPABILITY_ACCESS_TOKEN` of at least 32 characters. The latter is an operator credential
for a controlled installation, not a tenant permission model. A user enters it into the
page only when session sign-in is unavailable. Never put it in a `PUBLIC_` variable.

Provider API keys and MCP credentials are supplied separately by the user, with every
request. Password inputs and chat history live only in the mounted page's memory;
clearing the page or navigating away removes them. The starter does not write these
values to cookies, browser storage, Convex, analytics or logs. Requests pass through the
application server to the selected service. Use a trusted HTTPS deployment and disable
request-body/authorization-header logging in hosting, proxies and observability tools.
The remote provider's own retention and billing policies still apply. While setup,
AI streaming or an MCP request is active, the Assistant holds a PWA busy guard so the
update toast cannot activate or reload over the running operation; the guard releases on
completion, stop, clear, unmount and identity changes. Only activity state is shared with
the PWA controller, never prompt text, history, keys, tokens or MCP payloads.

POST routes compare `Origin` against configuration, not an incoming `Host` header.
The shared guard accepts no anonymous fallback and applies 20 requests per minute per
principal, with at most 1,024 active in-memory buckets. These are process-local limits;
add an edge/distributed limiter, product quotas and tenant policy before scaling.
The operator credential grants capability access; a provider key is never treated as
application authorization.

## Enable chat

Set `AI_ENABLED=true` and `AI_MODELS_JSON` on the SvelteKit server. The JSON object accepts
the keys `openai`, `anthropic` and `google`, each with an array of approved model IDs.
Include only models verified against your provider account and current provider docs.
There is no automatic model choice or fallback when a selected model is unavailable.

```json
{
	"openai": ["replace-with-approved-model-id"],
	"anthropic": [],
	"google": []
}
```

This example is configuration structure, not a working model ID. After replacing it,
open the Assistant screen, check setup, select the provider/model, enter your own key,
and send a message. Changing provider or model clears the provider key, draft and conversation. Changing the server alias clears its credentials, review, arguments and output. Check setup resets both tools and chat. After Clear, check setup to start again. The page
shows streamed text, partial failures and a stop button. Starting another conversation
uses **Clear keys and conversation**.

The implementation uses the official AI SDK adapters for
[OpenAI](https://ai-sdk.dev/providers/ai-sdk-providers/openai),
[Anthropic](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic) and
[Google](https://ai-sdk.dev/providers/ai-sdk-providers/google-generative-ai).
Server code fixes their respective HTTPS API hosts and rejects redirects. It does not
accept browser-supplied endpoints, attachments, tools, system messages or extra provider
options. OpenAI response storage is explicitly disabled; this is not a promise that
every provider or hosting system retains no data.

Each request allows at most 16 messages and 32,000 total characters, with 8,000 characters
per user message. Replies stop at 4,096 output tokens or 32,000 characters, with a
60-second deadline and no automatic retries. An approved model must support these
settings. Browser cancellation aborts the upstream request but cannot undo consumed
provider usage. JSON bodies also have a 64 KiB wire limit, which can be reached sooner
with multibyte text. Streaming errors are generic; the supplied key is redacted even if
an upstream response echoes it across text chunks. See the AI SDK's
[streaming API](https://ai-sdk.dev/docs/reference/ai-sdk-core/stream-text) and
[error handling](https://ai-sdk.dev/docs/ai-sdk-core/error-handling).

## Connect remote tools

Set `MCP_CLIENT_ENABLED=true` and configure private `MCP_SERVERS_JSON`. Each connection
needs an alias, a final public HTTPS Streamable HTTP endpoint, an authentication header
convention, and an exact allowlist of directly callable tools:

```json
[
	{
		"alias": "approved-service",
		"url": "https://mcp.example.com/mcp",
		"auth": "bearer",
		"tools": ["EXACT_TOOL_NAME"]
	}
]
```

Replace the example endpoint and tool with your service's actual values. The only
supported header conventions are `bearer` and `x-api-key`. The browser receives aliases
only; it supplies a token separately. Credentials must not be embedded in URLs.
Configuration rejects HTTP, IP literals, local names, URL credentials, fragments,
nonstandard ports and common credential query parameters. Configure only trusted
public endpoints under reliable DNS; enforce outbound network policy when your hosting
environment requires protection against DNS changes. Redirects are rejected, so approve
the final endpoint before adding it. Browser requests cannot select an arbitrary URL.

Discovery is on demand through the official MCP
[Streamable HTTP client](https://ts.sdk.modelcontextprotocol.io/client). A connection is
bounded to eight discovery pages, 128 advertised tools and a 15-second deadline; repeated
or incomplete pagination fails. Only tools present in the local allowlist are displayed.
Each response is capped at 2 MiB. Each request owns its connection and closes it in
`finally`, attempting remote session termination with a separate two-second cleanup
deadline when the server uses sessions. There is no global catalog or background poll.

Select a tool, inspect its untrusted description/schema, enter a JSON argument object,
then choose **Review tool call**. The confirmation shows the exact server, tool and
arguments; **Confirm and execute once** submits that snapshot. Server code checks the
allowlist before network access and rediscovers the tool before each call. Arguments
are bounded to 16,000 serialized characters, results to 64,000. Remote servers validate
their tool-specific argument schema. Descriptions and results are displayed as text,
with the supplied credential and configured endpoint redacted.

The model has no connection to these tools and never executes them automatically.
Manual UI confirmation expresses intent for that request; it is not a signed approval
record or an exactly-once transaction guarantee. There are no automatic retries. A
cancelled or failed request may have completed remotely, so inspect the external state
before trying again. The starter now supplies typed permission, audit and
idempotency/ledger contracts for direct tool calls, described below, but local adapters
are process-local. Product workflows that require durable approval, cross-replica
idempotency, external audit records, OAuth user-owned connections or narrower user
permissions must bind product adapters and policy before enabling those tools. Do not
treat a tool's read-only annotation as an authorization decision.

### Permission, audit and idempotency contracts

The server derives a `McpPrincipal` after authentication. `id` is a scoped SHA-256
digest and `kind` is `operator`, `session` or `service`; raw tokens, emails and
credentials never enter policy, audit or ledger records. The `/api/mcp/tools` route
always resolves the principal and runtime and passes them into `listRemoteTools` and
`executeRemoteTool`. The `/api/mcp/server` status route passes a hashed service principal
for `MCP_SERVER_TOKEN` and checks permission for `starter_status` before transport setup
and again at execution time.

`McpPermissionPolicy.check` returns a typed allow/deny decision with an access class
(`read` or `write`) and denial code. `createMcpPermissionPolicy` supports:

- `read-write` (default): preserves the legacy manual confirmation flow for allowlisted
  direct tools. Tools not listed in grants are conservatively classified as `write`.
- `read-only`: allows read-classified tools and rejects mutating tools with
  `mode-restricted`.
- `strict`: allows reads and rejects unregistered mutating tools with
  `unsupported-mutation` and a clear server error. A product may register a specific
  mutation grant with `supportedMutation: true` only after supplying its handler, audit
  and ledger contract.
- Optional `grants` set per-tool `access`, `owners` (principal IDs) and
  `supportedMutation`; `connectionOwners` binds an alias to principal IDs for listing and
  execution. Wrong-owner and wrong-principal requests are denied with `forbidden`.
- Malformed decisions, thrown policy errors and invalid mode values fail closed as an
  unavailable runtime. `MCP_POLICY_MODE` selects a default mode when no policy binding is
  configured.

Mutating tool executions (`write`) use the audit and idempotency boundary:

- Audit events are allowlisted records containing only version, timestamp, hashed
  principal ID and kind, connection alias, tool, operation, access, outcome, bounded
  reason code, short execution reference and duration. Arguments, credentials, headers,
  endpoints and free-form remote errors are never accepted into an audit event; the
  memory sink also defensively strips unknown fields. A failing audit sink fails closed
  before submission and cancels the pending ledger entry.
- The execution key is a SHA-256 digest of the principal ID, connection alias, tool and
  canonical JSON arguments. Only the digest is stored. Arguments are validated before
  claim (plain object, bounded serialized size and depth, JSON values only) so invalid or
  oversized input returns 400 without touching the remote or ledger. The write claim is
  taken before remote connect/discovery, so parallel identical writes (`conflict`),
  successful duplicates (`duplicate`) and `uncertain` replays return HTTP 409 even when
  the remote is unavailable, without another discovery or remote contact. The ledger
  transitions from `submitted` to `succeeded` or `uncertain`; no outcome ever triggers an
  automatic remote retry.
- Aborting before `tools/call` cancels the pending record and returns 408 with nothing
  sent. Aborting or failing after the call may mean the remote action completed; the
  record stays `uncertain` and future identical calls are rejected until the product
  resolves the external state. A result over the display limit is still recorded as
  succeeded because the remote tool already ran.
- Reads are audited but do not consume the mutation ledger. A policy denial is audited
  as `denied` and never reaches the network.

`configureMcpRuntime` accepts a policy plus shared audit/ledger adapters or providers.
The default local adapters are bounded in-memory implementations for development and
single-process use: the audit buffer retains 512 events by default and the ledger 2,048
entries, then capacity fails closed for the ledger. They are lost on restart and are not
shared across replicas. Set `MCP_RUNTIME_MODE=shared` only with configured shared
adapters; missing, invalid, throwing or incomplete shared bindings fail closed with 503
and never fall back to local adapters. `MCP_POLICY_MODE` and `MCP_RUNTIME_MODE` are
declared in `src/env.ts` and documented in the environment examples.

### Legacy manual UX and product wiring

In the default `read-write` mode, the Assistant screen's Discover, Review and Confirm
flow keeps working unchanged for allowlisted direct read and write tools; every
execution still requires `confirmed: true` and the exact tool remain in the local
allowlist. Under `read-only` or `strict`, an unsupported write receives a 403 with a
clear server message such as `Strict MCP policy rejects mutating tools without a
registered execution contract.` The current Assistant screen maps status 403 to its
generic origin message, so a product that enables strict mode should surface the server
error message for policy denials while keeping the existing inspect-state warning.
Operator and session principals are derived independently; rotating or changing the
access credential changes the principal and therefore the ledger key and ownership
match.

OAuth authorization-server behavior and user-owned remote connections are not faked
here. The starter has no OAuth flow, token vault or per-user connection store; a product
that needs them must supply the OAuth server or client flow, bind connection ownership to
the authenticated principal, encrypt stored credentials and decide how Composio or
similar session URLs are assigned to a user. The built-in status endpoint remains a
controlled bearer-token integration; `MCP_SERVER_TOKEN` is not a user identity.

### Composio

Use a Composio **session with MCP enabled and the direct-tools preset** for new
integrations. Scope the session to one authenticated user and an explicit set of toolkit
tools. Read the endpoint and required headers from `session.mcp.url` and
`session.mcp.headers`; map the returned `x-api-key` or bearer requirement to this
starter's supported auth setting. Supply its credential through the remote-tools panel,
not the endpoint URL. The starter does not create Composio sessions or store their keys.

Follow the current [sessions via MCP](https://docs.composio.dev/docs/sessions-via-mcp)
and [session configuration](https://docs.composio.dev/docs/configuring-sessions) guides.
The direct-tools preset exposes the selected tools without search/execution metatools.
Composio's [legacy standalone MCP API](https://docs.composio.dev/reference/api-reference/mcp)
is deprecated; an existing single-toolkit endpoint can still be configured here while
its owner follows Composio's migration guidance. If an endpoint redirects, approve its
final Streamable HTTP URL first; runtime redirects remain disabled.

This starter deliberately rejects `COMPOSIO_*` router/execution metatools: allowing a
generic execution tool would bypass a direct-tool allowlist. Sessions
using dynamic search/execution metatools are therefore not enabled by this preset. The application
does not provision Composio configurations, complete toolkit OAuth or store connected
accounts. Generated URLs can identify a particular connected user: use them only in a
controlled installation, or add authenticated per-user connection ownership and encrypted
credential storage before offering a multi-tenant connected-account product. An alias
alone does not establish that ownership.

## Expose the read-only MCP server

Independently set `MCP_SERVER_ENABLED=true` and a separate private `MCP_SERVER_TOKEN`
between 32 and 4,096 characters. An external MCP client connects to
`https://your-domain.example/api/mcp/server` using Streamable HTTP and
`Authorization: Bearer <your-server-token>`.

The official SDK's
[Web Standard server transport](https://ts.sdk.modelcontextprotocol.io/server) runs
statelessly and advertises one tool: `starter_status`, with an empty argument object.
It returns package name, version and the configured backend type `convex`; it does not
check deployment health or expose environment values, users or business data. The
endpoint requires constant-time bearer verification and rate limiting. If an Origin
header is present, it must match `PUBLIC_SITE_URL`; non-browser MCP clients may omit it.
There is no trust decision derived from the request Host. Only POST is supported; GET
and DELETE return method-not-allowed for this stateless transport.

This is a controlled bearer-token integration, not a full OAuth authorization server or
a generic proxy to remote tools. To add business tools, define backend authorization,
validated inputs, tenant ownership and data minimization for each tool. Keep this status
endpoint independent of user BYOK credentials.

## Verification and extension boundaries

Focused tests use mock provider streams/HTTP only: configuration rejection, fixed
provider hosts, bounded generation, key redaction, cancellation, actual official MCP
discovery/call serialization, allowlist and confirmation checks, session termination,
pagination failures and the read-only server contract. `tests/mcp-policy.test.ts` adds
local fake-transport coverage for disabled 404 routes, hashed principal identity,
read-only/read-write/strict and owner policies, malformed-policy fail-closed behavior,
audit allowlisting/redaction/bounds/sink failure, ledger conflict/duplicate/uncertain
and capacity handling, secret-argument exclusion from audit and ledger data, abort
before and after submission, bounded outputs with no automatic retry, route-level
status policy checks, legacy manual confirmation, strict and wrong-owner errors, and
fail-closed shared runtime configuration. No paid generation, Composio account,
OAuth provider, third-party action or live provider lifecycle is validated by those
tests. Process-local audit and ledger adapters remain non-durable and single-process
ceilings; bind product shared adapters and review their failure and retention behavior
before multi-instance or compliance use.

Before application release, validate an allowed model and cancellation against your own
provider account, and exercise discovery, a harmless tool, failure and cleanup against
your approved remote server. Confirm that deployment timeouts and proxy buffering allow
streaming. Keep SDK upgrades behind these contract tests. Add provider-specific adapters
only when needed; never turn an environment string into an arbitrary API endpoint or
silently substitute a different provider. See [environment.md](environment.md) for the
actual consumers of every setting.
