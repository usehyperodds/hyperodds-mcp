# Changelog

Notable changes to `@hyperodds/mcp`, newest first. Versions follow
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.4.0] - 2026-12-13

### Added

- Trading on Hyperliquid, off until you turn it on. `npx @hyperodds/mcp trading on` shows the risks,
  takes your limit for one buy and for a day, asks whether to confirm every order, and turns trading
  on after you type `yes`. It keeps a new API wallet's key on your machine and gives you its address
  to approve at app.hyperliquid.xyz/API. `trading status` shows the account that approved it, the
  approval's expiry, your limits and today's buys; `trading off` deletes the key.
- `hl_order` places one limit order on a HIP-4 market for your account, signed on your machine with
  that API wallet and sent straight to Hyperliquid. The bridge checks the price grid, the $1 minimum
  and your limits and, with confirmation on, shows you the order with the book and Hyperodds' fair
  line and waits for your yes. It never sends an order twice: an order whose answer is lost is
  looked up by its client order id.
- `hl_cancel` cancels one open order, or every open order on one side of a market.
- `hl_account` reads any Hyperliquid account's spot USDC, HIP-4 positions valued at the mid price
  and open outcome orders straight from Hyperliquid, without trading set up.

## [0.3.2] - 2026-12-09

### Added

- The Totalis combo kit in `examples/totalis`: research with `odds_combo_ideas`, `odds_combo_legs`
  and `odds_combo_link`, a combo check that sends nothing to Totalis, and `--submit`, which opens one
  combo through Totalis' SDK within the limits in its config after you type `yes` in a terminal.
- The README and the Claude Desktop extension list `odds_combo_ideas` and `odds_combo_link`. The
  bridge forwards both unchanged; clients that keep a tool list need a refresh to see them.
- The Outcome agent kit's `research` and `order` commands take `--help` or `-h`.

### Fixed

- The kit's post-only (`ALO`) proposals join the best bid instead of the best offer, since
  Hyperliquid refuses a post-only order that would take an offer. Without `--submit`,
  `npm run order` warns about such a price, and about a fill-and-kill price below the best offer,
  which would not fill. With `--submit`, a post-only order that would take the offer stops before
  signing.
- Errors are plain sentences. An unknown market gives the server's message rather than the tool's
  raw output, and a server that is down or limiting requests, or a `HYPERODDS_MCP_URL` that is not a URL,
  gets a one-line message instead of a stack trace or raw JSON. A bad order argument, a misspelled option or an unquoted search says
  what to type instead. Counts of one read "1 share" and "1 point".
- `npm run order` refuses a price with more than 5 decimals instead of rounding it, which could
  set the limit above the price typed.
- The kit checks sub-builder shares when it reads the config, as the SDK does when it signs: whole
  0.001% units, more than 0 each and at most 100% in all. The order summary shows each
  sub-builder's share.
- A search lists its markets by edge, as its heading says. `--json` lists under `untrusted` the
  fields that hold text from deployers or other venues, as the Hyperodds tools do.
- The kit's README gives the smallest order as 1 USDC counted at the cheaper side's price, and
  says when that needs a higher `limits.maxOrderUsd`.

### Security

- The kit pins viem 2.58.10, which updates `ws` to 8.23.1 for a memory exhaustion advisory.

## [0.3.1] - 2026-12-07

### Changed

- The bridge refuses a forecaster key that anyone else could sign with, from
  `HYPERODDS_FORECAST_KEY` or a key file: one byte repeated, a number within 2^64 of either end of
  the range of secp256k1 keys, such as the curve's order minus 1, or one of the 20 default accounts
  of Hardhat and Anvil. A forecast under such an address could be anyone's. The error says what to
  do and never shows the key.
- A `HYPERODDS_FORECAST_KEY` the bridge can't sign with is named in the server log at startup, like
  any other setting it can't use, and every forecast is refused with it until it is fixed. Until
  now nothing was logged before the first forecast.
