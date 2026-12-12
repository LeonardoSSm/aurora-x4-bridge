import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { LogCommandResult } from '@aurora-x4/contracts';
import { run } from '../src/main.js';

const dirs: string[] = [];
afterEach(async () => {
  for (const d of dirs.splice(0)) await rm(d, { recursive: true, force: true });
});

async function ws(): Promise<{ log: string; state: string }> {
  const root = await mkdtemp(path.join(tmpdir(), 'ax4-cli-logs-'));
  dirs.push(root);
  await mkdir(path.join(root, 'logs'));
  return { log: path.join(root, 'logs', 'synthetic.txt'), state: path.join(root, 'state') };
}

async function invoke(args: string[]): Promise<{ code: number; r: LogCommandResult; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await run(args, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
  return { code, r: JSON.parse(stdout) as LogCommandResult, stdout, stderr };
}

const SESSION = 'AURORA-X4|v1|session|campaign=camp-A|session=sess-1|event=start|t=0\n';
const WINDOW = 'AURORA-X4|v1|window-begin|read=r1|from=10|to=10\nAURORA-X4|v1|trade|read=r1|t=10|ware=ore|buyer=32|seller=16|price=1000|amount=5\nAURORA-X4|v1|window-end|read=r1|count=1\n';

describe('CLI logs (C02.1, somente sintético)', () => {
  it('sem --synthetic: recusado com TRANSPORT_NOT_HOMOLOGATED, exit 2, nada lido', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION);
    const { code, r } = await invoke(['logs', '--log', w.log, '--state-dir', w.state]);
    expect(code).toBe(2);
    expect(r).toMatchObject({ ok: false, error: { code: 'TRANSPORT_NOT_HOMOLOGATED' } });
  });

  it('execução completa: um JSON, evidência sintética marcada, trades com source extra-ui-api-tradelog; segunda execução não relê o log, mas reentrega até o ACK', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION + WINDOW);
    const before = await readFile(w.log);
    const a = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state]);
    expect(a.code).toBe(0);
    expect(a.stdout.trim().split('\n')).toHaveLength(1);
    if (!a.r.ok) throw new Error('esperado ok');
    expect(a.r.result).toMatchObject({ evidence: 'synthetic', transport: 'synthetic', protocolStatus: 'proposed-unverified', fileState: 'ok', committedOffset: String(before.length) });
    expect(a.r.result.deliveries).toEqual([{ seq: 1, kind: 'trade', event: expect.objectContaining({ source: 'extra-ui-api-tradelog', campaignId: 'camp-A' }) }]);
    expect(await readFile(w.log)).toEqual(before); // o log nunca é modificado
    const b = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state]);
    if (!b.r.ok) throw new Error('esperado ok');
    expect(b.r.result.stats.linesRead).toBe(0);
    // Mudança da revisão da Aurora (PR #6): sem ACK, a entrega continua pendente e sai de novo.
    expect(b.r.result.deliveries).toEqual(a.r.result.deliveries);
    expect((await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state, '--ack', '1'])).code).toBe(0);
    // Vínculo de sessão restaurado do checkpoint: uma nova janela é aceita sem repetir a linha de sessão.
    await appendFile(w.log, WINDOW.replaceAll('r1', 'r2').replaceAll('t=10', 't=11').replaceAll('from=10|to=10', 'from=11|to=11'));
    const c = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state]);
    if (!c.r.ok) throw new Error('esperado ok');
    expect(c.r.result.deliveries.flatMap((d) => (d.kind === 'trade' ? [d.event.gameTimeMs] : []))).toEqual(['11000']);
  });

  it('arquivo ausente: sucesso com fileState missing, nada gravado como lido', async () => {
    const w = await ws();
    const missing = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state]);
    expect(missing.code).toBe(0);
    expect(missing.r).toMatchObject({ ok: true, result: { fileState: 'missing', committedOffset: '0' } });
  });

  it('checkpoint corrompido: exit 3 por padrão; --reset-corrupt-checkpoint recomeça e registra a lacuna', async () => {
    const w = await ws();
    await writeFile(w.log, SESSION + WINDOW);
    await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state]);
    await writeFile(path.join(w.state, 'synthetic.checkpoint.json'), '{');
    const bad = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state]);
    expect(bad.code).toBe(3);
    expect(bad.r).toMatchObject({ ok: false, error: { code: 'CHECKPOINT_CORRUPT' } });
    const reset = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state, '--reset-corrupt-checkpoint']);
    expect(reset.code).toBe(0);
    if (!reset.r.ok) throw new Error('esperado ok');
    expect(reset.r.result.deliveries.flatMap((d) => (d.kind === 'gap' ? [d.gap.kind] : []))).toEqual(['checkpoint-reset']);
    // A cópia do checkpoint corrompido foi preservada.
    const { readdir } = await import('node:fs/promises');
    expect((await readdir(w.state)).some((f) => f.includes('.corrupt-'))).toBe(true);
  });

  it('erros de uso: falta --log/--state-dir, opção desconhecida, pasta de estado relativa ou junto do log', async () => {
    const w = await ws();
    expect((await invoke(['logs', '--synthetic'])).r).toMatchObject({ ok: false, error: { code: 'USAGE' } });
    expect((await invoke(['logs', '--synthetic', '--save', 'x'])).r).toMatchObject({ ok: false, error: { code: 'USAGE' } });
    expect((await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', 'rel'])).r).toMatchObject({ ok: false, error: { code: 'STATE_DIR_REFUSED' } });
    const near = await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', path.join(path.dirname(w.log), 'st')]);
    expect(near.code).toBe(2);
    expect(near.r).toMatchObject({ ok: false, error: { code: 'STATE_DIR_REFUSED' } });
    expect((await invoke(['logs', '--synthetic', '--log', w.log, '--state-dir', w.state, '--max-passes', '0'])).r).toMatchObject({ ok: false, error: { code: 'USAGE' } });
  });

  it('a ajuda documenta o subcomando e a restrição a logs sintéticos', async () => {
    let stderr = '';
    await run(['--help'], { stdout: () => undefined, stderr: (t) => (stderr += t) });
    expect(stderr).toContain('aurora-x4-collector logs --synthetic');
    expect(stderr).toContain('o transporte game-log não é homologado');
    expect(stderr).toContain('não é prova de');
  });
});
