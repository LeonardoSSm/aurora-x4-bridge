/**
 * C01 — R1: leitura concorrente segura (issue #3).
 * O gancho onProgress roda depois de cada bloco lido, de forma determinística: é ali que o teste
 * simula o jogo regravando o save no meio da leitura.
 */
import { execFileSync } from 'node:child_process';
import { appendFile, copyFile, open, rename, truncate, unlink, utimes, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSaveSnapshot } from '../src/index.js';
import { C01, makeTmp, writeGz, writeLargeSave } from './helpers.js';

let tmp: { dir: string; cleanup: () => Promise<void> };
beforeAll(async () => {
  tmp = await makeTmp();
});
afterAll(async () => tmp.cleanup());

const PAST = new Date('2026-01-01T00:00:00Z');
let n = 0;
async function copyOf(src: string, ext = '.xml'): Promise<string> {
  const p = path.join(tmp.dir, `save-${n++}${ext}`);
  if (ext === '.xml.gz') await writeGz(src, p);
  else await copyFile(src, p);
  await utimes(p, PAST, PAST);
  return p;
}

type Err = { code: string; details?: Record<string, unknown> };
const errOf = (p: Promise<unknown>): Promise<Err> => p.then(() => ({ code: 'NO_ERROR' }), (e: unknown) => e as Err);

describe('R1 — identidade do arquivo antes e depois da leitura', () => {
  it('leitura sem interferência registra a verificação na proveniência', async () => {
    const s = await readSaveSnapshot(await copyOf(C01));
    expect(s.provenance.stability.verified).toBe(true);
    expect(s.provenance.stability.checks).toHaveLength(4);
  });

  it('append durante a leitura → SAVE_CHANGED_DURING_READ, sem resultado parcial', async () => {
    const p = await copyOf(C01);
    const e = await errOf(readSaveSnapshot(p, { onProgress: () => appendFile(p, '\n<!-- jogo gravando -->') }));
    expect(e.code).toBe('SAVE_CHANGED_DURING_READ');
    expect(String(e.details?.['fields'])).toMatch(/size|além do tamanho/);
  });

  it('truncamento durante a leitura (gz) → SAVE_CHANGED_DURING_READ', async () => {
    const p = await copyOf(C01, '.xml.gz');
    const e = await errOf(readSaveSnapshot(p, { onProgress: () => truncate(p, 10) }));
    expect(e.code).toBe('SAVE_CHANGED_DURING_READ');
  });

  it('substituição por rename com o arquivo aberto: detectada (POSIX) ou recusada pelo SO (Windows, EPERM)', async () => {
    const p = await copyOf(C01);
    const replacement = path.join(tmp.dir, 'replacement.xml');
    await copyFile(C01, replacement);
    let renameError: string | null = null;
    const r = await errOf(
      readSaveSnapshot(p, {
        onProgress: () =>
          rename(replacement, p).catch((e: unknown) => {
            renameError = (e as NodeJS.ErrnoException).code ?? 'unknown';
          }),
      }),
    );
    if (process.platform === 'win32') {
      // Windows refuses to replace a file that has an open handle: the read keeps the handle only
      // for the raw-byte phase, which is why parsing happens after it is closed (next test).
      expect(renameError).toBe('EPERM');
      expect(r.code).toBe('NO_ERROR');
    } else {
      expect(renameError).toBeNull();
      expect(r.code).toBe('SAVE_CHANGED_DURING_READ');
      // Either check may fire first: on Linux the replaced inode loses a link, so its ctime changes and
      // the descriptor check catches it before the path check (observed in CI, ubuntu).
      expect(String(r.details?.['fields'])).toMatch(/^(descritor|caminho): /);
    }
  });

  it('renomear o save aberto para outro nome e pôr um novo no lugar: permitido em todo SO e detectado', async () => {
    const p = await copyOf(C01);
    const moved = path.join(tmp.dir, 'moved-away.xml');
    const fresh = path.join(tmp.dir, 'fresh-save.xml');
    await copyFile(C01, fresh);
    await utimes(fresh, PAST, PAST);
    let done = false;
    const e = await errOf(
      readSaveSnapshot(p, {
        onProgress: async () => {
          if (done) return;
          await rename(p, moved); // the open file itself can be renamed on Windows (FILE_SHARE_DELETE)
          await rename(fresh, p);
          done = true;
        },
      }),
    );
    expect(done).toBe(true);
    expect(e.code).toBe('SAVE_CHANGED_DURING_READ');
  });

  it('regravação no meio do arquivo é detectada antes do parse (nada de erro de XML enganoso)', async () => {
    const p = path.join(tmp.dir, 'large.xml');
    await writeLargeSave(p, 40_000);
    await utimes(p, PAST, PAST);
    let first = true;
    const e = await errOf(
      readSaveSnapshot(p, {
        onProgress: async () => {
          if (!first) return;
          first = false;
          const fh = await open(p, 'r+');
          await fh.write(Buffer.from('<<<garbage>>>'.repeat(1000)), 0, 13_000, 2 * 1024 * 1024);
          await fh.close();
        },
      }),
    );
    expect(e.code).toBe('SAVE_CHANGED_DURING_READ');
    expect(String(e.details?.['fields'])).toMatch(/mtimeNs/);
  });

  it('durante o parse o arquivo já está fechado: substituir e apagar funcionam, e o resultado é a versão lida', async () => {
    const p = await copyOf(C01, '.xml.gz');
    const replacement = path.join(tmp.dir, 'replacement-parse.xml');
    await writeFile(replacement, '<savegame/>');
    const phases: string[] = [];
    const s = await readSaveSnapshot(p, {
      onPhase: async (phase) => {
        phases.push(phase);
        if (phase !== 'parse') return;
        await rename(replacement, p);
        await unlink(p);
      },
    });
    expect(phases).toEqual(['read', 'parse']);
    expect(s.ships).toHaveLength(3);
    expect(s.economy?.window.retainedTrades).toBe(6);
  });

  it('outro processo grava e substitui o save enquanto o leitor trabalha (sem violação de compartilhamento)', async () => {
    const p = await copyOf(C01);
    const other = path.join(tmp.dir, 'other-process.xml');
    await copyFile(C01, other);
    const write = "const fs = require('node:fs'); const t = process.argv[1]; fs.writeFileSync(t, fs.readFileSync(t, 'utf8') + '\\n<!-- overwritten -->');";
    const replace = "require('node:fs').renameSync(process.argv[1], process.argv[2]);";
    // In-place overwrite while the file is open (read phase): allowed on every OS, and detected.
    const e = await errOf(
      readSaveSnapshot(p, {
        onProgress: () => {
          execFileSync(process.execPath, ['-e', write, p], { stdio: 'pipe' });
        },
      }),
    );
    expect(e.code).toBe('SAVE_CHANGED_DURING_READ');
    // Replacement by rename while parsing: allowed on every OS, result unaffected.
    await utimes(p, PAST, PAST);
    const s = await readSaveSnapshot(p, {
      onPhase: (phase) => {
        if (phase === 'parse') execFileSync(process.execPath, ['-e', replace, other, p], { stdio: 'pipe' });
      },
    });
    expect(s.ships).toHaveLength(3);
  });
});

