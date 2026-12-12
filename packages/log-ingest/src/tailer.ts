import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import { open, stat, type FileHandle } from 'node:fs/promises';
import type { ContentAnchor, LogFileIdentity, LogGap, LogRecord, TailCheckpoint } from '@aurora-x4/contracts';
import { LogIngestError } from './errors.js';
import { anchorMatches, logFileIdentity, sameFile, sameIdentity } from './identity.js';
import { LineSplitter } from './lines.js';

export interface PollOptions {
  /** Logical name of the stream; the checkpoint must carry the same one. */
  logicalName: string;
  /** Maximum content bytes of one line (default 64 KiB). Longer lines are reported as `oversized`. */
  maxLineBytes?: number;
  /** Maximum bytes read in one poll (default 4 MiB); must exceed maxLineBytes. */
  maxBatchBytes?: number;
  /** Maximum records returned by one poll (default 10 000). */
  maxRecords?: number;
  /** Read size (default 64 KiB). */
  chunkBytes?: number;
  /**
   * Explicit paths where a rotated log may be found (e.g. `game.log.1`). When the path names a new
   * file, the old one is looked up here by identity and drained before the new generation starts.
   * Nothing is guessed from file names: only these paths are tried.
   */
  rotatedPaths?: readonly string[];
}

export const DEFAULT_POLL = { maxLineBytes: 64 * 1024, maxBatchBytes: 4 * 1024 * 1024, maxRecords: 10_000, chunkBytes: 64 * 1024 } as const;

export interface PollResult {
  /** missing: the path does not exist now (nothing changes). changed-during-read: retry later. */
  fileState: 'ok' | 'missing' | 'changed-during-read';
  records: LogRecord[];
  gaps: LogGap[];
  /** True when a limit stopped the poll before the end of the available data. */
  more: boolean;
  /**
   * Checkpoint after the first `count` records (0..records.length). Only complete lines are ever
   * behind a checkpoint. `checkpointAfter(records.length)` also carries skip progress of an
   * over-limit line. Returns the input checkpoint for count 0 when the poll changed nothing.
   */
  checkpointAfter(count: number): TailCheckpoint | null;
}

interface Resolved {
  options: Required<Omit<PollOptions, 'rotatedPaths'>> & { rotatedPaths: readonly string[] };
}

function resolve(o: PollOptions): Resolved['options'] {
  const r = {
    logicalName: o.logicalName,
    maxLineBytes: o.maxLineBytes ?? DEFAULT_POLL.maxLineBytes,
    maxBatchBytes: o.maxBatchBytes ?? DEFAULT_POLL.maxBatchBytes,
    maxRecords: o.maxRecords ?? DEFAULT_POLL.maxRecords,
    chunkBytes: o.chunkBytes ?? DEFAULT_POLL.chunkBytes,
    rotatedPaths: o.rotatedPaths ?? [],
  };
  for (const k of ['maxLineBytes', 'maxBatchBytes', 'maxRecords', 'chunkBytes'] as const) {
    if (!Number.isSafeInteger(r[k]) || r[k] < 1) throw new LogIngestError('INVALID_OPTION', `${k} deve ser um inteiro positivo.`);
  }
  // A line up to the limit (plus CRLF) must fit in one poll, or it could never complete.
  if (r.maxBatchBytes < r.maxLineBytes + 2) throw new LogIngestError('INVALID_OPTION', 'maxBatchBytes deve ser maior que maxLineBytes + 2.');
  if (r.logicalName === '') throw new LogIngestError('INVALID_OPTION', 'logicalName é obrigatório.');
  return r;
}

/** Position inside one generation, while a poll builds its result. */
interface GenState {
  file: LogFileIdentity;
  generation: number;
  firstLine: ContentAnchor | null;
  lastObservedSize: bigint;
}

function errno(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code;
}

async function statOrNull(p: string): Promise<BigIntStats | null> {
  try {
    return await stat(p, { bigint: true });
  } catch (e) {
    if (errno(e) === 'ENOENT') return null;
    throw e;
  }
}

async function anchorsHold(fd: FileHandle, cp: TailCheckpoint): Promise<boolean> {
  for (const a of [cp.anchor, cp.firstLine]) {
    if (a !== null && !(await anchorMatches(fd, a))) return false;
  }
  return true;
}

