/**
 * This computer's forecaster key: HYPERODDS_FORECAST_KEY when set, else the file
 * HYPERODDS_FORECAST_KEY_FILE names, else a file in the user's config directory, made on the first
 * forecast. The key goes nowhere but that file and the signatures.
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { keccak_256 } from "@noble/hashes/sha3.js";
import { bytesToHex, hexToBytes } from "@noble/hashes/utils.js";

export interface Signer {
  /** Lowercase, as the record writes it. */
  readonly address: string;
  /** Signs a 32-byte digest: 65 bytes, r ‖ s ‖ v with v 27 or 28, as 0x hex. */
  sign(digest: Uint8Array): string;
  /** Set only when this call made the key: where it went, and why to back it up. */
  readonly made?: string;
}

export interface KeySource {
  /** HYPERODDS_FORECAST_KEY; empty counts as unset. */
  env?: string;
  /** HYPERODDS_FORECAST_KEY_FILE: a key file of the person's own, checked like `path` but never made. */
  file?: string;
  /** Where the bridge keeps the key it makes. The forecast times live beside it, whatever the key. */
  path: string;
  log: (line: string) => void;
}

/** XDG_CONFIG_HOME, %APPDATA% on Windows, else ~/.config; then hyperodds/forecaster.key. */
export function keyPath(env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  const xdg = env.XDG_CONFIG_HOME;
  let base = join(homedir(), ".config");
  if (xdg && isAbsolute(xdg)) base = xdg;
  else if (platform === "win32") base = env.APPDATA || join(homedir(), "AppData", "Roaming");
  return join(base, "hyperodds", "forecaster.key");
}

/** HYPERODDS_FORECAST_KEY, taken out of the environment so nothing later in the process finds it there. */
export function takeKey(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const key = env.HYPERODDS_FORECAST_KEY;
  delete env.HYPERODDS_FORECAST_KEY;
  return key;
}

/** The last words of every refusal caused by a setting, which the bridge reads only at startup. */
export const FIX_SETTING = "Fix it in your MCP client's settings for this server, then restart the bridge.";

export const errno = (error: unknown) => (error as NodeJS.ErrnoException)?.code ?? "unknown error";
// Windows has no owner and mode bits to check; the key relies on the permissions of %APPDATA%.
const posix = process.platform !== "win32";

/** How to fix each refusal: for the key the bridge makes, and for one HYPERODDS_FORECAST_KEY_FILE names. */
const MADE = {
  configLink: "Set XDG_CONFIG_HOME to a folder of your own that is not a link.",
  folderLink:
    "Move the folder it points to into its place, or move the link aside to make a new key on the next forecast.",
  folderOwner: "Set XDG_CONFIG_HOME to a folder of your own.",
  fileLink: "Put the key file there, or move the link aside to make a new key on the next forecast.",
  notFile: "Move it aside to make a new key on the next forecast.",
  fileOwner: "Move it aside, and the next forecast makes a key of your own.",
  hardLink: "Replace it with a copy of its own, or move it aside to make a new key on the next forecast.",
  notKey: "Move it aside to make a new one on the next forecast.",
  tooLarge: "Move it aside to make a new one on the next forecast.",
  outOfRange: "Move it aside to make a new one on the next forecast.",
  known: "Move it aside to make a new one on the next forecast.",
};
type Fixes = typeof MADE;

/** The same for the default folder when it holds only forecast-times.json or trading.json. */
const TIMES: Fixes = {
  ...MADE,
  folderLink: "Move the folder it points to into its place, or move the link aside.",
};
const REAL_PATH = "Set HYPERODDS_FORECAST_KEY_FILE to the key's real path instead.";
const NAMED: typeof MADE = {
  configLink: REAL_PATH,
  folderLink: REAL_PATH,
  folderOwner: "Keep the key in a folder of your own.",
  fileLink: REAL_PATH,
  notFile: "Set HYPERODDS_FORECAST_KEY_FILE to the key file itself.",
  fileOwner: "Use a key file of your own.",
  hardLink: "Replace it with a copy of its own.",
  notKey: "A key file holds 64 hex digits, with or without 0x.",
  tooLarge: "A key file holds 64 hex digits, with or without 0x.",
  outOfRange: "Read as a number, a key is above zero and below the order of the secp256k1 curve.",
  known: "Put a key of your own in it.",
};

