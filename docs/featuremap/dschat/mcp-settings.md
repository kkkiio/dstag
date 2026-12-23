# MCP settings

Channel settings let a Channel owner or admin connect remote MCP servers that the Channel Servant can use.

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

## Driving it with control-dstag

Preconditions:

- Start a fresh default run and confirm Alice is in `#general` with `control-dstag doctor --json`.

- **Open.** `control-dstag browser click --role button --name 'Open #general settings'` → `control-dstag browser click --role tab --name MCP` → `control-dstag browser click --role button --name "Add server"` → `control-dstag browser snapshot`. The approved status.example.test URL is selected.
- **Save disabled.** `control-dstag browser fill --role textbox --name Name --exact --value monitor` → `control-dstag browser uncheck --role checkbox --name "Enable for this Channel"` → `control-dstag browser click --role button --name "Save server"` → `control-dstag browser wait --role button --name "Edit monitor"`. The server is listed as Disabled.
- **Remove.** `control-dstag browser click --role button --name "Edit monitor"` → `control-dstag browser click --role button --name Remove --exact` → `control-dstag browser click --role button --name "Confirm removal"` → `control-dstag browser wait --text "No servers connected."`. The empty state appears.

## Gotchas

- Only use disposable values for headers. Never include credentials in proof.
- The sample URL is for settings verification only. Connection tests, GitHub scope and tool discovery require a separately configured test installation.