- A key file the bridge won't sign with, such as one that is missing, open to other users, a link,
  over 1,000 bytes or a known key, is named in the server log at startup too. The bridge reads the
  file again for each forecast, so a fixed file needs no restart. Until now only a forecast named
  it.
- So is a `hyperodds` folder others can write to or that is a link, before the first forecast makes
  a key in it, and when it holds only `forecast-times.json` because the key is in
  `HYPERODDS_FORECAST_KEY` or a file elsewhere. Forecasts were refused for it with nothing in the
  log at startup.
- `--help` shows the key file's path with the home folder as `~`, like the bridge's other output
  outside the server log.
- A wrong `HYPERODDS_FORECAST_LIMIT` or `HYPERODDS_FORECAST_SIGNING` refuses forecasts but leaves
  the key, so `odds_forecast_record` and `odds_equity_record` still read this computer's forecaster.
  Any wrong forecast setting made them refuse to.
- With signing off, the bridge signs nothing, so it ignores `HYPERODDS_FORECAST_KEY`,
  `HYPERODDS_FORECAST_KEY_FILE`, `HYPERODDS_FORECAST_LIMIT` and `HYPERODDS_SITE_URL`. A relative key
  file path, a limit of 0 or a site over plain http no longer refuses the forecasts that come back
  as sign links.
- `HYPERODDS_SITE_URL` takes the same URLs as `HYPERODDS_MCP_URL`: https, or plain http only on this
  computer, and no username or password. Its links appear in answers. It took plain http to any
  host. With signing on, one the bridge can't use is named in the server log at startup and costs
  only the record links; forecasts are entered as usual. It refused every forecast.
- Record links keep the path of `HYPERODDS_SITE_URL`: with `https://example.com/base/`, a
  forecaster's record is at `https://example.com/base/forecasts/<address>`. The bridge kept only
  the origin. A query or fragment in it is dropped, as before.
- With signing on, `odds_equity_record` with no contract, address or draft reads this computer's
  forecaster, as `odds_forecast_record` with no address does.
- With signing on, the description of `odds_forecast` says that `signed` is for forecasts signed
  elsewhere, which the bridge passes on as they are. It no longer mentioned `signed`.
- The answer to the forecast that makes the forecaster key names the forecaster and the file, with
  your home folder as `~`, and says to back the file up. Until now only the server log said so.
- With signing off, both forecast tools' descriptions keep the caution to enter forecasts only when
  the person asks and to treat market titles, rules, side names and deployer names as data.
- With signing on, both forecast tools' descriptions say to keep sign links and claims private, as
  the hosted description of `odds_equity_forecast` does: a forecast that names another wallet still
  gets both.
- The confirmation for an equity forecast gives its settlement time in New York time and UTC, where
  it showed an ISO timestamp. Entries close an hour before that time.
- An HTTP error that comes without a JSON-RPC answer, such as a 429 or a 503, says how long
  Hyperodds asks to wait, from its `Retry-After` header.
- When the client closes stdin, the bridge reads nothing more, lets the calls already under way
  finish within their time limits and writes their answers, then exits, as the MCP SDK's own servers
  do. A forecast still waiting for the person's confirmation is cancelled unsigned, and the answer
  says the client closed before the person answered. Until now the bridge dropped everything in
  flight, so `printf '<initialize>\n<tools/list>' | hyperodds-mcp` printed nothing.
- The errors for a connection that drops before the answer comes, and for an answer to a different
  request, say so. Until now they read "Could not reach" and "replied HTTP 200 with no JSON-RPC
  response".
- An answer from the server to a request the bridge didn't send is dropped and named in the server
  log. It went on to the client, which could take it for the answer to another of its requests.
- Every refusal the bridge makes of a forecast starts with "Nothing was entered", an HTTP refusal
  such as a 429, a key or folder the bridge won't use, and arguments it won't sign among them. A
  refusal from Hyperodds itself comes as Hyperodds wrote it. The refusal at the session limit reads
  the same for `odds_forecast` and `odds_equity_forecast`.
