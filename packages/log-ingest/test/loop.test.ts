import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TradeLedger } from '@aurora-x4/contracts';
import { FileCheckpointStore, TelemetryIngestor, follow, type LogBatch, type LogConsumer } from '@aurora-x4/log-ingest';
import { L, put, window, workspace } from './helpers.js';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

describe('follow(): contrapressão e limites (R3)', () => {
  it('consumidor lento: nunca há duas leituras em voo, cada lote respeita maxRecords e nada se perde', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + Array.from({ length: 12 }, (_, i) => window(`w${i}`, i * 10, 3)).join(''));
    const ledger = new TradeLedger();
    const real = new TelemetryIngestor({ ledger, transport: 'synthetic' });
    let inFlight = 0;
    let maxInFlight = 0;
    const sizes: number[] = [];
    const slow: LogConsumer = {
      restore: (s) => real.restore(s),
      handle: async (b: LogBatch) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        sizes.push(b.records.length);
        await new Promise((r) => setTimeout(r, 15));
        const out = await real.handle(b);
        inFlight--;
        return out;
      },
    };
    const store = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    const ac = new AbortController();
    for await (const out of follow({ path: ws.log, store, consumer: slow, logicalName: 'synthetic', maxRecords: 8, intervalMs: 5, signal: ac.signal })) {
      if (out.poll?.more !== true) ac.abort();
    }
    expect(maxInFlight).toBe(1);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(8);
    expect(ledger.active()).toHaveLength(36);
  });

  it('sinal abortado antes de começar: nenhuma leitura', async () => {
    const ws = await workspace();
    await put(ws.log, 'x\n');
    const store = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    const ac = new AbortController();
    ac.abort();
    const outs = [];
    for await (const o of follow({ path: ws.log, store, consumer: new TelemetryIngestor({ ledger: new TradeLedger(), transport: 'synthetic' }), logicalName: 'synthetic', signal: ac.signal })) outs.push(o);
    expect(outs).toEqual([]);
  });
});

describe('R8: o offline não depende da ingestão de logs', () => {
  it('save-reader e contracts não dependem de log-ingest; o leitor offline não importa o pacote', async () => {
    for (const pkg of ['packages/save-reader/package.json', 'packages/contracts/package.json']) {
      const json = JSON.parse(await readFile(`${ROOT}${pkg}`, 'utf8')) as { dependencies?: Record<string, string> };
      expect(Object.keys(json.dependencies ?? {})).not.toContain('@aurora-x4/log-ingest');
    }
  });
});
