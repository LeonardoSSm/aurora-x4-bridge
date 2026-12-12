// Regressões da revisão da Aurora no PR #6 (e dos dois achados do Codex). Cada teste reproduz um problema
// apontado; foram escritos e vistos falhando antes das correções (docs/evidence/c02-evidence.md, seção 8).
import { mkdir, open, readFile, rename, symlink, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TradeLedger } from '@aurora-x4/contracts';
import { FileCheckpointStore, TelemetryIngestor, parseModLine, pollLog } from '@aurora-x4/log-ingest';
import { L, pipeline, put, tempDir, window, workspace } from './helpers.js';

afterEach(() => {
  vi.restoreAllMocks();
});

const dirLink = (target: string, link: string): Promise<void> => symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir');

describe('Codex: tipo de linha comparado só com propriedades próprias', () => {
  it.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('AURORA-X4|v1|%s → unknown-kind, sem exceção', (kind) => {
    expect(parseModLine(`AURORA-X4|v1|${kind}|a=b`)).toMatchObject({ type: 'invalid', reason: 'unknown-kind' });
  });

  it('a linha maliciosa não aborta o lote: a janela seguinte é aceita e o checkpoint avança', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + 'AURORA-X4|v1|constructor\n' + window('r', 1, 1));
    const p = await pipeline(ws);
    const out = await p.run();
    expect(out.settled).toBe(5);
    expect(p.ledger.active()).toHaveLength(1);
  });
});

describe('P1 — integridade das janelas', () => {
  it.each([
    ['trade de outra leitura, contagem coincidente', L.begin('r', '1', '3') + L.trade('r', '1') + L.trade('x', '2') + L.trade('r', '3') + L.end('r', 2)],
    ['trade fora do intervalo, contagem coincidente', L.begin('r', '1', '3') + L.trade('r', '1') + L.trade('r', '9') + L.end('r', 1)],
    ['linha do protocolo malformada dentro da janela', L.begin('r', '1', '1') + L.trade('r', '1') + 'AURORA-X4|v1|trade|read=r|t=1\n' + L.end('r', 1)],
    ['versão desconhecida dentro da janela', L.begin('r', '1', '1') + L.trade('r', '1') + 'AURORA-X4|v9|trade|x=1\n' + L.end('r', 1)],
  ])('%s → janela inteira em quarentena (window-corrupt), nada no ledger', async (_n, body) => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + body);
    const p = await pipeline(ws);
    await p.run();
    expect(p.ledger.active()).toEqual([]);
    expect(p.ingestor.report.quarantine.some((q) => q.reason === 'window-corrupt')).toBe(true);
  });

  it.each([
    ['UTF-8 inválido', Buffer.from([0xff, 0xfe, 0x0a])],
    ['linha acima do limite', Buffer.from(`${'z'.repeat(300)}\n`)],
  ])('%s dentro da janela → janela inteira em quarentena', async (_n, bad) => {
    const ws = await workspace();
    await put(ws.log, Buffer.concat([Buffer.from(L.session('c', 's') + L.begin('r', '1', '1') + L.trade('r', '1')), bad, Buffer.from(L.end('r', 1))]));
    const p = await pipeline(ws, { maxLineBytes: 200 });
    await p.run();
    expect(p.ledger.active()).toEqual([]);
    expect(p.ingestor.report.quarantine.some((q) => q.reason === 'window-corrupt')).toBe(true);
  });

  it('linha estrangeira legítima (UTF-8 válido, sem marcador) dentro da janela não a invalida', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + L.begin('r', '1', '1') + L.foreign() + L.trade('r', '1') + L.end('r', 1));
    const p = await pipeline(ws);
    await p.run();
    expect(p.ledger.active()).toHaveLength(1);
    expect(p.ingestor.report.quarantine).toEqual([]);
  });

  it('janela parcial: nada do trecho ainda não assentado é publicado; no replay a decisão sai uma única vez', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + L.begin('r', '1', '2') + 'AURORA-X4|v1|trade|quebrada\n' + L.trade('r', '1'));
    const p = await pipeline(ws);
    const first = await p.run();
    expect(first.settled).toBe(1);
    expect(p.ingestor.report.quarantine).toEqual([]);
    expect(p.ingestor.report.stats.linesRead).toBe(1);
    const { add } = await import('./helpers.js');
    await add(ws.log, L.end('r', 1));
    await p.run();
    const q = p.ingestor.report.quarantine;
    expect(q.filter((x) => x.reason === 'window-corrupt')).toHaveLength(4); // begin, quebrada, trade, end
    expect(new Set(q.map((x) => x.lineId)).size).toBe(q.length);
  });
});

