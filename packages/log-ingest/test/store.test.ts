import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { TailCheckpoint } from '@aurora-x4/contracts';
import { FileCheckpointStore, parseCheckpointFile, sealCheckpoint } from '@aurora-x4/log-ingest';
import { tempDir } from './helpers.js';

const REPO = fileURLToPath(new URL('../../../', import.meta.url));

const tail = (offset = '10'): TailCheckpoint => ({
  logicalName: 'synthetic',
  file: { dev: '1', ino: '2', birthtimeNs: '3', confidence: 'strong', fileKey: '1:2:3' },
  generation: 1,
  offset,
  lastObservedSize: '20',
  anchor: { start: '6', length: 4, sha256: 'a'.repeat(64) },
  firstLine: null,
  skipping: null,
});

async function store(faults?: { afterTempWrite?: () => void }): Promise<{ s: FileCheckpointStore; dir: string }> {
  const dir = path.join(await tempDir(), 'state');
  return { s: await FileCheckpointStore.open(dir, 'synthetic', faults === undefined ? {} : { faults }), dir };
}

describe('FileCheckpointStore (R3: checkpoint versionado, local, atômico)', () => {
  it('commit e load: mesmo conteúdo, schema versionado, checksum conferido, estado do consumidor junto', async () => {
    const { s } = await store();
    expect(await s.load()).toBeNull();
    await s.commit(tail(), { binding: null }, '2026-12-12T00:00:00.000Z');
    const got = await s.load();
    expect(got).toMatchObject({ schemaVersion: 'aurora-x4.log-checkpoint/0.1', tail: tail(), consumer: { binding: null } });
    expect(got?.checksum).toMatch(/^[0-9a-f]{64}$/);
  });

  it('crash depois de gravar o temporário e antes do rename: o checkpoint anterior continua íntegro', async () => {
    const { s, dir } = await store({ afterTempWrite: () => { throw new Error('crash simulado'); } });
    const ok = await FileCheckpointStore.open(dir, 'synthetic');
    await ok.commit(tail('10'), null);
    await expect(s.commit(tail('15'), null)).rejects.toThrow('crash simulado');
    expect((await ok.load())?.tail.offset).toBe('10');
    expect((await readdir(dir)).some((f) => f.endsWith('.tmp'))).toBe(true); // sobra do crash não atrapalha
  });

  it.each([
    ['JSON truncado', (t: string) => t.slice(0, t.length / 2)],
    ['byte alterado (checksum)', (t: string) => t.replace('"offset": "10"', '"offset": "11"')],
    ['schema desconhecido', (t: string) => t.replace('aurora-x4.log-checkpoint/0.1', 'aurora-x4.log-checkpoint/9.9')],
    ['arquivo vazio', () => ''],
  ])('checkpoint corrompido (%s) → CHECKPOINT_CORRUPT, nunca reparado em silêncio', async (_name, mutate) => {
    const { s } = await store();
    await s.commit(tail(), null);
    await writeFile(s.file, mutate(await readFile(s.file, 'utf8')));
    await expect(s.load()).rejects.toMatchObject({ code: 'CHECKPOINT_CORRUPT' });
  });

  it('campos inválidos com checksum recalculado ainda são recusados (validação de campo, não só de hash)', () => {
    const bad = sealCheckpoint({ ...tail(), offset: '30' }, null, '2026-12-12T00:00:00.000Z'); // offset > lastObservedSize
    const r = parseCheckpointFile(JSON.stringify(bad));
    expect(r.ok).toBe(false);
    const neg = sealCheckpoint({ ...tail(), generation: 0 }, null, '2026-12-12T00:00:00.000Z');
    expect(parseCheckpointFile(JSON.stringify(neg)).ok).toBe(false);
  });

  it('checkpoint de outro log no mesmo arquivo → CHECKPOINT_MISMATCH', async () => {
    const { s, dir } = await store();
    await s.commit({ ...tail(), logicalName: 'outro' }, null);
    await expect((await FileCheckpointStore.open(dir, 'synthetic')).load()).rejects.toMatchObject({ code: 'CHECKPOINT_MISMATCH' });
  });

  it('checkpoint corrompido é movido de lado (preservado para auditoria), nunca apagado', async () => {
    const { s, dir } = await store();
    await writeFile(s.file, 'lixo');
    const moved = await s.quarantineCorrupt(new Date('2026-12-12T01:02:03.004Z'));
    expect(await readFile(moved, 'utf8')).toBe('lixo');
    expect(await s.load()).toBeNull();
    expect((await readdir(dir)).some((f) => f.includes('.corrupt-'))).toBe(true);
  });

  it('diretório de estado dentro de um repositório Git é recusado (inclusive este repositório)', async () => {
    const root = await tempDir();
    await mkdir(path.join(root, '.git'));
    await expect(FileCheckpointStore.open(path.join(root, 'a', 'b'), 'synthetic')).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
    await expect(FileCheckpointStore.open(path.join(REPO, 'nao-criar-aqui'), 'synthetic')).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
    // Regressão: a recusa vem antes de criar o diretório; nada fica para trás no repositório.
    await expect(stat(path.join(REPO, 'nao-criar-aqui'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(path.join(root, 'a'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('diretório de estado relativo, dentro da pasta do log ou que a contém é recusado; nome inválido também', async () => {
    const root = await tempDir();
    const logPath = path.join(root, 'logs', 'synthetic.txt');
    await expect(FileCheckpointStore.open('estado', 'synthetic')).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
    await expect(FileCheckpointStore.open(path.join(root, 'logs', 'state'), 'synthetic', { logPath })).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
    await expect(FileCheckpointStore.open(root, 'synthetic', { logPath })).rejects.toMatchObject({ code: 'STATE_DIR_REFUSED' });
    await expect(FileCheckpointStore.open(path.join(root, 'state'), '../fora', { logPath })).rejects.toMatchObject({ code: 'INVALID_OPTION' });
    await expect(FileCheckpointStore.open(path.join(root, 'state'), 'synthetic', { logPath })).resolves.toBeInstanceOf(FileCheckpointStore);
  });
});
