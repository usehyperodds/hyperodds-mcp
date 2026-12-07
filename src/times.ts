/**
 * The signed time of the last forecast this computer sent on each outcome, per forecaster, kept
 * beside the key. Hyperodds counts the forecast signed latest and refuses one signed no later than
 * the last it accepted on that outcome (out_of_order), so a revision within the same second, one
 * sent beside another, or one after the clock steps back, is signed a second past the last instead.
 * Hyperodds also refuses a time more than AHEAD_S past its clock (stale_time), so when the last is
 * that far ahead, nothing later can be signed until the clock catches up.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { errno, type Holds, prepareFolder, READ } from "./key.js";

type Sent = Record<string, Record<string, number>>;

/** Times older than this can't be later than a fresh one, unless the clock stepped back a day. */
const KEEP_S = 86_400;
/** Hyperodds refuses a time further than this ahead of its clock (stale_time). */
const AHEAD_S = 120;
/** A day of forecasts at the server's daily cap is about 20 KB. */
const MAX_BYTES = 1_000_000;

const isPlain = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

export const count = (n: number, thing: string) => `${n} ${thing}${n === 1 ? "" : "s"}`;

/** Whole seconds in words, in minutes, hours or days once there are a couple of them. */
export function duration(seconds: number): string {
  if (seconds < 120) return count(seconds, "second");
  if (seconds < 7200) return count(Math.round(seconds / 60), "minute");
  if (seconds < 172_800) return count(Math.round(seconds / 3600), "hour");
  return count(Math.round(seconds / 86_400), "day");
}

export class SignedTimes {
  /**
   * The latest time handed out on each forecaster's outcome to calls still out, and how many are
   * out. The file gets a time only once its call is answered, too late for a call sent beside it.
   */
  private readonly out = new Map<string, { time: number; calls: number }>();
  /** Every time settled this session, kept as well as saved, so revisions stay in order without the file. */
  private readonly kept: Sent = {};
  /** The problem with the file last logged. */
  private noted?: string;
  /** The save failure last logged. */
  private unsaved?: string;

  constructor(
    private readonly file: string,
    private readonly log: (line: string) => void,
    private readonly holds: Holds = "key",
  ) {}

  /**
   * Now, or a second past the latest time sent or still out on any of these outcomes. Throws, with
   * the fix, when that is more than AHEAD_S past now or the folder fails the key folder's checks.
   * The time is out until record or free settles it.
   */
  next(forecaster: string, outcomes: number[], nowMs: number): number {
    prepareFolder(dirname(this.file), this.holds);
    const who = forecaster.toLowerCase();
    const nowS = Math.floor(nowMs / 1000);
    const mine = this.read()[who] ?? {};
    const kept = this.kept[who] ?? {};
    const last = outcomes.map((o) =>
      Math.max(mine[o] ?? -1, kept[o] ?? -1, this.out.get(`${who} ${o}`)?.time ?? -1),
    );
    const latest = Math.max(-1, ...last);
    // Signed at the cap instead, a revision would tie or trail the last, and Hyperodds would refuse it
    // as if another app had forecast later.
    if (latest >= nowS + AHEAD_S) {
      const late = outcomes.filter((_, i) => last[i]! >= nowS + AHEAD_S);
      const which = late.length === 1 ? `outcome ${late[0]}` : `outcomes ${late.join(", ")}`;
      throw new Error(
        `Nothing was entered: this computer's clock is ${duration(latest - nowS)} behind the time of the last forecast signed here on ${which}. A new one must be signed later than that, and no more than 2 minutes ahead of the clock. Wait, or correct the clock, then enter ${outcomes.length === 1 ? "the forecast" : "the forecasts"} again.`,
      );
    }
    const time = Math.max(nowS, latest + 1);
    for (const o of outcomes) {
      const key = `${who} ${o}`;
      const out = this.out.get(key) ?? { time, calls: 0 };
      this.out.set(key, { time: Math.max(out.time, time), calls: out.calls + 1 });
    }
    return time;
  }

  /**
   * Settles a refused call's time. A refusal spends nothing, so the time is free again once no other
   * call on its outcomes is out.
   */
  free(forecaster: string, outcomes: number[]): void {
    for (const o of outcomes) {
      const key = `${forecaster.toLowerCase()} ${o}`;
      const out = this.out.get(key);
      if (out && --out.calls === 0) this.out.delete(key);
    }
  }