describe('P0 — linhagem de sessões e campanhas sobrevive ao reinício', () => {
  it('mesmo processo: sessão sem trades também é marcada como substituída pelo reload (start registra a sessão)', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('A', 's1') + L.session('A', 's2', 'loaded', '50') + L.session('A', 's1') + window('w', 60, 1));
    const p = await pipeline(ws);
    await p.run();
    expect(p.ledger.active()).toEqual([]);
    expect(p.ingestor.report.quarantine.map((q) => q.reason)).toEqual(['stale-session', 'stale-session', 'stale-session', 'stale-session']);
  });

  it('start A/s1, loaded A/s2, reinício com ledger novo; start A/s1 + janela → stale-session', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('A', 's1') + L.session('A', 's2', 'loaded', '50'));
    await (await pipeline(ws)).run();
    const { add } = await import('./helpers.js');
    await add(ws.log, L.session('A', 's1') + window('w', 60, 1));
    const restarted = await pipeline(ws); // processo novo: ledger e ingestor novos
    await restarted.run();
    expect(restarted.ledger.active()).toEqual([]);
    // a linha start da sessão substituída e as 3 linhas da janela
    expect(restarted.ingestor.report.quarantine.map((q) => q.reason)).toEqual(['stale-session', 'stale-session', 'stale-session', 'stale-session']);
  });

  it('sessão de outra campanha reutilizada depois do reinício → campaign-mismatch', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('A', 'x') + window('w1', 1, 1));
    await (await pipeline(ws)).run();
    const { add } = await import('./helpers.js');
    await add(ws.log, L.session('B', 'x') + window('w2', 5, 1));
    const restarted = await pipeline(ws);
    await restarted.run();
    expect(restarted.ledger.active()).toEqual([]);
    expect(restarted.ingestor.report.quarantine.map((q) => q.reason)).toEqual(['campaign-mismatch', 'campaign-mismatch', 'campaign-mismatch', 'campaign-mismatch']);
  });
});

describe('P1 — guardas de caminho com aliases', () => {
  it('alias (junction/symlink) para a pasta do log não contorna a recusa', async () => {
    const root = await tempDir();
    const logs = path.join(root, 'logs');
    await mkdir(logs);
    await dirLink(logs, path.join(root, 'alias'));
    await expect(FileCheckpointStore.open(path.join(root, 'alias', 'state'), 'synthetic', { logPath: path.join(logs, 'x.txt') })).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
    await expect(FileCheckpointStore.open(path.join(logs, 'state'), 'synthetic', { logPath: path.join(root, 'alias', 'x.txt') })).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
  });

  it('alias para uma subpasta de um repositório Git não contorna a recusa', async () => {
    const root = await tempDir();
    const repo = path.join(root, 'repo');
    await mkdir(path.join(repo, '.git'), { recursive: true });
    await mkdir(path.join(repo, 'sub'));
    await dirLink(path.join(repo, 'sub'), path.join(root, 'alias'));
    await expect(FileCheckpointStore.open(path.join(root, 'alias', 'a', 'state'), 'synthetic')).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
  });

  it('alias dentro de um repositório apontando para fora também é recusado (caminho léxico conferido)', async () => {
    const root = await tempDir();
    const repo = path.join(root, 'repo');
    const outside = path.join(root, 'fora');
    await mkdir(path.join(repo, '.git'), { recursive: true });
    await mkdir(outside);
    await dirLink(outside, path.join(repo, 'link'));
    await expect(FileCheckpointStore.open(path.join(repo, 'link', 'state'), 'synthetic')).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
  });

  it('pasta cujo nome começa com ".." dentro da pasta do log é reconhecida como dentro', async () => {
    const root = await tempDir();
    const logs = path.join(root, 'logs');
    await mkdir(logs);
    await expect(FileCheckpointStore.open(path.join(logs, '..state'), 'synthetic', { logPath: path.join(logs, 'x.txt') })).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
  });

  it('pasta irmã cujo nome começa com ".." é aceita (não está dentro)', async () => {
    const root = await tempDir();
    const logs = path.join(root, 'logs');
    await mkdir(logs);
    await expect(FileCheckpointStore.open(path.join(root, '..state'), 'synthetic', { logPath: path.join(logs, 'x.txt') })).resolves.toBeInstanceOf(FileCheckpointStore);
  });

  it('caminho de rotação dentro da pasta de estado (inclusive por alias) é recusado', async () => {
    const root = await tempDir();
    const logs = path.join(root, 'logs');
    await mkdir(logs);
    const state = path.join(root, 'state');
    await mkdir(state);
    await dirLink(state, path.join(root, 'st-alias'));
    await expect(FileCheckpointStore.open(state, 'synthetic', { logPath: path.join(logs, 'x.txt'), rotatedPaths: [path.join(root, 'st-alias', 'synthetic.checkpoint.json')] })).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
  });
});

