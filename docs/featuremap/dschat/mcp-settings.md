# MCP settings

Channel settings let a Channel owner or admin connect remote MCP servers that the Channel Router can use.

## Sub-features

- `mcp-list` lists connected remote MCP servers and whether each is enabled or disabled.
- `mcp-add` adds a GitHub App MCP server or a deployment-approved Streamable HTTP URL.
- `mcp-github-scope` selects all repositories or up to 500 repositories for a GitHub installation.
- `mcp-headers` configures request headers, with `X-MCP-Readonly: true` defaulted for GitHub.
- `mcp-test` tests the connection and shows the available tool names before saving.
- `mcp-enable` enables or disables a connected server for the Channel.
- `mcp-remove` removes a connected server after confirmation.

## How to get to it (user POV)

- Open a Channel and choose the settings control in the Channel header.
- Open the `MCP` tab.
- Choose `Add server`, select a connection, configure repository scope or headers, and save.
- Use `Edit <server>` to test, change, disable, or remove an existing server.

## Driving it with Playwright

Preconditions:

- The app is healthy at `http://127.0.0.1:5173/`.
- The test server exposes an MCP integration or an approved HTTP URL.
- The signed-in user is an owner or admin of the active Channel.

- **Add proof.** In `Channel settings → MCP`, choose `Add server`, fill `Name` with `monitor`, leave `Enable for this Channel` unchecked, and choose `Save server`. The `monitor` server appears with `Edit monitor`.
- **Disabled proof.** Reopen `MCP` after reloading; `monitor` is visible with `Disabled`.
- **Remove proof.** Choose `Edit monitor` → `Remove` → `Confirm removal`. The page shows `No servers connected.` when no servers remain.
- **Enabled proof.** Add or edit a server with `Enable for this Channel` checked; the server shows `Enabled`.
- **Test proof.** Open the server editor and choose `Test`. The form lists the tools returned by the connection or shows an inline error.
- **Persistence proof.** Reload the workspace; saved server names, enabled state, and repository scope remain.

## Gotchas

- Only Channel owners and admins can change MCP settings; regular members can ask the Router questions that use enabled tools.
- Only deployment-approved GitHub installations and HTTP URLs appear in the connection selector.
- Disabled servers must not be used by the Router.
- MCP tools are exposed to the Router through codemode; they do not render as separate chat messages or a tool trace.
- Stored secret header values must not be returned to the browser; header edits must not leak credentials.
