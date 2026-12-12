import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { CliResult } from '@aurora-x4/contracts';
import { run } from '../src/main.js';

const FIXTURES = fileURLToPath(new URL('../../../fixtures/', import.meta.url));
const SYNTHETIC = path.join(FIXTURES, 'synthetic-save.xml');

async function invoke(args: string[]): Promise<{ code: number; result: CliResult | undefined; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await run(args, { stdout: (t) => (stdout += t), stderr: (t) => (stderr += t) });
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
    const r = await invoke(['snapshot', '--save', SYNTHETIC, '--allow-root', FIXTURES]);
    expect(r.code).toBe(0);
    expect(r.stdout.trim().split('\n')).toHaveLength(1);
    expect(r.result?.ok).toBe(true);
    if (r.result?.ok) {
      expect(r.result.schemaVersion).toBe('aurora-x4.cli-result/0.1');
      expect(r.result.snapshot.ships).toHaveLength(4);
      expect(r.result.snapshot.campaign.modified).toBe(false);
    }
    expect(await readFile(SYNTHETIC)).toEqual(before);
  });

  it('--pretty produz JSON indentado equivalente', async () => {
    const r = await invoke(['snapshot', '--save', SYNTHETIC, '--pretty']);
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
    const r = await invoke(['snapshot', '--save', SYNTHETIC, '--max-file-mb', '0.0001']);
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
