/**
 * MessagePack for the values a Hyperliquid action holds: maps in key order, strings, booleans,
 * null, arrays and whole numbers from 0 up. Hyperliquid hashes an action's MessagePack bytes, so
 * each value takes the shortest form, as the reference encoders write it. Anything else throws:
 * no action the bridge signs carries a fraction, a negative number or raw bytes.
 */

const encoder = new TextEncoder();

class Writer {
  private bytes: number[] = [];

  byte(...values: number[]): void {
    this.bytes.push(...values);
  }

  /** `value` as `size` bytes, big-endian. */
  uint(value: number | bigint, size: 1 | 2 | 4 | 8): void {
    let v = BigInt(value);
    const out = new Array<number>(size);
    for (let i = size - 1; i >= 0; i--) {
      out[i] = Number(v & 0xffn);
      v >>= 8n;
    }
    this.bytes.push(...out);
  }

  raw(data: Uint8Array): void {
    for (const b of data) this.bytes.push(b);
  }

  done(): Uint8Array {
    return Uint8Array.from(this.bytes);
  }
}

/** A tag byte, then `n` in the fewest of the sizes the tags offer, as `codes` lists them by size. */
function sized(w: Writer, n: number, codes: [number, 1 | 2 | 4 | 8][]): void {
  for (const [tag, size] of codes)
    if (size === 8 || n < 2 ** (8 * size)) {
      w.byte(tag);
      w.uint(n, size);
      return;
    }
}

function integer(w: Writer, n: number): void {
  if (!Number.isSafeInteger(n) || n < 0)
    throw new Error(`MessagePack here takes whole numbers from 0 up, not ${n}.`);
  if (n < 0x80) w.byte(n);
  else
    sized(w, n, [
      [0xcc, 1],
      [0xcd, 2],
      [0xce, 4],
      [0xcf, 8],
    ]);
}

function string(w: Writer, s: string): void {
  const data = encoder.encode(s);
  if (data.length < 32) w.byte(0xa0 | data.length);
  else
    sized(w, data.length, [
      [0xd9, 1],
      [0xda, 2],
      [0xdb, 4],
    ]);
  w.raw(data);
}

function header(w: Writer, n: number, fix: number, sixteen: number, thirtyTwo: number): void {
  if (n < 16) w.byte(fix | n);
  else
    sized(w, n, [
      [sixteen, 2],
      [thirtyTwo, 4],
    ]);
}

function value(w: Writer, v: unknown): void {
  if (v === null) w.byte(0xc0);
  else if (v === false) w.byte(0xc2);
  else if (v === true) w.byte(0xc3);
  else if (typeof v === "number") integer(w, v);
  else if (typeof v === "string") string(w, v);
  else if (Array.isArray(v)) {
    header(w, v.length, 0x90, 0xdc, 0xdd);
    for (const item of v) value(w, item);
  } else if (typeof v === "object" && Object.getPrototypeOf(v) === Object.prototype) {
    // A key set to undefined is left out, as the reference encoders do with that option on.
    const entries = Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== undefined);
    header(w, entries.length, 0x80, 0xde, 0xdf);
    for (const [k, x] of entries) {
      string(w, k);
      value(w, x);
    }
  } else throw new Error(`MessagePack here takes no ${typeof v}.`);
}

export function encode(v: unknown): Uint8Array {
  const w = new Writer();
  value(w, v);
  return w.done();
}
