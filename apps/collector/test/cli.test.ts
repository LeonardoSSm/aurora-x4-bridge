import { appendFile, copyFile, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CliResult } from '@aurora-x4/contracts';
import { run, type Io } from '../src/main.js';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
const SYNTHETIC = path.join(FIXTURES, 'synthetic-save.xml');

// Repo fixtures may have just been checked out (mtime ≈ now): tests that read them directly pass
// --min-stable-ms 0 so they never depend on timing. The 2000 ms default is tested on temp copies below.
const FRESH_OK = ['--min-stable-ms', '0'];
const sleeps: number[] = [];
async function invoke(args: string[], extra: Partial<Io> = {}): Promise<{ code: number; result: CliResult | undefined; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  // Retries never wait for real in tests; the requested delays are recorded instead.
  const sleep = (ms: number): Promise<void> => {
    sleeps.push(ms);
    return Promise.resolve();
  };
  const code = await run(args, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t), sleep, ...extra });
  let result: CliResult | undefined;
  try {
    result = JSON.parse(stdout) as CliResult;
  } catch {
    result = undefined;
  }
  return { code, result, stdout, stderr };
}

describe('CLI snapshot', () => {
  it('sucesso: um único JSON em stdout, exit 0', async () => {
    const before = await readFile(SYNTHETIC);
    const r = await invoke(['snapshot', '--save', SYNTHETIC, '--allow-root', FIXTURES, ...FRESH_OK]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split('\n')).toHaveLength(1);
    expect(r.result?.ok).toBe(true);
    if (r.result?.ok) {
      expect(r.result.schemaVersion).toBe('aurora-x4.cli-result/0.2');
      expect(r.result.snapshot.ships).toHaveLength(4);
      expect(r.result.snapshot.campaign.modified).toBe(false);
    }
    expect(await readFile(SYNTHETIC)).toEqual(before);
  });

  it('--pretty produz JSON indentado equivalente', async () => {
    const r = await invoke(['snapshot', '--save', SYNTHETIC, '--pretty', ...FRESH_OK]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain('\n  "ok": true');
  });

  it.each([
    [[], 'USAGE'],
    [['snapshot'], 'USAGE'],
    [['inspect', '--save', SYNTHETIC], 'USAGE'],
    [['snapshot', '--save', SYNTHETIC, '--bogus'], 'USAGE'],
    [['snapshot', '--save', SYNTHETIC, '--timeout-s', '-1'], 'USAGE'],
    [['snapshot', '--save', path.join(FIXTURES, 'nao-existe.xml')], 'NOT_FOUND'],
    [['snapshot', '--save', SYNTHETIC, '--allow-root', path.join(FIXTURES, '..', 'docs')], 'PATH_NOT_AUTHORIZED'],
  ])('erro de uso/caminho %j → exit 2 com código %s', async (args, code) => {
    const r = await invoke(args);
    expect(r.code).toBe(2);
    expect(r.result?.ok).toBe(false);
    if (r.result && !r.result.ok) expect(r.result.error.code).toBe(code);
  });

  it('erro de dados/limite → exit 3', async () => {
    const r = await invoke(['snapshot', '--save', SYNTHETIC, '--max-file-mb', '0.0001', ...FRESH_OK]);
    expect(r.code).toBe(3);
    if (r.result && !r.result.ok) expect(r.result.error.code).toBe('FILE_TOO_LARGE');
  });

  it('--help vai para stderr e não emite JSON', async () => {
    const r = await invoke(['--help']);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('somente leitura');
  });
});

describe('CLI — C01: leitura concorrente, retentativas e --trades', () => {
  let dir: string;
  const PAST = new Date('2026-01-01T00:00:00Z');
  const C01 = path.join(FIXTURES, 'synthetic-save-c01.xml');
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'ax4-cli-'));
  });
  afterAll(async () => rm(dir, { recursive: true, force: true }));

  async function stableCopy(name: string): Promise<string> {
    const p = path.join(dir, name);
    await copyFile(C01, p);
    await utimes(p, PAST, PAST);
    return p;
  }

  it('sucesso na primeira tentativa: attempts 1, sem espera', async () => {
    sleeps.length = 0;
    const r = await invoke(['snapshot', '--save', await stableCopy('ok.xml')]);
    expect(r.code).toBe(0);
    expect(r.result).toMatchObject({ ok: true, attempts: 1, retried: [] });
    expect(sleeps).toEqual([]);
  });

  it('save alterado na 1ª leitura e estável na 2ª: sucesso com attempts 2 após a espera configurada', async () => {
    sleeps.length = 0;
    const p = await stableCopy('retry.xml');
    let reads = 0;
    const r = await invoke(['snapshot', '--save', p, '--retry-delay-ms', '250'], {
      readOptions: {
        onPhase: (phase) => {
          if (phase === 'read') reads++;
        },
        onProgress: async () => {
          if (reads !== 1) return;
          await appendFile(p, '\n<!-- jogo gravando -->');
          await utimes(p, PAST, PAST);
        },
      },
    });
    expect(r.code).toBe(0);
    expect(r.result).toMatchObject({ ok: true, attempts: 2, retried: [{ attempt: 1, error: { code: 'SAVE_CHANGED_DURING_READ' } }] });
    expect(sleeps).toEqual([250]);
  });

  it('save que muda em toda leitura: esgota --retries e falha com SAVE_CHANGED_DURING_READ (exit 3)', async () => {
    sleeps.length = 0;
    const p = await stableCopy('always.xml');
    const r = await invoke(['snapshot', '--save', p, '--retries', '3'], {
      readOptions: {
        onProgress: async () => {
          await appendFile(p, ' ');
          await utimes(p, PAST, PAST); // keep it "old": this test is about changes during the read
        },
      },
    });
    expect(r.code).toBe(3);
    expect(r.result).toMatchObject({ ok: false, attempts: 4, error: { code: 'SAVE_CHANGED_DURING_READ' } });
    expect(r.result?.retried.map((x) => x.attempt)).toEqual([1, 2, 3]);
    expect(sleeps).toEqual([1500, 1500, 1500]);
  });

  it('arquivo recém-gravado: SAVE_UNSTABLE com o padrão de 2000 ms; --min-stable-ms 0 desliga', async () => {
    sleeps.length = 0;
    const p = path.join(dir, 'fresh.xml');
    await writeFile(p, await readFile(C01));
    const r = await invoke(['snapshot', '--save', p, '--retries', '1']);
    expect(r.code).toBe(3);
    expect(r.result).toMatchObject({ ok: false, attempts: 2, error: { code: 'SAVE_UNSTABLE' } });
    const ok = await invoke(['snapshot', '--save', p, '--min-stable-ms', '0']);
    expect(ok.result).toMatchObject({ ok: true, attempts: 1 });
  });

  it('erros que não são de concorrência não são repetidos', async () => {
    sleeps.length = 0;
    const p = path.join(dir, 'broken.xml');
    await writeFile(p, '<savegame><info>');
    await utimes(p, PAST, PAST);
    const r = await invoke(['snapshot', '--save', p, '--retries', '5']);
    expect(r.result).toMatchObject({ ok: false, attempts: 1, error: { code: 'XML_TRUNCATED' } });
    expect(sleeps).toEqual([]);
  });

  it('--trades inclui economy.trades; sem a flag a lista não aparece', async () => {
    const p = await stableCopy('trades.xml');
    const without = await invoke(['snapshot', '--save', p]);
    const withT = await invoke(['snapshot', '--save', p, '--trades']);
    expect(without.result?.ok && without.result.snapshot.economy?.trades).toBeUndefined();
    expect(withT.result?.ok && withT.result.snapshot.economy?.trades).toHaveLength(6);
    const money = await invoke(['snapshot', '--save', p, '--money-log']);
    expect(money.result?.ok && money.result.snapshot.economy?.moneyEntries).toHaveLength(15);
    expect(money.result?.ok && money.result.snapshot.economy?.trades).toBeUndefined();
  });

  it.each([
    [['--retries', '-1']],
    [['--retries', '21']],
    [['--retry-delay-ms', 'x']],
    [['--min-stable-ms', '-5']],
  ])('opção inválida %j → USAGE, exit 2, attempts 0', async (bad) => {
    const r = await invoke(['snapshot', '--save', C01, ...bad]);
    expect(r.code).toBe(2);
    expect(r.result).toMatchObject({ ok: false, attempts: 0, error: { code: 'USAGE' } });
  });
});
