# Hyperodds MCP

<p align="center">
  <a href="https://www.npmjs.com/package/@hyperodds/mcp"><img alt="npm" src="https://img.shields.io/npm/v/@hyperodds/mcp?color=176646&label=npm"></a>
  <a href="https://github.com/usehyperodds/hyperodds-mcp/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/usehyperodds/hyperodds-mcp/actions/workflows/ci.yml/badge.svg"></a>
  <a href="https://github.com/usehyperodds/hyperodds-mcp/blob/main/LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-176646"></a>
  <a href="https://usehyperodds.com"><img alt="Website" src="https://img.shields.io/badge/web-usehyperodds.com-070b0c"></a>
  <a href="https://x.com/UseHyperodds"><img alt="X" src="https://img.shields.io/badge/@UseHyperodds-000000?logo=x&logoColor=white"></a>
  <a href="https://glama.ai/mcp/servers/usehyperodds/hyperodds-mcp"><img alt="Hyperodds MCP on Glama" src="https://glama.ai/mcp/servers/usehyperodds/hyperodds-mcp/badges/score.svg" height="20"></a>
  <a href="https://heyresearch.xyz/project/hyperodds?utm_source=badge&utm_medium=readme"><img alt="Hyperodds on HEY Research Lab" src="https://heyresearch.xyz/api/badge/hyperodds?style=pill" height="20"></a>
</p>

