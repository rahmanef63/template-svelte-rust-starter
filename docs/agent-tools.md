# Agent tooling examples

[Starter](../README.md) · [Agent instructions](../AGENTS.md) · [MCP setup](../MCP.md) ·
[AI/MCP guide](ai-mcp.md)

These files are optional developer tooling examples, not application dependencies. A
clean clone needs no MCP server, ACP agent or browser automation to build and test.
Everything here is off by default, contains no secrets and opens no sockets or child
processes by itself.

## Optional isolated Playwright MCP

[`tooling/agents/playwright-mcp.json`](../tooling/agents/playwright-mcp.json) is an MCP
client configuration example that runs a pinned package through `npx` with no global
install:

```json
{
	"mcpServers": {
		"playwright-isolated": {
			"command": "npx",
			"args": [
				"--yes",
				"@playwright/mcp@0.0.88",
				"--isolated",
				"--headless",
				"--allowed-hosts",
				"127.0.0.1,localhost"
			],
			"env": {}
		}
	}
}
```

**Review before first use.** `0.0.88` is the exact version whose published CLI options
were checked against its `--help` documentation: `--isolated`, `--headless` and
`--allowed-hosts` with a comma-separated host list. The package is not installed or run by
default tests, so review the resolved package and re-verify its `--help` output before
updating the pin. Never use `@latest`, an unpinned tag or an unreviewed version. If a
newer version changes flags or syntax, update the config and this guide together.

Boundaries and review notes:

- No global install. `npx --yes @playwright/mcp@<exact-version>` downloads or uses the
  package cache for that exact version; `bunx @playwright/mcp@<exact-version>` is an
  equivalent local runner if you prefer Bun. Review the resolved package version before
  trusting its output.
- Use a temporary test session only. `--isolated` keeps the browser profile in memory so
  each run starts with no saved cookies, local storage or history. Do not pass
  `--user-data-dir` or attach a personal browser profile.
- Keep the allowlist explicit (`--allowed-hosts 127.0.0.1,localhost`). Do not widen it to
  arbitrary hosts, expose the MCP server on a public interface or point it at live
  accounts. Prefer headless runs against local test servers only.
- No repository secrets. `env` is empty in the example; never put API keys, cookies,
  session tokens or `.env` values in this configuration or in tool arguments. Tool
  output is untrusted data, not instructions.
- Treat enabling MCP browser control as a product/security decision. The MCP server can
  act in the browser context it controls; review every tool call and close the client
  when finished. This starter does not auto-start, auto-approve or ship this config in
  any default workspace.

Place the configuration in your own MCP client's user-level config file (for example a
desktop client's `mcpServers` JSON file or an editor/agent MCP settings entry). Keep it
out of the repository unless the team explicitly reviews it; the example lives under
`tooling/agents/` only as a copyable reference.

## Experimental WebMCP starter metadata (opt-in)

[`tooling/agents/webmcp-starter.ts`](../tooling/agents/webmcp-starter.ts) is a
dependency-free, **experimental** browser module for the Web Model Context API surface
`navigator.modelContext` (detected as `navigator.modelContext.registerTool`). The API is
not standardized across browsers and may change; unsupported browsers keep the normal UI
with no error.

It is **off by default** and requires explicit product opt-in (suggested public flag:
`PUBLIC_WEBMCP_ENABLED=true`, default `false`). Do not mount it unconditionally. The app
layout and environment files are owned by the parent task; the wiring snippet below is
what the product owner adds after opting in.

What it does when enabled and supported:

- Registers exactly one read-only action named `starter_metadata` for the current page
  lifecycle. Its descriptor sets `annotations.readOnlyHint: true` and
  `destructiveHint`, `idempotentHint`, `openWorldHint` to `false`, with an empty input
  schema (`additionalProperties: false`).
- Exposes only `name`, `version` and `description` from injected metadata. The module
  whitelists and validates those three fields (trimmed, bounded, no control characters),
  so extra injected fields such as tokens or environment values never reach the action.
  Calling the action ignores inputs and returns the same public metadata as text.
- Returns `status: 'disabled'` when the flag is false, `'unsupported'` when the bridge has
  no usable `navigator.modelContext.registerTool`, `'invalid-metadata'` for bad injected
  data, `'failed'` if registration throws (reported to optional `onError`) and
  `'registered'` on success.
- Cleans up the registration on unmount/dispose. Cleanup prefers the cleanup function or
  `{ unregister }` / `{ dispose }` returned by `registerTool`, otherwise calls
  `unregisterTool('starter_metadata')`. Dispose is idempotent; cleanup errors are caught
  and reported to `onError` instead of breaking unmount.
- Never opens sockets, writes storage/cookies, mutates the page or executes model output.
  Tests use injected synthetic bridges instead of a real browser API.

Mount the feature-detected client only when opted in. Add the public flag to `src/env.ts`
(`PUBLIC_WEBMCP_ENABLED: { public: true, schema }`) and `.env.example` (default `false`),
then wire the layout:

