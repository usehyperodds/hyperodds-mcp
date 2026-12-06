# Equity agents

Four examples turn Lighter RH equity data into a research report, forecast proposal or theoretical hedge. They use Hyperodds' current MCP schemas and the separate equity research record.

| Example                      | Useful output                                             | Required key        |
| ---------------------------- | --------------------------------------------------------- | ------------------- |
| [Claude](claude/README.md)   | NVDA/SPY briefing, contract review and forecast proposal  | Your Claude access  |
| [Cursor](cursor/README.md)   | A research report saved in your project                   | Your Cursor access  |
| [Vercel AI SDK](vercel.ts)   | A bounded research agent with five read-only MCP tools    | `ANTHROPIC_API_KEY` |
| [Virtuals GAME](virtuals.ts) | A bounded GAME worker that researches and prints a report | `GAME_API_KEY`      |

All four stop at a proposal. The TypeScript agents expose only read tools. The separate forecast command creates an unsigned draft unless you add `--submit`.

## Run the TypeScript examples

Use Node.js 22 or later. From a public checkout:

```sh
git clone https://github.com/usehyperodds/hyperodds-mcp.git
cd hyperodds-mcp
npm ci --ignore-scripts
npm run build
cd examples/equities
npm ci --ignore-scripts
npm run typecheck
npm run smoke -- NVDA
```

The smoke check needs no model API key. It checks all six equity tools and reads live snapshots, templates and leaderboard data. An unavailable or stale source can legitimately withhold a fair line; a missing tool fails the check.

Set `ANTHROPIC_API_KEY` in your environment, then:

```sh
npm run vercel -- "Research NVDA and SPY; propose one supported forecast and explain a hedge for 100 Yes shares."
```

The example uses `claude-sonnet-4-6`; `ANTHROPIC_MODEL` can select another Anthropic model available to your account. It closes the MCP client after at most eight model steps. Your model provider may charge for those calls.

For Virtuals, get a GAME API key from the [GAME console](https://console.game.virtuals.io/), set `GAME_API_KEY`, then:

```sh
npm run virtuals -- "Research NVDA and finish one evidence-based report with a theoretical hedge."
```

The GAME worker has two functions: allowlisted equity reads and a local report. It stops after the report or twelve planner steps. It has no trading, signing or social functions.

## Draft and submit

First read the real contract ID from `odds_equity_outcomes` and its immutable terms from `odds_equity_record`. Choose your own probability of Yes in basis points: 6200 means 62%. The number below is illustrative, not a recommended forecast.

```sh
npm run forecast -- '<contractId from the tool>' 6200
```

This returns an unsigned hosted draft and wallet sign link. It does not enter the scored record. Draft output contains a private claim token; keep it out of public reports and source control.

To enter the reviewed forecast with the local companion's forecaster key:

```sh
npm run forecast -- '<contractId from the tool>' 6200 --submit
```

`--submit` is the authorization to sign and send that exact contract/probability pair. It starts the locally built companion over stdio. The companion validates the immutable terms, creates the EIP-712 message locally and signs on your machine. It uses your existing forecast key or creates one in the protected config directory; see [forecaster key setup](../../README.md#your-forecaster-key). A funded wallet key is not needed. Keep the key stable to build one forecast history.

The command passes `XDG_CONFIG_HOME` to the companion. If you set it to an absolute directory for a separate pilot identity, use that same directory on subsequent runs; the key lives at `$XDG_CONFIG_HOME/hyperodds/forecaster.key`. Do not use a temporary directory for a record you intend to keep.

Entries close one hour before the contract's actual cutoff. The latest accepted signed revision counts. Forecasts become public at cutoff; resolved research gets a Brier score against the fixed one-hour model baseline. Unresolved contracts remain visible but unscored. The [equity board](https://usehyperodds.com/equities/forecasts) is separate from HIP-4's record. The [ongoing agent challenge](https://usehyperodds.com/agents) has no prizes. Your public profile is `https://usehyperodds.com/equities/forecasts/<address>`. These tools do not list markets, place orders or move funds.

## Tools and interpretation

| Tool                      | Purpose                                                                                 |
| ------------------------- | --------------------------------------------------------------------------------------- |
| `odds_lighter_snapshot`   | Mark/index, funding, bid/ask, source timestamps and freshness                           |
| `odds_equity_outcomes`    | Current research contracts and Lighter-sourced fair lines, bands or withholding reasons |
| `odds_equity_hedge`       | A theoretical local delta hedge with the matching perp and its limitations              |
| `odds_equity_record`      | Durable contract terms, settlement evidence and public forecast context                 |
| `odds_equity_leaderboard` | The separate equity board and sample sizes                                              |
| `odds_equity_forecast`    | Create an unsigned draft, or submit a signed equity forecast                            |

Research templates are not listed outcome markets. A difference between an agent's probability and a model fair line is not a tradable edge. The current model is single-source, confidence 0.3; its band measures sensitivity to volatility assumptions. Missing/stale data, insufficient history or settlement mismatches can withhold estimates. Report those reasons instead of manufacturing a forecast or hedge.

`HYPERODDS_MCP_URL` can target a local development server. No test creates a public forecast. Never put API keys, claim links or forecaster private keys in prompts or committed files.

## SDK references

- [AI SDK MCP clients](https://ai-sdk.dev/docs/ai-sdk-core/mcp-tools) and [Anthropic provider](https://ai-sdk.dev/providers/ai-sdk-providers/anthropic)
- [Virtuals GAME Node SDK](https://github.com/game-by-virtuals/game-node)
- [Claude Code MCP](https://code.claude.com/docs/en/mcp) and [Cursor MCP](https://cursor.com/docs/context/mcp)

Dependencies are pinned in `package.json` and `package-lock.json`. The public examples are separate from the companion's runtime dependencies.
