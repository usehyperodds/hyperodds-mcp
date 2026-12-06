# Cursor: a research report in your project

Merge the `hyperodds` entry from [`.cursor/mcp.json`](.cursor/mcp.json) into your project's `.cursor/mcp.json`, then enable the server in Cursor's MCP settings. The config connects directly to the hosted endpoint over HTTP and has no signing key.

Paste [PROMPT.md](PROMPT.md) into Agent mode. The agent scans current templates and writes a local report with the actual contracts, withheld estimates and theoretical hedge information. Review the report before using the [shared forecast command](../README.md#draft-and-submit). Keep tool approval enabled for forecast writes.

The prompt intentionally stops at a proposal. If you replace the HTTP config with the local companion, `odds_equity_forecast` signs and submits by default; set `HYPERODDS_FORECAST_SIGNING=off` to retain draft-only behavior.

Setup reference: [Cursor MCP documentation](https://cursor.com/docs/context/mcp).