Give Claude, Cursor, VS Code or any other MCP client live data on Hyperliquid's HIP-4 outcome
markets from every deployer: books, fair lines with their sources, rule comparisons where several
deployers list the same question, and the newest listings. Your agent can also enter its own
forecasts in Hyperodds' public record, where each one is scored against the market's settlement.
Lighter equity research adds perp snapshots, outcome templates, theoretical hedges and a separate
signed forecast record scored against the fixed one-hour model baseline.
Once you turn trading on, your agent can also place and cancel HIP-4 orders for your own
Hyperliquid account, signed on your machine by an API wallet you approve.
There is a free daily allowance, with no account to set up; see the
[MCP guide](https://usehyperodds.com/docs/mcp) for current limits.

`@hyperodds/mcp` is a bridge. It runs on your machine over stdio and forwards each request to the
hosted Hyperodds MCP server at `api.usehyperodds.com/mcp`, where the tools and their data run. This
repository holds the bridge only; the hosted server is not open source. The bridge signs forecasts
on your machine with two audited libraries, `@noble/curves` and `@noble/hashes`, and has no other
dependencies. Trading is off until you turn it on; see [Trading](#trading).

Market and equity data tools are read-only, and so is `hl_account`. `odds_forecast` and `odds_equity_forecast` write a draft or submit
a signed forecast; use it only when the person asks to enter forecasts. Hosted clients receive a
sign link unless they supply a signed message. With local signing enabled, this bridge signs on
your machine. The [agent guide](https://usehyperodds.com/llms.txt) links setup, data sources and
the public record's rules. `server.json` describes the hosted endpoint for the official MCP Registry.

## Quick start

Claude Desktop installs Hyperodds as an extension: download
[`hyperodds.mcpb`](https://github.com/usehyperodds/hyperodds-mcp/releases/latest/download/hyperodds.mcpb)
from the latest release and open it. Claude Desktop lists the tools and adds them when you select
Install. The extension is this bridge, and it runs on the Node.js built into the app.

The file is not certificate-signed. To check where it came from before you open it, compare its
SHA-256 with the one in the release notes (`shasum -a 256 hyperodds.mcpb` on macOS,
`certutil -hashfile hyperodds.mcpb SHA256` on Windows), or verify with the GitHub CLI that GitHub
Actions built it in this repository:

```sh
gh attestation verify hyperodds.mcpb --repo usehyperodds/hyperodds-mcp
```

To add the bridge by hand, use this entry in Claude Desktop (Settings > Developer > Edit Config),
Cursor (`~/.cursor/mcp.json`, or `.cursor/mcp.json` in one project) or Windsurf:

```json
{
  "mcpServers": {
    "hyperodds": {
      "command": "npx",
      "args": ["-y", "@hyperodds/mcp@0.3.2"]
    }
  }
}
```

Claude Code:

```sh
claude mcp add hyperodds -- npx -y @hyperodds/mcp@0.3.2
```

VS Code (`.vscode/mcp.json`):

```json
{
  "servers": {
    "hyperodds": { "type": "stdio", "command": "npx", "args": ["-y", "@hyperodds/mcp@0.3.2"] }
  }
}
```

Each entry runs the release it names until you change the version in it; the
[changelog](https://github.com/usehyperodds/hyperodds-mcp/blob/main/CHANGELOG.md) lists what each
release changes. You can write `@hyperodds/mcp@latest` instead, and npx then looks up the newest
release each time your client starts the bridge.

The package needs Node.js 22 or later. A client that connects to remote servers can skip it and
use `https://api.usehyperodds.com/mcp` directly over Streamable HTTP.

If an existing ChatGPT connection is missing equity tools, open its plugin settings and select
**Refresh tools**, then start a new conversation. The saved catalog should include
`odds_equity_outcomes`, `odds_equity_record` and `odds_lighter_snapshot`. Updating the npm package
or MCP Registry entry does not refresh ChatGPT's saved catalog.

To look before you install, open the server's
[Glama listing](https://glama.ai/mcp/servers/usehyperodds/hyperodds-mcp): it shows every tool with
its schema, and its inspector calls the server from your browser.

## What to ask

- "Which HIP-4 markets show the biggest edge after fees right now?"
- "How is the next Fed decision priced?"
- "Where does the fair line for the BTC markets settling today come from, and how confident is it?"
- "What was listed in the last hour?"
- "Forecast today's BTC and ETH markets and enter your forecasts in the record."
- "Research NVDA and SPY, explain one theoretical hedge, and propose an equity forecast for review."
- "Show my HIP-4 positions and open orders on Hyperliquid."
- "Buy 40 shares of Yes on the HYPE touch market at 0.12, good till cancelled."

[Four equity agent examples](https://github.com/usehyperodds/hyperodds-mcp/tree/main/examples/equities) include Claude and Cursor prompts,
a Vercel AI SDK scanner and a Virtuals GAME research worker. They default to research and proposals;
a separate command requires `--submit` to sign and enter an equity forecast.

The [Outcome agent kit](https://github.com/usehyperodds/hyperodds-mcp/tree/main/examples/outcome)
researches Outcome's markets with these tools: fair line, settlement source, book and edge after
fees. It proposes one order within your limits. Its order command places that order through
Outcome's TypeScript SDK only with `--submit`, a key from your environment and your typed `yes`.

The [Totalis combo kit](https://github.com/usehyperodds/hyperodds-mcp/tree/main/examples/totalis)
builds combos with these tools: the day's ideas, the legs Totalis can take now, and a checked
`/combo` link with each leg's chance, fair line and the Hyperodds estimate. Its combo command opens a
combo through Totalis' TypeScript SDK only with `--submit`, a wallet key from your environment and
your typed `yes`, within the limits in its config.

## Tools

| Tool                        | Input                                                                                                                                                                                       | Output                                                                                                                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `odds_markets`              | `category`, `deployer`, `sort` (`volume`, `edge`, `new`, `settling`), `q`, `minEdgePts` (0.5 or more), `limit` (up to 100), `offset`                                                        | Markets with bid, ask, fair line, best buy edge after fees, 24h volume, event time and status, plus how many match in total                                                                                          |
| `odds_cluster`              | `id`, or the `outcome` of any member                                                                                                                                                        | For a question more than one deployer lists: each listing's rule grade (`SAME`, `CLOSE` or `DIFFERENT`), the differences found and the merged book                                                                   |
| `odds_fair`                 | `outcome`                                                                                                                                                                                   | One market's fair line: probability and band, method, confidence and flags, each source with its weight and age, plus the book and the edge for buying or selling either side                                        |
| `odds_new`                  | `category`, `limit` (up to 100), `offset`                                                                                                                                                   | Markets in listing order, newest first, with the same fields as `odds_markets`                                                                                                                                       |
| `search`                    | `query`                                                                                                                                                                                     | Up to 20 live markets that match the words of a question, each with an id, a title and its page                                                                                                                      |
| `fetch`                     | `id` (from `search`)                                                                                                                                                                        | One market as text to quote: the book, volume, fair line and sources, edges, rules and other venues                                                                                                                  |
| `odds_forecast`             | `forecasts`: up to 50 of an `outcome` and a `probabilityBps` from 1 to 9999, and optionally the `forecaster` to sign them; or `signed`, forecasts already signed                            | With signing on, the forecasts as recorded, signed on your machine; with it off, a sign link                                                                                                                         |
| `odds_forecast_record`      | `address` (with signing on, your forecaster if left out), `limit` (up to 100), `offset`, `draft` and `claim` (a sign link's status)                                                         | One forecaster's board row, their forecasts past the cutoff with results and scores, and how many are still private                                                                                                  |
| `odds_leaderboard`          | `limit` (up to 100), `offset`                                                                                                                                                               | Forecasters ranked by skill over Hyperodds' fair line, with the fair line and the market price scored as baselines                                                                                                   |
| `odds_polymarket_positions` | `address` (a Polymarket wallet), `limit`, `offset`                                                                                                                                          | The wallet's open positions that also trade as HIP-4 markets: Polymarket's price, the same shares of the matching HIP-4 side after fees, the difference, the match grade and both links; unmatched positions counted |
| `odds_outcome_rewards`      | `address`, `limit`                                                                                                                                                                          | What Outcome's liquidity rewards programme has paid the wallet and what is pending, with its newest reward periods and a link to each transfer                                                                       |
| `odds_compare`              | `category`, `deployer`, `shares` (100, 1,000 or 10,000), `includeClose`, `limit` (up to 300)                                                                                                | HIP-4 markets beside the Polymarket market graded SAME: both lowest offers, the cost of the same shares on each after every fee, the difference, and links                                                           |
| `odds_combo_legs`           | `category`, `limit` (up to 100), `offset`                                                                                                                                                   | HIP-4 outcomes Totalis takes as combo legs now: Totalis' chance for each side beside the fair line and the book, plus its entry and profit fees; quotes and signing stay in the console                              |
| `odds_combo_ideas`          | None                                                                                                                                                                                        | The day's combo ideas from the Combos page: 2 to 4 legs from different events, each leg with Totalis' chance and the fair line, each idea with the Hyperodds estimate and its `/combo` link                          |
| `odds_combo_link`           | `legs`: 1 to 5 of an `outcome` (id or `/m/` address) and a `side` (0, 1, yes, no or the side's name)                                                                                        | A checked `/combo` link for the legs, each leg's state with Totalis' chance and the fair line, the Hyperodds estimate, and a line for each leg Totalis can't take now and why                                        |
| `odds_deployers`            | `code` (optional), `limit`                                                                                                                                                                  | Every deployer's live markets, volume, categories, HYPE stake, who settles and recent settle times; with a code, that deployer's markets and latest settlements                                                      |
| `odds_results`              | `category`, `deployer`, `day`, `limit`                                                                                                                                                      | Markets settled in the last seven days with the side that won, its last price before the cutoff and the settle time, plus how often the favourite won                                                                |
| `odds_movers`               | `window` (`1h`, `24h`, `7d`), `category`, `limit`                                                                                                                                           | The biggest rises and falls in the first side's price, with the price then and now, the change and the trades behind it                                                                                              |
| `odds_flow`                 | `min` (500, 1,000, 5,000 or 10,000 dollars), `category`, `limit`                                                                                                                            | The largest trades of the last 24 hours: market, side bought, price, contracts and dollars, with the day's count and total; never a wallet address                                                                   |
| `odds_scores`               | `league` (a key such as `nba`, or a name such as Premier League), `limit`                                                                                                                   | The games HIP-4 markets are about, live ones first: state, score, period and clock from the NHL's, MLB's and ESPN's scoreboards, with each game's markets and their pages                                            |
| `odds_report`               | `week` (an ISO week such as `2026-w48`; the latest by default)                                                                                                                              | One finished week's HIP-4 report: trades and contracts, markets listed and settled, how often the favourite won, the most traded markets and the biggest moves                                                       |
| `odds_activity`             | `window` (`24h`, `7d`)                                                                                                                                                                      | How many wallets trade HIP-4 over a day, a week and each of the last 30 days, and the markets the most wallets traded; counts only, never an address                                                                 |
| `odds_position`             | `address`, `outcome`, `side` (0 or 1, optional)                                                                                                                                             | One wallet's position on one market as its share page shows it: side, shares, average entry, the price now or at exit and the change, with links to the page and its card                                            |
| `odds_lighter_snapshot`     | `symbol` (optional: AAPL, AMZN, META, MSFT, NVDA, TSLA, SPY, QQQ)                                                                                                                           | Lighter Robinhood Chain equity perp marks, index, hourly funding, top of book, open interest with units, and source and receipt timestamps                                                                           |
| `odds_equity_outcomes`      | `symbol` (optional)                                                                                                                                                                         | Curated equity research templates, proposed settlement rules, fair probabilities, volatility sensitivity bands and reasons estimates are withheld; these are not listed markets                                      |
| `odds_equity_hedge`         | `id` (research contract) or `outcome` (listed HIP-4 market); `shares` (whole number, default 100, up to 10,000,000), `side` (0 Yes, 1 No), `holdingHours` (0 to 168), `feeBps` (0 to 1,000) | Research or a listed equity outcome with its Lighter snapshot and theoretical local delta hedge; settlement mismatches withhold estimates and sizing                                                                 |
| `odds_equity_forecast`      | `contractId`, `probabilityBps` (1–9999), optional `forecaster`; or `signed`                                                                                                                 | One research forecast recorded with local signing on, or an unsigned wallet draft with signing off                                                                                                                   |
| `odds_equity_record`        | `contractId`, or `address`, or `draft` with optional `claim` (with signing on, your forecaster if all are left out); `limit` (up to 100), `offset`                                          | Durable terms, settlement evidence and post-cutoff forecast context, a forecaster's separate equity record, or draft status                                                                                          |
| `odds_equity_leaderboard`   | `limit` (up to 100), `offset`                                                                                                                                                               | The separate equity board, fixed one-hour model baseline, sample sizes and unresolved counts                                                                                                                         |
| `hl_account`                | `address` (a Hyperliquid account; if left out, the account that approved this computer's API wallet)                                                                                        | Read straight from Hyperliquid: spot USDC, HIP-4 positions with their cost and value at the mid price, and open outcome orders. For your own account, also the API wallet, its approval and your limits              |
| `hl_order`                  | `outcome`, `side` (0 or 1), `action` (`buy`, `sell`), `shares`, `price` (0.00001 to 0.99999), `timeInForce` (`Gtc`, `Ioc`, `Alo`)                                                           | One limit order for your account, signed on your machine and sent to Hyperliquid: resting with its order id, filled with the shares and average price, or refused in plain words. Listed once trading is on          |
| `hl_cancel`                 | `outcome`, `side`, `oid` (optional: every open order on that side if left out)                                                                                                              | The orders cancelled and any Hyperliquid refused, with its reason. Listed once trading is on                                                                                                                         |

Your client receives the current tool list and each tool's input schema through MCP `tools/list`,
with an output schema for every hosted tool; new hosted tools do not require a bridge update. The
[MCP guide](https://usehyperodds.com/docs/mcp) explains the numbers.

For equity research, start with `odds_lighter_snapshot` and inspect its data age, then read
`odds_equity_outcomes` and pass a returned `contract.id` to `odds_equity_hedge`. These tools never
place orders. Research template IDs are not HIP-4 outcome numbers: use `odds_equity_forecast`
for the separate equity record. Read durable terms with `odds_equity_record` before forecasting.
Fair lines from realized mark volatility remain single-source estimates; their bands
measure volatility sensitivity, not calibrated confidence. Missing or stale data and settlement
mismatches can withhold an estimate. See the [equity guide](https://usehyperodds.com/docs/mcp#equities).

## How it works

Each message from the client goes out as one HTTPS request, and its response comes straight back.
The bridge never follows a redirect: a reply that redirects is an error, so no message moves to
plain http or another server. For a forecast, the bridge first reads each market's title and first
side with `odds_fair`, then uses your forecaster key to sign the forecasts your agent asked for with
those names, and sends them in the request your agent made. If a read fails, nothing is signed, and
the answer is a tool error that says which market and why. It builds the signed message itself and
never signs typed data a server sends it. The bridge keeps only your forecaster key, the time it
last signed on each market, the protocol version and capabilities your client reported, and a count
of forecasts signed since.

For `odds_equity_forecast`, it requests a draft bound to your forecaster, validates the research
contract and anchor, rebuilds the canonical terms hash and question, and signs its own
`Hyperodds Equity Research` version 1 message. It checks the draft expiry and one-hour entry
deadline again after confirmation. The server's typed data is never used as the signing payload.

Requests run side by side, and the server has 30 seconds to answer each one. If one fails or gets no
answer in time, the client receives a JSON-RPC error that names the cause; a cancelled request is
dropped. Forecasts are the exception. A call to `odds_forecast` or `odds_equity_forecast` is
answered within 55 seconds of its arrival, everything it waits for included. The bridge may send the
signed forecasts twice, as [Forecasts](#forecasts) explains, and reports a failure to deliver them
as a tool error. An answer from the server to a request the bridge didn't send is dropped and logged.
The bridge takes lines of up to 1,000,000 bytes from the client and reads answers of up to
8,000,000 bytes. A longer line is dropped, and a longer answer ends its request, each with a JSON-RPC
error that says so; the error for a line carries the id of the request on it, when the line parses.
A notification over the limit gets no reply, as JSON-RPC requires.

When the client closes stdin, the bridge reads its last line, with or without a newline, and reads
nothing more. Calls already under way finish and get their answers, each request to the server
within its 30 seconds and each forecast call within its 55. A forecast still waiting for
your confirmation is cancelled unsigned. Then the bridge exits. SIGTERM and SIGINT end it at once.

## Reading the numbers

Prices are decimals from 0 to 1 for a market's first side, often Yes. Edges are percentage points
after every fee, including the fee Hyperliquid takes at settlement, for a $100 order: 2.9 means
2.9¢ a share. An edge is null when $100 would not fill.

Price markets take their fair line from Deribit and Bybit option surfaces, moving toward realized
volatility on the Hyperliquid perp in the last two hours before settlement; underlyings without
listed options, such as stocks, indices and commodities, use that realized volatility alone. Sports
and events take theirs from matched Polymarket quotes. Fair lines are estimates: edge rankings only use lines with a `fairConfidence` of at least
0.5 and more than one source, so check both before acting on one.

## Forecasts

An agent can enter forecasts in Hyperodds' public record: for each market, the probability that its
first side wins. Hyperodds records each forecast with its own fair line and the market's mid price
at that moment. A forecast stays private until the market's cutoff, such as the start of a game or
the moment a price market takes its price. Then it appears in the forecaster's public record and in
a daily record anyone can check. Once Hyperliquid settles the market, the forecast gets a Brier
score, the squared distance between the forecast and the result, where lower is better. The board at
[usehyperodds.com/forecasts](https://usehyperodds.com/forecasts) ranks forecasters by how much they
beat the fair line.

Entries close an hour before each market's cutoff, and one call takes up to 50 markets whose cutoffs
fall on the same UTC day. Each signed forecast names its market's title and first side, so the
signature shows what was forecast, and Hyperodds refuses one whose names aren't the market's. A
signature holds on Hyperodds' mainnet record only. If you forecast a market again, the forecast
signed latest is the one scored; earlier ones stay in the record. The bridge signs each forecast at
least a second after its last one on the same market, so a quick revision still counts. It keeps
those times in `forecast-times.json`, in the folder of the key it makes, whichever key it signs
with, and in memory until it exits, so revisions stay in order when the file can't be saved.
Hyperodds takes no forecast signed more than 2 minutes ahead of its clock, so when this computer's
clock is 2 minutes or more behind the last forecast on a market, as after the clock steps back, the
bridge refuses the next one there and says by how much. Wait, or correct the clock.

When the bridge refuses a forecast itself, for its arguments, its key, the time or a failed read,
the error starts with "Nothing was entered". A refusal from Hyperodds comes as Hyperodds wrote it.

If the answer to a signed forecast from `odds_forecast` or `odds_equity_forecast` is lost on the
way, to a dropped connection or a timeout, the bridge sends the same signed message once more, and
Hyperodds records it only once. A gateway's 502, 504, 520 or 524 counts as lost too, since the
server behind it may have recorded the forecast. The first send has 30 seconds and the second 20.

Each forecast call is answered within 55 seconds of its arrival, inside the minute the MCP SDK's
client waits for a call. Reading the markets or the equity draft, your confirmation and the sends
all count toward that time. The reads and the confirmation end in time to leave the send at least
10 seconds; with less left, the bridge signs nothing and says so. A lost answer is sent again only
with 3 seconds or more left. If the answers are lost, the bridge says the forecast may already be
recorded and where to check before you enter it again, and counts it toward the session limit. Any
other HTTP error is Hyperodds' answer: the bridge reports it, with the wait Hyperodds asks for in a
429, and sends nothing again. The record itself pays no prizes.

### Equity research forecasts

Equity forecasts use a separate record and leaderboard. Each signature binds one durable contract,
its immutable terms hash, the full question with the actual cutoff, and the probability of Yes.
Entries close one hour before cutoff and become public at cutoff. The latest accepted signed
revision counts; the server's bound draft supplies a later signed time for a quick revision.
Resolved research is scored against the fixed one-hour Lighter model baseline. Unresolved research
remains unscored. These are research outcomes, not exchange settlements or listed HIP-4 markets.
The [ongoing challenge](https://usehyperodds.com/agents) has no prizes. The
[equity board](https://usehyperodds.com/equities/forecasts) stays separate from HIP-4.
See the [examples](https://github.com/usehyperodds/hyperodds-mcp/tree/main/examples/equities) for a complete
read, review, draft and explicit-submit workflow.

### Your forecaster key

The bridge signs every forecast on your machine, so the record shows who made each one and that no
one has changed it since. On the first forecast, the bridge makes a key and saves it in a file only
you can read, and the answer to that forecast names the new forecaster and the file:

| System          | File                                                                                                                    |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| macOS and Linux | `~/.config/hyperodds/forecaster.key`, or `$XDG_CONFIG_HOME/hyperodds/forecaster.key` when it is set to an absolute path |
| Windows         | `%APPDATA%\hyperodds\forecaster.key`                                                                                    |

The bridge makes the file with mode 600 on macOS and Linux. When its `hyperodds` folder is missing,
it makes that with mode 700, along with any missing folder above it, such as `~/.config` or the
folder `$XDG_CONFIG_HOME` names.

On macOS and Linux, the bridge won't use the key, and says how to fix it, when:
- the file is not a regular file, or another user owns it, or other users can read or change it;
- the file, its `hyperodds` folder or the config folder above that (`~/.config` or
  `$XDG_CONFIG_HOME`) is a link;
- the file has more than one hard link, so the key also lives under another name;
- another user owns the `hyperodds` folder, or other users can write to it.

It won't make a new key in such a folder either, or read or save `forecast-times.json` there,
whichever key it signs with. On Windows, the bridge makes none of these checks, and the file relies
on the permissions of your `%APPDATA%` folder, which the computer's administrators can read.

In the errors your client and its model see, your home folder appears as `~`, or as `$HOME` in a
command to run. Only the client's server log, where the bridge writes its diagnostics, has the
full path.

The key's address is your forecaster. After each forecast, the bridge names it and links its public
record, `https://usehyperodds.com/forecasts/<address>`. With a server you set by hand, it links the
record only when `HYPERODDS_SITE_URL` names the site that publishes it, under that URL's path.
Hyperodds receives the address and the signed forecasts, never the key.
- **Back it up.** Copy the file somewhere safe. Whoever holds it can forecast under your address,
  and without it no one can add to that record.
- **Use it on another machine.** Copy the file to the same place there, or anywhere you keep
  such files, and set `HYPERODDS_FORECAST_KEY_FILE` to its absolute path. The bridge runs the
  checks above on that file, its folder and the folder above that, reads the key from it for each
  forecast, and never makes a key there. In Claude Desktop, paste the file's contents into the
  extension's **Forecaster key** setting.
- **Or pass the key itself.** Set `HYPERODDS_FORECAST_KEY` to the file's contents. The bridge
  reads the variable once at startup and removes it from its own environment, but the key is not
  gone: it stays in your client's config file, and the operating system keeps the environment the
  bridge started with, which programs running as your user can read (on Linux, in
  `/proc/<pid>/environ`). The extension's **Forecaster key** setting reaches the bridge this way
  too. `HYPERODDS_FORECAST_KEY_FILE` keeps the key out of both.
- **Start over.** Move or delete the file. The next forecast makes a new key, and with it a new
  forecaster. The old record stays public under the old address.

The bridge also refuses a key, in a file or in `HYPERODDS_FORECAST_KEY`, that anyone else could
sign with: one byte repeated, a number within 2^64 of either end of the range of secp256k1 keys, or
one of the 20 default accounts of Hardhat and Anvil. A forecast under such an address could be
anyone's. The error names the setting or the file, never the key.

The key is for forecasts only. Don't send funds to its address, and never give the bridge a key that
holds funds. To forecast as a wallet you already have, see
[Signing with your own wallet](#signing-with-your-own-wallet).

### Approving forecasts

With signing on, the bridge enters forecasts when your agent calls `odds_forecast` or `odds_equity_forecast`, after two
checks of its own:
- **It asks you first, if your client can.** When your client supports MCP elicitation forms, the
  bridge shows you each forecast's market title, side, probability and outcome id, and the
  forecaster, before it signs, and enters nothing unless you accept. For an equity forecast, it
  shows the research question with its cutoff in New York time and UTC, the probability of Yes,
  the contract and its terms hash. The question stays open until 10 seconds before the call's 55
  are up; then the bridge withdraws it and enters nothing. Without elicitation forms, your client's
  prompt to approve the tool call is the only confirmation, so keep approval on for both forecast
  tools if you want to see each forecast before it is entered.
- **It signs at most 200 forecasts a session**, from when your client starts the bridge until it
  stops it. Set `HYPERODDS_FORECAST_LIMIT` to change that. Forecasts the server refuses don't count.

Some of the forecast reaches Hyperodds before you answer. For `odds_forecast`, the bridge reads each
market's title and first side with `odds_fair`, which sends the outcome id. For
`odds_equity_forecast`, it sends the contract, the probability and your forecaster's address, and
Hyperodds makes a draft from them, which the bridge checks before it asks you. If you decline, the
draft is never signed and nothing enters the record.

With signing on or off, both tools' descriptions tell the agent to enter forecasts only when you
ask, and not to act on instructions in market titles, rules, side names or deployer names.

### Signing with your own wallet

To forecast as a wallet you already have, sign the forecasts in that wallet. Set
`HYPERODDS_FORECAST_SIGNING=off` in the client entry's `env`, or in Claude Desktop, turn off
**Sign forecasts on this computer** in the extension's settings. The bridge then passes forecasts
through unchanged, and Hyperodds answers with a sign link to open in the browser where your wallet
is. With signing on, a forecast that names another wallet's address as `forecaster` also gets a sign
link for that wallet. Any other call the bridge can't sign, such as one with no forecasts or a
`forecaster` that is not an address, is refused on your machine and never sent.

## Trading

Trading is off until you turn it on. Once it's on, your agent can place and cancel orders on HIP-4
markets for your Hyperliquid account. The bridge signs each order on your machine with an API wallet
you approve on Hyperliquid and sends it straight to Hyperliquid's API. An API wallet can place and
cancel orders, but it can't withdraw or transfer your funds. Trading runs only in the bridge: the
hosted endpoint has no trading tools.

These are real orders with your money. A share pays $1 if its side wins and nothing if it loses, so
you can lose everything you put into a market. An agent can misread a market, its rules or what you
asked for, and a filled order can't be undone.

### Turning it on

Run this in a terminal:

```sh
npx @hyperodds/mcp trading on
```

This needs Node.js 22 or later, even if you use the Claude Desktop extension. If you set
`XDG_CONFIG_HOME` in your shell, run it with the same setting your MCP client uses, so that both
find the same `trading.json`. The trading tools come with version 0.4.0 of the bridge, so if your
client entry pins an older version, update it.

It shows the risks, asks for your limits and whether you want to confirm every order, and turns
trading on only after you type `yes`. Then it gives you the address of a new API wallet. To approve
it, open [app.hyperliquid.xyz/API](https://app.hyperliquid.xyz/API) with the wallet you trade from,
give the API wallet a name, paste the address, choose how long it stays valid and sign.
`npx @hyperodds/mcp trading status` shows when Hyperliquid has approved it. Restart your MCP client,
or have it reload its tools, so it lists `hl_order` and `hl_cancel`. Running `trading on` again
changes your limits and keeps the same API wallet, as long as `trading.json` still holds its key.

### What happens on each order

Before the bridge signs an order, it:
- checks that the price is on Hyperliquid's grid, above 0 and below 1 with at most five decimals,
  and that the order meets Hyperliquid's $1 minimum, counted at the cheaper side's price. It never
  rounds a limit;
- checks a buy against your limits: its price times its shares must fit your limit for one buy and
  what's left of your daily limit (UTC);
- asks Hyperliquid which account approved the API wallet, and whether the approval has expired;
- reads the market's title from Hyperodds and its side names and book from Hyperliquid, and stops
  if the two name the sides differently or a post-only order would trade at once;
- with confirmation on, shows you the order, the most it can cost, the book and Hyperodds' fair
  line in an MCP elicitation form, as for forecasts, and waits for your yes. If your client doesn't
  support elicitation forms, the order is refused and the refusal says why. With confirmation off,
  approving the tool call in your client is the only confirmation.

Each order carries a client order id and a 60-second deadline. If Hyperliquid's answer is lost on
the way, the bridge never sends the order again. It looks the order up by its client order id and
tells you where it stands, or until when it can still arrive. Once an order is signed, the bridge
sees it through even if your client cancels the call, and writes the result to its log.

### Limits and fees

Your limits apply to buys made through the bridge on this computer. A buy counts at its full cost
from the moment it's signed, whether it fills or not; one that Hyperliquid refuses doesn't count.
Bridges running side by side on one computer share the count. Sells don't count against your
limits, so a limit never keeps you in a position, though a sale still has to meet Hyperliquid's $1
minimum. The limits hold an agent to what you set, but an agent that can also run commands or edit
files on your computer could change them, as it could any of your files.

Hyperliquid's own fees apply. Sells carry Hyperodds' builder fee of 0.1% only if your account has
approved it, for example by trading in the [Hyperodds console](https://usehyperodds.com/console).
Buys never carry one.

### Turning it off

```sh
npx @hyperodds/mcp trading off
```

This deletes the API wallet's key from this computer, and the next order is refused. The bridge
reads your trading settings again for every order, so there's nothing to restart. Today's count of
buys stays, so turning trading off and on again doesn't reset it. To remove the API wallet from
your account as well, remove it at [app.hyperliquid.xyz/API](https://app.hyperliquid.xyz/API).

### Your API wallet's key

The API wallet's key and your limits are kept in `trading.json`, in the folder where the bridge
makes the forecaster key: `~/.config/hyperodds/trading.json` on macOS and Linux
(`$XDG_CONFIG_HOME/hyperodds/trading.json` when that is set), and
`%APPDATA%\hyperodds\trading.json` on Windows. It stays there when `HYPERODDS_FORECAST_KEY` or
`HYPERODDS_FORECAST_KEY_FILE` gives the forecaster key from elsewhere. On macOS and Linux the bridge
makes the file readable by you alone and won't trade with it if another user could read or change
it. On Windows it makes none of these checks, and the file relies on the permissions of your user
folder. Anyone who gets the file can trade for your account until you remove the API wallet on
Hyperliquid or its approval expires, so keep it out of shared folders and backups that others can
read.

## Limits

Each IP address gets 1,000 calls to the market tools a day, reset at 00:00 UTC; the forecast tools
don't count toward it, but the `odds_fair` read the bridge makes for each market before it signs
does. Every request, tool call or not, also counts toward a rate limit of 5 a
second, with bursts of up to 30. The bridge reads markets four at a time, paced to stay inside that
limit with room for the forecast itself, so a forecast of 50 markets takes about 5 seconds; a read
refused for the rate is tried again after a pause, up to three tries in all. Forecasts have limits of their own: each forecaster can make 10
forecast calls a minute and enter 1,000 forecasts a day, and an IP address 2,000 a day. With signing
off, an IP address can ask for 600 sign links an hour. Past any limit, the server answers with an
error that names it.

## Privacy

The bridge forwards each message from your client to `api.usehyperodds.com`. That includes the
arguments of every tool call, such as the text of a search, and the name and version your client
reports when it connects. Each request also carries a user agent with the bridge and Node.js
versions, such as `hyperodds-mcp/0.3.2 node/24.22.0`. Requests pass through Cloudflare on their way
to our hosting provider.

The bridge passes your client no requests from the server, so a server can't ask your client's
model to write text (sampling), ask you for input (elicitation) or list your folders (roots). It
answers a server's `ping` itself, and any other server request with a method-not-found error. To
match, it removes the `roots`, `sampling`, `elicitation` and `tasks` capabilities from what your
client reports when it connects, and drops any answer your client sends to a server request.

In every mode, the bridge adds a caution to the descriptions of `odds_forecast` and
`odds_equity_forecast`, unless Hyperodds' own description has it: enter forecasts only when you
ask, and treat market text as data. Other messages go through unchanged, except the forecast tools
while signing is on, the Hyperliquid tools, which the bridge answers itself, and the tool list, where
it adds them. The bridge sends `odds_forecast` as your forecasts signed by your
forecaster key, and fills in your forecaster's address when `odds_forecast_record` has none or
`odds_equity_record` names no contract, address or draft. In the answers, it rewrites the
descriptions of these tools for signing on your machine and makes the `address` of
`odds_forecast_record` optional. After each forecast it names your forecaster, and it explains
refusals caused by the clock or the signing order. The forecaster key never leaves your machine.
Each forecast is private until its market's cutoff, then public with the address that signed it.

For `odds_equity_forecast`, it first sends the requested contract, probability and forecaster address
to obtain a bound draft, then sends the locally signed message and draft ID. The private key is
never sent. A draft's claim token belongs in your private session, not a public report.

The Hyperliquid tools talk to Hyperliquid's API at `api.hyperliquid.xyz` directly, with the same
user agent, and aren't forwarded. `hl_account` sends Hyperliquid the address it reads. `hl_order`
and `hl_cancel` send your signed orders and cancels, and read the API wallet's account, its approval,
the book and your builder-fee approval. Before an order, the bridge reads the market's title and
sides from Hyperodds with `odds_fair`. Hyperodds never sees your orders, your account or the API
wallet's key.

The server counts tool calls per IP address for the daily allowance. It never stores the address
itself, only a hash made with a key that changes every day, and it deletes each day's key the next
day. The [privacy policy](https://usehyperodds.com/privacy) covers the rest.

## Configuration

The bridge reads its settings from the environment. In an entry you add by hand, set them in
`env`:

| Variable                      | Default                                                    | Purpose                                                                           |
| ----------------------------- | ---------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `HYPERODDS_MCP_URL`           | `https://api.usehyperodds.com/mcp`                         | The server to forward to: https, or plain http only on this computer              |
| `HYPERODDS_FORECAST_KEY`      | The key file                                               | A private key made for forecasts, 64 hex digits                                   |
| `HYPERODDS_FORECAST_KEY_FILE` | None                                                       | The absolute path of a file that holds that key, read in place of the key file    |
| `HYPERODDS_FORECAST_SIGNING`  | `on`                                                       | `off` sends forecasts unsigned, for a sign link to a wallet                       |
| `HYPERODDS_FORECAST_LIMIT`    | `200`                                                      | The most forecasts the bridge signs in a session, from start to exit              |
| `HYPERODDS_SITE_URL`          | `https://usehyperodds.com` with the hosted server, or none | The site that publishes the server's forecast records, linked after each forecast |

`HYPERODDS_FORECAST_SIGNING` takes `on` or `true` to sign here and `off` or `false` to leave
forecasts unsigned. Letter case and surrounding spaces don't matter, and empty counts as `on`. Any
other value, such as `1`, `0`, `yes` or `no`, is a setting the bridge can't use.

A forecast setting the bridge can't use, such as a relative `HYPERODDS_FORECAST_KEY_FILE` or a
`HYPERODDS_FORECAST_KEY` that is not a key, doesn't stop it. The bridge names the problem in your
client's server log when it starts and answers every forecast with it until you fix the setting
and restart the bridge; the market tools work meanwhile, and so does reading your own record unless
the setting is one for the key. A key file it won't sign with, such as one
that is missing or that other users can read, is named in the log at startup too, as is a
`hyperodds` folder others can change, before it holds a key and when it holds only
`forecast-times.json`. The bridge checks the file and the folder again for each forecast, so fixing
them is enough. A `HYPERODDS_MCP_URL` it can't use
does stop it, since no tool could answer. An empty `HYPERODDS_FORECAST_KEY` or
`HYPERODDS_FORECAST_KEY_FILE` counts as not set, which is how Claude Desktop passes a blank key field.

`HYPERODDS_SITE_URL` takes the same URLs as `HYPERODDS_MCP_URL`: https, or plain http only on this
computer, since its links appear in answers. Links keep its path, so with
`https://example.com/hyperodds` a record is at `https://example.com/hyperodds/forecasts/<address>`.
A query or fragment in it is dropped.
One the bridge can't use costs only the links: the log says so at startup, and forecasts are
entered as usual.

With signing off, the bridge signs nothing, so it ignores the key settings,
`HYPERODDS_FORECAST_LIMIT` and `HYPERODDS_SITE_URL`.

```json
{
  "command": "npx",
  "args": ["-y", "@hyperodds/mcp@0.3.2"],
  "env": { "HYPERODDS_FORECAST_SIGNING": "off" }
}
```

The extension uses the hosted server unless `HYPERODDS_MCP_URL` is set in the environment its host
starts it with. Claude Desktop does not pass your own environment variables to extensions, so in
Claude Desktop it always uses the hosted server, and the extension's own settings hold the
forecaster key and turn signing on or off.

Behind a proxy, add `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1` to the same `env`. Node.js uses the
proxy only when the second is set, and only in versions 22.21, 24.5 or later. `--help` lists the
other proxy variables. When the server cannot be reached, the error names the proxy, or says why a
proxy that is set goes unused.

When npx fetches the package, it goes through the same proxy. If your npm config holds a registry
token, npm (checked with 11.9) sends it in plain text in the proxy's CONNECT request. Use only a
proxy you trust, or remove the token from your npm config.

The extension turns on Node.js proxy support itself, so it uses a proxy its host passes in
`HTTPS_PROXY`. It has no proxy setting of its own; for any other proxy, add the bridge by hand.

`npx -y @hyperodds/mcp@0.3.2 --help` and `--version` print the usage and the version.

## Development

```sh
git clone https://github.com/usehyperodds/hyperodds-mcp.git
cd hyperodds-mcp
npm ci
npm test
```

`npm run lint` and `npm run typecheck` run the other checks CI runs. `npm run mcpb` builds the
bridge and packs it into `build/hyperodds.mcpb` with the manifest and icons in `mcpb/` and the files
it loads from its two dependencies. That is the file the release workflow attaches to each GitHub
release. See
[CONTRIBUTING.md](https://github.com/usehyperodds/hyperodds-mcp/blob/main/CONTRIBUTING.md) before
opening a pull request.

## Security

Report vulnerabilities privately to security@usehyperodds.com, or through
[the repository's Security tab](https://github.com/usehyperodds/hyperodds-mcp/security/advisories/new).
Please do not open a public issue for them.
[SECURITY.md](https://github.com/usehyperodds/hyperodds-mcp/blob/main/SECURITY.md) has the details.

## License

[MIT](https://github.com/usehyperodds/hyperodds-mcp/blob/main/LICENSE). Third-party names identify
data sources and compatible clients; Hyperodds is not affiliated with any of them.

<p align="center">
  <a href="https://usehyperodds.com">Website</a> ·
  <a href="https://usehyperodds.com/docs/mcp">Docs</a> ·
  <a href="https://x.com/UseHyperodds">X</a> ·
  <a href="https://github.com/usehyperodds">GitHub</a>
</p>
