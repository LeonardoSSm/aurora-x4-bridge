import type { LogGap, TailCheckpoint } from '@aurora-x4/contracts';
import { canonicalJson } from './checkpoint.js';
import type { FileCheckpointStore } from './checkpoint-store.js';
import { isLogIngestError } from './errors.js';
import { pollLog, type PollOptions, type PollResult } from './tailer.js';
import type { LogConsumer } from './telemetry.js';

export interface IngestOnceOptions extends PollOptions {
  path: string;
  store: FileCheckpointStore;
  consumer: LogConsumer;
  /**
   * fail (default): a corrupt checkpoint stops ingestion; nothing is guessed.
   * reset: the corrupt file is moved aside and consumption restarts from the beginning of the current
   * file, recorded as a `checkpoint-reset` gap (replays are expected; dedup by lineId/eventId).
   */
  onCorruptCheckpoint?: 'fail' | 'reset';
}

export interface IngestOnceOutcome {
  fileState: PollResult['fileState'];
  poll: PollResult;
  gaps: LogGap[];
  /** Records the consumer confirmed. */
  settled: number;
  /** Checkpoint persisted at the end of this pass (or the previous one when nothing changed). */
  committed: TailCheckpoint | null;
  /** True when a new checkpoint was written. */
  wrote: boolean;
}

/**
 * One pass: load checkpoint and consumer state, poll, hand the batch to the consumer, then commit the
 * checkpoint after the records the consumer settled, with the consumer's state, atomically. A crash at
 * any point before the commit replays the same records next time (at-least-once); a crash after it
 * does not. Exactly-once is not promised: it would need the consumer's effects and the checkpoint in
 * one atomic store (C03).
 */
export async function ingestOnce(o: IngestOnceOptions): Promise<IngestOnceOutcome> {
  const extraGaps: LogGap[] = [];
  let loaded;
  try {
    loaded = await o.store.load();
  } catch (e) {
    if (!(isLogIngestError(e) && e.code === 'CHECKPOINT_CORRUPT' && o.onCorruptCheckpoint === 'reset')) throw e;
    await o.store.quarantineCorrupt();
    loaded = null;
    extraGaps.push({
      kind: 'checkpoint-reset',
      logicalName: o.logicalName,
      fromGeneration: 0,
      toGeneration: 1,
      fromOffset: '0',
      bytesLowerBound: '0',
      exact: false,
      detail: 'Checkpoint corrompido movido de lado por decisão explícita; a leitura recomeça do início do arquivo atual. Registros já entregues podem chegar de novo (identificáveis por lineId e eventId); linhas de arquivos anteriores não são recuperadas.',
    });
  }
  o.consumer.restore(loaded?.consumer);
  const poll = await pollLog(o.path, loaded?.tail ?? null, o);
  const previous = loaded?.tail ?? null;
  if (poll.fileState !== 'ok') {
    return { fileState: poll.fileState, poll, gaps: extraGaps, settled: 0, committed: previous, wrote: false };
  }
  const gaps = [...extraGaps, ...poll.gaps];
  const { settled, state } = await o.consumer.handle({ records: poll.records, gaps, more: poll.more });
  if (!Number.isInteger(settled) || settled < 0 || settled > poll.records.length) throw new RangeError('O consumidor confirmou um número inválido de registros.');
  const next = poll.checkpointAfter(settled);
  const changed = next !== null && (loaded === null || canonicalJson(next) !== canonicalJson(previous) || canonicalJson(state) !== canonicalJson(loaded.consumer));
  if (changed) await o.store.commit(next, state);
  return { fileState: 'ok', poll, gaps, settled, committed: changed ? next : previous, wrote: changed };
}

export interface FollowOptions extends IngestOnceOptions {
  /** Wait between passes when the previous pass reached the end of the data (default 1000 ms). */
  intervalMs?: number;
  signal?: AbortSignal;
}

const sleep = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) return resolve();
    const t = setTimeout(done, ms);
    function done(): void {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      resolve();
    }
    signal?.addEventListener('abort', done, { once: true });
  });

/**
 * Repeated passes. Pull-based: the next poll starts only after the caller asks for the next outcome
 * and the consumer has settled the previous batch, so a slow consumer slows reading down instead of
 * piling batches up in memory (at most one batch, bounded by maxBatchBytes/maxRecords, in flight).
 */
export async function* follow(o: FollowOptions): AsyncGenerator<IngestOnceOutcome> {
  while (o.signal?.aborted !== true) {
    const outcome = await ingestOnce(o);
    yield outcome;
    if (!outcome.poll.more) await sleep(o.intervalMs ?? 1000, o.signal);
  }
}