describe('P1 — dois coletores no mesmo checkpoint', () => {
  it('lock de escritor único: o segundo coletor é recusado enquanto o primeiro trabalha', async () => {
    const ws = await workspace();
    const a = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    const b = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    const release = await a.acquireLock();
    await expect(b.acquireLock()).rejects.toMatchObject({ code: 'CHECKPOINT_LOCKED' });
    await release();
    const releaseB = await b.acquireLock();
    await releaseB();
  });

  it('lock abandonado por processo morto: recusado com stale=true; só é quebrado por decisão explícita, e preservado', async () => {
    const ws = await workspace();
    const a = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    await writeFile(a.lockFile, JSON.stringify({ pid: 2_147_483_000, hostname: hostname(), token: 'x', acquiredAt: '2026-12-12T00:00:00.000Z' }));
    await expect(a.acquireLock()).rejects.toMatchObject({ code: 'CHECKPOINT_LOCKED', details: { stale: true } });
    const release = await a.acquireLock({ breakStale: true });
    await release();
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(ws.stateDir)).some((f) => f.includes('.lock.stale-'))).toBe(true);
  });

  it('sem lock, a escrita concorrente é detectada (revisão do checkpoint), nunca sobrescrita em silêncio', async () => {
    const ws = await workspace();
    await put(ws.log, 'a\n');
    const a = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    const b = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    const tail = (await pollLog(ws.log, null, { logicalName: 'synthetic' })).checkpointAfter(1);
    if (tail === null) throw new Error('tail');
    await a.load();
    await b.load();
    await a.commit(tail, { n: 1 });
    await expect(b.commit(tail, { n: 2 })).rejects.toMatchObject({ code: 'CHECKPOINT_CONFLICT' });
    expect((await a.load())?.consumer).toEqual({ n: 1 });
  });
});

describe('P1 — reescrita durante a leitura', () => {
  async function readProto(p: string): Promise<{ read: (...a: unknown[]) => Promise<unknown> }> {
    const fh = await open(p, 'r');
    const proto = Object.getPrototypeOf(fh) as { read: (...a: unknown[]) => Promise<unknown> };
    await fh.close();
    return proto;
  }

  it('reescrita do mesmo tamanho no trecho já lido → changed-during-read, nada entregue', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await writeFile(p, 'aaaa\nbbbb\ncccc\n');
    const proto = await readProto(p);
    const orig = proto.read;
    let calls = 0;
    vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const r = await orig.apply(this, args);
      if (++calls === 1) await writeFile(p, 'XXXX\nYYYY\nZZZZ\n');
      return r;
    });
    const r = await pollLog(p, null, { logicalName: 'synthetic', chunkBytes: 5 });
    expect(r.fileState).toBe('changed-during-read');
    expect(r.records).toEqual([]);
  });

  it('truncado e regravado maior durante a leitura → changed-during-read', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await writeFile(p, 'aaaa\nbbbb\n');
    const proto = await readProto(p);
    const orig = proto.read;
    let calls = 0;
    vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const r = await orig.apply(this, args);
      if (++calls === 1) await writeFile(p, 'novo-conteudo-maior\noutra\n');
      return r;
    });
    const r = await pollLog(p, null, { logicalName: 'synthetic', chunkBytes: 5 });
    expect(r.fileState).toBe('changed-during-read');
  });

  it('append concorrente durante a leitura continua permitido (não é reescrita)', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await writeFile(p, 'aaaa\nbbbb\n');
    const proto = await readProto(p);
    const orig = proto.read;
    let calls = 0;
    vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const r = await orig.apply(this, args);
      if (++calls === 1) {
        const { appendFile } = await import('node:fs/promises');
        await appendFile(p, 'cccc\n');
      }
      return r;
    });
    const r = await pollLog(p, null, { logicalName: 'synthetic', chunkBytes: 5 });
    expect(r.fileState).toBe('ok');
    expect(r.records.map((x) => x.text).slice(0, 2)).toEqual(['aaaa', 'bbbb']);
  });
});

describe('reprodução direta com TelemetryIngestor + ledger compartilhado (sanidade)', () => {
  it('o ingestor exporta a linhagem no estado persistido', async () => {
    const ledger = new TradeLedger();
    const ing = new TelemetryIngestor({ ledger, transport: 'synthetic' });
    const ws = await workspace();
    await put(ws.log, L.session('A', 's1') + L.session('A', 's2', 'loaded', '1'));
    const p = await pipeline(ws, { consumer: ing }, ledger);
    await p.run();
    const saved = JSON.parse(await readFile(p.store.file, 'utf8')) as { consumer: { telemetry?: { lineage?: unknown }; lineage?: unknown } };
    const lineage = saved.consumer.lineage ?? saved.consumer.telemetry?.lineage;
    expect(lineage).toEqual([
      { sessionId: 's1', campaignId: 'A', stale: true },
      { sessionId: 's2', campaignId: 'A', stale: false },
    ]);
    void rename;
  });
});

