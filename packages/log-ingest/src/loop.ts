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
   * reset: consumption restarts from the beginning of the current file, recorded as a `checkpoint-reset`
   * gap. The corrupt file is copied aside (never deleted) right before the first commit replaces it; if
   * no commit happens, it stays where it was and the next run decides again.
   */
  onCorruptCheckpoint?: 'fail' | 'reset';
}

export interface IngestOnceOutcome {
  fileState: PollResult['fileState'];
  /** null when no poll happened (backpressure). */
  poll: PollResult | null;
  gaps: LogGap[];
  /** Records the consumer confirmed. */
  settled: number;
  /** Checkpoint persisted at the end of this pass (or the previous one when nothing changed). */
  committed: TailCheckpoint | null;
  /** True when a new checkpoint was written. */
  wrote: boolean;
  /** True when the consumer was not ready and nothing was read. */
  backpressure: boolean;
}

const RESET_GAP = (logicalName: string): LogGap => ({
  kind: 'checkpoint-reset',
  logicalName,
  fromGeneration: 0,
  toGeneration: 1,
  fromOffset: '0',
  bytesLowerBound: '0',
  exact: false,
  detail:
    'Checkpoint corrompido descartado por decisão explícita (cópia preservada); a leitura recomeça do início do arquivo atual. Registros já entregues podem chegar de novo (identificáveis por lineId e eventId); entregas pendentes do checkpoint corrompido e linhas de arquivos anteriores não são recuperadas.',
});

/**
 * One pass: load checkpoint and consumer state, poll, hand the batch to the consumer, then commit the
 * checkpoint after the records the consumer settled, with the consumer's state, atomically. A crash at
 * any point before the commit replays the same records next time (at-least-once); a crash after it
 * does not replay them, so whatever must survive it (deliveries to an external consumer) has to be in
 * the consumer state: see DeliveryOutboxConsumer. Exactly-once is not promised.
 *
 * The store refuses a commit when the checkpoint on disk changed since it was loaded (another writer);
 * use `store.acquireLock()` (or `follow`, which does) to be the only writer.
 */
export async function ingestOnce(o: IngestOnceOptions): Promise<IngestOnceOutcome> {
  const extraGaps: LogGap[] = [];
  let loaded;
  let resetPending = false;
  try {
    loaded = await o.store.load();
  } catch (e) {
    if (!(isLogIngestError(e) && e.code === 'CHECKPOINT_CORRUPT' && o.onCorruptCheckpoint === 'reset')) throw e;
    loaded = null;
    resetPending = true;
    extraGaps.push(RESET_GAP(o.logicalName));
  }
  o.consumer.restore(loaded?.consumer);
  const previous = loaded?.tail ?? null;
  if (o.consumer.ready?.() === false) {
    return { fileState: 'ok', poll: null, gaps: [], settled: 0, committed: previous, wrote: false, backpressure: true };
  }
  const poll = await pollLog(o.path, previous, o);
  if (poll.fileState !== 'ok') {
    return { fileState: poll.fileState, poll, gaps: extraGaps, settled: 0, committed: previous, wrote: false, backpressure: false };
  }
  const gaps = [...extraGaps, ...poll.gaps];
  const { settled, state } = await o.consumer.handle({ records: poll.records, gaps, more: poll.more });
  if (!Number.isInteger(settled) || settled < 0 || settled > poll.records.length) throw new RangeError('O consumidor confirmou um número inválido de registros.');
  const next = poll.checkpointAfter(settled);
  const changed = next !== null && (loaded === null || canonicalJson(next) !== canonicalJson(previous) || canonicalJson(state) !== canonicalJson(loaded.consumer));
  if (changed) {
    if (resetPending) await o.store.preserveCorrupt();
    await o.store.commit(next, state);
  }
  return { fileState: 'ok', poll, gaps, settled, committed: changed ? next : previous, wrote: changed, backpressure: false };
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
 * Repeated passes, holding the single-writer lock of the checkpoint for the whole run. Pull-based: the
 * next poll starts only after the caller asks for the next outcome and the consumer has settled the
 * previous batch, so a slow consumer slows reading down instead of piling batches up in memory (at most
 * one batch, bounded by maxBatchBytes/maxRecords, in flight).
 */
export async function* follow(o: FollowOptions): AsyncGenerator<IngestOnceOutcome> {
  const aborted = (): boolean => o.signal?.aborted === true;
  if (aborted()) return;
  const release = await o.store.acquireLock();
  try {
    while (!aborted()) {
      const outcome = await ingestOnce(o);
      yield outcome;
      if (outcome.poll?.more !== true) await sleep(o.intervalMs ?? 1000, o.signal);
    }
  } finally {
    await release();
  }
}
