import {
  assignOccurrences,
  computeTradeEventId,
  LedgerError,
  type LogDelivery,
  type LogGap,
  type LogIngestStats,
  type LogRecord,
  type LogTransport,
  type ModTradeLine,
  type QuarantineEntry,
  type QuarantineReason,
  type SessionBinding,
  type SessionLineageEntry,
  type TradeEvent,
  type TradeLedger,
  type TradeObservation,
} from '@aurora-x4/contracts';
import { LogIngestError } from './errors.js';
import { parseModLine } from './mod-line.js';

/** What a consumer receives from one poll. */
export interface LogBatch {
  records: readonly LogRecord[];
  gaps: readonly LogGap[];
  /** The poll stopped at a limit; more data is waiting. */
  more: boolean;
}

/**
 * A consumer confirms a prefix of the batch: records [0, settled) are fully processed and their effect
 * is captured in `state`. The checkpoint is committed right after the last settled record, together
 * with `state`, so a restart resumes from a consistent pair.
 */
export interface LogConsumer {
  restore(state: unknown): void;
  handle(batch: LogBatch): Promise<{ settled: number; state: unknown }>;
  /** False when the consumer cannot take another batch now (backpressure); no poll happens. */
  ready?(): boolean;
}

/** Persisted with the checkpoint: the binding of the current generation and the session lineage. */
export interface IngestorState {
  binding: SessionBinding | null;
  lineage: SessionLineageEntry[];
}

/** A delivery before the outbox numbers it. */
export type DeliveryBody = LogDelivery extends infer D ? (D extends { seq: number } ? Omit<D, 'seq'> : never) : never;

export interface IngestorReport {
  /** Counts of the settled prefix only. */
  stats: LogIngestStats;
  /** Settled effects, in log order: gaps, quarantine entries, new or revived trades, reload controls. */
  deliveries: DeliveryBody[];
  gaps: LogGap[];
  quarantine: QuarantineEntry[];
  /** Trades that became active in this batch (new or revived), in log order. */
  trades: TradeEvent[];
  binding: SessionBinding | null;
}

export interface TelemetryIngestorOptions {
  ledger: TradeLedger;
  transport: LogTransport;
  /** Maximum trades buffered for one window (default 5 000). */
  maxWindowTrades?: number;
  /** Wall clock for `observedAt` (tests inject a fixed one). */
  now?: () => Date;
}

interface OpenWindow {
  readId: string;
  fromMs: bigint;
  toMs: bigint;
  generation: number;
  lines: LogRecord[];
  trades: ModTradeLine[];
  tooLarge: boolean;
  /** First reason the window cannot be trusted, if any. */
  corrupt: string | null;
}

type QuarantineWindow = (w: OpenWindow, reason: QuarantineReason, detail: string, extra?: LogRecord) => void;

const MAX_LINEAGE = 100_000;

function emptyStats(): LogIngestStats {
  return { linesRead: 0, foreignLines: 0, modLines: 0, quarantined: 0, windowsAccepted: 0, tradesAdded: 0, tradesDuplicate: 0, tradesRevived: 0, reloads: 0 };
}

function isBinding(v: unknown): v is SessionBinding {
  if (typeof v !== 'object' || v === null) return false;
  const b = v as Record<string, unknown>;
  return typeof b['campaignId'] === 'string' && typeof b['sessionId'] === 'string' && Number.isSafeInteger(b['generation']) && typeof b['fileKey'] === 'string';
}

function isLineage(v: unknown): v is SessionLineageEntry[] {
  return (
    Array.isArray(v) &&
    v.length <= MAX_LINEAGE &&
    v.every((e) => {
      if (typeof e !== 'object' || e === null) return false;
      const x = e as Record<string, unknown>;
      return typeof x['sessionId'] === 'string' && typeof x['campaignId'] === 'string' && typeof x['stale'] === 'boolean';
    })
  );
}

const LEDGER_REASON: Record<string, QuarantineReason> = {
  STALE_SESSION: 'stale-session',
  CAMPAIGN_MISMATCH: 'campaign-mismatch',
  MIXED_CAMPAIGNS: 'campaign-mismatch',
};