// Acrescentados após a rodada de mutação sobre as correções (cada um mata um mutante sobrevivente).
describe('complementos da mutação', () => {
  it('lacuna de truncamento seguida de janela ainda aberta: nada é publicado até a janela assentar; a lacuna sai uma vez', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 2));
    const p = await pipeline(ws);
    await p.run();
    await put(ws.log, L.begin('r2', '5', '5') + L.trade('r2', '5')); // menor que o offset: truncado
    const first = await p.run();
    expect(first.settled).toBe(0);
    expect(p.ingestor.report.deliveries).toEqual([]);
    const { add } = await import('./helpers.js');
    await add(ws.log, L.end('r2', 1));
    await p.run();
    expect(p.ingestor.report.deliveries.filter((d) => d.kind === 'gap').map((d) => (d.kind === 'gap' ? d.gap.kind : ''))).toEqual(['truncated']);
  });

  it('trade repetido por outra leitura é duplicata: entregue uma única vez', async () => {
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r1', 1, 1) + window('r2', 1, 1));
    const p = await pipeline(ws);
    await p.run();
    expect(p.ingestor.report.stats.tradesDuplicate).toBe(1);
    expect(p.ingestor.report.deliveries.filter((d) => d.kind === 'trade')).toHaveLength(1);
  });

  it('checkpoint com checksum válido e revision inválida é recusado', async () => {
    const { parseCheckpointFile, sealCheckpoint } = await import('@aurora-x4/log-ingest');
    const tail = {
      logicalName: 'synthetic',
      file: { fileKey: 'k', dev: '1', ino: '1', birthtimeNs: '1', confidence: 'strong' as const },
      generation: 1,
      offset: '0',
      lastObservedSize: '0',
      anchor: null,
      firstLine: null,
      skipping: null,
    };
    for (const rev of [0, -1, 1.5]) {
      const r = parseCheckpointFile(JSON.stringify(sealCheckpoint(tail as never, null, '2026-12-12T00:00:00.000Z', rev)));
      expect(r.ok).toBe(false);
    }
    expect(parseCheckpointFile(JSON.stringify(sealCheckpoint(tail as never, null, '2026-12-12T00:00:00.000Z', 2))).ok).toBe(true);
  });

  it('reescrita dos bytes ANTERIORES ao offset durante a leitura do trecho novo → changed-during-read', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await writeFile(p, 'aaaa\nbbbb\n');
    const r0 = await pollLog(p, null, { logicalName: 'synthetic', chunkBytes: 5 });
    const cp = r0.checkpointAfter(r0.records.length);
    const { appendFile } = await import('node:fs/promises');
    await appendFile(p, 'cccc\n');
    const fh = await open(p, 'r');
    const proto = Object.getPrototypeOf(fh) as { read: (...a: unknown[]) => Promise<unknown> };
    await fh.close();
    const orig = proto.read;
    let done = false;
    vi.spyOn(proto, 'read').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const r = await orig.apply(this, args);
      if (!done && args[3] === 10) {
        done = true;
        await writeFile(p, 'XXXX\nYYYY\ncccc\n'); // mesmo tamanho; o trecho novo é idêntico
      }
      return r;
    });
    const r = await pollLog(p, cp, { logicalName: 'synthetic', chunkBytes: 5 });
    expect(done).toBe(true);
    expect(r.fileState).toBe('changed-during-read');
    expect(r.records).toEqual([]);
  });

  it('follow segura o lock de escritor único durante toda a execução e o libera ao terminar', async () => {
    const { follow } = await import('@aurora-x4/log-ingest');
    const ws = await workspace();
    await put(ws.log, L.session('c', 's') + window('r', 1, 1));
    const p = await pipeline(ws);
    const ac = new AbortController();
    const it = follow({ path: ws.log, store: p.store, consumer: p.ingestor, logicalName: 'synthetic', intervalMs: 1, signal: ac.signal });
    await it.next();
    const other = await FileCheckpointStore.open(ws.stateDir, 'synthetic', { logPath: ws.log });
    await expect(other.acquireLock()).rejects.toMatchObject({ code: 'CHECKPOINT_LOCKED' });
    ac.abort();
    await it.return(undefined);
    const release = await other.acquireLock();
    await release();
  });
});