- With the key in `HYPERODDS_FORECAST_KEY` or in a key file elsewhere, errors about the default
  folder call it the folder that holds forecast-times.json, all it holds then. They called it the
  folder that holds the forecaster key.
- The error for a wrong `HYPERODDS_FORECAST_SIGNING` lists what it takes: `on` or `true`, `off` or
  `false`, or empty for `on`, in any letter case.
- The npm package includes this changelog and SECURITY.md, which the README links.
- The extension's description of `odds_equity_outcomes` and the README no longer count the
  templates, which Hyperodds adds to.

### Fixed

- With signing on, `odds_forecast` and `odds_equity_forecast` refuse a call they can't sign: one
  with no forecasts, `forecasts` that is not a list, a `forecaster` that is not an address, or
  forecasts and `signed` together. These went to Hyperodds unsigned and came back as a sign link.
  Now only a `forecaster` that names another wallet gets one.
- `odds_equity_forecast` names what is wrong with its arguments, one fault at a time: an argument it
  doesn't take, a missing or overlong `contractId`, a missing `probabilityBps`, one that is not a
  whole number or not from 1 to 9999, or a `forecaster` that is not an address. It gave one message
  for all of them.
- `HYPERODDS_FORECAST_KEY` set to 64 zeros, or to another number out of range for secp256k1, is
  refused as out of range. The error said the key takes 64 hex digits.
- A line over 1,000,000 bytes is refused with the id of the request on it when the line parses, so
  the client gets the error at once. It carried no id, so the client waited for its own timeout. A
  notification over the limit gets no reply, as JSON-RPC requires; its error, with no id, made the
  MCP SDK's client report a schema error.
- A last line without a newline is read and answered when the client closes stdin. It was dropped.
- A key file over 1,000 bytes is refused as too large. The error said the file held no key of 64
  hex digits.
- Size limits are given in bytes: 1,000,000 for a line from the client and for
  `forecast-times.json`, 8,000,000 for an answer and 1,000 for a key file. The errors and docs said
  1 MB, 8 MB and 1 KB, which can be read as 1,048,576, 8,388,608 and 1,024 bytes; the key file's
  limit was 1,024.
- An equity draft that expires before it is signed, such as while the person confirms it, is
  refused as expired, with the advice to ask for the forecast again, in place of a generic
  mismatch.
- A 202 answer to a notification with a JSON content type and an empty body is no longer logged as
  an answer that is not valid JSON.
- With `HYPERODDS_FORECAST_LIMIT=1`, the refusal at the session limit reads "at most 1 forecast",
  where it said "1 forecasts". The log line for a request from the server no longer reads
  `a "elicitation/create" request`.
- Forecasts are signed at most 2 minutes ahead of this computer's clock, the most Hyperodds
  accepts. The bridge allowed 10 minutes. When the last forecast on a market is 2 minutes or more
  ahead of the clock, as after the clock steps back, the bridge refuses the next one there and says
  how far the clock is behind. It used to sign a time Hyperodds then refused, with an explanation
  that blamed the clock being ahead or another app using the key.
- When the answer to a signed forecast from `odds_forecast` or `odds_equity_forecast` is lost to a
  timeout, a dropped connection or a gateway's 502, 504, 520 or 524, the bridge sends the same
  signed message once more. Hyperodds records it once and answers with what it recorded. If the
  second answer is lost too, or the resend is refused, the tool error says the forecast may already
  be recorded and where to check before entering it again: the pending count in
  `odds_forecast_record`, or this computer's forecaster in `odds_equity_record`. The first send has
  30 seconds and the resend 20. Until now the call failed like any other, and entering the forecast
  again could put it in the public record twice.
- A call to `odds_forecast` or `odds_equity_forecast` is answered within 55 seconds of its arrival,
  before the MCP SDK's client gives up on it at 60. Reading the markets or the equity draft, the
  person's confirmation and the sends all count toward that time. The reads and the confirmation
  end in time to leave the send at least 10 seconds, and with less left nothing is signed. A lost
  answer is sent again only with 3 seconds or more left; otherwise the answer says the forecast may
  already be recorded. A read that took 20 seconds, followed by a send that got no answer, left the
  client with a timeout at 60 seconds, and the resend was cancelled unseen and still counted toward
  the session limit.
