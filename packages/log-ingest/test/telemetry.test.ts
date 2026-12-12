import { rename, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { TradeLedger, validateTradeEvent } from '@aurora-x4/contracts';
import { TelemetryIngestor, parseModLine } from '@aurora-x4/log-ingest';
import { add, L, pipeline, put, window, workspace } from './helpers.js';

describe('R5: linhas do protocolo proposto → TradeEvent (contrato trade-event/0.1 inalterado)', () => {
  it('janela completa com sessão declarada vira eventos válidos, source extra-ui-api-tradelog', async () => {
    const ws = await workspace();
    await put(ws.log, L.foreign() + L.session('camp-A', 'sess-1') + window('r1', 100, 2));
    const p = await pipeline(ws);
    const out = await p.run();
    expect(out.settled).toBe(6);
    const rep = p.ingestor.report;
    expect(rep.stats).toMatchObject({ linesRead: 6, foreignLines: 1, modLines: 5, quarantined: 0, windowsAccepted: 1, tradesAdded: 2 });
    expect(rep.trades).toHaveLength(2);
    for (const e of rep.trades) {
      expect(validateTradeEvent(e)).toEqual([]);
      expect(e).toMatchObject({ campaignId: 'camp-A', sessionId: 'sess-1', source: 'extra-ui-api-tradelog', buyerId: '32', sellerId: '16' });
    }
    expect(rep.trades.map((e) => e.gameTimeMs)).toEqual(['100000', '101000']);
  });

  it('sem linha de sessão: janela em quarentena session-unknown; o nome do arquivo nunca é usado', async () => {
    const ws = await workspace();
    const named = path.join(path.dirname(ws.log), 'campaign=camp-A session=sess-1.txt');
    await put(named, window('r1', 1, 1));
    const p = await pipeline({ ...ws, log: named });
    await p.run();
    expect(p.ingestor.report.quarantine.map((q) => q.reason)).toEqual(['session-unknown', 'session-unknown', 'session-unknown']);
    expect(p.ledger.active()).toEqual([]);
  });

  it('linhas comuns do jogo são ignoradas e contadas; prefixo documentado da Lua Log API é aceito; marcador no meio vai para quarentena', () => {
    expect(parseModLine('[General] 1.0 [INFO   ] qualquer coisa')).toEqual({ type: 'foreign' });
    expect(parseModLine('[UI     ] 12.5 [INFO   ] AURORA-X4|v1|status|tradelog=unavailable')).toEqual({ type: 'mod', line: { kind: 'status', fields: { tradelog: 'unavailable' } } });
    expect(parseModLine('texto AURORA-X4|v1|status|a=b')).toMatchObject({ type: 'invalid', reason: 'marker-unexpected-position' });
  });

  it.each([
    ['versão desconhecida', 'AURORA-X4|v9|status|a=b', 'unknown-version'],
    ['tipo desconhecido', 'AURORA-X4|v1|explode|a=b', 'unknown-kind'],
    ['campo repetido', 'AURORA-X4|v1|window-end|read=r|read=r|count=0', 'malformed-field'],
    ['campo sem =', 'AURORA-X4|v1|window-end|read=r|count', 'malformed-field'],
    ['campo extra', 'AURORA-X4|v1|window-end|read=r|count=0|x=1', 'malformed-field'],
    ['caractere proibido', 'AURORA-X4|v1|window-end|read=r r|count=0', 'malformed-field'],
    ['preço negativo', 'AURORA-X4|v1|trade|read=r|t=1|ware=ore|buyer=1|seller=2|price=-1|amount=1', 'malformed-field'],
    ['quantidade zero', 'AURORA-X4|v1|trade|read=r|t=1|ware=ore|buyer=1|seller=2|price=1|amount=0', 'malformed-field'],
    ['id acima de 2^64', 'AURORA-X4|v1|trade|read=r|t=1|ware=ore|buyer=18446744073709551616|seller=2|price=1|amount=1', 'malformed-field'],
    ['id no formato do save ([0x..])', 'AURORA-X4|v1|trade|read=r|t=1|ware=ore|buyer=[0x10]|seller=2|price=1|amount=1', 'malformed-field'],
    ['janela invertida', 'AURORA-X4|v1|window-begin|read=r|from=5|to=4', 'malformed-field'],
    ['evento de sessão inválido', 'AURORA-X4|v1|session|campaign=c|session=s|event=died|t=0', 'malformed-field'],
  ])('linha inválida (%s)', (_n, line, reason) => {
    expect(parseModLine(line)).toMatchObject({ type: 'invalid', reason });
  });

  it('id 0 (sem objeto) vira null; tempo decimal vira ms inteiros sem float', () => {
    expect(parseModLine('AURORA-X4|v1|trade|read=r|t=29205.477|ware=ore|buyer=0|seller=16|price=5|amount=1')).toMatchObject({
      type: 'mod',
      line: { buyerId: null, sellerId: '16', gameTimeMs: '29205477' },
    });
  });

  it.each([
    ['contagem errada', L.session('c', 's') + L.begin('r', '1', '2') + L.trade('r', '1') + L.end('r', 2), 'count-mismatch', 3],
    ['trade fora de janela', L.session('c', 's') + L.trade('r', '1'), 'trade-outside-window', 1],
    // Revisão da Aurora (PR #6): corrupção interna invalida a janela inteira (begin, linha ruim, end).
    ['trade de outra leitura', L.session('c', 's') + L.begin('r', '1', '2') + L.trade('x', '1') + L.end('r', 0), 'window-corrupt', 3],
    ['instante fora do intervalo', L.session('c', 's') + L.begin('r', '1', '2') + L.trade('r', '3') + L.end('r', 0), 'window-corrupt', 3],
    ['fim sem início', L.session('c', 's') + L.end('r', 0), 'window-mismatch', 1],
    ['nova janela antes do fim', L.session('c', 's') + L.begin('a', '1', '1') + L.trade('a', '1') + window('b', 5, 1), 'incomplete-window', 2],
    ['sessão no meio da janela', L.session('c', 's') + L.begin('a', '1', '1') + L.session('c', 's2') + window('b', 5, 1), 'incomplete-window', 1],
  ])('janela inválida (%s), quarentena esperada: ver tabela', async (_n, text, reason, count) => {
    const ws = await workspace();
    await put(ws.log, text);
    const p = await pipeline(ws);
    await p.run();
    const q = p.ingestor.report.quarantine;
    expect(q.filter((x) => x.reason === reason)).toHaveLength(count);
    expect(q.every((x) => x.lineId.length === 64)).toBe(true);
  });

  it('linha inválida em UTF-8 e linha acima do limite entram na quarentena com o motivo', async () => {
    const ws = await workspace();
    await put(ws.log, Buffer.concat([Buffer.from(L.session('c', 's')), Buffer.from([0xff, 0xfe, 0x0a]), Buffer.from(`${'z'.repeat(200)}\n`)]));
    const p = await pipeline(ws, { maxLineBytes: 100 });
    await p.run();
    expect(p.ingestor.report.quarantine.map((q) => q.reason)).toEqual(['invalid-utf8', 'oversized']);
  });

  it('janelas sobrepostas (releitura inclusiva) não duplicam; dois trades idênticos no mesmo instante são dois eventos', async () => {
    const ws = await workspace();
    const twin = L.trade('r1', '10');
    const w1 = L.begin('r1', '10', '10') + twin + twin + L.end('r1', 2);
    const w2 = L.begin('r2', '10', '11') + L.trade('r2', '10') + L.trade('r2', '10') + L.trade('r2', '11', 'energycells') + L.end('r2', 3);
    await put(ws.log, L.session('c', 's') + w1 + w2);
    const p = await pipeline(ws);
    await p.run();
    expect(p.ingestor.report.stats).toMatchObject({ windowsAccepted: 2, tradesAdded: 3, tradesDuplicate: 2 });
    expect(p.ledger.active().map((e) => [e.gameTimeMs, e.occurrence])).toEqual([['10000', 0], ['10000', 1], ['11000', 0]]);
  });

  it('transporte game-log é recusado no C02.1 (logs reais não são homologados)', () => {
    expect(() => new TelemetryIngestor({ ledger: new TradeLedger(), transport: 'game-log' })).toThrow(expect.objectContaining({ code: 'TRANSPORT_NOT_HOMOLOGATED' }));
  });
});

describe('R3: checkpoint confirmado pelo consumidor, crash e replay idempotente', () => {
  it('janela que atravessa leituras: o checkpoint para no início da janela e o estado acompanha', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + L.begin('r', '1', '3') + L.trade('r', '1'));
    const p = await pipeline(ws);
    const a = await p.run();
    expect(a.settled).toBe(1); // só a linha de sessão está assentada
    expect(a.committed?.offset).toBe(String(Buffer.byteLength(L.session('c', 's'))));
    expect((await p.store.load())?.consumer).toMatchObject({ binding: expect.objectContaining({ campaignId: 'c', sessionId: 's' }), lineage: [{ sessionId: 's', campaignId: 'c', stale: false }] });
    await add(ws.log, L.trade('r', '2') + L.end('r', 2));
    // Reinício completo (novo processo: ledger e ingestor novos) retoma do início da janela.
    const restarted = await pipeline(ws);
    await restarted.run();
    expect(restarted.ingestor.report.stats).toMatchObject({ windowsAccepted: 1, tradesAdded: 2 });
    expect(restarted.ingestor.report.quarantine).toEqual([]);
  });

  it('crash do consumidor antes do commit: o mesmo lote volta (mesmos lineIds) e o ledger não duplica', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 3));
    const p = await pipeline(ws);
    const real = p.ingestor;
    let seen: string[] = [];
    const crashing = {
      restore: (s: unknown) => real.restore(s),
      handle: async (b: Parameters<typeof real.handle>[0]) => {
        seen = b.records.map((r) => r.lineId);
        await real.handle(b); // efeitos aplicados...
        throw new Error('crash antes do commit'); // ...e o processo cai antes de gravar o checkpoint
      },
    };
    await expect(p.run({ consumer: crashing })).rejects.toThrow('crash antes do commit');
    expect(await p.store.load()).toBeNull();
    const replay = await p.run();
    expect(replay.poll?.records.map((r) => r.lineId)).toEqual(seen);
    expect(p.ingestor.report.stats).toMatchObject({ tradesAdded: 0, tradesDuplicate: 3 });
    expect(p.ledger.active()).toHaveLength(3);
  });

  it('crash no meio da gravação do checkpoint: o anterior vale e o lote é reprocessado sem duplicar', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 2));
    const p = await pipeline(ws);
    await p.run();
    await add(ws.log, window('r2', 10, 2));
    const { FileCheckpointStore } = await import('@aurora-x4/log-ingest');
    const faulty = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log, faults: { afterTempWrite: () => { throw new Error('queda'); } } });
    await expect(p.run({ store: faulty })).rejects.toThrow('queda');
    const again = await p.run();
    expect(again.poll?.records).toHaveLength(4); // a segunda janela inteira de novo
    expect(p.ingestor.report.stats).toMatchObject({ tradesDuplicate: 2, tradesAdded: 0 });
    expect(p.ledger.active()).toHaveLength(4);
  });

  it('crash depois do commit: nada é reprocessado', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 2));
    const p = await pipeline(ws);
    await p.run();
    const second = await pipeline(ws);
    const out = await second.run();
    expect(out.poll?.records).toEqual([]);
    expect(out.wrote).toBe(false);
  });

  it('checkpoint corrompido: falha por padrão; com reset explícito, lacuna checkpoint-reset e replay identificável', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 1));
    const p = await pipeline(ws);
    await p.run();
    await writeFile(p.store.file, '{ quebrado');
    await expect(p.run()).rejects.toMatchObject({ code: 'CHECKPOINT_CORRUPT' });
    const out = await p.run({ onCorruptCheckpoint: 'reset' });
    expect(out.gaps.map((g) => [g.kind, g.exact])).toEqual([['checkpoint-reset', false]]);
    expect(p.ingestor.report.stats.tradesDuplicate).toBe(1);
  });

  it('estado do consumidor inválido no checkpoint → CHECKPOINT_CORRUPT', () => {
    const ing = new TelemetryIngestor({ ledger: new TradeLedger(), transport: 'synthetic' });
    expect(() => ing.restore({ binding: { campaignId: 1 } })).toThrow(expect.objectContaining({ code: 'CHECKPOINT_CORRUPT' }));
  });

  it('janela maior que o lote: quarentena window-too-large e a leitura progride (sem travar o checkpoint)', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('big', 1, 30) + window('ok', 100, 1));
    const p = await pipeline(ws, { maxRecords: 10 });
    const reasons: string[] = [];
    for (let i = 0; i < 10; i++) {
      const out = await p.run();
      reasons.push(...p.ingestor.report.quarantine.map((q) => q.reason));
      if (out.poll?.more !== true) break;
    }
    expect(reasons).toContain('window-too-large');
    expect(p.ledger.active().map((e) => e.gameTimeMs)).toEqual(['100000']); // a janela seguinte foi aceita
  });

  it('regressão: janela que só cruza o fim do lote não é rejeitada; o checkpoint para no início dela', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('a', 1, 3) + window('b', 10, 3)); // 1 + 5 + 5 linhas
    const p = await pipeline(ws, { maxRecords: 8 });
    const first = await p.run();
    expect(first.settled).toBe(6);
    expect(p.ingestor.report.quarantine).toEqual([]);
    await p.run();
    expect(p.ingestor.report.quarantine).toEqual([]);
    expect(p.ledger.active()).toHaveLength(6);
  });

  it('maxWindowTrades: janela com trades demais vai inteira para quarentena', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r', 1, 4));
    const ledger = new TradeLedger();
    const ing = new TelemetryIngestor({ ledger, transport: 'synthetic', maxWindowTrades: 3 });
    const p = await pipeline(ws, { consumer: ing }, ledger);
    await p.run();
    expect(ing.report.quarantine.map((q) => q.reason)).toEqual(Array(6).fill('window-too-large'));
    expect(ledger.active()).toEqual([]);
  });
});