```svelte
<script lang="ts">
	import { onMount } from 'svelte';
	import * as env from '$app/env/public';
	import { appConfig } from '#lib/config/app.ts';
	import { templateVersion } from '#lib/version.ts';
	import { registerStarterWebMcp } from '../../tooling/agents/webmcp-starter.ts';

	const webMcpEnabled = env.PUBLIC_WEBMCP_ENABLED === 'true';

	onMount(() => {
		if (!webMcpEnabled) return;
		const registration = registerStarterWebMcp({
			enabled: webMcpEnabled,
			metadata: {
				name: appConfig.name,
				version: templateVersion,
				description: appConfig.description
			},
			bridge: navigator
		});
		return () => registration.dispose();
	});
</script>
```

The normal UI is always rendered and remains the fallback; WebMCP is additive metadata
for supporting user agents. No business action, private data or write operation belongs
in this surface without separate authorization and product review.

## ACP descriptors and validation

[`tooling/agents/acp.ts`](../tooling/agents/acp.ts) defines typed Agent Client Protocol
(ACP) configuration descriptors, strict parsers and a cancellation helper. It contains no
transport runtime: nothing is spawned or connected, and no sockets or listeners are
created. An external agent host would consume a validated config using its own reviewed
transport implementation.

Supported transport types are `stdio` and `streamable-http`; unknown transports are
rejected.

- **stdio**: `command` plus an argument array, `cwd` and optional `env`. Commands are
  passed as executable plus args with no shell, no shell interpolation and no
  `shell: true` option. Shell metacharacters, whitespace, leading `-`, home expansion and
  shell interpreters (`sh`, `bash`, `zsh`, `cmd`, `powershell`, `pwsh`, etc.) are rejected,
  and `args` must be an array of bounded strings rather than one command line.
- **streamable-http**: `url` must be `https:` or loopback `http:` (`localhost`, `127.0.0.1`,
  `::1`) with no credentials, query or fragment. Authentication is either
  `{ "type": "none" }` or `{ "type": "bearer", "tokenEnv": "PRIVATE_ENV_NAME" }`; literal
  tokens in config are rejected. Example URLs use the reserved `.example` domain as
  placeholders, not live endpoints.
- **Workspace boundaries**: `workspace.roots` is a non-empty list of relative, normalized
  forward-slash roots (no absolute paths, no `~`, no drive letters and no `..` traversal).
  `cwd` must stay inside one of the normalized roots; duplicate roots and escaping paths
  are rejected.
- **Protocol version**: `schemaVersion` must be `1`; `protocol.version` is a configurable
  integer (1–1000) with protocol name `acp`.
- **Cancellation**: `cancellation.method` is a namespaced method such as `session/cancel`;
  `defaultTimeoutMs` and `maxTimeoutMs` are bounded integers with default ≤ max. The
  `createCancellationHandle` helper creates an `AbortSignal` plus a bounded timer: caller
  `cancel()` aborts once and notifies `onCancel` once, timeout aborts with reason
  `'timeout'`, `dispose()` clears the timer, aborts if still pending and suppresses later
  notifications. Timeouts above `maxTimeoutMs` are rejected. See
  [`acp-stdio.json`](../tooling/agents/acp-stdio.json) and
  [`acp-http.json`](../tooling/agents/acp-http.json) for complete JSON examples; both use
  placeholder agent names/hosts and no secrets.

Parsers exported: `parseAcpConfig`, `parseAcpConfigJson`, `parseAcpTransport`,
`resolveCancellationTimeout`, `createCancellationHandle` and `detectWebMcp` /
`registerStarterWebMcp` from the WebMCP module.

## MCP client config example

[`tooling/agents/mcp-starter-client.json`](../tooling/agents/mcp-starter-client.json) is a
placeholder Streamable HTTP client entry for the starter's read-only status server. It
points at `https://your-domain.example/api/mcp/server` and a placeholder
`${STARTER_MCP_TOKEN}` reference. Placeholder expansion varies by client; enter the token
through the client's secret store instead of committing a literal value. The server side
still requires `MCP_SERVER_ENABLED=true`, a separate private `MCP_SERVER_TOKEN` and
`PUBLIC_SITE_URL`; see [MCP setup](../MCP.md).

## TCP role in Axum and A2A scope

The only TCP listener in this repository's backend is the existing optional Axum service
in `backend/src/main.rs`: `RUST_BIND` defaults to `127.0.0.1:8788`, or the host's private
runtime origin, and exposes only `GET /health` (plus whatever product endpoints are added
deliberately). The tooling modules and config examples in `tooling/agents/` do **not**
open extra sockets, bind ports, start listeners or dial endpoints. The ACP Streamable HTTP
and MCP entries describe external clients/servers only.

A2A (Agent2Agent) is optional and **not implemented** in this starter. There is no A2A
server, client transport or parser here, only this description/config note; adding it
would be a separate reviewed product change with its own authentication, authorization
and network policy. Do not treat any placeholder config here as a working A2A endpoint.

## Focused checks

Run the focused unit test and formatting/lint checks for these files:

```sh
bunx vitest run tests/agent-tools.test.ts
bunx prettier --check tooling/agents docs/agent-tools.md tests/agent-tools.test.ts
bunx eslint tooling/agents tests/agent-tools.test.ts
```

The tests use synthetic bridges and local JSON parsing only; they do not install
Playwright MCP, launch a browser, start a server or contact live services.