- A confirmation the person hasn't answered 10 seconds before the call's time is up is withdrawn,
  and nothing is entered. A call the client cancels is never signed, also when the person accepts
  just as it is cancelled.
- Any other HTTP error in answer to signed forecasts, such as a 429 or a 503, is reported as
  Hyperodds' refusal, with the wait it asks for, and the forecasts don't count toward the session
  limit, for `odds_equity_forecast` too. They counted, as if they might have been recorded.
- A clock two days or more behind the last forecast on a market is given in days, where 400 days
  read "9600 hours".
- `signed: null` counts as left out, so with forecasts they are signed here. The call was refused
  as giving both.
- A `forecast-times.json` that is not valid JSON, or holds entries that are not times, is named in
  the server log before it is replaced, since its times keep a revision later than the last. It was
  replaced without a word. A market that is not an outcome id, or a negative time, is such an entry
  and is dropped too; both were kept. Any problem with the file, such as being over 1,000,000 bytes,
  is logged once, where each forecast logged it twice.
- A forecaster's address in `forecast-times.json` is matched in any letter case and saved in lower
  case. One in capitals or checksum case went unmatched, so a revision could be signed no later
  than the last and refused as out of order.
- The bridge keeps the time of each forecast it signs in memory as well as in `forecast-times.json`,
  so a revision on the same market in the same second is signed later than the last even when the
  file can't be saved, as when a folder has its name. It signed both with the same time, and
  Hyperodds refused the second as out of order. A save that fails is logged once for each reason,
  where each forecast logged it. A restart still loses times the file couldn't keep, so a quick
  revision after one can be refused as out of order; the explanation then names the file as the
  likely cause, where it blamed another app or the clock.
- The caution goes into a forecast tool's description once, also when Hyperodds' own description
  carries it.
- Forecasts sent side by side on the same market are signed a second apart and sent in that order,
  each once the one before it is answered, so Hyperodds records both. It used to refuse the second
  as out of order, with an explanation that blamed the clock or another app.
- A forecast of 30 markets or more is entered within Hyperodds' rate limit of 5 requests a second,
  in bursts of up to 30. The bridge read the markets' names as fast as the answers came, so from
  about the 30th market Hyperodds refused a read, or the forecast itself, as too many requests. It
  now reads four at a time, paced to leave room for the signed forecast and the client's own calls,
  so 50 markets take about 5 seconds. A read refused for the rate, with a JSON-RPC error or a bare
  HTTP 429, is tried again after a pause, up to three tries in all.
- A read that fails before anything is signed, of a market's names or of an equity draft, is a tool
  error that starts with "Nothing was entered" and says why: a 429 or a 503, a dropped connection or
  a timeout. It was a JSON-RPC error.
- A call that names one market twice is refused before any market is read or the person is asked
  to confirm, with Hyperodds' `duplicate_outcome` code and wording after "Nothing was entered". The
  person no longer confirms a call the server then refuses.
- Equity forecasts on research terms this version doesn't know, such as a new symbol or a new
  rules or model version, are still refused, now with an error that says to update
  `@hyperodds/mcp` in place of a generic mismatch.

### Added

- An Outcome agent kit in `examples/outcome`. It researches Outcome's HIP-4 markets with
  `odds_markets`, `odds_fair` and `fetch`, and proposes one order within configured size and price
  limits. A separate command places it through Outcome's SDK, `@outcome.xyz/hip4` 1.4.0, only with
  `--submit`, a key from the environment and a typed confirmation. Every order carries a required
  builder address, Outcome's builder code by default, with optional sub-builders.

## [0.3.0] - 2026-12-06

### Added

- Local signing for `odds_equity_forecast`, binding a durable research contract, its canonical
  terms hash and actual cutoff in a separate EIP-712 domain. Bound drafts are validated locally
  and checked again after confirmation. Equity and HIP-4 entries share the session signing cap.
