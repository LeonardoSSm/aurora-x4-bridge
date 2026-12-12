/**
 * Regressões da revisão de homologação do C00 (PR #2): bloqueadores P1 da Aurora.
 */
import { describe, expect, it } from 'vitest';
import {
  TRADE_EVENT_SCHEMA_VERSION,
  TradeLedger,
  computeTradeEventId,
  creditsToCents,
  isUInt64IdString,
  normalizeX4Id,
  validateTradeEvent,
  type TradeEvent,
  type TradeObservation,
} from '../src/index.js';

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

function eventWith(ids: { buyerId: unknown; sellerId?: unknown }): Record<string, unknown> {
  const base = obs('camp-A', '1000');
  const e: TradeEvent = {
    schemaVersion: TRADE_EVENT_SCHEMA_VERSION,
    ...base,
    eventId: computeTradeEventId(base, 0),
    occurrence: 0,
    sessionId: 's1',
    source: 'save-economylog',
    observedAt: '2026-01-01T00:00:00Z',
  };
  // `in`, not `??`: an explicit sellerId null must reach the validator as null (C00 review note).
  return { ...e, buyerId: ids.buyerId, sellerId: 'sellerId' in ids ? ids.sellerId : e.sellerId };
}

describe('P1 — IDs de objeto são uint64 canônicos (1..2^64-1) ou null', () => {
  const U64_MAX = '18446744073709551615';
  const I64_MAX_PLUS_1 = '9223372036854775808';

  it('isUInt64IdString: aceita 1, 2^63 e 2^64-1; recusa 0, negativo, overflow, zeros à esquerda, não-string', () => {
    for (const ok of ['1', '155007', I64_MAX_PLUS_1, U64_MAX]) expect(isUInt64IdString(ok), ok).toBe(true);
    for (const bad of ['0', '-1', '-155007', '18446744073709551616', '007', '', ' 1', '1.0', '0x10', 155007, 155007n, null, undefined]) {
      expect(isUInt64IdString(bad), String(bad)).toBe(false);
    }
  });

  it('validateTradeEvent aceita IDs acima de 2^63-1 e null', () => {
    expect(validateTradeEvent(eventWith({ buyerId: U64_MAX, sellerId: I64_MAX_PLUS_1 }))).toEqual([]);
    expect(validateTradeEvent(eventWith({ buyerId: null, sellerId: null }))).toEqual([]);
  });

  it.each([['0'], ['-1'], ['18446744073709551616'], ['007'], [155007], [2 ** 53 + 2]])('validateTradeEvent recusa buyerId %j', (bad) => {
    expect(validateTradeEvent(eventWith({ buyerId: bad }))).toContain('buyerId: uint64 decimal string (1..2^64-1) or null required');
  });

  it('normalizador e validador concordam: id máximo normalizado gera evento válido no ledger', () => {
    const max = normalizeX4Id('[0xffffffffffffffff]');
    expect(max).toBe(U64_MAX);
    const l = new TradeLedger();
    l.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [obs('camp-A', '1000', { buyerId: max ?? null })] });
    const [e] = l.active();
    expect(e && validateTradeEvent(e)).toEqual([]);
  });

  it('o que o normalizador recusa o validador também recusa', () => {
    expect(normalizeX4Id(-1)).toBeUndefined();
    expect(normalizeX4Id('18446744073709551616')).toBeUndefined();
    expect(normalizeX4Id(2 ** 53 + 2)).toBeUndefined();
    expect(normalizeX4Id(0)).toBeNull();
  });

  it('dinheiro continua int64 com sinal (não é afetado pela regra de IDs)', () => {
    const e = eventWith({ buyerId: '1' });
    expect(validateTradeEvent({ ...e, unitPriceCents: '9223372036854775807' })).toEqual([]);
    expect(validateTradeEvent({ ...e, unitPriceCents: '9223372036854775808' })).toContain('unitPriceCents: int64 decimal string required');
  });
});

describe('P1 — rollback isolado por campanha', () => {
  it('recarregar a campanha A não invalida eventos da campanha B', () => {
    const l = new TradeLedger();
    l.ingest({ sessionId: 'A1', source: 'extra-ui-api-tradelog', observedAt: '2026-01-01T00:00:00Z', trades: [obs('camp-A', '1000'), obs('camp-A', '3000')] });
    l.ingest({ sessionId: 'B1', source: 'extra-ui-api-tradelog', observedAt: '2026-01-01T00:00:00Z', trades: [obs('camp-B', '2000'), obs('camp-B', '5000')] });
    const n = l.reload('camp-A', 'A2', '1500');
    expect(n).toBe(1);
    const active = l.active().map((e) => `${e.campaignId}@${e.gameTimeMs}`).sort();
    expect(active).toEqual(['camp-A@1000', 'camp-B@2000', 'camp-B@5000']);
    expect(l.gaps()).toEqual([{ campaignId: 'camp-A', sessionId: 'A2', fromGameTimeMs: '1500', toGameTimeMs: '3000', reason: 'reload' }]);
  });

  it('uma sessão pertence a uma única campanha', () => {
    const l = new TradeLedger();
    l.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [obs('camp-A', '1000')] });
    expect(() => l.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [obs('camp-B', '1000')] })).toThrow(/campanha/);
    expect(() => l.reload('camp-B', 's1', '0')).toThrow(/campanha/);
  });

  it('um lote de ingestão não mistura campanhas', () => {
    const l = new TradeLedger();
    expect(() => l.ingest({ sessionId: 's9', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [obs('camp-A', '1'), obs('camp-B', '2')] })).toThrow(/campanha/);
    expect(l.active()).toEqual([]);
  });

  it('lacunas registradas manualmente exigem campanha', () => {
    const l = new TradeLedger();
    l.recordGap({ campaignId: 'camp-B', sessionId: 'B1', fromGameTimeMs: '0', toGameTimeMs: '10', reason: 'history-truncated' });
    expect(l.gaps()[0]?.campaignId).toBe('camp-B');
  });
});

describe('P1 — conversão de créditos para centavos (para quando a unidade for confirmada)', () => {
  it('multiplica por 100 em BigInt, preservando valores acima de 2^53', () => {
    expect(creditsToCents('17493046')).toBe('1749304600');
    expect(creditsToCents('-250')).toBe('-25000');
    expect(creditsToCents('0')).toBe('0');
    expect(creditsToCents('90071992547409')).toBe('9007199254740900');
  });

  it('recusa estouro de int64 e entradas não inteiras', () => {
    expect(creditsToCents('92233720368547758')).toBe('9223372036854775800');
    expect(creditsToCents('92233720368547759')).toBeNull();
    expect(creditsToCents('-92233720368547759')).toBeNull();
    for (const bad of ['1.5', '1e3', '', 'abc']) expect(creditsToCents(bad)).toBeNull();
  });
});
