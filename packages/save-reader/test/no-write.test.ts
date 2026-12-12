import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const SOURCE_DIRS = ['packages/contracts/src', 'packages/save-reader/src', 'packages/log-ingest/src', 'apps/collector/src'];
// The one module allowed to write: the checkpoint store, confined to the caller's state directory
// (refused inside a repository or next to the log). Its rules are tested in log-ingest/test/store.test.ts.
const WRITE_ALLOWED = new Set(['packages/log-ingest/src/checkpoint-store.ts']);
// Even there, these stay forbidden. The single exception is removing its own lock file (single-writer
// lock, released only when the token matches): `unlink(this.lockFile)` and nothing else.
const ALWAYS_FORBIDDEN = [/child_process/, /\beval\s*\(/, /new Function\s*\(/, /\b(unlink|rm|rmdir|truncate)(Sync)?\s*\((?!this\.lockFile\))/];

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
  it('a exceção de escrita existe e é única (se o arquivo mudar de nome, a guarda precisa ser revista)', async () => {
    for (const rel of WRITE_ALLOWED) await expect(readFile(path.join(ROOT, rel), 'utf8')).resolves.toContain('The only module of this package that writes to disk');
    expect(WRITE_ALLOWED.size).toBe(1);
  });

  it('nenhum arquivo de src usa API de escrita, exec ou eval', async () => {
    const offenders: string[] = [];
    for (const d of SOURCE_DIRS) {
      for (const file of await listTs(path.join(ROOT, d))) {
        const text = await readFile(file, 'utf8');
        const rel = path.relative(ROOT, file).split(path.sep).join('/');
        for (const re of WRITE_ALLOWED.has(rel) ? ALWAYS_FORBIDDEN : FORBIDDEN) if (re.test(text)) offenders.push(`${rel} :: ${re}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('a exceção do lock não abre brecha: só unlink(this.lockFile) passa', () => {
    const re = ALWAYS_FORBIDDEN[3] as RegExp;
    expect(re.test('await unlink(this.lockFile);')).toBe(false);
    for (const bad of ['await unlink(this.file);', 'unlink(tmp)', 'await rm(dir, { recursive: true })', 'unlinkSync(this.lockFile + x)']) expect(re.test(bad)).toBe(true);
  });
});
