import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_DIRS = ['packages/contracts/src', 'packages/save-reader/src', 'apps/collector/src'];

// Any of these in production code would break the read-only contract of C00.
const FORBIDDEN = [
  /\bwriteFile(Sync)?\b/,
  /\bappendFile(Sync)?\b/,
  /\bcreateWriteStream\b/,
  /\b(unlink|rm|rmdir|rename|truncate|copyFile|chmod|utimes)(Sync)?\s*\(/,
  /\bopen(Sync)?\([^)]*['"](w|a|r\+|w\+|a\+)['"]/,
  /child_process/,
  /\beval\s*\(/,
  /new Function\s*\(/,
];

async function listTs(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: string[] = [];
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listTs(p)));
    else if (e.name.endsWith('.ts')) out.push(p);
  }
  return out;
}

describe('guarda estática: código de produção sem APIs de escrita/execução', () => {
  it('nenhum arquivo de src usa API de escrita, exec ou eval', async () => {
    const offenders: string[] = [];
    for (const d of SOURCE_DIRS) {
      for (const file of await listTs(path.join(ROOT, d))) {
        const text = await readFile(file, 'utf8');
        for (const re of FORBIDDEN) if (re.test(text)) offenders.push(`${path.relative(ROOT, file)} :: ${re}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