/**
 * Turns log records of the proposed mod protocol into trade events, without inferring anything:
 * - campaign and session come only from an explicit `session` line of the same file generation; a new
 *   generation (rotation, truncation) forgets the binding, and trades stay in quarantine until a new
 *   `session` line arrives. The log file name is never used.
 * - trades reach the ledger only as complete, intact windows (begin, trades, end with matching count, and
 *   nothing inside that breaks the window), so the occurrence numbering of trade-event/0.1 is computed
 *   over a whole read of the source.
 * - the session lineage (campaign of each session, sessions replaced by a reload) is part of the
 *   persisted state, so a restarted process keeps refusing stale or cross-campaign sessions.
 * - only the settled prefix of a batch is reported; the rest will be read again and decided then.
 * - nothing is dropped silently: every rejected line is a quarantine entry with a reason.
 */
export class TelemetryIngestor implements LogConsumer {
  readonly #ledger: TradeLedger;
  readonly #maxWindowTrades: number;
  readonly #now: () => Date;
  #binding: SessionBinding | null = null;
  #report: IngestorReport = { stats: emptyStats(), deliveries: [], gaps: [], quarantine: [], trades: [], binding: null };

  constructor(o: TelemetryIngestorOptions) {
    if (o.transport !== 'synthetic') {
      throw new LogIngestError('TRANSPORT_NOT_HOMOLOGATED', 'Transporte game-log não homologado no C02.1; só o transporte sintético é aceito (C02.2 depende de autorização do PO).');
    }
    this.#ledger = o.ledger;
    this.#maxWindowTrades = o.maxWindowTrades ?? 5000;
    if (!Number.isSafeInteger(this.#maxWindowTrades) || this.#maxWindowTrades < 1) throw new LogIngestError('INVALID_OPTION', 'maxWindowTrades deve ser um inteiro positivo.');
    this.#now = o.now ?? (() => new Date());
  }

  /** Report of the last `handle` call. */
  get report(): IngestorReport {
    return this.#report;
  }

  restore(state: unknown): void {
    if (state === undefined || state === null) {
      this.#binding = null;
      return;
    }
    const s = state as Partial<IngestorState>;
    if ((s.binding !== null && !isBinding(s.binding)) || !isLineage(s.lineage)) {
      throw new LogIngestError('CHECKPOINT_CORRUPT', 'Estado do consumidor inválido no checkpoint.');
    }
    try {
      this.#ledger.restoreLineage(s.lineage);
    } catch (e) {
      if (e instanceof LedgerError) throw new LogIngestError('CHECKPOINT_MISMATCH', `A linhagem de sessões do checkpoint contradiz o ledger em memória: ${e.message}`);
      throw e;
    }
    this.#binding = s.binding;
  }

  handle(batch: LogBatch): Promise<{ settled: number; state: IngestorState }> {
    const stats = emptyStats();
    const deliveries: DeliveryBody[] = [];
    let binding = this.#binding;
    let open: OpenWindow | null = null;
    let settled = 0;
    let settledBinding = binding;
    let settledStats = { ...stats };
    let settledDeliveries = 0;
    const pendingGaps = [...batch.gaps];

    // A gap is delivered right before the first record of its new generation; it is settled only if
    // that record is (otherwise the next poll detects the same gap again).
    const flushGaps = (upTo: number | null): void => {
      for (let i = 0; i < pendingGaps.length; ) {
        const g = pendingGaps[i];
        if (g !== undefined && (upTo === null || g.toGeneration <= upTo)) {
          deliveries.push({ kind: 'gap', gap: g });
          pendingGaps.splice(i, 1);
        } else i++;
      }
    };
    const quarantine = (r: LogRecord, reason: QuarantineReason, detail: string): void => {
      deliveries.push({ kind: 'quarantine', entry: { lineId: r.lineId, generation: r.generation, byteOffset: r.byteOffset, reason, detail } });
      stats.quarantined++;
    };
    const quarantineWindow: QuarantineWindow = (w, reason, detail, extra) => {
      for (const r of extra === undefined ? w.lines : [...w.lines, extra]) quarantine(r, reason, detail);
    };
    const corrupt = (w: OpenWindow, r: LogRecord, why: string): void => {
      w.lines.push(r);
      w.corrupt ??= why;
    };

    batch.records.forEach((r, i) => {
      flushGaps(r.generation);
      stats.linesRead++;
      if (binding !== null && (r.generation !== binding.generation || r.fileKey !== binding.fileKey)) binding = null;
      if (open !== null && r.generation !== open.generation) {
        quarantineWindow(open, 'incomplete-window', 'Janela aberta quando o arquivo mudou de geração.');
        open = null;
      }
      const w0: OpenWindow | null = open;
      if (r.status !== 'ok' || r.text === null) {
        const reason: QuarantineReason = r.status === 'oversized' ? 'oversized' : 'invalid-utf8';
        const detail = r.status === 'oversized' ? `Linha acima do limite (${r.byteLength} bytes).` : 'Bytes não são UTF-8 válido.';
        if (w0 !== null) corrupt(w0, r, `${reason}: ${detail}`);
        else quarantine(r, reason, detail);
      } else {
        const parsed = parseModLine(r.text);
        if (parsed.type === 'foreign') stats.foreignLines++;
        else if (parsed.type === 'invalid') {
          if (w0 !== null) corrupt(w0, r, `${parsed.reason}: ${parsed.detail}`);
          else quarantine(r, parsed.reason, parsed.detail);
        } else {
          stats.modLines++;
          const line = parsed.line;
          switch (line.kind) {
            case 'session': {
              if (open !== null) {
                quarantineWindow(open, 'incomplete-window', 'Linha de sessão no meio de uma janela.');
                open = null;
              }
              const next: SessionBinding = { campaignId: line.campaignId, sessionId: line.sessionId, generation: r.generation, fileKey: r.fileKey };
              if (line.event === 'loaded') {
                try {
                  this.#ledger.reload(line.campaignId, line.sessionId, line.gameTimeMs);
                  stats.reloads++;
                  binding = next;
                  deliveries.push({ kind: 'session-reload', campaignId: line.campaignId, sessionId: line.sessionId, loadedGameTimeMs: line.gameTimeMs });
                } catch (e) {
                  if (!(e instanceof LedgerError)) throw e;
                  quarantine(r, LEDGER_REASON[e.code] ?? 'campaign-mismatch', e.message);
                  binding = null;
                }
              } else {
                // The binding is what the log declares; the ledger decides whether the session may still
                // contribute. A refused start is quarantined, and its windows are refused by the ledger too.
                try {
                  this.#ledger.declareSession(line.sessionId, line.campaignId);
                } catch (e) {
                  if (!(e instanceof LedgerError)) throw e;
                  quarantine(r, LEDGER_REASON[e.code] ?? 'campaign-mismatch', e.message);
                }
                binding = next;
              }
              break;
            }
            case 'window-begin':
              if (open !== null) quarantineWindow(open, 'incomplete-window', 'Nova janela antes do fim da anterior.');
              open = { readId: line.readId, fromMs: BigInt(line.fromMs), toMs: BigInt(line.toMs), generation: r.generation, lines: [r], trades: [], tooLarge: false, corrupt: null };
              break;
            case 'trade': {
              const w: OpenWindow | null = open;
              if (w === null) quarantine(r, 'trade-outside-window', 'Trade sem janela aberta.');
              else if (line.readId !== w.readId) corrupt(w, r, 'Trade de outra leitura dentro da janela.');
              else if (BigInt(line.gameTimeMs) < w.fromMs || BigInt(line.gameTimeMs) > w.toMs) corrupt(w, r, 'Instante do trade fora do intervalo declarado da janela.');
              else {
                w.lines.push(r);
                if (w.trades.length >= this.#maxWindowTrades) w.tooLarge = true;
                else {
                  w.trades.push({
                    readId: line.readId,
                    gameTimeMs: line.gameTimeMs,
                    ware: line.ware,
                    buyerId: line.buyerId,
                    sellerId: line.sellerId,
                    unitPriceCents: line.unitPriceCents,
                    quantity: line.quantity,
                  });
                }
              }
              break;
            }
            case 'window-end': {
              const w: OpenWindow | null = open;
              if (w === null) {
                quarantine(r, 'window-mismatch', 'Fim de janela sem início correspondente.');
                break;
              }
              if (line.readId !== w.readId) {
                corrupt(w, r, 'Fim de janela de outra leitura dentro da janela.');
                break;
              }
              open = null;
              if (w.corrupt !== null) quarantineWindow(w, 'window-corrupt', `Janela inteira rejeitada: ${w.corrupt}`, r);
              else if (w.tooLarge) quarantineWindow(w, 'window-too-large', `Janela com mais de ${this.#maxWindowTrades} trades.`, r);
              else if (line.count !== w.trades.length) quarantineWindow(w, 'count-mismatch', `Fim de janela declara ${line.count} trades; ${w.trades.length} recebidos.`, r);
              else if (binding === null) quarantineWindow(w, 'session-unknown', 'Campanha/sessão não declaradas nesta geração do arquivo; nada é inferido.', r);
              else this.#accept(w, r, binding, stats, deliveries, quarantineWindow);
              break;
            }
            case 'status':
              break;
          }
        }
      }
      if (open === null) {
        settled = i + 1;
        settledBinding = binding;
        settledStats = { ...stats };
        settledDeliveries = deliveries.length;
      }
    });

    const stillOpen: OpenWindow | null = open;
    if (stillOpen !== null && batch.more && settled === 0) {
      // The poll hit a limit inside a window that began at the first record of the batch: even a fresh
      // poll from its start cannot hold it. Waiting would pin the checkpoint forever, so the window is
      // rejected and everything is settled. (A window that merely crosses the end of a batch is not
      // rejected: the checkpoint stops at its start and the next poll reads it with a full budget.)
      quarantineWindow(stillOpen, 'window-too-large', 'Janela maior que o lote de leitura (limite de bytes ou registros).');
      settled = batch.records.length;
      settledBinding = binding;
      settledStats = { ...stats };
      settledDeliveries = deliveries.length;
    }
    if (settled === batch.records.length) {
      // Everything settled: the checkpoint moves to the newest generation, so every gap is behind it.
      flushGaps(null);
      settledDeliveries = deliveries.length;
    }

    // Only the settled prefix is reported: what follows will be read again and decided then.
    const kept = deliveries.slice(0, settledDeliveries);
    this.#binding = settledBinding;
    this.#report = {
      stats: settledStats,
      deliveries: kept,
      gaps: kept.flatMap((d) => (d.kind === 'gap' ? [d.gap] : [])),
      quarantine: kept.flatMap((d) => (d.kind === 'quarantine' ? [d.entry] : [])),
      trades: kept.flatMap((d) => (d.kind === 'trade' ? [d.event] : [])),
      binding: settledBinding,
    };
    return Promise.resolve({ settled, state: { binding: settledBinding, lineage: this.#ledger.lineage() } });
  }

  #accept(w: OpenWindow, end: LogRecord, b: SessionBinding, stats: LogIngestStats, deliveries: DeliveryBody[], quarantineWindow: QuarantineWindow): void {
    const observations: TradeObservation[] = w.trades.map((t) => ({
      campaignId: b.campaignId,
      gameTimeMs: t.gameTimeMs,
      ware: t.ware,
      buyerId: t.buyerId,
      sellerId: t.sellerId,
      unitPriceCents: t.unitPriceCents,
      quantity: t.quantity,
    }));
    const ids = assignOccurrences(observations).map(({ observation, occurrence }) => computeTradeEventId(observation, occurrence));
    const before = ids.map((id) => this.#ledger.statusOf(id));
    try {
      const res = this.#ledger.ingest({ sessionId: b.sessionId, source: 'extra-ui-api-tradelog', observedAt: this.#now().toISOString(), trades: observations });
      stats.windowsAccepted++;
      stats.tradesAdded += res.added;
      stats.tradesDuplicate += res.duplicates;
      stats.tradesRevived += res.revived;
    } catch (e) {
      if (!(e instanceof LedgerError)) throw e;
      quarantineWindow(w, LEDGER_REASON[e.code] ?? 'campaign-mismatch', e.message, end);
      return;
    }
    // Deliver what became active now (new or revived); a duplicate was delivered when it first appeared.
    const wanted = new Set(ids.filter((_, k) => before[k] !== 'active'));
    if (wanted.size === 0) return;
    const byId = new Map(this.#ledger.active().filter((e) => wanted.has(e.eventId)).map((e) => [e.eventId, e]));
    for (const id of ids) {
      const ev = byId.get(id);
      if (ev !== undefined && wanted.delete(id)) deliveries.push({ kind: 'trade', event: ev });
    }
  }
}
