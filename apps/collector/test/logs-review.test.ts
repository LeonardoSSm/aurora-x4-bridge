// Regressões da revisão da Aurora no PR #6 (P0: perda silenciosa entre checkpoint e consumidor externo;
// P0: linhagem de sessões após reinício). Escritas e vistas falhando antes das correções.
import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { hostname, tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LogCommandResult, LogDelivery } from '@aurora-x4/contracts';
import { run, type Io } from '../src/main.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function ws(): Promise<{ log: string; state: string; base: string[] }> {
  const root = await mkdtemp(path.join(tmpdir(), 'ax4-cli-review-'));
  dirs.push(root);
  await mkdir(path.join(root, 'logs'));
  const log = path.join(root, 'logs', 'synthetic.txt');
  const state = path.join(root, 'state');
  return { log, state, base: ['logs', '--synthetic', '--log', log, '--state-dir', state] };
}

async function invoke(args: string[], extra: Partial<Io> = {}): Promise<{ code: number; r: LogCommandResult | undefined; stdout: string }> {
  let stdout = '';
  const code = await run(args, { stdout: (t) => (stdout += t), stderr: () => undefined, ...extra });
  let r: LogCommandResult | undefined;
  try {
    r = JSON.parse(stdout) as LogCommandResult;
  } catch {
    r = undefined;
  }
  return { code, r, stdout };
}

function deliveries(r: LogCommandResult | undefined): LogDelivery[] {
  if (r?.ok !== true) throw new Error(`esperado ok: ${JSON.stringify(r)}`);
  return r.result.deliveries;
}

const SESSION = (c: string, s: string, e: 'start' | 'loaded' = 'start', t = '0'): string => `AURORA-X4|v1|session|campaign=${c}|session=${s}|event=${e}|t=${t}\n`;
const WIN = (read: string, t: number): string =>
  `AURORA-X4|v1|window-begin|read=${read}|from=${t}|to=${t}\nAURORA-X4|v1|trade|read=${read}|t=${t}|ware=ore|buyer=32|seller=16|price=1000|amount=5\nAURORA-X4|v1|window-end|read=${read}|count=1\n`;

const tradeTimes = (d: LogDelivery[]): string[] => d.flatMap((x) => (x.kind === 'trade' ? [x.event.gameTimeMs] : []));

describe('P0 — entrega durável até ACK explícito (outbox)', () => {
  it('saída perdida (crash depois do commit, antes de o consumidor ler stdout): a próxima execução reentrega tudo', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 10) + 'AURORA-X4|v1|trade|quebrada\n');
    await invoke(w.base); // stdout descartado: o consumidor nunca recebeu
    const again = deliveries((await invoke(w.base)).r);
    expect(tradeTimes(again)).toEqual(['10000']);
    expect(again.some((d) => d.kind === 'quarantine')).toBe(true); // quarentena também não some
  });

  it('falha injetada depois do commit e antes da saída: nada é perdido', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 10));
    const crashed = await invoke(w.base, { logFaults: { beforeOutput: () => { throw new Error('crash antes da saída'); } } });
    expect(crashed.r?.ok).not.toBe(true);
    expect(tradeTimes(deliveries((await invoke(w.base)).r))).toEqual(['10000']);
  });

  it('falha no segundo passe: os eventos do primeiro passe (já com checkpoint avançado) continuam entregáveis', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 10) + WIN('r2', 20) + WIN('r3', 30));
    const failed = await invoke([...w.base, '--max-records', '4'], {
      logFaults: { beforePass: (n) => { if (n === 2) throw new Error('falha no segundo passe'); } },
    });
    expect(failed.r?.ok).toBe(false);
    expect(tradeTimes(deliveries((await invoke([...w.base, '--max-records', '4'])).r))).toEqual(['10000', '20000', '30000']);
  });

  it('ACK explícito remove só o que foi confirmado; reentrega tolera duplicatas (mesmo seq e eventId)', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 10));
    const first = deliveries((await invoke(w.base)).r);
    const second = deliveries((await invoke(w.base)).r);
    expect(second).toEqual(first);
    const last = Math.max(...first.map((d) => d.seq));
    const acked = await invoke([...w.base, '--ack', String(last)]);
    expect(acked.code).toBe(0);
    expect(deliveries(acked.r)).toEqual([]);
    await appendFile(w.log, WIN('r2', 20));
    const third = deliveries((await invoke(w.base)).r);
    expect(tradeTimes(third)).toEqual(['20000']);
    expect(Math.min(...third.map((d) => d.seq))).toBeGreaterThan(last);
  });

  it('ACK além do último seq emitido é recusado (não confirma o que nunca foi entregue)', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 10));
    const d = deliveries((await invoke(w.base)).r);
    const r = await invoke([...w.base, '--ack', String(Math.max(...d.map((x) => x.seq)) + 1)]);
    expect(r.code).toBe(2);
    expect(r.r).toMatchObject({ ok: false, error: { code: 'USAGE' } });
  });

  it('outbox cheio: a leitura para (contrapressão) em vez de descartar', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 10) + WIN('r2', 20) + WIN('r3', 30));
    const r = await invoke([...w.base, '--max-records', '4', '--max-pending', '1']);
    if (r.r?.ok !== true) throw new Error('esperado ok');
    expect(r.r.result.backpressure).toBe(true);
    expect(tradeTimes(r.r.result.deliveries)).toEqual(['10000']);
  });

  it('reload entregue como evento de controle durável (o consumidor precisa invalidar o que já recebeu)', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + WIN('r1', 100) + SESSION('A', 's2', 'loaded', '50'));
    const d = deliveries((await invoke(w.base)).r);
    expect(d.map((x) => x.kind)).toEqual(['trade', 'session-reload']);
    expect(d[1]).toMatchObject({ kind: 'session-reload', campaignId: 'A', sessionId: 's2', loadedGameTimeMs: '50000' });
  });
});

describe('P0 — linhagem de sessões e campanhas entre execuções da CLI', () => {
  it('start A/s1, loaded A/s2; nova execução: start A/s1 + janela → stale-session, nenhum trade', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1') + SESSION('A', 's2', 'loaded', '50'));
    await invoke(w.base);
    await appendFile(w.log, SESSION('A', 's1') + WIN('w', 60));
    const d = deliveries((await invoke(w.base)).r);
    expect(tradeTimes(d)).toEqual([]);
    expect(d.filter((x) => x.kind === 'quarantine').map((x) => (x.kind === 'quarantine' ? x.entry.reason : ''))).toContain('stale-session');
  });
});

describe('P1 — coletores concorrentes na CLI', () => {
  it('lock vivo de outro coletor → CHECKPOINT_LOCKED, exit 3, nada lido', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION('A', 's1'));
    await mkdir(w.state, { recursive: true });
    await writeFile(path.join(w.state, 'synthetic.lock'), JSON.stringify({ pid: process.pid, hostname: hostname(), token: 'outro', acquiredAt: new Date().toISOString() }));
    const r = await invoke(w.base);
    expect(r.code).toBe(3);
    expect(r.r).toMatchObject({ ok: false, error: { code: 'CHECKPOINT_LOCKED' } });
  });
});
