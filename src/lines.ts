/**
 * The client's messages on stdin, one per line. Lines end at "\n" only: readline would also split
 * at U+2028 and U+2029, which JSON allows unescaped inside strings; a trailing "\r" is whitespace to
 * JSON.parse.
 */

type Id = string | number;

/** The server takes 256 KB a message, so a line of 1 MB is never one, and the bridge won't hold it. */
export const MAX_LINE_BYTES = 1_000_000;

/** Strings up to this long, keys and ids among them, stay whole in an outline. */
const KEPT = 1024;

export class Lines {
  private line = "";
  /** Set while a line over the limit is still coming in. */
  private outline: Outline | null = null;

  constructor(
    private readonly onLine: (line: string) => void,
    /** A line over the limit, with the id of the request on it when it has one. */
    private readonly onTooLong: (id: Id | null) => void,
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

  /** The id of the request on the line, if the line is one and parses. */
  id(): Id | null {
    if (this.broken || this.string !== null) return null;
    try {
      const message = JSON.parse(this.text);
      if (typeof message?.method !== "string") return null;
      const { id } = message;
      return typeof id === "string" || typeof id === "number" ? id : null;
    } catch {
      return null;
    }
  }
}