  /** Settles a call that may have been recorded, and saves its time with the others kept. */
  record(forecaster: string, outcomes: number[], time: number, nowMs: number): void {
    this.free(forecaster, outcomes);
    const who = forecaster.toLowerCase();
    this.kept[who] ??= {};
    for (const o of outcomes) this.kept[who][o] = Math.max(this.kept[who][o] ?? 0, time);
    this.save(nowMs);
  }

  /**
   * Saves the times kept this session with those in the file, and says whether that worked. A
   * failure is logged once for each reason.
   */
  save(nowMs: number): boolean {
    const nowS = Math.floor(nowMs / 1000);
    const sent = this.read();
    for (const [who, times] of Object.entries(this.kept)) {
      sent[who] ??= {};
      for (const [o, t] of Object.entries(times)) sent[who][o] = Math.max(sent[who][o] ?? 0, t);
    }
    const oldest = nowS - KEEP_S;
    for (const [who, times] of Object.entries(sent)) {
      for (const [o, t] of Object.entries(times)) if (t < oldest) delete times[o];
      if (Object.keys(times).length === 0) delete sent[who];
    }
    const temp = `${this.file}.${randomUUID()}`;
    try {
      prepareFolder(dirname(this.file), this.holds);
      writeFileSync(temp, JSON.stringify(sent), { mode: 0o600, flag: "wx" });
      // Replaces a link in its place too, rather than write where it leads.
      renameSync(temp, this.file);
      this.unsaved = undefined;
      return true;
    } catch (error) {
      rmSync(temp, { force: true });
      const why = (error as NodeJS.ErrnoException)?.code ?? (error as Error).message;
      if (why !== this.unsaved)
        this.log(
          `Could not save forecast times to ${this.file} (${why}). The bridge keeps them until it exits, but after a restart a quick revision may be refused as out of order.`,
        );
      this.unsaved = why;
      return false;
    }
  }

  /** The times in the file; none when it is missing or the bridge won't read it. */
  private read(): Sent {
    const { sent, problem } = this.load();
    // Logged once: each forecast reads the file twice, and the problem stays until the next save.
    if (problem && problem !== this.noted) this.log(problem);
    this.noted = problem;
    return sent;
  }

  private load(): { sent: Sent; problem?: string } {
    const { file } = this;
    const ignored = (problem: string) => ({ sent: {}, problem });
    let text: string;
    try {
      const fd = openSync(file, READ);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile()) return ignored(`${file} is not a regular file, so the bridge ignores it.`);
        if (stat.size > MAX_BYTES)
          return ignored(
            `${file} is over 1,000,000 bytes, far more than forecast times take, so the bridge ignores it and saves new ones in its place.`,
          );
        text = readFileSync(fd, "utf8");
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      const code = errno(error);
      if (code === "ENOENT") return { sent: {} };
      // FreeBSD answers a link with EMLINK.
      if (code === "ELOOP" || code === "EMLINK")
        return ignored(
          `${file} is a link, so the bridge ignores it and saves the forecast times in its place.`,
        );
      return ignored(`Could not read forecast times from ${file} (${code}).`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return ignored(
        `${file} is not valid JSON, so the bridge ignores the forecast times in it and saves new ones in its place.`,
      );
    }
    // Said, since a time dropped here lets the next forecast on its market be signed too early.
    let dropped = !isPlain(parsed);
    const sent: Sent = {};
    for (const [who, times] of Object.entries(isPlain(parsed) ? parsed : {})) {
      if (!isPlain(times)) {
        dropped = true;
        continue;
      }
      // An address in any letter case is the same forecaster's.
      const kept = sent[who.toLowerCase()] ?? {};
      sent[who.toLowerCase()] = kept;
      for (const [o, t] of Object.entries(times))
        if (/^\d+$/.test(o) && typeof t === "number" && Number.isSafeInteger(t) && t >= 0)
          kept[o] = Math.max(kept[o] ?? 0, t);
        else dropped = true;
    }
    if (!dropped) return { sent };
    return {
      sent,
      problem: `${file} holds entries that are not forecast times, so the bridge ignores them and saves the file without them.`,
    };
  }
}
