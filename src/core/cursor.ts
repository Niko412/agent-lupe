export interface CursorOptions {
  tailBytes: number;
  maxLineBytes: number;
}

const NEWLINE = 0x0a;

/**
 * Turns the bytes of one growing log file into complete lines. Pure: the caller does the reading.
 * A half-written last line is held as bytes until its newline arrives, so a UTF-8 character split across
 * two reads is decoded intact.
 */
export class FileCursor {
  /** The file offset of the next byte the caller should read. */
  offset = 0;
  private known = false;
  private held: Uint8Array = new Uint8Array(0);
  /** True while the bytes up to the next newline are to be thrown away (a partial first line or an oversize line). */
  private discarding = false;
  private readonly decoder = new TextDecoder('utf-8');

  private readonly o: CursorOptions;

  constructor(o: CursorOptions) {
    this.o = o;
  }

  /** Where to read from, given the file's current size. Calls `begin` itself when reading starts or restarts. */
  plan(size: number): { start: number; reset: boolean } {
    if (!this.known) {
      const start = Math.max(0, size - this.o.tailBytes);
      this.begin(start);
      return { start, reset: false };
    }
    if (size < this.offset) {
      const start = Math.max(0, size - this.o.tailBytes);
      this.begin(start);
      return { start, reset: true };
    }
    return { start: this.offset, reset: false };
  }

  /** Marks where reading starts and forgets held bytes. From the middle of a file, the first (partial) line is dropped. */
  begin(offset: number): void {
    this.known = true;
    this.offset = offset;
    this.held = new Uint8Array(0);
    this.discarding = offset > 0;
  }

  /** Feeds the next bytes; returns the complete lines they finished, without the newline. */
  feed(chunk: Uint8Array): string[] {
    this.offset += chunk.length;
    const lines: string[] = [];
    let buf = chunk;
    if (this.held.length > 0) {
      buf = new Uint8Array(this.held.length + chunk.length);
      buf.set(this.held, 0);
      buf.set(chunk, this.held.length);
      this.held = new Uint8Array(0);
    }
    let start = 0;
    for (;;) {
      const nl = buf.indexOf(NEWLINE, start);
      if (nl === -1) break;
      if (this.discarding) {
        this.discarding = false;
      } else if (nl - start <= this.o.maxLineBytes) {
        const line = this.decoder.decode(buf.subarray(start, nl));
        if (line !== '') lines.push(line);
      }
      start = nl + 1;
    }
    const rest = buf.length - start;
    if (this.discarding) {
      // nothing to keep
    } else if (rest > this.o.maxLineBytes) {
      this.discarding = true;
    } else if (rest > 0) {
      this.held = buf.slice(start);
    }
    return lines;
  }
}