describe('R4/R6: geração do arquivo, rotação e isolamento de campanhas', () => {
  it('nova geração (truncado e regravado além do offset) esquece o vínculo: trades ficam em quarentena até nova linha de sessão', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 1));
    const p = await pipeline(ws);
    await p.run();
    await truncate(ws.log, 0);
    await add(ws.log, window('r2', 5, 1) + L.session('c', 's2') + window('r3', 9, 1));
    await p.run();
    const rep = p.ingestor.report;
    expect(rep.gaps.map((g) => g.kind)).toEqual(['rewritten']); // conteúdo novo já passa do offset antigo
    expect(rep.quarantine.map((q) => q.reason)).toEqual(['session-unknown', 'session-unknown', 'session-unknown']);
    expect(rep.trades.map((e) => [e.sessionId, e.gameTimeMs])).toEqual([['s2', '9000']]);
  });

  it('rotação drenada: linhas antigas usam o vínculo da geração antiga; o arquivo novo exige nova sessão', async () => {
    const ws = await workspace();
    const rotated = path.join(path.dirname(ws.log), 'synthetic.txt.1');
    await put(ws.log, L.session('c', 's'));
    const p = await pipeline(ws, { rotatedPaths: [rotated] });
    await p.run();
    await add(ws.log, window('old', 1, 1));
    await rename(ws.log, rotated);
    await put(ws.log, window('new', 5, 1));
    await p.run();
    const rep = p.ingestor.report;
    expect(rep.gaps.map((g) => g.kind)).toEqual(['rotated-drained']);
    expect(rep.trades.map((e) => e.gameTimeMs)).toEqual(['1000']);
    expect(rep.quarantine.map((q) => q.reason)).toEqual(['session-unknown', 'session-unknown', 'session-unknown']);
  });

  it('duas campanhas no mesmo fluxo ficam separadas; reload de uma não toca a outra; sessão antiga é recusada', async () => {
    const ws = await workspace();
    await put(
      ws.log,
      L.session('A', 'a1') + window('w1', 100, 2) + L.session('B', 'b1') + window('w2', 100, 2) + L.session('A', 'a2', 'loaded', '100.5') + L.session('A', 'a1') + window('w3', 200, 1),
    );
    const p = await pipeline(ws);
    await p.run();
    const rep = p.ingestor.report;
    expect(rep.stats.reloads).toBe(1);
    const byCampaign = (c: string): string[] => p.ledger.active().filter((e) => e.campaignId === c).map((e) => e.gameTimeMs);
    expect(byCampaign('A')).toEqual(['100000']); // 101000 de a1 foi superseded pelo reload em 100.5
    expect(byCampaign('B')).toEqual(['100000', '101000']); // intocada
    // a linha "start A/a1" depois do reload e as 3 linhas da janela w3
    expect(rep.quarantine.map((q) => q.reason)).toEqual(['stale-session', 'stale-session', 'stale-session', 'stale-session']);
  });

  it('mesma sessão declarada em outra campanha → quarentena campaign-mismatch, nada atravessa campanhas', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('A', 'x') + window('w1', 1, 1) + L.session('B', 'x') + window('w2', 5, 1));
    const p = await pipeline(ws);
    await p.run();
    // a linha session B/x e as 3 linhas da janela w2
    expect(p.ingestor.report.quarantine.map((q) => q.reason)).toEqual(['campaign-mismatch', 'campaign-mismatch', 'campaign-mismatch', 'campaign-mismatch']);
    expect(p.ledger.active().map((e) => e.campaignId)).toEqual(['A']);
  });
});
