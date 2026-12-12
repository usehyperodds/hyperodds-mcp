# Security

## Reporting a vulnerability

Please report security problems privately, not in a public issue. Either:
- use **Report a vulnerability** under this repository's
  [Security tab](https://github.com/usehyperodds/hyperodds-mcp/security/advisories/new), or
- email security@usehyperodds.com.

Include what you found, how to reproduce it and what an attacker could do with it. We aim to
reply within three working days, keep you updated while we fix it, and credit you in the advisory
unless you would rather we did not.

## Scope

- This package, `@hyperodds/mcp`, and the Claude Desktop extension built from it, `hyperodds.mcpb`,
  including how they keep the forecaster key and the API wallet's key, and what they sign.
- The hosted MCP endpoint it talks to, `https://api.usehyperodds.com/mcp`.

Report problems in the console at usehyperodds.com the same way. Issues in Hyperliquid,
Polymarket, Kalshi or other third parties belong with them.

## The forecaster key

The bridge keeps the forecaster key in `~/.config/hyperodds/forecaster.key` on macOS and Linux
(`$XDG_CONFIG_HOME/hyperodds/forecaster.key` when it is set to an absolute path), and in
`%APPDATA%\hyperodds\forecaster.key` on Windows. It makes the file with mode 600, in a folder with
mode 700. When the folder is missing, the bridge makes it and any missing folder above it, such as
`~/.config` or the folder `$XDG_CONFIG_HOME` names, each with mode 700.

On macOS and Linux, the bridge opens the file without following a link and without waiting on a
FIFO, checks the open file before it reads the key from it, and refuses the key, with the fix, when:
- the file is not a regular file, or is over 1,000 bytes;
- the file belongs to another user, or its group or other users can read or write it;
- the file, the `hyperodds` folder or the config folder above it (`~/.config` or
  `$XDG_CONFIG_HOME`) is a symbolic link;
- the file has more than one hard link;
- the `hyperodds` folder belongs to another user, or its group or other users can write to it.

It names the problem in the log at startup, and checks the file again before every forecast, so a
fixed file needs no restart. The `hyperodds` folder is checked at startup too, before the first
forecast makes a key in it and when it holds only `forecast-times.json` for a key given another way.

The folder checks run before the bridge makes a key as well, so it makes none through a link or in
a folder others control. Folders above the config folder are not checked, since system folders are
often links themselves, like `/var` on macOS and `/home` on Fedora Silverblue.

The same folder checks run before every read and save of `forecast-times.json`, the file beside the
key that holds the time of the last forecast signed on each market, whichever way the key is given.
The bridge reads that file only if it is a regular file of at most 1,000,000 bytes, opened without
following a link, and saves it under a new name that it then renames into place, so a link there is replaced,
never written through. A file it ignores, or one that is not valid JSON or holds entries that are
not times, is named in the log once and replaced on the next save. A save that fails is logged once
for each reason, and the bridge keeps the times in memory until it exits. The bridge never signs a time
more than 2 minutes ahead of this computer's clock. When the last time on a market is that far ahead
or more, it refuses forecasts there and says how far the clock is behind.

On Windows, the bridge makes none of these checks, and the key relies on the permissions of
`%APPDATA%`, which the computer's administrators can read.

`HYPERODDS_FORECAST_KEY_FILE` names a key file of your own instead, by its absolute path. The
bridge runs the same checks on that file, its folder and the folder above, and never makes a key
there: if the file is missing, it refuses to sign. The forecast times stay in the default folder.

A key set in `HYPERODDS_FORECAST_KEY` is used in place of any file. The bridge reads it once at
startup and deletes it from its own environment (`process.env`), so nothing later in the process
finds it there. That does not erase it: the key stays in the client's config, and the operating
system keeps the environment the bridge started with, which processes running as the same user,
and administrators, can read (on Linux, `/proc/<pid>/environ`). The extension passes its
**Forecaster key** setting this way. With both variables set, the bridge still starts and the market
tools work, but it refuses every forecast with "Set HYPERODDS_FORECAST_KEY or
HYPERODDS_FORECAST_KEY_FILE, not both." until one is unset and the bridge restarted. It checks the
key in `HYPERODDS_FORECAST_KEY` at startup as well, and names what is wrong with it in the log.
With signing off, it reads neither variable's key.

Whichever way the key is given, the bridge refuses one that is out of range for secp256k1, or that
anyone else could sign with: one byte repeated, a number within 2^64 of either end of the range,
such as the curve's order minus 1, or one of the 20 default accounts of Hardhat and Anvil. Its
errors name the variable or the file, never the key. A key the bridge makes is random and gets none
of these checks.

## The API wallet's key

Trading is off until the person turns it on with `npx @hyperodds/mcp trading on` in a terminal,
which requires a typed `yes`. The bridge then keeps an API wallet's key and the person's limits in
`trading.json`, in the folder where the bridge makes the forecaster key, written with mode 600 to a
temporary name, synced and moved into place. It reads the file again before every order and cancel,
without following a link, and refuses to trade when the file is not a regular file, belongs to
another user, can be read or written by its group or other users, has more than one hard link, or
names an API wallet other than its key's. The folder gets the same checks as the forecaster key's.
On Windows, as for the forecaster key, the bridge makes none of these checks. `trading on` stops at
a file that fails them, rather than keep a key others could have read or replace it unannounced.

The key can sign only what Hyperliquid lets an API wallet sign for the account that approved it:
orders and cancels, never withdrawals or transfers. The bridge signs only the order and cancel
actions it builds itself from checked arguments, never an action or typed data a server sent it.
Each order carries a 60-second deadline and is sent once, and once signed it is seen through and
logged even if the client cancels the call. Builder fee, builder address and the Hyperliquid API
origin are fixed in the bridge, not read from Hyperodds. The confirmation names the side as
Hyperliquid's market data does, with line breaks and invisible formatting removed from market text,
and the bridge refuses an order when Hyperodds names the sides differently.

The bridge enforces the limits and keeps them in the person's own files. An agent that can run
commands or edit files as that person could change them, as it could any of their files, so the
limits guard against an agent that has only the MCP tools.

## Dependency advisories

`npm audit` reports [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5),
memory exhaustion in zod before 4.6.6, for the zod 3.25.76 in this repository's lockfile. Only
development tools bring it in: `@anthropic-ai/mcpb`, which packs the Claude Desktop extension at
build time and requires zod 3, and `@modelcontextprotocol/sdk`, which the tests use. The published
package depends only on `@noble/curves` and `@noble/hashes`, and the extension carries only the
bridge and those two libraries, so zod never runs when you use either. No zod 3 release has the
fix. The lockfile moves to one once `@anthropic-ai/mcpb` accepts it.

## Supported versions

Fixes go into the latest release. The client entries in the README pin a version, so to upgrade,
change it to the newest release in the [changelog](CHANGELOG.md). An entry with
`@hyperodds/mcp@latest` instead gets the newest release each time the client starts the bridge.

An extension installed from a file does not update itself. To upgrade the Claude Desktop
extension, download `hyperodds.mcpb` from the
[latest release](https://github.com/usehyperodds/hyperodds-mcp/releases/latest) and open it. The
[README](https://github.com/usehyperodds/hyperodds-mcp#quick-start) shows how to check the file
first.
