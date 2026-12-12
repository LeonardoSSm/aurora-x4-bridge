import { appendFile, open, readFile, rename, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './helpers.js';

// Measured on a synthetic file, with the descriptor opened exactly as pollLog opens it ('r'). This says
// what another writer can do while a poll is running; it says nothing about how the game writes its log.
describe('descritor de leitura aberto x operações de outro escritor (arquivo sintético)', () => {
  it('append, truncamento e rename para outro nome continuam possíveis em todas as plataformas', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    await writeFile(p, 'a\n');
    const fd = await open(p, 'r');
    try {
      await appendFile(p, 'b\n');
      expect(await readFile(p, 'utf8')).toBe('a\nb\n');
      await truncate(p, 0);
      await rename(p, path.join(d, 'rotated.txt'));
      await writeFile(p, 'novo\n');
    } finally {
      await fd.close();
    }
  });

  it('substituir por rename sobre o arquivo aberto: EPERM no Windows (limitação conhecida), permitido nos demais', async () => {
    const d = await tempDir();
    const p = path.join(d, 'synthetic.txt');
    const tmp = path.join(d, 'tmp.txt');
    await writeFile(p, 'a\n');
    await writeFile(tmp, 'b\n');
    const fd = await open(p, 'r');
    let outcome = 'ok';
    try {
      await rename(tmp, p);
    } catch (e) {
      outcome = (e as NodeJS.ErrnoException).code ?? 'erro';
    } finally {
      await fd.close();
    }
    if (process.platform === 'win32') expect(outcome).toBe('EPERM');
    else expect(outcome).toBe('ok');
  });
});