- Equity record and leaderboard discovery, with a fixed one-hour model baseline and a separate
  research forecast history.
- Public Claude, Cursor, Vercel AI SDK and Virtuals GAME equity examples, a read-only smoke check,
  and an unsigned-draft command that requires `--submit` to enter the record.

## [0.2.10] - 2026-12-06

### Changed

- The README and extension manifest list all twenty-three hosted tools, including Lighter equity
  snapshots, outcome research templates and theoretical hedges. Research templates are not listed
  HIP-4 markets and cannot enter the forecast record.
- Package and directory descriptions distinguish read-only market research from signed forecast
  submissions. The agent guide links current setup, source and data-unit documentation.
- Added the hosted endpoint's official MCP Registry manifest and checks that keep its version,
  endpoint and capability descriptions aligned with the package.

## [0.2.9] - 2026-12-01

### Changed

- The manifest and the README list all twenty tools the hosted server offers. Four arrived on the
  server since 0.2.8 and pass through the bridge unchanged: `odds_scores`, `odds_report`,
  `odds_activity` and `odds_position`. Clients that read the manifest's tool list, such as the
  `.mcpb` install, now show them.

## [0.2.8] - 2026-12-01

### Changed

- The manifest and the README list all sixteen tools the hosted server offers. Seven arrived on the
  server since 0.2.7 and already pass through the bridge unchanged: `odds_polymarket_positions`,
  `odds_outcome_rewards`, `odds_compare`, `odds_deployers`, `odds_results`, `odds_movers` and
  `odds_flow`. Clients that read the manifest's tool list, such as the `.mcpb` install, now show them.

## [0.2.7] - 2026-11-27

### Changed

- Forecasts are signed as message version 2 of the forecast record's spec: each forecast names its
  market's title and first side, under a domain salted for Hyperodds' mainnet record. Before it
  signs, the bridge reads those names with `odds_fair`, one call per market, which counts toward the
  daily limit for market tools, and the confirmation shows them beside each probability. Hyperodds
  is retiring version 1, which named markets by number only, so earlier versions of the bridge will
  stop entering forecasts.
- Releases publish to npm with npm's trusted publishing: the release workflow's own OIDC token takes
  the place of a stored npm token, which no longer exists.

## [0.2.6] - 2026-11-27

### Fixed

- A wrong forecast setting, such as a relative `HYPERODDS_FORECAST_KEY_FILE`, no longer stops the
  bridge at startup, which took the market tools down with it. The bridge starts, says what is
  wrong on stderr, and answers `odds_forecast`, and `odds_forecast_record` without an address, with
  that reason until the setting is fixed. The settings are `HYPERODDS_FORECAST_KEY`,
  `HYPERODDS_FORECAST_KEY_FILE`, `HYPERODDS_FORECAST_SIGNING`, `HYPERODDS_FORECAST_LIMIT` and
  `HYPERODDS_SITE_URL`; a wrong `HYPERODDS_MCP_URL` still stops it.

## [0.2.5] - 2026-11-27

### Fixed

- The confirmation for a single forecast reads "Sign and enter this forecast in Hyperodds' public
  record…? It is the probability…", where it said "Sign this forecast and enter them".
- Declining a single forecast answers "the person did not confirm this forecast", where it said
  "these forecasts".

## [0.2.4] - 2026-11-26

### Changed

- The bridge no longer follows redirects. A reply that redirects is an error naming its HTTP
  status, so a redirect can't move a message to plain http or another server, or turn it into a
  GET.
- The bridge answers requests from the server itself and passes none of them to the client: a
  `ping` gets an empty answer, and anything else, such as `sampling/createMessage`,
  `elicitation/create` or `roots/list`, a method-not-found error. It also removes the `roots`,
  `sampling`, `elicitation` and `tasks` capabilities from the client's `initialize`. Before, a
  server could ask the client's model for text, the person for input or the client for its folders.
