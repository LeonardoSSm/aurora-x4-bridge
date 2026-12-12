import { createHash } from 'node:crypto';
import { isInt64String, isUInt64IdString, type Int64String, type UInt64IdString } from './primitives.js';

/**
 * Incremental trade contract (specification for C01/C02; reference implementation only in C00).
 * See docs/contracts/trade-event.md for the full rules.
 */
export const TRADE_EVENT_SCHEMA_VERSION = 'aurora-x4.trade-event/0.1' as const;

/**
 * - save-economylog: `savegame/economylog/entries[@type=trade]/log` read from a save (snapshot-derived).
 * - extra-ui-api-tradelog: `ExtraUI.GetEconomyTradeLog` relayed by a future optional adapter (live).
 */
export type TradeSource = 'save-economylog' | 'extra-ui-api-tradelog';

/** A trade as normalised from any source, before identity is assigned. */
export interface TradeObservation {
  campaignId: string;
  gameTimeMs: Int64String;
  ware: string;
  /** Unsigned 64-bit object id (1..2^64-1) as decimal string; null when the source names no object. */
  buyerId: UInt64IdString | null;
  sellerId: UInt64IdString | null;
  unitPriceCents: Int64String;
  quantity: Int64String;
}

export interface TradeEvent extends TradeObservation {
  schemaVersion: typeof TRADE_EVENT_SCHEMA_VERSION;
  /** Content-derived id: sha256(canonical tuple + occurrence). Independent of source and session. */
  eventId: string;
  /** 0-based index among identical tuples at the same gameTimeMs within one read. */
  occurrence: number;
  /** Continuous-play lineage; a new session starts at every save load. */
  sessionId: string;
  source: TradeSource;
  /** Wall-clock time the collector observed the event (ISO 8601). */
  observedAt: string;
}

const FIELD_SEP = '\u001f';

export function canonicalTradeTuple(t: TradeObservation): string {
  return [t.campaignId, t.gameTimeMs, t.ware, t.buyerId ?? '', t.sellerId ?? '', t.unitPriceCents, t.quantity].join(FIELD_SEP);
}

export function computeTradeEventId(t: TradeObservation, occurrence: number): string {
  return createHash('sha256').update(`${TRADE_EVENT_SCHEMA_VERSION}${FIELD_SEP}${canonicalTradeTuple(t)}${FIELD_SEP}${occurrence}`).digest('hex');
}

/**
 * Assigns occurrence numbers to one read (one window of a source), preserving source order.
 * Two identical trades at the same instant are two events (occurrence 0 and 1), not a duplicate.
 *
 * Precondition (see trade-event.md, "janela"): every read starts at the last fully seen gameTimeMs,
 * inclusive, so the whole group of that instant is re-read and gets the same numbering again.
 */
export function assignOccurrences(batch: readonly TradeObservation[]): { observation: TradeObservation; occurrence: number }[] {
  const seen = new Map<string, number>();
  return batch.map((observation) => {
    const key = canonicalTradeTuple(observation);
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return { observation, occurrence };
  });
}

/** Returns a list of contract violations; empty means valid. */
export function validateTradeEvent(value: unknown): string[] {
  const errors: string[] = [];
  if (typeof value !== 'object' || value === null) return ['not an object'];
  const v = value as Record<string, unknown>;
  if (v['schemaVersion'] !== TRADE_EVENT_SCHEMA_VERSION) errors.push('schemaVersion');
  for (const k of ['eventId', 'campaignId', 'sessionId', 'ware', 'observedAt']) {
    if (typeof v[k] !== 'string' || v[k] === '') errors.push(`${k}: non-empty string required`);
  }
  for (const k of ['gameTimeMs', 'unitPriceCents', 'quantity']) {
    if (!isInt64String(v[k])) errors.push(`${k}: int64 decimal string required`);
  }
  for (const k of ['buyerId', 'sellerId']) {
    if (v[k] !== null && !isUInt64IdString(v[k])) errors.push(`${k}: uint64 decimal string (1..2^64-1) or null required`);
  }
  if (isInt64String(v['quantity']) && BigInt(v['quantity']) <= 0n) errors.push('quantity: must be > 0');
  if (isInt64String(v['unitPriceCents']) && BigInt(v['unitPriceCents']) < 0n) errors.push('unitPriceCents: must be >= 0');
  if (!Number.isInteger(v['occurrence']) || (v['occurrence'] as number) < 0) errors.push('occurrence: integer >= 0 required');
  if (v['source'] !== 'save-economylog' && v['source'] !== 'extra-ui-api-tradelog') errors.push('source');
  if (typeof v['observedAt'] === 'string' && Number.isNaN(Date.parse(v['observedAt']))) errors.push('observedAt: ISO 8601 required');
  return errors;
}