/**
 * What a checked folder holds, as its errors name it: the forecaster key; only forecast-times.json,
 * when the key is given some other way; or trading.json.
 */
export type Holds = "key" | "times" | "trading";
const HELD = {
  key: { folder: "the folder that holds the forecaster key", parent: "the forecaster key's folder" },
  times: { folder: "the folder that holds forecast-times.json", parent: "the folder of forecast-times.json" },
  trading: { folder: "the folder that holds trading.json", parent: "the folder of trading.json" },
};

/** Whoever can change a link on the way to the key could choose the key the bridge signs with. */
function checkLinks(dir: string, fix: Fixes = MADE, holds: Holds = "key"): void {
  if (!posix) return;
  // Nothing above the config folder: links there are often the system's, like /var on macOS.
  const base = dirname(dir);
  if (lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(
      `${base}, which holds ${HELD[holds].parent}, is a link, so the bridge won't use it. ${fix.configLink}`,
    );
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink())
    throw new Error(
      `${dir}, ${HELD[holds].folder}, is a link, so the bridge won't use it. ${fix.folderLink}`,
    );
}

/** Anyone who owns or can write to the key's folder could put a key of their own in its place. */
export function checkFolder(dir: string, fixes?: Fixes, holds: Holds = "key"): void {
  if (!posix) return;
  const fix = fixes ?? (holds === "key" ? MADE : TIMES);
  checkLinks(dir, fix, holds);
  const stat = statSync(dir);
  if (stat.uid !== process.getuid?.())
    throw new Error(
      `${dir}, ${HELD[holds].folder}, belongs to another user of this computer, so the bridge won't use it. ${fix.folderOwner}`,
    );
  if ((stat.mode & 0o022) !== 0)
    throw new Error(
      `Other users of this computer can write to ${dir}, ${HELD[holds].folder}, so the bridge won't use it. Run: chmod go-w "${dir}"`,
    );
}

/** Makes the folder for the key, the forecast times or trading.json if it is missing, then checks it. */
export function prepareFolder(dir: string, holds: Holds = "key"): void {
  const fix = holds === "key" ? MADE : TIMES;
  const what = { key: "the forecaster key", times: "forecast-times.json", trading: "trading.json" }[holds];
  // Before mkdir, which follows links.
  checkLinks(dir, fix, holds);
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } catch (error) {
    throw new Error(`Could not make ${dir}, the folder for ${what} (${errno(error)}).`);
  }
  // Again, for a link put in place while mkdir ran.
  checkFolder(dir, fix, holds);
}

// A link would let whoever can change it choose the key, and a dangling one would read as no key
// at all, so forecasts would go out unsigned. Without O_NONBLOCK, opening a FIFO would wait for a
// writer that may never come.
export const READ = posix ? constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK : "r";
// A key is saved under a name starting with this, then linked into place.
const TEMP = ".forecaster.key.";
const nap = new Int32Array(new SharedArrayBuffer(4));

/** Another bridge is still saving this key: the temp name it wrote it under leads to the same file. */
function saving(dir: string, ino: number): boolean {
  return readdirSync(dir).some(
    (name) => name.startsWith(TEMP) && lstatSync(join(dir, name), { throwIfNoEntry: false })?.ino === ino,
  );
}

/** Checked on the open file, so the file checked is the file read. */
function checkFile(path: string, fd: number, fix: Fixes): void {
  if (!posix) return;
  const stat = fstatSync(fd);
  if (!stat.isFile()) throw new Error(`${path} is not a file, so the bridge won't use it. ${fix.notFile}`);
  if (stat.uid !== process.getuid?.())
    throw new Error(
      `The forecaster key at ${path} belongs to another user of this computer, so the bridge won't sign with it. ${fix.fileOwner}`,
    );
  if ((stat.mode & 0o066) !== 0)
    throw new Error(
      `Other users of this computer can read or change ${path}, the forecaster key, so the bridge won't sign with it. Run: chmod 600 "${path}"`,
    );
  if (stat.nlink === 1) return;
  // A bridge saving a new key links it into place, then removes its temp name, so a key read in
  // between has two links. Wait that out, a second at most, and nothing else.
  for (let tries = 0; tries < 200 && saving(dirname(path), stat.ino); tries++) Atomics.wait(nap, 0, 0, 5);
  if (fstatSync(fd).nlink > 1)
    throw new Error(
      `${path} is a hard link: the forecaster key in it also lives under another name on this computer, so the bridge won't sign with it. ${fix.hardLink}`,
    );
}

