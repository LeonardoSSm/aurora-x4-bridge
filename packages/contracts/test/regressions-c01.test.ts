/**
 * C01 (issue #3, R6): pendências da homologação do C00 — limites de IDs nos dois lados do trade,
 * fronteira exata do rollback, reconciliação por eventId e recusa de sessões antigas.
 */
import { describe, expect, it } from 'vitest';
import { LedgerError, TRADE_EVENT_SCHEMA_VERSION, TradeLedger, computeTradeEventId, validateTradeEvent, type TradeEvent, type TradeObservation } from '../src/index.js';

const obs = (campaignId: string, gameTimeMs: string, extra: Partial<TradeObservation> = {}): TradeObservation => ({
  campaignId,
  gameTimeMs,
  ware: 'ore',
  buyerId: '535298',
  sellerId: '155007',
  unitPriceCents: '5535',
  quantity: '980',
  ...extra,
});

function event(over: Record<string, unknown>): Record<string, unknown> {
  const base = obs('camp-A', '1000');
  const e: TradeEvent = { schemaVersion: TRADE_EVENT_SCHEMA_VERSION, ...base, eventId: computeTradeEventId(base, 0), occurrence: 0, sessionId: 's1', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z' };
  return { ...e, ...over };
}

const read = (sessionId: string, trades: TradeObservation[], observedAt = '2026-01-01T00:00:00Z'): Parameters<TradeLedger['ingest']>[0] => ({ sessionId, source: 'save-economylog', observedAt, trades });

const codeOf = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof LedgerError ? e.code : `not-LedgerError: ${String(e)}`;
  }
  return undefined;
};

describe('R6 — limites uint64 valem para buyerId e sellerId', () => {
  const U64_MAX = '18446744073709551615';
  const I64_MAX_PLUS_1 = '9223372036854775808';
  const ERR = (f: string): string => `${f}: uint64 decimal string (1..2^64-1) or null required`;

  it.each(['buyerId', 'sellerId'])('%s aceita 1, 2^63, 2^64-1 e null explícito', (field) => {
    for (const ok of ['1', I64_MAX_PLUS_1, U64_MAX, null]) expect(validateTradeEvent(event({ [field]: ok })), `${field}=${String(ok)}`).toEqual([]);
  });

  it.each(['buyerId', 'sellerId'])('%s recusa 0, negativo, 2^64, zero à esquerda, número JS e ausência', (field) => {
    for (const bad of ['0', '-1', '18446744073709551616', '007', 155007, undefined]) {
      expect(validateTradeEvent(event({ [field]: bad })), `${field}=${String(bad)}`).toContain(ERR(field));
    }
  });
});

describe('R6 — rollback: fronteira exata, reconciliação e sessões antigas', () => {
  it('evento exatamente no instante carregado continua ativo; só t > corte é superseded', () => {
    const l = new TradeLedger();
    l.ingest(read('s1', [obs('camp-A', '999'), obs('camp-A', '1000'), obs('camp-A', '1001')]));
    expect(l.reload('camp-A', 's2', '1000')).toBe(1);
    expect(l.active().map((e) => e.gameTimeMs).sort()).toEqual(['1000', '999']);
    expect(l.gaps()).toEqual([{ campaignId: 'camp-A', sessionId: 's2', fromGameTimeMs: '1000', toGameTimeMs: '1001', reason: 'reload' }]);
  });

  it('reingerir o save carregado reconcilia por eventId: nada é duplicado nem ressuscitado indevidamente', () => {
    const l = new TradeLedger();
    l.ingest(read('s1', [obs('camp-A', '1000'), obs('camp-A', '1000'), obs('camp-A', '2000')]));
    l.reload('camp-A', 's2', '1000');
    // The loaded save contains the two identical trades at the cut (occurrences 0 and 1).
    expect(l.ingest(read('s2', [obs('camp-A', '1000'), obs('camp-A', '1000')]))).toEqual({ added: 0, duplicates: 2, revived: 0 });
    // The new timeline then produces a different trade after the cut.
    expect(l.ingest(read('s2', [obs('camp-A', '1000'), obs('camp-A', '1000'), obs('camp-A', '1500', { quantity: '1' })]))).toEqual({ added: 1, duplicates: 2, revived: 0 });
    expect(l.active()).toHaveLength(3);
    expect(l.entries().filter((e) => e.status === 'superseded').map((e) => e.event.gameTimeMs)).toEqual(['2000']);
  });

  it('sessão anterior ao reload é recusada com STALE_SESSION (inclusive lote vazio), sem efeito no ledger', () => {
    const l = new TradeLedger();
    l.ingest(read('s1', [obs('camp-A', '1000'), obs('camp-A', '2000')]));
    l.reload('camp-A', 's2', '1000');
    const before = JSON.stringify(l.entries());
    expect(codeOf(() => l.ingest(read('s1', [obs('camp-A', '2000')])))).toBe('STALE_SESSION');
    expect(codeOf(() => l.ingest(read('s1', [])))).toBe('STALE_SESSION');
    expect(JSON.stringify(l.entries())).toBe(before);
    // The stale session's superseded event was not revived.
    expect(l.active().map((e) => e.gameTimeMs)).toEqual(['1000']);
  });

  it('sessão antiga de OUTRA campanha não é afetada pelo reload', () => {
    const l = new TradeLedger();
    l.ingest(read('A1', [obs('camp-A', '1000')]));
    l.ingest(read('B1', [obs('camp-B', '1000')]));
    l.reload('camp-A', 'A2', '0');
    expect(l.ingest(read('B1', [obs('camp-B', '2000')]))).toEqual({ added: 1, duplicates: 0, revived: 0 });
  });

  it('códigos de erro tipados: CAMPAIGN_MISMATCH e MIXED_CAMPAIGNS', () => {
    const l = new TradeLedger();
    l.ingest(read('s1', [obs('camp-A', '1')]));
    expect(codeOf(() => l.ingest(read('s1', [obs('camp-B', '1')])))).toBe('CAMPAIGN_MISMATCH');
    expect(codeOf(() => l.reload('camp-B', 's1', '0'))).toBe('CAMPAIGN_MISMATCH');
    expect(codeOf(() => l.ingest(read('s3', [obs('camp-A', '1'), obs('camp-B', '1')])))).toBe('MIXED_CAMPAIGNS');
  });

  it('a nova sessão do reload pode continuar ingerindo; segundo reload torna a anterior antiga', () => {
    const l = new TradeLedger();
    l.ingest(read('s1', [obs('camp-A', '1000')]));
    l.reload('camp-A', 's2', '1000');
    l.ingest(read('s2', [obs('camp-A', '3000')]));
    expect(l.reload('camp-A', 's3', '1000')).toBe(1);
    expect(codeOf(() => l.ingest(read('s2', [])))).toBe('STALE_SESSION');
    expect(codeOf(() => l.ingest(read('s1', [])))).toBe('STALE_SESSION');
  });
});
