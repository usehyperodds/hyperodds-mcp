import { randomUUID } from "node:crypto";
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * One combo the kit asked for. `sending` until Totalis answers, and it stays so when the answer is
 * lost: a combo that may have traded counts toward the day's limits until Totalis' record shows it.
 */
export interface Entry {
  id: string;
  wallet: string;
  /** The UTC day, YYYY-MM-DD. */
  day: string;
  at: string;
  code: string;
  /** USDC base units. */
  stake: string;
  state: "sending" | "open" | "none";
  /** Each quote signed for it, and whether Totalis refused that accept outright. */
  quotes: { id: string; refused: boolean }[];
  positionId: string | null;
}

interface File {
  version: 1;
  entries: Entry[];
}

const KEEP_DAYS = 31;

/**
 * The kit's record of the combos it asked for, per wallet and UTC day, held under a lock file for a
 * whole run so two runs can't both pass the day's limits. Each change is written before the next
 * step, through a temporary file and a rename, so a crash leaves the last whole state.
 */
export class Ledger {
  private constructor(
    private readonly path: string,
    private readonly lock: string,
    private file: File,
  ) {}

  static open(at: string | URL, now: () => number = Date.now): Ledger {
    const path = at instanceof URL ? fileURLToPath(at) : at;
    mkdirSync(dirname(path), { recursive: true });
    const lock = `${path}.lock`;
    take(lock);
    try {
      const file = read(path);
      const oldest = new Date(now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
      file.entries = file.entries.filter((entry) => entry.day >= oldest);
      return new Ledger(path, lock, file);
    } catch (error) {
      unlinkSync(lock);
      throw error;
    }
  }

  entries(wallet: string, day: string): Entry[] {
    return this.file.entries.filter((entry) => entry.wallet === wallet.toLowerCase() && entry.day === day);
  }

  add(entry: Pick<Entry, "wallet" | "day" | "at" | "code" | "stake">): Entry {
    const added: Entry = {
      ...entry,
      id: randomUUID(),
      wallet: entry.wallet.toLowerCase(),
      state: "sending",
      quotes: [],
      positionId: null,
    };
    this.file.entries.push(added);
    this.write();
    return added;
  }

  signed(id: string, quoteId: string, refused: boolean): void {
    const entry = this.find(id);
    const known = entry.quotes.find((q) => q.id === quoteId);
    if (known) known.refused ||= refused;
    else entry.quotes.push({ id: quoteId, refused });
    this.write();
  }

  /** True once an accept went out that Totalis didn't refuse outright. */
  sent(id: string): boolean {
    return this.find(id).quotes.some((q) => !q.refused);
  }

  settle(id: string, state: Entry["state"], positionId: string | null = null): void {
    const entry = this.find(id);
    entry.state = state;
    if (positionId) entry.positionId = positionId;
    this.write();
  }

  release(): void {
    try {
      unlinkSync(this.lock);
    } catch {
      // Already gone: nothing else to release.
    }
  }

  private find(id: string): Entry {
    const entry = this.file.entries.find((e) => e.id === id);
    if (!entry) throw new Error(`The ledger lost entry ${id}.`);
    return entry;
  }

  private write(): void {
    const tmp = `${this.path}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.file, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}

function read(path: string): File {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 1, entries: [] };
    throw error;
  }
  try {
    const file = JSON.parse(text) as File;
    if (file?.version !== 1 || !Array.isArray(file.entries)) throw new Error("not a version 1 ledger");
    return file;
  } catch (error) {
    throw new Error(
      `The kit's ledger at ${path} can't be read (${(error as Error).message}). The kit opens nothing without it: restore it, or move it aside to start a new one.`,
    );
  }
}

/** Creates the lock file, or takes over one whose process has ended. */
function take(lock: string): void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = openSync(lock, "wx", 0o600);
      writeSync(fd, String(process.pid));
      closeSync(fd);
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    const text = readFileSync(lock, "utf8").trim();
    const pid = Number(text);
    // An empty lock is a run that has just created it and not yet written its process id.
    if (!/^\d+$/.test(text) || !Number.isSafeInteger(pid) || pid < 1)
      throw new Error(`Another run of the kit is starting. If none is, delete ${lock} and run this again.`);
    if (alive(pid))
      throw new Error(
        `Another run of the kit is using its ledger (process ${pid}). Let it finish, then run this again.`,
      );
    unlinkSync(lock);
  }
  throw new Error(`Could not take the ledger's lock at ${lock}.`);
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}
