import { describe, expect, it } from 'vitest';
import { TradeLedger, assignOccurrences, computeTradeEventId, validateTradeEvent, type TradeObservation } from '../src/index.js';

const base: TradeObservation = {
  campaignId: '00000000-0000-4000-8000-000000000001',
  gameTimeMs: '12000100',
  ware: 'ore',
  buyerId: '535298',
  sellerId: '155007',
  unitPriceCents: '5535',
  quantity: '980',
};
const at = (ms: string, extra: Partial<TradeObservation> = {}): TradeObservation => ({ ...base, gameTimeMs: ms, ...extra });

describe('identidade de eventos de trade', () => {
  it('trades idênticos no mesmo instante são eventos distintos (occurrence 0 e 1)', () => {
    const r = assignOccurrences([base, base, at('12000200')]);
    expect(r.map((x) => x.occurrence)).toEqual([0, 0 + 1, 0]);
    expect(computeTradeEventId(base, 0)).not.toBe(computeTradeEventId(base, 1));
  });

  it('id é determinístico e independe da fonte e da sessão', () => {
    const l1 = new TradeLedger();
    const l2 = new TradeLedger();
    l1.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [base] });
    l2.ingest({ sessionId: 's9', source: 'extra-ui-api-tradelog', observedAt: '2026-02-01T00:00:00Z', trades: [base] });
    expect(l1.active()[0]?.eventId).toBe(l2.active()[0]?.eventId);
  });

  it('mudar qualquer campo do tuplo muda o id', () => {
    const id = computeTradeEventId(base, 0);
    for (const change of [{ ware: 'water' }, { buyerId: null }, { unitPriceCents: '5536' }, { quantity: '981' }, { gameTimeMs: '12000101' }, { campaignId: 'other' }]) {
      expect(computeTradeEventId({ ...base, ...change }, 0)).not.toBe(id);
    }
  });
});

describe('ledger de referência: deduplicação, janelas sobrepostas e rollback', () => {
  it('reler a janela a partir do último instante (inclusive) não duplica e mantém os idênticos', () => {
    const l = new TradeLedger();
    const r1 = l.ingest({ sessionId: 's1', source: 'extra-ui-api-tradelog', observedAt: '2026-01-01T00:00:00Z', trades: [at('1000'), base, base] });
    expect(r1).toEqual({ added: 3, duplicates: 0, revived: 0 });
    // Next window starts at 12000100 inclusive: both identical trades are re-read plus one new.
    const r2 = l.ingest({ sessionId: 's1', source: 'extra-ui-api-tradelog', observedAt: '2026-01-01T00:01:00Z', trades: [base, base, at('13000000')] });
    expect(r2).toEqual({ added: 1, duplicates: 2, revived: 0 });
    expect(l.active()).toHaveLength(4);
  });

  it('recarregar save marca como superseded tudo após o instante carregado e registra lacuna', () => {
    const l = new TradeLedger();
    l.ingest({ sessionId: 's1', source: 'extra-ui-api-tradelog', observedAt: '2026-01-01T00:00:00Z', trades: [at('1000'), at('2000'), at('3000')] });
    const n = l.reload(base.campaignId, 's2', '1500');
    expect(n).toBe(2);
    expect(l.active().map((e) => e.gameTimeMs)).toEqual(['1000']);
    expect(l.entries().filter((e) => e.status === 'superseded').every((e) => e.supersededBy === 's2')).toBe(true);
    expect(l.gaps()).toEqual([{ campaignId: base.campaignId, sessionId: 's2', fromGameTimeMs: '1500', toGameTimeMs: '3000', reason: 'reload' }]);
    // New timeline: a different trade at 2500 and an indistinguishable one at 3000 (revived).
    const r = l.ingest({ sessionId: 's2', source: 'extra-ui-api-tradelog', observedAt: '2026-01-01T00:05:00Z', trades: [at('2500'), at('3000')] });
    expect(r).toEqual({ added: 1, duplicates: 0, revived: 1 });
    expect(l.active().map((e) => [e.gameTimeMs, e.sessionId])).toEqual([
      ['1000', 's1'],
      ['3000', 's2'],
      ['2500', 's2'],
    ]);
  });

  it('eventos produzidos pelo ledger respeitam o contrato', () => {
    const l = new TradeLedger();
    l.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [base, { ...base, buyerId: null }] });
    for (const e of l.active()) expect(validateTradeEvent(e)).toEqual([]);
  });
});

describe('validação do contrato', () => {
  it('rejeita números JS, dinheiro decimal, quantidade zero e fonte desconhecida', () => {
    const ok = new TradeLedger();
    ok.ingest({ sessionId: 's', source: 'save-economylog', observedAt: '2026-01-01T00:00:00Z', trades: [base] });
    const good = ok.active()[0];
    expect(validateTradeEvent({ ...good, unitPriceCents: 5535 })).toContain('unitPriceCents: int64 decimal string required');
    expect(validateTradeEvent({ ...good, unitPriceCents: '55.35' })).toContain('unitPriceCents: int64 decimal string required');
    expect(validateTradeEvent({ ...good, buyerId: 535298 })).toContain('buyerId: uint64 decimal string (1..2^64-1) or null required');
    expect(validateTradeEvent({ ...good, quantity: '0' })).toContain('quantity: must be > 0');
    expect(validateTradeEvent({ ...good, source: 'chatgpt' })).toContain('source');
    expect(validateTradeEvent({ ...good, observedAt: 'ontem' })).toContain('observedAt: ISO 8601 required');
    expect(validateTradeEvent(null)).toEqual(['not an object']);
  });
});
