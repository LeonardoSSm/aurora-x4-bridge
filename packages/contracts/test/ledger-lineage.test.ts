// API aditiva do TradeLedger para a revisão do PR #6 (linhagem persistida entre processos).
import { describe, expect, it } from 'vitest';
import { assignOccurrences, computeTradeEventId, LedgerError, TradeLedger, type TradeObservation } from '../src/index.js';

const obs = (t: string, campaignId = 'A'): TradeObservation => ({ campaignId, gameTimeMs: t, ware: 'ore', buyerId: '32', sellerId: '16', unitPriceCents: '1000', quantity: '5' });
const read = (sessionId: string, trades: TradeObservation[]) => ({ sessionId, source: 'extra-ui-api-tradelog' as const, observedAt: '2026-12-12T00:00:00.000Z', trades });
const code = (f: () => void): string | null => {
  try {
    f();
    return null;
  } catch (e) {
    return e instanceof LedgerError ? e.code : 'other';
  }
};

describe('TradeLedger: linhagem de sessões', () => {
  it('lineage exporta campanha e staleness; restoreLineage num ledger novo reproduz as recusas', () => {
    const a = new TradeLedger();
    a.declareSession('s1', 'A');
    a.reload('A', 's2', '50');
    a.declareSession('x', 'B');
    expect(a.lineage()).toEqual([
      { sessionId: 's1', campaignId: 'A', stale: true },
      { sessionId: 's2', campaignId: 'A', stale: false },
      { sessionId: 'x', campaignId: 'B', stale: false },
    ]);
    const b = new TradeLedger();
    b.restoreLineage(a.lineage());
    expect(code(() => b.ingest(read('s1', [obs('60')])))).toBe('STALE_SESSION');
    expect(code(() => b.declareSession('s1', 'A'))).toBe('STALE_SESSION');
    expect(code(() => b.ingest(read('x', [obs('1', 'A')])))).toBe('CAMPAIGN_MISMATCH');
    expect(b.ingest(read('s2', [obs('60')])).added).toBe(1);
  });

  it('contradição com o ledger ou dentro da própria linhagem → CAMPAIGN_MISMATCH, nada é mesclado', () => {
    const l = new TradeLedger();
    l.declareSession('s1', 'A');
    expect(code(() => l.restoreLineage([{ sessionId: 'n', campaignId: 'A', stale: true }, { sessionId: 's1', campaignId: 'B', stale: false }]))).toBe('CAMPAIGN_MISMATCH');
    expect(l.lineage()).toEqual([{ sessionId: 's1', campaignId: 'A', stale: false }]);
    const fresh = new TradeLedger();
    expect(code(() => fresh.restoreLineage([{ sessionId: 's', campaignId: 'A', stale: false }, { sessionId: 's', campaignId: 'B', stale: false }]))).toBe('CAMPAIGN_MISMATCH');
    expect(fresh.lineage()).toEqual([]);
  });

  it('staleness só cresce: restaurar stale:false não reabilita uma sessão substituída', () => {
    const l = new TradeLedger();
    l.declareSession('s1', 'A');
    l.reload('A', 's2', '0');
    l.restoreLineage([{ sessionId: 's1', campaignId: 'A', stale: false }]);
    expect(l.lineage()[0]).toEqual({ sessionId: 's1', campaignId: 'A', stale: true });
  });

  it('declareSession aplica as mesmas regras da ingestão', () => {
    const l = new TradeLedger();
    l.declareSession('s', 'A');
    expect(code(() => l.declareSession('s', 'B'))).toBe('CAMPAIGN_MISMATCH');
    expect(code(() => l.declareSession('s', 'A'))).toBeNull();
  });

  it('statusOf: null, active, superseded e revivido', () => {
    const l = new TradeLedger();
    const o = obs('100');
    const [first] = assignOccurrences([o]);
    if (first === undefined) throw new Error('sem ocorrência');
    const id = computeTradeEventId(first.observation, first.occurrence);
    expect(l.statusOf(id)).toBeNull();
    l.ingest(read('s1', [o]));
    expect(l.statusOf(id)).toBe('active');
    l.reload('A', 's2', '50');
    expect(l.statusOf(id)).toBe('superseded');
    l.ingest(read('s2', [o]));
    expect(l.statusOf(id)).toBe('active');
  });
});