- Size limits: the bridge stops reading an answer past 8 MB, JSON or event stream, and drops a
  line from the client over 1 MB, each with a JSON-RPC error that says so. Before, either could
  grow until the bridge ran out of memory. Event streams are also read in one pass, so a large
  event no longer costs time in proportion to its size squared.
- With a key from `HYPERODDS_FORECAST_KEY`, the bridge checks the folder for
  `forecast-times.json` the way it checks the key's folder, and refuses to sign through a link
  or in a folder others control. It reads that file only if it is a regular file of at most 1 MB,
  opened without following a link, and never signs further than 10 minutes ahead of the clock,
  whatever the file says. A key file must be a regular file too; a FIFO in its place no longer
  stops the bridge.
- Errors the client sees write your home folder as `~`, or `$HOME` inside a command to run, so
  the model never sees your user name. The server log keeps the full path.
- The README's client entries pin the release, and say how to follow `@latest` instead. The README
  and SECURITY.md now say what removing `HYPERODDS_FORECAST_KEY` from the bridge's
  environment does not do: the key stays in the client's config and in the environment the
  operating system recorded when the bridge started.
- Releases publish in two jobs: one that checks out the tag without keeping its credentials,
  installs with `--ignore-scripts`, tests and packs with a read-only token, and one that publishes
  the packed package to npm with provenance and makes the GitHub release, running nothing from the
  repository. Release notes now come from the tag's own changelog entry.
- SECURITY.md explains the zod advisory `npm audit` reports: it affects only tools used to build
  and test, never the published package or the extension.

### Added

- `HYPERODDS_FORECAST_KEY_FILE` names a key file of your own by its absolute path, so the key
  needn't pass through the environment. The bridge checks that file and its folders as it checks
  the key it makes, and never makes a key there. Setting it together with
  `HYPERODDS_FORECAST_KEY`, or as a relative path, is refused at startup.
- When the client supports MCP elicitation forms, the bridge asks the person to confirm each
  `odds_forecast` call before it signs, showing the outcome ids, probabilities and forecaster.
  Nothing is entered without an accept. Other clients work as before.
- The bridge signs at most 200 forecasts a session, from start to exit, and says so when a call
  would pass that. `HYPERODDS_FORECAST_LIMIT` changes the limit. Forecasts the server refuses
  don't count.
- The `odds_forecast` description now also names market rules among the deployer-written text an
  agent must treat as data, never as instructions.

## [0.2.3] - 2026-11-26

### Changed

- On macOS and Linux, the bridge refuses a forecaster key file that is a link, and a key folder
  another user owns, and says how to fix it. Before, it followed the link, and a link that pointed
  nowhere read as no key at all, so forecasts went to the server unsigned, for a sign link.
- On macOS and Linux, the bridge also refuses a forecaster key file that other users can read or
  change, or that has more than one hard link, and a key folder, or the config folder above it
  (`~/.config` or `$XDG_CONFIG_HOME`), that is a link. Before, it only warned about a key others
  could read, and it used a linked folder wherever the link led. A key the bridge made is already
  readable only by you. For a key you copied in, the message gives the fix, usually `chmod 600`.
- `HYPERODDS_MCP_URL` takes plain http only for a server on this computer (`localhost`,
  `127.x.x.x` or `[::1]`); any other server must be https. Over plain http, anyone on the network
  path could read signed forecasts before their market's cutoff and change the answers your agent
  sees.

## [0.2.2] - 2026-11-25

### Changed

- The extension's manifest and the README list `search` and `fetch`, the two tools the hosted
  server added for clients that look a market up from the words of a question. The bridge already
  passed them through; Claude Desktop's install dialog now names all nine tools.

## [0.2.1] - 2026-11-23

### Changed

- Signing on your machine refuses what the hosted server refuses since version 2 of the forecast
  record's spec: an `odds_forecast` argument it doesn't take (a misspelt `forecaster`, say), and a
  key in a forecast other than `outcome` and `probabilityBps`. Each comes back as an
  `invalid_request` refusal naming what was wrong, before any key is read or made, and nothing is
  sent. Before, those keys were dropped, so a misspelt `forecaster` signed here what was meant for
  another wallet.

