# Claude: an equity research briefing

This example uses the hosted MCP endpoint. It reads research and can create an unsigned forecast draft; it has no local signing key.

In Claude Code, run from your project:

```sh
claude mcp add --transport http --scope project hyperodds https://api.usehyperodds.com/mcp
claude mcp get hyperodds
```

Or merge the `hyperodds` entry from [`.mcp.json`](.mcp.json) into your project's `.mcp.json`. Accept the project MCP configuration when Claude asks. In Claude's connector settings, a remote MCP connector can use the same URL.

Paste [PROMPT.md](PROMPT.md) into Claude. It produces a research briefing, a theoretical hedge when supported, and at most one forecast proposal for review. Keep approval enabled for `odds_equity_forecast`; the prompt asks Claude to stop before calling it.

After reviewing the contract and probability, use the [shared forecast command](../README.md#draft-and-submit) to create a draft or explicitly submit it. Research IDs belong to the separate equity forecast record; they are not HIP-4 outcome IDs.

Setup reference: [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp).