export type LedgerStatus = 'active' | 'superseded';

export interface LedgerEntry {
  event: TradeEvent;
  status: LedgerStatus;
  /** Session that superseded this entry on reload, if any. */
  supersededBy?: string;
}

export interface Gap {
  campaignId: string;
  sessionId: string;
  fromGameTimeMs: Int64String;
  toGameTimeMs: Int64String;
  reason: 'history-truncated' | 'reload';
}

export type LedgerErrorCode = 'CAMPAIGN_MISMATCH' | 'MIXED_CAMPAIGNS' | 'STALE_SESSION';

export class LedgerError extends Error {
  readonly code: LedgerErrorCode;
  constructor(code: LedgerErrorCode, message: string) {
    super(message);
    this.name = 'LedgerError';
    this.code = code;
  }
}

/**
 * In-memory reference ledger that pins down the dedup and rollback semantics with tests.
 * Persistence (SQLite) is C03; this class is not meant for production use.
 */
/**
 * Lineage of one session known to a ledger: its campaign, and whether a later reload of that campaign
 * replaced it. This is the minimum a restarted collector needs to keep refusing stale sessions and
 * sessions reused across campaigns, without keeping the trades themselves.
 */
export interface SessionLineageEntry {
  sessionId: string;
  campaignId: string;
  stale: boolean;
}

export class TradeLedger {
  readonly #entries = new Map<string, LedgerEntry>();
  readonly #gaps: Gap[] = [];
  /** Every session belongs to exactly one campaign; rollback never crosses campaigns. */
  readonly #sessionCampaign = new Map<string, string>();
  /** Sessions of a campaign that a later reload replaced: their reads describe a timeline that no longer exists. */
  readonly #staleSessions = new Set<string>();

