/**
 * The client's messages on stdin, one per line. Lines end at "\n" only: readline would also split
 * at U+2028 and U+2029, which JSON allows unescaped inside strings; a trailing "\r" is whitespace to
 * JSON.parse.
 */

type Id = string | number;

/** The server takes 256 KB a message, so a line of 1,000,000 bytes is never one, and the bridge won't hold it. */
export const MAX_LINE_BYTES = 1_000_000;

/** Strings up to this long, keys and ids among them, stay whole in an outline. */
const KEPT = 1024;

export class Lines {
  private line = "";
  /** Set while a line over the limit is still coming in. */
  private outline: Outline | null = null;

  constructor(
    private readonly onLine: (line: string) => void,
    /**
     * A line over the limit, with the id to answer it with: the one on the line, or null when it has
     * none the bridge can read. Undefined for a notification or an answer, which get no reply.
     */
    private readonly onTooLong: (id: Id | null | undefined) => void,
  ) {}

  push(chunk: string): void {
    for (let start = 0; ; ) {
      const end = chunk.indexOf("\n", start);
      this.take(end < 0 ? chunk.slice(start) : chunk.slice(start, end));
      if (end < 0) return;
      this.finish();
      start = end + 1;
    }
  }

  /** The end of input ends the last line too, newline or not. */
  end(): void {
    if (this.line !== "" || this.outline) this.finish();
  }

  private take(text: string): void {
    if (this.outline) {
      this.outline.feed(text);
      return;
    }
    this.line += text;
    if (Buffer.byteLength(this.line) <= MAX_LINE_BYTES) return;
    this.outline = new Outline();
    this.outline.feed(this.line);
    this.line = "";
  }

  private finish(): void {
    const { line, outline } = this;
    this.line = "";
    this.outline = null;
    if (outline) this.onTooLong(outline.id());
    else this.onLine(line);
  }
}

/**
 * A line too long to hold, with every string over KEPT characters replaced by null as it streams
 * past, so the request's id can still be read from it. The characters of a dropped string are
 * checked as JSON.parse would check them, and the rest goes to JSON.parse, so the id comes only
 * from a line that parses whole.
 */
class Outline {
  private text = "";
  /** Inside a string: what is kept of it, until it runs past KEPT. */
  private string: string | null = null;
  private long = false;
  /** Inside a string: a backslash has just passed, or this many hex digits of a \u escape are due. */
  private escaped = false;
  private hex = 0;
  private broken = false;

  feed(chunk: string): void {
    for (const c of chunk) {
      if (this.broken) return;
      if (this.string === null) {
        if (c === '"') this.string = "";
        else if (c !== " " && c !== "\t" && c !== "\r") this.text += c;
        // Held whole, so it has the same limit as a line.
        if (this.text.length > MAX_LINE_BYTES) this.broken = true;
        continue;
      }
      if (this.hex > 0) {
        this.hex--;
        if (!/[0-9a-f]/i.test(c)) this.broken = true;
      } else if (this.escaped) {
        this.escaped = false;
        if (c === "u") this.hex = 4;
        else if (!'"\\/bfnrt'.includes(c)) this.broken = true;
      } else if (c === "\\") {
        this.escaped = true;
      } else if (c === '"') {
        this.text += this.long ? "null" : `"${this.string}"`;
        this.string = null;
        this.long = false;
        continue;
      } else if (c < " ") {
        this.broken = true;
      }
      if (this.long) continue;
      this.string += c;
      if (this.string.length > KEPT) {
        this.long = true;
        this.string = "";
      }
    }
  }

  /** The id to answer the line with, as Lines passes it on. */
  id(): Id | null | undefined {
    if (this.broken || this.string !== null) return null;
    let message: unknown;
    try {
      message = JSON.parse(this.text);
    } catch {
      return null;
    }
    if (typeof message !== "object" || message === null || Array.isArray(message)) return null;
    const m = message as Record<string, unknown>;
    // JSON-RPC answers neither a notification nor an answer, however it fails.
    if (m.jsonrpc === "2.0" && typeof m.method === "string" && m.id === undefined) return undefined;
    if (m.jsonrpc === "2.0" && m.method === undefined && (m.result !== undefined || m.error !== undefined))
      return undefined;
    return typeof m.id === "string" || typeof m.id === "number" ? m.id : null;
  }
}
