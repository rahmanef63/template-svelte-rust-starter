# MCP setup

[Starter](README.md) · [Agent instructions](AGENTS.md) · [Detailed AI and MCP guide](docs/ai-mcp.md)

**You need zero MCP servers to develop, build or test the starter.** The full demo includes two independent, opt-in features for the Model Context Protocol (MCP). Neither requires enabling AI chat.

## Choose the right connection

| Goal                                         | Connection                                                       | Default         |
| -------------------------------------------- | ---------------------------------------------------------------- | --------------- |
| Edit the code with an agent                  | Local files, Git and the test commands in [AGENTS.md](AGENTS.md) | No MCP required |
| Use a remote tool from the dashboard         | Assistant → SvelteKit → approved MCP service                     | Disabled        |
| Read starter metadata from an external agent | External MCP client → SvelteKit status server                    | Disabled        |

For coding agents, grant repository read access when you need remote context. Add write access only for authorized changes. Optional documentation tools can help with Svelte or Convex. No account-wide GitHub, cloud, database or deployment token belongs in a shared agent configuration.

## Use remote tools in the dashboard

1. Choose a trusted Streamable HTTP server with a harmless read-only test tool. Start with a single tool and a scoped credential.
2. Set `PUBLIC_SITE_URL` to your exact application origin. Use a Google session or a private `CAPABILITY_ACCESS_TOKEN` of at least 32 characters for controlled operator access.
3. Set `MCP_CLIENT_ENABLED=true` in the server environment. Set `MCP_SERVERS_JSON` to a JSON array like the one below, replacing the example URL and tool name.
4. Restart the app, open `/apps/assistant` and select **Check setup**. Select the alias, enter the remote service credential and choose **Discover tools**.
5. Inspect the schema, enter the arguments, then choose **Review tool call**. Confirm only after checking the destination, tool, arguments and expected effect. Cancel to return without execution.

```json
[
	{
		"alias": "example",
		"url": "https://mcp.example.com/mcp",
		"auth": "bearer",
		"tools": ["read_status"]
	}
]
```

The example domain is a placeholder. Supported headers are `bearer` and `x-api-key`. Keep credentials out of URLs and JSON. The app access token and the remote tool token have separate purposes. A stopped request may already have changed remote state. Check the service before retrying.

## Let an external client read starter status

The starter exposes one read-only tool. Use a separate, randomly generated secret of 32 to 4,096 characters for `MCP_SERVER_TOKEN`. Set `MCP_SERVER_ENABLED=true` and restart the server. Keep the token in your host and client secret stores.

| Client setting | Value                                        |
| -------------- | -------------------------------------------- |
| Transport      | Streamable HTTP                              |
| Endpoint       | `https://your-domain.example/api/mcp/server` |
| Authorization  | Bearer token from the client secret store    |
| Tool           | `starter_status`                             |
| Arguments      | `{}`                                         |

Run discovery, then call the tool. Expect the package name, version and backend label. This reports package metadata only. For Rust health, use `/api/backend/health` with a configured service. A client sending an Origin header must match `PUBLIC_SITE_URL`.

## Verify and disable

- **404** — Check the route and the relevant enable flag. Disabled endpoints intentionally return 404.
- **401** — Check which credential belongs to this connection. Never paste its value into an issue.
- **403** — Check the exact origin, including scheme and port, then confirm the caller has access. Review `MCP_POLICY_MODE` and the tool's execution contract. A write can be rejected under `read-only` or `strict` even with the right origin.
- **409** — A `duplicate` means the previous call succeeded. For `uncertain`, check the outcome at the destination before taking further action. Never retry a write automatically. See [execution policy](docs/ai-mcp.md).
- **429** — Wait for the rate limit to reset. Multi-instance deployments need a shared limiter.
- **503** — Check the private configuration and token length. Verify the runtime received its bindings.

To disconnect, clear the page session, disable the relevant flag, remove unused credentials and restart. Revoke remote credentials at the provider if they were exposed.

Treat tool descriptions and results as untrusted data. Keep explicit confirmation for every execution. See the [full guide](docs/ai-mcp.md) for Composio, network policy and test coverage, and the [security policy](SECURITY.md) for reporting concerns.