/**
 * Hardhat's and Anvil's 20 default accounts, 0 to 19, from the mnemonic "test test test test test
 * test test test test test test junk", as `cast wallet address --mnemonic-index` derives them.
 */
const DEV_ACCOUNTS: ReadonlySet<string> = new Set([
  "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266",
  "0x70997970c51812dc3a010c7d01b50e0d17dc79c8",
  "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc",
  "0x90f79bf6eb2c4f870365e785982e1f101e93b906",
  "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65",
  "0x9965507d1a55bcc2695c58ba16fb37d819b0a4dc",
  "0x976ea74026e726554db657fa54763abd0c3a0aa9",
  "0x14dc79964da2c08b23698b3d3cc7ca32193d9955",
  "0x23618e81e3f5cdf7f54c3d65f7fbc0abf5b21e8f",
  "0xa0ee7a142d267c1f36714e4a8f75612f20a79720",
  "0xbcd4042de499d14e55001ccbb24a551f3b954096",
  "0x71be63f3384f5fb98995898a86b02fb2426c5788",
  "0xfabb0ac9d68b0b445fb7357272ff202c5651694a",
  "0x1cbd3b2770909d4e10f157cabc84c7264073c9ec",
  "0xdf3e18d64bc6a983f673ab319ccae4f1a57c7097",
  "0xcd3b766ccdd6ae721141f452c550ca635964ce71",
  "0x2546bcd3c84621e976d8185a91a922ae77ecec30",
  "0xbda5747bfd65f08deb54cb465eb87d40e51b197e",
  "0xdd2fd4581271e230360230f9337d5c0430bf44c0",
  "0x8626f6940e2eb28930efb4cef49b2d1f2c9c1199",
]);

type Unusable = "notKey" | "outOfRange" | "known";

/** Within this of either end of secp256k1's range, a key is as easy to find as a small number. */
const GUESSABLE = 1n << 64n;
const ORDER = secp256k1.Point.CURVE().n;

function parse(text: string): Signer | Unusable {
  const hex = text.trim().replace(/^0x/i, "");
  if (!/^[0-9a-f]{64}$/i.test(hex)) return "notKey";
  const key = hexToBytes(hex);
  if (!secp256k1.utils.isValidSecretKey(key)) return "outOfRange";
  // Anyone can sign with these, so what is forecast under their address could be anyone's: one
  // byte repeated, a number at either end of the range, such as n - 1, or a development account.
  const k = BigInt(`0x${hex}`);
  if (key.every((b) => b === key[0]) || k < GUESSABLE || ORDER - k < GUESSABLE) return "known";
  const found = signer(key);
  return DEV_ACCOUNTS.has(found.address) ? "known" : found;
}

/** What is wrong with the key in HYPERODDS_FORECAST_KEY; never what it is. */
const ENV_KEY: Record<Unusable, string> = {
  notKey: "HYPERODDS_FORECAST_KEY is not a private key: it takes 64 hex digits, with or without 0x.",
  outOfRange:
    "HYPERODDS_FORECAST_KEY is out of range for a private key: read as a number, a key is above zero and below the order of the secp256k1 curve.",
  known:
    "HYPERODDS_FORECAST_KEY is a publicly known key, such as a test account's, so anyone could forecast under its address. Use a key of your own, or unset the variable to use the key the bridge makes.",
};

/** The same for a key file, after its path. */
const FILE_KEY: Record<Unusable | "tooLarge", string> = {
  notKey: "does not hold a forecaster key.",
  tooLarge: "is over 1,000 bytes, too large to hold a forecaster key.",
  outOfRange: "holds a number out of range for a private key, so the bridge won't sign with it.",
  known:
    "holds a publicly known key, such as a test account's, so anyone could forecast under its address, and the bridge won't sign with it.",
};

