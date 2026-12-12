import {
  assignOccurrences,
  computeTradeEventId,
  LedgerError,
  type LogGap,
  type LogIngestStats,
  type LogRecord,
  type LogTransport,
  type ModTradeLine,
  type QuarantineEntry,
  type QuarantineReason,
  type SessionBinding,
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
}

export interface IngestorState {
  binding: SessionBinding | null;
}

export interface IngestorReport {
  stats: LogIngestStats;
  gaps: LogGap[];
  quarantine: QuarantineEntry[];
  /** Active trades of the windows accepted in this batch (new, duplicate or revived). */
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
}

function emptyStats(): LogIngestStats {
  return { linesRead: 0, foreignLines: 0, modLines: 0, quarantined: 0, windowsAccepted: 0, tradesAdded: 0, tradesDuplicate: 0, tradesRevived: 0, reloads: 0 };
}

function isBinding(v: unknown): v is SessionBinding {
  if (typeof v !== 'object' || v === null) return false;
  const b = v as Record<string, unknown>;
  return typeof b['campaignId'] === 'string' && typeof b['sessionId'] === 'string' && Number.isSafeInteger(b['generation']) && typeof b['fileKey'] === 'string';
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
 * - trades reach the ledger only as complete windows (begin, trades, end with matching count), so the
 *   occurrence numbering of trade-event/0.1 is computed over a whole read of the source.
 * - nothing is dropped silently: every rejected line is a quarantine entry with a reason.
 */
export class TelemetryIngestor implements LogConsumer {
  readonly #ledger: TradeLedger;
  readonly #maxWindowTrades: number;
  readonly #now: () => Date;
  #binding: SessionBinding | null = null;
  #report: IngestorReport = { stats: emptyStats(), gaps: [], quarantine: [], trades: [], binding: null };

  constructor(o: TelemetryIngestorOptions) {
    if (o.transport !== 'synthetic') {
      throw new LogIngestError('TRANSPORT_NOT_HOMOLOGATED', 'Logs reais do jogo não são homologados no C02.1; só o transporte sintético é aceito (C02.2 depende de autorização do PO).');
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
    const b = (state as Partial<IngestorState>).binding;
    if (b !== null && !isBinding(b)) throw new LogIngestError('CHECKPOINT_CORRUPT', 'Estado do consumidor inválido no checkpoint.');
    this.#binding = b ?? null;
  }

  handle(batch: LogBatch): Promise<{ settled: number; state: IngestorState }> {
    const report: IngestorReport = { stats: emptyStats(), gaps: [...batch.gaps], quarantine: [], trades: [], binding: null };
    this.#report = report;
    const accepted = new Set<string>();
    let binding = this.#binding;
    let open: OpenWindow | null = null;
    let settled = 0;
    let settledBinding = binding;

    const quarantine = (r: LogRecord, reason: QuarantineReason, detail: string): void => {
      report.quarantine.push({ lineId: r.lineId, generation: r.generation, byteOffset: r.byteOffset, reason, detail });
      report.stats.quarantined++;
    };
    const quarantineWindow = (w: OpenWindow, reason: QuarantineReason, detail: string, extra?: LogRecord): void => {
      for (const r of extra === undefined ? w.lines : [...w.lines, extra]) quarantine(r, reason, detail);
    };

    batch.records.forEach((r, i) => {
      report.stats.linesRead++;
      if (binding !== null && (r.generation !== binding.generation || r.fileKey !== binding.fileKey)) binding = null;
      if (open !== null && r.generation !== open.generation) {
        quarantineWindow(open, 'incomplete-window', 'Janela aberta quando o arquivo mudou de geração.');
        open = null;
      }
      if (r.status !== 'ok' || r.text === null) {
        quarantine(r, r.status === 'oversized' ? 'oversized' : 'invalid-utf8', r.status === 'oversized' ? `Linha acima do limite (${r.byteLength} bytes).` : 'Bytes não são UTF-8 válido.');
      } else {
        const parsed = parseModLine(r.text);
        if (parsed.type === 'foreign') report.stats.foreignLines++;
        else if (parsed.type === 'invalid') quarantine(r, parsed.reason, parsed.detail);
        else {
          report.stats.modLines++;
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
                  report.stats.reloads++;
                  binding = next;
                } catch (e) {
                  if (!(e instanceof LedgerError)) throw e;
                  quarantine(r, LEDGER_REASON[e.code] ?? 'campaign-mismatch', e.message);
                  binding = null;
                }
              } else binding = next;
              break;
            }
            case 'window-begin':
              if (open !== null) quarantineWindow(open, 'incomplete-window', 'Nova janela antes do fim da anterior.');
              open = { readId: line.readId, fromMs: BigInt(line.fromMs), toMs: BigInt(line.toMs), generation: r.generation, lines: [r], trades: [], tooLarge: false };
              break;
            case 'trade': {
              const w: OpenWindow | null = open;
              if (w === null) quarantine(r, 'trade-outside-window', 'Trade sem janela aberta.');
              else if (line.readId !== w.readId) quarantine(r, 'window-mismatch', 'Trade de outra leitura dentro da janela.');
              else if (BigInt(line.gameTimeMs) < w.fromMs || BigInt(line.gameTimeMs) > w.toMs) quarantine(r, 'window-mismatch', 'Instante do trade fora do intervalo declarado da janela.');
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
              if (w === null || line.readId !== w.readId) {
                quarantine(r, 'window-mismatch', 'Fim de janela sem início correspondente.');
                break;
              }
              open = null;
              if (w.tooLarge) quarantineWindow(w, 'window-too-large', `Janela com mais de ${this.#maxWindowTrades} trades.`, r);
              else if (line.count !== w.trades.length) quarantineWindow(w, 'count-mismatch', `Fim de janela declara ${line.count} trades; ${w.trades.length} recebidos.`, r);
              else if (binding === null) quarantineWindow(w, 'session-unknown', 'Campanha/sessão não declaradas nesta geração do arquivo; nada é inferido.', r);
              else {
                const b: SessionBinding = binding;
                const observations: TradeObservation[] = w.trades.map((t) => ({
                  campaignId: b.campaignId,
                  gameTimeMs: t.gameTimeMs,
                  ware: t.ware,
                  buyerId: t.buyerId,
                  sellerId: t.sellerId,
                  unitPriceCents: t.unitPriceCents,
                  quantity: t.quantity,
                }));
                try {
                  const res = this.#ledger.ingest({ sessionId: b.sessionId, source: 'extra-ui-api-tradelog', observedAt: this.#now().toISOString(), trades: observations });
                  report.stats.windowsAccepted++;
                  report.stats.tradesAdded += res.added;
                  report.stats.tradesDuplicate += res.duplicates;
                  report.stats.tradesRevived += res.revived;
                  for (const { observation, occurrence } of assignOccurrences(observations)) accepted.add(computeTradeEventId(observation, occurrence));
                } catch (e) {
                  if (!(e instanceof LedgerError)) throw e;
                  quarantineWindow(w, LEDGER_REASON[e.code] ?? 'campaign-mismatch', e.message, r);
                }
              }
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
    }

    this.#binding = settledBinding;
    report.binding = settledBinding;
    report.trades = this.#ledger.active().filter((e) => accepted.has(e.eventId));
    return Promise.resolve({ settled, state: { binding: settledBinding } });
  }
}