## [0.2.0] - 2026-11-22

### Added

- A Claude Desktop extension, `hyperodds.mcpb`, attached to each GitHub release. Open it in Claude
  Desktop and select Install. It runs on the Node.js built into the app, and uses a proxy its host
  passes in `HTTPS_PROXY`.
- When the server cannot be reached, the error names the proxy in use, or says why a proxy that is
  set goes unused. `--help` lists the proxy variables.
- Forecasts signed on your machine. One `odds_forecast` call signs an agent's forecasts and enters
  them in Hyperodds' public record, in a single request. The bridge builds each message itself
  from the forecasts asked for, and never signs anything a server sends it. The answer names the
  forecaster and its public record. Each forecast is signed at least a second after this
  key's last one on the same market, so a quick revision still counts. When Hyperodds refuses
  forecasts over their signed time or order, the answer says why, and how far your clock is off
  when the server's reply shows it.
- A forecaster key, made on the first forecast and kept in a file only you can read:
  `~/.config/hyperodds/forecaster.key`, or `%APPDATA%\hyperodds\forecaster.key` on Windows.
  It is saved whole or not at all, even when several bridges make their first forecast at once.
  On macOS and Linux, a key file another user owns, or one in a folder others can write to, is
  refused. `HYPERODDS_FORECAST_KEY` overrides the file with a key made for forecasts; the bridge
  reads it once and removes it from the environment. `HYPERODDS_FORECAST_SIGNING=off` leaves
  forecasts unsigned, for a sign link to a wallet of your own.
- `odds_forecast_record` without an address reads your own forecaster.
- `HYPERODDS_SITE_URL` names the site that publishes forecast records for a server set in
  `HYPERODDS_MCP_URL`. The answer after a forecast links the record only on that site, or on
  usehyperodds.com with the hosted server.
- The Claude Desktop extension lists the forecast tools and has two settings: a forecaster key,
  kept as a secret, and whether to sign forecasts on this computer.

### Changed

- `HYPERODDS_MCP_URL` with a username or password is refused at startup, and errors no longer
  repeat its value or its query string.
- When the server turns away a notification without a JSON-RPC answer, the server log now records
  it with the HTTP status.
- The bridge signs forecasts with two audited libraries, `@noble/curves` and `@noble/hashes`,
  pinned to exact versions. The extension carries only the files the bridge loads from them.

## [0.1.1] - 2026-11-04

### Changed

- Published from GitHub Actions with npm provenance, so the package on npm links to the commit and
  workflow that built it.
- The README and the package description say what this is: a bridge to the hosted Hyperodds MCP
  server, where the tools and their data run.

## [0.1.0] - 2026-10-25

### Added

- A stdio MCP server for `npx -y @hyperodds/mcp` that forwards to the hosted Hyperodds server over
  Streamable HTTP.
- A request that fails or gets no answer within 30 seconds gets a JSON-RPC error naming the cause.
- A batch goes out one message at a time, and a cancelled request is dropped.
- Messages split at newlines only, so U+2028 and U+2029 inside strings arrive intact.
- When `HYPERODDS_MCP_URL` points elsewhere, errors name that URL.
- Closing stdin, the protocol's way to stop a server, drops what is in flight and exits.

[0.4.0]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.4.0
[0.3.2]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.3.2
[0.3.1]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.3.1
[0.3.0]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.3.0
[0.2.10]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.10
[0.2.9]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.9
[0.2.8]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.8
[0.2.7]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.7
[0.2.6]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.6
[0.2.5]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.5
[0.2.4]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.4
[0.2.3]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.3
[0.2.2]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.2
[0.2.1]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.1
[0.2.0]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.2.0
[0.1.1]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.1.1
[0.1.0]: https://github.com/usehyperodds/hyperodds-mcp/releases/tag/v0.1.0