describe('R1 — identidade na abertura', () => {
  it('arquivo alterado entre o stat inicial e a abertura → SAVE_CHANGED_DURING_READ (fase abertura)', async () => {
    // Without this check the minStableMs decision (taken on the first stat) could be bypassed.
    const p = await copyOf(C01);
    const e = await errOf(readSaveSnapshot(p, { minStableMs: 60_000, onPhase: (phase) => (phase === 'read' ? appendFile(p, ' ') : undefined) }));
    expect(e).toMatchObject({ code: 'SAVE_CHANGED_DURING_READ', details: { phase: 'abertura' } });
  });
});

describe('R1 — arquivo modificado há pouco', () => {
  it('minStableMs recusa arquivo recém-gravado com SAVE_UNSTABLE', async () => {
    const p = path.join(tmp.dir, 'fresh.xml');
    await writeFile(p, '<savegame/>');
    const e = await errOf(readSaveSnapshot(p, { minStableMs: 60_000 }));
    expect(e.code).toBe('SAVE_UNSTABLE');
    expect(e.details?.['minStableMs']).toBe(60_000);
  });

  it('arquivo estável é lido normalmente com minStableMs', async () => {
    const s = await readSaveSnapshot(await copyOf(C01), { minStableMs: 60_000 });
    expect(s.ships).toHaveLength(3);
  });
});