function gap(kind: LogGap['kind'], cp: TailCheckpoint, toGeneration: number, bytesLowerBound: bigint, exact: boolean, detail: string): LogGap {
  return {
    kind,
    logicalName: cp.logicalName,
    fromGeneration: cp.generation,
    toGeneration,
    fromOffset: cp.offset,
    bytesLowerBound: (bytesLowerBound < 0n ? 0n : bytesLowerBound).toString(),
    exact,
    detail,
  };
}

interface ReadOutcome {
  records: LogRecord[];
  consumed: bigint;
  skippingFrom: bigint | null;
  consumedAnchor: ContentAnchor | null;
  more: boolean;
  /** The bytes read are no longer the bytes on disk (shrunk, or rewritten during the read): discard. */
  changed: boolean;
}

/** sha256 of [start, end) as it is on disk now. */
async function hashRange(fd: FileHandle, start: bigint, end: bigint, chunkBytes: number): Promise<string | null> {
  const h = createHash('sha256');
  const buf = Buffer.alloc(chunkBytes);
  let pos = start;
  while (pos < end) {
    const want = Number(end - pos < BigInt(chunkBytes) ? end - pos : BigInt(chunkBytes));
    const { bytesRead } = await fd.read(buf, 0, want, Number(pos));
    if (bytesRead === 0) return null;
    h.update(buf.subarray(0, bytesRead));
    pos += BigInt(bytesRead);
  }
  return h.digest('hex');
}

/** Reads complete lines of an open file from `start`, within the limits. */
async function readLines(
  fd: FileHandle,
  size: bigint,
  start: bigint,
  skippingFrom: bigint | null,
  gen: GenState,
  o: Resolved['options'],
  recordBudget: number,
  final: boolean,
): Promise<ReadOutcome> {
  const splitter = new LineSplitter({ fileKey: gen.file.fileKey, generation: gen.generation, startOffset: start, skippingFrom, maxLineBytes: o.maxLineBytes });
  const end = size < start + BigInt(o.maxBatchBytes) ? size : start + BigInt(o.maxBatchBytes);
  const buf = Buffer.alloc(o.chunkBytes);
  const records: LogRecord[] = [];
  const seen = createHash('sha256');
  let pos = start;
  let limited = false;
  while (pos < end) {
    const want = Number(end - pos < BigInt(o.chunkBytes) ? end - pos : BigInt(o.chunkBytes));
    const { bytesRead } = await fd.read(buf, 0, want, Number(pos));
    if (bytesRead === 0) break;
    seen.update(buf.subarray(0, bytesRead));
    records.push(...splitter.push(buf.subarray(0, bytesRead)));
    pos += BigInt(bytesRead);
    if (records.length >= recordBudget) {
      limited = true;
      break;
    }
  }
  const discard: ReadOutcome = { records: [], consumed: start, skippingFrom, consumedAnchor: null, more: true, changed: true };
  const after = await fd.stat({ bigint: true });
  if (after.size < pos) return discard;
  // Re-read what was read and compare: a rewrite of the same size, or a truncation followed by regrowth
  // while the chunks were being read, would otherwise hand over lines that mix two versions of the file.
  // An append is not a change. This doubles the bytes read per poll (bounded by maxBatchBytes).
  if (pos > start && (await hashRange(fd, start, pos, o.chunkBytes)) !== seen.digest('hex')) return discard;
  if (final && pos >= size && !limited) records.push(...splitter.finish());
  if (records.length > recordBudget) {
    // Cut at a record boundary: everything after it will be read again by the next poll.
    const kept = records.slice(0, recordBudget);
    const last = kept.at(-1);
    const consumed = last === undefined ? start : BigInt(last.byteOffset) + BigInt(last.byteLength);
    return { records: kept, consumed, skippingFrom: null, consumedAnchor: last?.endAnchor ?? null, more: true, changed: false };
  }
  const finishedFinal = final && records.at(-1)?.unterminated === true;
  return {
    records,
    consumed: finishedFinal ? pos : splitter.consumed,
    skippingFrom: finishedFinal ? null : splitter.skippingFrom,
    consumedAnchor: splitter.consumedAnchor,
    more: limited || pos < size,
    changed: false,
  };
}

/**
 * One poll of a growing log. Pure with respect to state: it reads the file and returns records and
 * checkpoints, and never persists anything. The caller commits a checkpoint only after its consumer
 * confirmed the records behind it (at-least-once delivery; replays are expected and identifiable by
 * `lineId`).
 *
 * The file is opened read-only for the duration of the poll and closed before returning. Whether the
 * game tolerates even that on Windows has not been measured (C02.2).
 */
