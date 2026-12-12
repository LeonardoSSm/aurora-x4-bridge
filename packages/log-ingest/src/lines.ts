import type { ContentAnchor, LogRecord } from '@aurora-x4/contracts';
import { anchorOf, sha256 } from './identity.js';

export const ANCHOR_BYTES = 64;
export const HEAD_BYTES = 4096;
const LF = 0x0a;
const CR = 0x0d;
const SEP = '\u001f';
const BOM = '﻿';

export interface SplitterInit {
  fileKey: string;
  generation: number;
  /** Absolute offset of the first byte that will be pushed. */
  startOffset: bigint;
  /** When resuming in the middle of an over-limit line: where that line started. */
  skippingFrom: bigint | null;
  /** Maximum content bytes per line (terminator excluded). */
  maxLineBytes: number;
}

/** Keeps the last `n` bytes pushed through it. */
class Tail {
  #buf = Buffer.alloc(0);
  constructor(private readonly n: number) {}
  push(b: Uint8Array): void {
    const merged = Buffer.concat([this.#buf, b]);
    this.#buf = merged.length > this.n ? merged.subarray(merged.length - this.n) : merged;
  }
  get bytes(): Buffer {
    return this.#buf;
  }
}

/**
 * Splits a byte stream into lines on LF. Splitting happens on bytes, so a UTF-8 character cut between
 * two chunks (or two polls) is never decoded half-way: decoding is done per complete line, strictly.
 * CRLF and LF are both terminators; a lone CR is content. A line whose content exceeds `maxLineBytes`
 * is not buffered: its bytes are counted and dropped until the next LF, then reported as `oversized`.
 */
export class LineSplitter {
  readonly #init: SplitterInit;
  readonly #decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  #parts: Buffer[] = [];
  #partLen = 0;
  #lineStart: bigint;
  #pos: bigint;
  #consumed: bigint;
  #skipping: boolean;
  #skipTail = new Tail(ANCHOR_BYTES);
  #skipHead: Buffer | null = null;
  #lastEndAnchor: ContentAnchor | null = null;

  constructor(init: SplitterInit) {
    this.#init = init;
    this.#pos = init.startOffset;
    this.#consumed = init.startOffset;
    this.#skipping = init.skippingFrom !== null;
    this.#lineStart = init.skippingFrom ?? init.startOffset;
  }

  /** End of the last emitted line, or the skip position while an over-limit line is being dropped. */
  get consumed(): bigint {
    return this.#skipping ? this.#pos : this.#consumed;
  }

  get skippingFrom(): bigint | null {
    return this.#skipping ? this.#lineStart : null;
  }

  /** Anchor for a checkpoint at `consumed`; null when nothing was consumed by this splitter. */
  get consumedAnchor(): ContentAnchor | null {
    if (this.#skipping && this.#pos > this.#init.startOffset) {
      const b = this.#skipTail.bytes;
      return anchorOf(b, this.#pos - BigInt(b.length));
    }
    return this.#lastEndAnchor;
  }

  push(chunk: Buffer): LogRecord[] {
    const out: LogRecord[] = [];
    let i = 0;
    while (i < chunk.length) {
      const nl = chunk.indexOf(LF, i);
      const end = nl === -1 ? chunk.length : nl + 1;
      const piece = chunk.subarray(i, end);
      if (this.#skipping) {
        this.#absorbSkipped(piece);
      } else {
        // Copy: the caller may reuse its read buffer for the next chunk.
        this.#parts.push(Buffer.from(piece));
        this.#partLen += piece.length;
        if (this.#contentLength(nl !== -1) > this.#init.maxLineBytes) this.#startSkipping();
      }
      this.#pos += BigInt(piece.length);
      if (nl !== -1) out.push(this.#emit(true));
      i = end;
    }
    return out;
  }

  /** For a file that will not grow any more (a rotated file): flushes the last unterminated line. */
  finish(): LogRecord[] {
    if (this.#skipping || this.#partLen > 0) return [this.#emit(false)];
    return [];
  }

  #contentLength(terminated: boolean): number {
    const last = this.#lastBytes(2);
    if (terminated) return this.#partLen - (last.length === 2 && last[0] === CR ? 2 : 1);
    // A trailing CR may be the first half of a CRLF still to come.
    return this.#partLen - (last.at(-1) === CR ? 1 : 0);
  }

  #lastBytes(n: number): Buffer {
    const tail = new Tail(n);
    for (const p of this.#parts.slice(-n)) tail.push(p);
    return tail.bytes;
  }

  #startSkipping(): void {
    const all = Buffer.concat(this.#parts);
    if (this.#lineStart === 0n) this.#skipHead = all.subarray(0, HEAD_BYTES);
    this.#skipTail = new Tail(ANCHOR_BYTES);
    this.#skipTail.push(all);
    this.#parts = [];
    this.#partLen = 0;
    this.#skipping = true;
  }

  #absorbSkipped(piece: Buffer): void {
    if (this.#lineStart === 0n && this.#skipHead !== null && this.#skipHead.length < HEAD_BYTES) {
      this.#skipHead = Buffer.concat([this.#skipHead, piece]).subarray(0, HEAD_BYTES);
    }
    this.#skipTail.push(piece);
  }

  #emit(terminated: boolean): LogRecord {
    const { fileKey, generation } = this.#init;
    const offset = this.#lineStart;
    const byteLength = Number(this.#pos - offset);
    let record: LogRecord;
    if (this.#skipping) {
      const tail = this.#skipTail.bytes;
      const endAnchor = anchorOf(tail, this.#pos - BigInt(tail.length));
      record = {
        lineId: sha256(`${fileKey}${SEP}${offset}${SEP}oversized${SEP}${byteLength}`),
        fileKey,
        generation,
        byteOffset: offset.toString(),
        byteLength,
        text: null,
        status: 'oversized',
        unterminated: !terminated,
        endAnchor,
        headAnchor: offset === 0n && this.#skipHead !== null ? anchorOf(this.#skipHead, 0n) : null,
      };
    } else {
      const bytes = Buffer.concat(this.#parts);
      let contentEnd = bytes.length;
      if (terminated) contentEnd -= bytes.length >= 2 && bytes[bytes.length - 2] === CR ? 2 : 1;
      let text: string | null;
      try {
        text = this.#decoder.decode(bytes.subarray(0, contentEnd));
        if (offset === 0n && text.startsWith(BOM)) text = text.slice(1);
      } catch {
        text = null;
      }
      const endBytes = bytes.subarray(Math.max(0, bytes.length - ANCHOR_BYTES));
      record = {
        lineId: sha256(`${fileKey}${SEP}${offset}${SEP}${sha256(bytes)}`),
        fileKey,
        generation,
        byteOffset: offset.toString(),
        byteLength,
        text,
        status: text === null ? 'invalid-utf8' : 'ok',
        unterminated: !terminated,
        endAnchor: anchorOf(endBytes, this.#pos - BigInt(endBytes.length)),
        headAnchor: offset === 0n ? anchorOf(bytes.subarray(0, HEAD_BYTES), 0n) : null,
      };
    }
    this.#parts = [];
    this.#partLen = 0;
    this.#skipping = false;
    this.#skipHead = null;
    this.#skipTail = new Tail(ANCHOR_BYTES);
    this.#lineStart = this.#pos;
    this.#consumed = this.#pos;
    this.#lastEndAnchor = record.endAnchor;
    return record;
  }
}
