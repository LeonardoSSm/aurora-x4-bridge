import type { LogDelivery } from '@aurora-x4/contracts';
import { LogIngestError } from './errors.js';
import type { IngestorState, LogBatch, LogConsumer, TelemetryIngestor } from './telemetry.js';

/** Unacknowledged deliveries of one stream, persisted inside the checkpoint file. */
export interface OutboxState {
  /** Next seq to assign; seqs start at 1 and never repeat. */
  nextSeq: number;
  /** Highest seq acknowledged so far (0 when none). */
  ackedThrough: number;
  /** Deliveries with seq > ackedThrough, oldest first. */
  pending: LogDelivery[];
}

/** Consumer state persisted with the checkpoint when deliveries go through the outbox. */
export interface DeliveringState {
  telemetry: IngestorState;
  outbox: OutboxState;
}

export interface OutboxOptions {
  /** Reading stops (backpressure) while this many deliveries wait for ACK (default 10 000). */
  maxPending?: number;
}

const KINDS = new Set(['trade', 'quarantine', 'gap', 'session-reload']);

function emptyOutbox(): OutboxState {
  return { nextSeq: 1, ackedThrough: 0, pending: [] };
}

function validOutbox(v: unknown): v is OutboxState {
  if (typeof v !== 'object' || v === null) return false;
  const o = v as Record<string, unknown>;
  const next = o['nextSeq'];
  const acked = o['ackedThrough'];
  const pending = o['pending'];
  if (!Number.isSafeInteger(next) || (next as number) < 1 || !Number.isSafeInteger(acked) || (acked as number) < 0 || (acked as number) >= (next as number)) return false;
  if (!Array.isArray(pending)) return false;
  let prev = acked as number;
  for (const d of pending) {
    if (typeof d !== 'object' || d === null) return false;
    const x = d as Record<string, unknown>;
    // seqs strictly increasing, all after the ACK and before nextSeq
    if (!Number.isSafeInteger(x['seq']) || (x['seq'] as number) <= prev || (x['seq'] as number) >= (next as number) || !KINDS.has(x['kind'] as string)) return false;
    prev = x['seq'] as number;
  }
  return true;
}

/**
 * Makes delivery to an external consumer durable. The effects of the settled prefix of each batch become
 * numbered deliveries in an outbox that is part of the consumer state, so they are committed in the same
 * atomic write as the checkpoint that moves past their lines. Writing them to stdout is not an ACK: they
 * are emitted again on every run until the consumer acknowledges them explicitly (`ack(throughSeq)`).
 * A crash anywhere before the ACK re-emits; nothing that moved the checkpoint can disappear.
 */
export class DeliveryOutboxConsumer implements LogConsumer {
  readonly #inner: TelemetryIngestor;
  readonly #maxPending: number;
  #outbox: OutboxState = emptyOutbox();
  #telemetry: IngestorState | null = null;

  constructor(inner: TelemetryIngestor, o: OutboxOptions = {}) {
    this.#inner = inner;
    this.#maxPending = o.maxPending ?? 10_000;
    if (!Number.isSafeInteger(this.#maxPending) || this.#maxPending < 1) throw new LogIngestError('INVALID_OPTION', 'maxPending deve ser um inteiro positivo.');
  }

  get outbox(): OutboxState {
    return { ...this.#outbox, pending: [...this.#outbox.pending] };
  }

  get inner(): TelemetryIngestor {
    return this.#inner;
  }

  restore(state: unknown): void {
    if (state === undefined || state === null) {
      this.#inner.restore(null);
      this.#outbox = emptyOutbox();
      this.#telemetry = null;
      return;
    }
    const s = state as Partial<DeliveringState>;
    if (!validOutbox(s.outbox)) throw new LogIngestError('CHECKPOINT_CORRUPT', 'Outbox inválido no checkpoint.');
    this.#inner.restore(s.telemetry);
    this.#telemetry = s.telemetry ?? null;
    this.#outbox = { ...s.outbox, pending: [...s.outbox.pending] };
  }

  ready(): boolean {
    return this.#outbox.pending.length < this.#maxPending;
  }

  async handle(batch: LogBatch): Promise<{ settled: number; state: DeliveringState }> {
    const { settled, state } = await this.#inner.handle(batch);
    let next = this.#outbox.nextSeq;
    const added = this.#inner.report.deliveries.map((body) => ({ seq: next++, ...body }) as LogDelivery);
    this.#outbox = { nextSeq: next, ackedThrough: this.#outbox.ackedThrough, pending: [...this.#outbox.pending, ...added] };
    this.#telemetry = state;
    return { settled, state: this.state() };
  }

  /**
   * Drops deliveries with seq ≤ throughSeq. Refuses a seq that was never assigned (an ACK cannot
   * confirm what was never delivered). Idempotent for seqs already acknowledged.
   */
  ack(throughSeq: number): void {
    if (!Number.isSafeInteger(throughSeq) || throughSeq < 0) throw new LogIngestError('INVALID_OPTION', 'ACK deve ser um inteiro >= 0.');
    if (throughSeq >= this.#outbox.nextSeq) {
      throw new LogIngestError('INVALID_OPTION', `ACK ${throughSeq} além do último seq emitido (${this.#outbox.nextSeq - 1}).`);
    }
    if (throughSeq <= this.#outbox.ackedThrough) return;
    this.#outbox = { nextSeq: this.#outbox.nextSeq, ackedThrough: throughSeq, pending: this.#outbox.pending.filter((d) => d.seq > throughSeq) };
  }

  state(): DeliveringState {
    return { telemetry: this.#telemetry ?? { binding: null, lineage: [] }, outbox: this.outbox };
  }
}