/** Signs with any key; the checks are for keys a person gives the bridge, in openKey. */
export function signer(key: Uint8Array): Signer {
  const publicKey = secp256k1.getPublicKey(key, false);
  return {
    address: `0x${bytesToHex(keccak_256(publicKey.subarray(1)).subarray(12))}`,
    sign(digest) {
      const sig = secp256k1.sign(digest, key, { prehash: false, format: "recovered" });
      return `0x${bytesToHex(sig.subarray(1))}${(27 + sig[0]!).toString(16)}`;
    },
  };
}

/** What is wrong with the key in HYPERODDS_FORECAST_KEY, if anything, checked at startup. */
export function envKeyProblem(env: string): string | undefined {
  const key = parse(env);
  return typeof key === "string" ? ENV_KEY[key] : undefined;
}

/**
 * Why the bridge can't sign with this key, if it can't, found without making one: for the log at
 * startup, since a key file is checked again before every forecast. The default folder counts too,
 * which every forecast checks, empty or not, and whichever key it signs with.
 */
export function keyProblem(source: KeySource): string | undefined {
  const holds: Holds = source.env || source.file ? "times" : "key";
  const dir = dirname(source.path);
  try {
    openKey(source, false);
    const fix = holds === "key" ? MADE : TIMES;
    if (existsSync(dir)) checkFolder(dir, fix, holds);
    else checkLinks(dir, fix, holds);
  } catch (error) {
    return (error as Error).message;
  }
}

function read(path: string, fix: Fixes = MADE): Signer | null {
  let fd: number;
  try {
    fd = openSync(path, READ);
  } catch (error) {
    if (errno(error) === "ENOENT") return null;
    // FreeBSD answers a link with EMLINK.
    if (errno(error) === "ELOOP" || errno(error) === "EMLINK")
      throw new Error(
        `${path} is a link, not the forecaster key itself, so the bridge won't use it. ${fix.fileLink}`,
      );
    throw new Error(`Could not read the forecaster key at ${path} (${errno(error)}).`);
  }
  try {
    checkFile(path, fd, fix);
    checkFolder(dirname(path), fix);
    // A key file is 67 bytes; don't read a large file whole to find that out.
    const key = fstatSync(fd).size <= 1000 ? parse(readFileSync(fd, "utf8")) : "tooLarge";
    if (typeof key === "string") throw new Error(`${path} ${FILE_KEY[key]} ${fix[key]}`);
    return key;
  } finally {
    closeSync(fd);
  }
}

/**
 * The key, read from the environment or a file; with `create`, made and saved first if there is
 * none and no file is named. Null when there is none and `create` is off. Errors name the variable
 * or the file, never what is in them.
 */
export function openKey(source: KeySource, create: boolean): Signer | null {
  if (source.env) {
    const key = parse(source.env);
    if (typeof key === "string") throw new Error(`${ENV_KEY[key]} ${FIX_SETTING}`);
    return key;
  }
  if (source.file) {
    const named = read(source.file, NAMED);
    if (named) return named;
    throw new Error(
      `${source.file}, the file HYPERODDS_FORECAST_KEY_FILE names, does not exist, so the bridge won't sign. Put the forecaster key there, or unset the variable to use the key the bridge makes.`,
    );
  }
  const { path } = source;
  const found = read(path);
  if (found) return found;

  const dir = dirname(path);
  // With create off too: a linked folder that leads nowhere would read as no key, so forecasts
  // would go out unsigned.
  checkLinks(dir);
  if (!create) return null;
  prepareFolder(dir);
  const key = secp256k1.utils.randomSecretKey();
  // Written whole and synced under a name of its own, then linked into place: no bridge ever reads
  // half a key, and the link fails rather than replace a key another bridge saved a moment ago.
  const temp = join(dir, `${TEMP}${randomUUID()}`);
  try {
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeSync(fd, `0x${bytesToHex(key)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    linkSync(temp, path);
  } catch (error) {
    if (errno(error) === "EEXIST") return read(path);
    throw new Error(`Could not save a forecaster key to ${path} (${errno(error)}).`);
  } finally {
    rmSync(temp, { force: true });
  }
  const { address, sign } = signer(key);
  const made = `Made forecaster ${address} and saved its key to ${path}. Back up that file: whoever holds it can forecast under this address, and without it no one can add to its record.`;
  source.log(made);
  return { address, sign, made };
}