export async function pollLog(path: string, checkpoint: TailCheckpoint | null, options: PollOptions): Promise<PollResult> {
  const o = resolve(options);
  if (checkpoint !== null && checkpoint.logicalName !== o.logicalName) {
    throw new LogIngestError('CHECKPOINT_MISMATCH', `O checkpoint é do log "${checkpoint.logicalName}", não de "${o.logicalName}".`);
  }
  const unchanged = (fileState: PollResult['fileState']): PollResult => ({
    fileState,
    records: [],
    gaps: [],
    more: fileState === 'changed-during-read',
    checkpointAfter: (count) => {
      if (count !== 0) throw new RangeError('count fora do intervalo');
      return checkpoint;
    },
  });

  const st = await statOrNull(path);
  if (st === null) return unchanged('missing');
  if (!st.isFile()) throw new LogIngestError('NOT_A_FILE', 'O caminho do log não é um arquivo regular.');

  const fd = await open(path, 'r');
  try {
    const fst = await fd.stat({ bigint: true });
    const current = logFileIdentity(fst);
    if (!sameIdentity(current, logFileIdentity(st))) return unchanged('changed-during-read');

    const records: LogRecord[] = [];
    const gaps: LogGap[] = [];
    const gens = new Map<number, GenState>();
    let more = false;

    // Where reading of the current path starts, and in which generation.
    let gen: GenState;
    let start = 0n;
    let skippingFrom: bigint | null = null;
    let anchor: ContentAnchor | null = null;
    let readCurrent = true;
    let continuing = false;

    if (checkpoint === null) {
      gen = { file: current, generation: 1, firstLine: null, lastObservedSize: 0n };
    } else {
      const offset = BigInt(checkpoint.offset);
      const lastSeen = BigInt(checkpoint.lastObservedSize);
      const next = (): GenState => ({ file: current, generation: checkpoint.generation + 1, firstLine: null, lastObservedSize: 0n });
      if (sameFile(checkpoint.file, current)) {
        if (fst.size < offset) {
          gen = next();
          gaps.push(gap('truncated', checkpoint, gen.generation, lastSeen - offset, false, 'Arquivo menor que o offset consumido: truncado. Bytes escritos depois da última leitura e antes do truncamento são desconhecidos.'));
        } else if (!(await anchorsHold(fd, checkpoint))) {
          gen = next();
          const why = current.confidence === 'weak' ? 'identidade fraca (inode 0): substituição ou reescrita' : 'conteúdo antes do offset mudou: truncado e regravado';
          gaps.push(gap('rewritten', checkpoint, gen.generation, lastSeen - offset, false, `Mesmo arquivo pela identidade, mas ${why}. Recomeça do início da nova geração.`));
        } else {
          gen = { file: current, generation: checkpoint.generation, firstLine: checkpoint.firstLine, lastObservedSize: lastSeen };
          start = offset;
          continuing = true;
          skippingFrom = checkpoint.skipping === null ? null : BigInt(checkpoint.skipping.lineStart);
          anchor = checkpoint.anchor;
        }
      } else {
        // The path names another file: rotation or replacement. Drain the old one if it can be found.
        const drained = await drainRotated(checkpoint, o);
        if (drained === null) {
          gen = next();
          gaps.push(gap('rotated-unread', checkpoint, gen.generation, lastSeen - offset, false, 'O caminho aponta para outro arquivo e o anterior não foi encontrado nos caminhos de rotação informados. Linhas não lidas do arquivo anterior podem ter sido perdidas.'));
        } else {
          records.push(...drained.records);
          gens.set(drained.gen.generation, drained.gen);
          if (drained.complete) {
            gen = next();
            gaps.push(gap('rotated-drained', checkpoint, gen.generation, 0n, true, 'Arquivo anterior drenado até o fim a partir do caminho de rotação; nada perdido.'));
          } else {
            // Not finished within the limits: stay on the old file; the next poll drains more.
            gen = drained.gen;
            readCurrent = false;
            more = true;
            return {
              fileState: 'ok',
              records,
              gaps,
              more,
              checkpointAfter: (count) => checkpointAt(checkpoint, records, gens, count, drained.tail),
            };
          }
          readCurrent = drained.complete;
        }
      }
    }

    let tail: TailCheckpoint | null = null;
    const budget = o.maxRecords - records.length;
    // budget may be 0 after a drain whose unterminated last line filled it: readLines then keeps no
    // record and returns offset 0 of the new generation (tested in tailer.test.ts).
    if (readCurrent) {
      if (fst.size > gen.lastObservedSize) gen.lastObservedSize = fst.size;
      gens.set(gen.generation, gen);
      const out = await readLines(fd, fst.size, start, skippingFrom, gen, o, budget, false);
      // Bytes before the offset rewritten while reading are caught here, not only at the next poll.
      if (out.changed || (continuing && checkpoint !== null && !(await anchorsHold(fd, checkpoint)))) return unchanged('changed-during-read');
      for (const r of out.records) if (r.headAnchor !== null) gen.firstLine = r.headAnchor;
      records.push(...out.records);
      more = more || out.more;
      tail = {
        logicalName: o.logicalName,
        file: gen.file,
        generation: gen.generation,
        offset: out.consumed.toString(),
        lastObservedSize: gen.lastObservedSize.toString(),
        anchor: out.consumedAnchor ?? (out.consumed === start ? anchor : null),
        firstLine: gen.firstLine,
        skipping: out.skippingFrom === null ? null : { lineStart: out.skippingFrom.toString() },
      };
    }
    return {
      fileState: 'ok',
      records,
      gaps,
      more,
      checkpointAfter: (count) => checkpointAt(checkpoint, records, gens, count, tail),
    };
  } finally {
    await fd.close();
  }
}