  #bindSession(sessionId: string, campaignId: string): void {
    const bound = this.#sessionCampaign.get(sessionId);
    if (bound !== undefined && bound !== campaignId) {
      throw new LedgerError('CAMPAIGN_MISMATCH', `Sessão ${sessionId} já pertence a outra campanha; uma sessão não pode atravessar campanhas.`);
    }
    if (this.#staleSessions.has(sessionId)) {
      throw new LedgerError('STALE_SESSION', `Sessão ${sessionId} foi substituída por um carregamento de save desta campanha; eventos dela são recusados.`);
    }
    this.#sessionCampaign.set(sessionId, campaignId);
  }

  /** Ingests one read. Returns how many events were new (re-observed ids are ignored or revived). */
  ingest(read: { sessionId: string; source: TradeSource; observedAt: string; trades: readonly TradeObservation[] }): { added: number; duplicates: number; revived: number } {
    const campaigns = new Set(read.trades.map((t) => t.campaignId));
    if (campaigns.size > 1) throw new LedgerError('MIXED_CAMPAIGNS', 'Um lote de ingestão não pode misturar campanhas.');
    const [campaignId] = campaigns;
    if (campaignId !== undefined) this.#bindSession(read.sessionId, campaignId);
    else if (this.#staleSessions.has(read.sessionId)) {
      throw new LedgerError('STALE_SESSION', `Sessão ${read.sessionId} foi substituída por um carregamento de save; eventos dela são recusados.`);
    }
    let added = 0;
    let duplicates = 0;
    let revived = 0;
    for (const { observation, occurrence } of assignOccurrences(read.trades)) {
      const eventId = computeTradeEventId(observation, occurrence);
      const existing = this.#entries.get(eventId);
      if (existing?.status === 'active') {
        duplicates++;
        continue;
      }
      const event: TradeEvent = {
        schemaVersion: TRADE_EVENT_SCHEMA_VERSION,
        ...observation,
        eventId,
        occurrence,
        sessionId: read.sessionId,
        source: read.source,
        observedAt: read.observedAt,
      };
      if (existing) revived++;
      else added++;
      this.#entries.set(eventId, { event, status: 'active' });
    }
    return { added, duplicates, revived };
  }

  /**
   * A save of `campaignId` was loaded: game time jumps back to `loadedGameTimeMs`. Everything of that
   * campaign observed after that instant in earlier sessions did not happen in the loaded timeline and is
   * superseded (kept for audit). Events of other campaigns are never touched.
   *
   * Boundary: an event at exactly `loadedGameTimeMs` is part of the loaded save and stays active; only
   * `t > loadedGameTimeMs` is superseded. Re-ingesting the loaded save reconciles by `eventId`
   * (those events count as duplicates). Every other session of the campaign becomes stale: later
   * ingestion from it is refused with STALE_SESSION.
   */
  reload(campaignId: string, newSessionId: string, loadedGameTimeMs: Int64String): number {
    this.#bindSession(newSessionId, campaignId);
    for (const [session, campaign] of this.#sessionCampaign) {
      if (campaign === campaignId && session !== newSessionId) this.#staleSessions.add(session);
    }
    const cut = BigInt(loadedGameTimeMs);
    let count = 0;
    let maxSeen = -1n;
    for (const entry of this.#entries.values()) {
      const t = BigInt(entry.event.gameTimeMs);
      if (entry.event.campaignId === campaignId && entry.status === 'active' && t > cut && entry.event.sessionId !== newSessionId) {
        entry.status = 'superseded';
        entry.supersededBy = newSessionId;
        count++;
        if (t > maxSeen) maxSeen = t;
      }
    }
    if (count > 0) {
      this.#gaps.push({ campaignId, sessionId: newSessionId, fromGameTimeMs: loadedGameTimeMs, toGameTimeMs: maxSeen.toString(), reason: 'reload' });
    }
    return count;
  }

  /**
   * Declares that `sessionId` belongs to `campaignId` before any trade arrives (a session start). Same
   * checks as ingestion: CAMPAIGN_MISMATCH when the session belongs to another campaign, STALE_SESSION when
   * a reload replaced it. Without this, a session with no trades yet would escape a later reload.
   */
  declareSession(sessionId: string, campaignId: string): void {
    this.#bindSession(sessionId, campaignId);
  }

  /** Session lineage, in the order sessions were first seen. */
  lineage(): SessionLineageEntry[] {
    return [...this.#sessionCampaign].map(([sessionId, campaignId]) => ({ sessionId, campaignId, stale: this.#staleSessions.has(sessionId) }));
  }

  /**
   * Merges a lineage persisted by an earlier process. Staleness only grows (a stale session never becomes
   * fresh again). A session already bound to another campaign is a contradiction: CAMPAIGN_MISMATCH,
   * nothing merged.
   */
  restoreLineage(entries: readonly SessionLineageEntry[]): void {
    const seen = new Map<string, string>();
    for (const e of entries) {
      const bound = seen.get(e.sessionId) ?? this.#sessionCampaign.get(e.sessionId);
      if (bound !== undefined && bound !== e.campaignId) {
        throw new LedgerError('CAMPAIGN_MISMATCH', `Linhagem persistida contradiz o ledger: sessão ${e.sessionId} em duas campanhas.`);
      }
      seen.set(e.sessionId, e.campaignId);
    }
    for (const e of entries) {
      this.#sessionCampaign.set(e.sessionId, e.campaignId);
      if (e.stale) this.#staleSessions.add(e.sessionId);
    }
  }

  /** Records that the source's limited history no longer covers an interval. */
  recordGap(gap: Gap): void {
    this.#gaps.push(gap);
  }

  /** Status of one event id: active, superseded, or null when never seen. */
  statusOf(eventId: string): 'active' | 'superseded' | null {
    return this.#entries.get(eventId)?.status ?? null;
  }

  active(): TradeEvent[] {
    return [...this.#entries.values()].filter((e) => e.status === 'active').map((e) => e.event);
  }

  entries(): readonly LedgerEntry[] {
    return [...this.#entries.values()];
  }

  gaps(): readonly Gap[] {
    return [...this.#gaps];
  }
}