function checkpointAt(input: TailCheckpoint | null, records: readonly LogRecord[], gens: Map<number, GenState>, count: number, tail: TailCheckpoint | null): TailCheckpoint | null {
  if (!Number.isInteger(count) || count < 0 || count > records.length) throw new RangeError('count fora do intervalo');
  if (count === records.length && tail !== null) return tail;
  if (count === 0) return input;
  const r = records[count - 1];
  if (r === undefined) throw new RangeError('count fora do intervalo');
  const g = gens.get(r.generation);
  if (g === undefined) throw new Error('geração desconhecida');
  return {
    logicalName: input?.logicalName ?? tail?.logicalName ?? '',
    file: g.file,
    generation: g.generation,
    offset: (BigInt(r.byteOffset) + BigInt(r.byteLength)).toString(),
    lastObservedSize: g.lastObservedSize.toString(),
    anchor: r.endAnchor,
    firstLine: g.firstLine ?? (r.headAnchor ?? null),
    skipping: null,
  };
}

interface Drained {
  records: LogRecord[];
  gen: GenState;
  complete: boolean;
  tail: TailCheckpoint;
}

/** Finds the checkpoint's file among the explicit rotated paths and reads its remaining lines. */
async function drainRotated(cp: TailCheckpoint, o: Resolved['options']): Promise<Drained | null> {
  for (const p of o.rotatedPaths) {
    const st = await statOrNull(p);
    if (st === null || !st.isFile()) continue;
    const ident = logFileIdentity(st);
    if (!sameFile(cp.file, ident) || st.size < BigInt(cp.offset)) continue;
    const fd = await open(p, 'r');
    try {
      const fst = await fd.stat({ bigint: true });
      if (!sameIdentity(logFileIdentity(fst), ident) || !(await anchorsHold(fd, cp))) continue;
      const lastSeen = BigInt(cp.lastObservedSize);
      const gen: GenState = { file: cp.file, generation: cp.generation, firstLine: cp.firstLine, lastObservedSize: fst.size > lastSeen ? fst.size : lastSeen };
      const start = BigInt(cp.offset);
      const out = await readLines(fd, fst.size, start, cp.skipping === null ? null : BigInt(cp.skipping.lineStart), gen, o, o.maxRecords, true);
      if (out.changed) continue;
      for (const r of out.records) if (r.headAnchor !== null) gen.firstLine = r.headAnchor;
      const complete = !out.more && out.consumed >= fst.size;
      return {
        records: out.records,
        gen,
        complete,
        tail: {
          ...cp,
          offset: out.consumed.toString(),
          lastObservedSize: gen.lastObservedSize.toString(),
          anchor: out.consumedAnchor ?? cp.anchor,
          firstLine: gen.firstLine,
          skipping: out.skippingFrom === null ? null : { lineStart: out.skippingFrom.toString() },
        },
      };
    } finally {
      await fd.close();
    }
  }
  return null;
}
