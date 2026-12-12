import { chmod, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSaveSnapshot, type ReadOptions } from '../src/index.js';
import { MINIMAL, SYNTHETIC, fingerprint, makeTmp, writeGz, writeLargeSave } from './helpers.js';

let tmp: { dir: string; cleanup: () => Promise<void> };
let gzPath: string;

beforeAll(async () => {
  tmp = await makeTmp();
  gzPath = path.join(tmp.dir, 'synthetic-save.xml.gz');
  await writeGz(SYNTHETIC, gzPath);
});
afterAll(async () => tmp.cleanup());

async function expectCode(p: string, code: string, options?: ReadOptions): Promise<Error & { code: string; details?: Record<string, unknown> }> {
  const err = await readSaveSnapshot(p, options).then(
    () => {
      throw new Error(`esperava erro ${code}, leitura teve sucesso`);
    },
    (e: unknown) => e as Error & { code: string },
  );
  expect(err.code, err.message).toBe(code);
  return err;
}

async function writeTmp(name: string, content: string | Buffer): Promise<string> {
  const p = path.join(tmp.dir, name);
  await writeFile(p, content);
  return p;
}

describe('extração sobre fixture sintética', () => {
  it('extrai metadados, dinheiro, naves e cross-checks', async () => {
    const s = await readSaveSnapshot(SYNTHETIC, { now: () => new Date('2026-01-01T00:00:00Z') });
    expect(s.schemaVersion).toBe('aurora-x4.snapshot/0.3');
    expect(s.kind).toBe('snapshot');
    expect(s.freshness).toEqual({ kind: 'snapshot', gameTimeMs: '12345678', savedAt: new Date(1797000000 * 1000).toISOString() });
    expect(s.campaign).toMatchObject({
      gameId: 'X4',
      version: '900',
      build: '634655',
      originalVersion: '900',
      originalBuild: '634655',
      gameStart: 'x4ep1_gamestart_tutorial',
      campaignGuid: '00000000-0000-4000-8000-000000000001',
      modified: false,
    });
    expect(s.campaign.extensions).toEqual([
      { id: 'ego_dlc_split', version: '900' },
      { id: 'ego_dlc_boron', version: '900' },
    ]);
    expect(s.campaign.extensionHistory).toHaveLength(2);
    expect(s.player.money).toEqual({ raw: '123456789', unit: 'unknown', likelyUnit: 'credits', amountCents: null });
    expect(s.player.factionAccount?.raw).toBe('123456789');

    // 4 player ships: 2 in space, 1 carrier, 1 docked inside the carrier. NPC ship and station excluded.
    expect(s.ships.map((x) => x.code)).toEqual(['FIX-001', 'FIX-002', 'FIX-003', 'FIX-004']);
    expect(s.ships[0]).toEqual({
      rawId: '[0x25d7f]',
      id: String(0x25d7f),
      code: 'FIX-001',
      class: 'ship_m',
      macro: 'ship_arg_m_miner_solid_01_a_macro',
      name: 'Aurora Miner 01',
      sectorMacro: 'cluster_01_sector001_macro',
    });
    expect(s.ships[1]?.name).toBeNull();
    expect(s.ships[3]?.sectorMacro).toBe('cluster_01_sector001_macro');
    // C00 checks pass; economy checks without a money log are "not checkable" (null), never false.
    expect(s.crossChecks.slice(0, 4).every((c) => c.ok === true)).toBe(true);
    expect(s.crossChecks.some((c) => c.ok === false)).toBe(false);
    expect(s.warnings).toEqual([]);

    // Privacy: player/save names are never emitted.
    const json = JSON.stringify(s);
    expect(json).not.toContain('Fixture Pilot');
    expect(json).not.toContain('Fixture Save');
    expect(json).not.toContain(path.dirname(SYNTHETIC));
    expect(s.fields['player.name']?.status).toBe('unsupported');
  });

  it('XML e GZIP produzem o mesmo snapshot (exceto proveniência do arquivo)', async () => {
    const now = (): Date => new Date('2026-01-01T00:00:00Z');
    const a = await readSaveSnapshot(SYNTHETIC, { now });
    const b = await readSaveSnapshot(gzPath, { now });
    expect(a.provenance.file.compression).toBe('none');
    expect(b.provenance.file.compression).toBe('gzip');
    expect(b.provenance.file.uncompressedBytes).toBe(a.provenance.file.uncompressedBytes);
    const strip = (s: typeof a): unknown => ({ ...s, provenance: undefined });
    expect(strip(b)).toEqual(strip(a));
  });

  it('campos ausentes viram null/absent, sem inventar valores', async () => {
    const s = await readSaveSnapshot(MINIMAL);
    expect(s.campaign.modified).toBeNull();
    expect(s.fields['campaign.modified']).toEqual({ status: 'absent', sourcePath: 'savegame/info/game@modified' });
    expect(s.campaign.build).toBeNull();
    expect(s.freshness.savedAt).toBeNull();
    expect(s.freshness.gameTimeMs).toBe('1500');
    expect(s.player.money).toBeNull();
    expect(s.player.factionAccount).toBeNull();
    expect(s.fields['player.money']?.status).toBe('absent');
    expect(s.ships).toEqual([]);
    expect(s.crossChecks.find((c) => c.name.startsWith('stats.ships_owned'))).toMatchObject({ expected: null, ok: null });
  });

  it('valores inesperados geram aviso e null, não um valor chutado', async () => {
    const p = await writeTmp('weird.xml', '<savegame><info><game modified="2" time="abc"/><player money="12.5"/></info></savegame>');
    const s = await readSaveSnapshot(p);
    expect(s.campaign.modified).toBeNull();
    expect(s.fields['campaign.modified']?.status).toBe('unsupported');
    expect(s.freshness.gameTimeMs).toBeNull();
    expect(s.player.money).toBeNull();
    expect(s.warnings).toHaveLength(3);
  });
});

describe('arquivos truncados, corrompidos e inválidos', () => {
  it('GZIP truncado', async () => {
    const full = await readFile(gzPath);
    const p = await writeTmp('trunc.xml.gz', full.subarray(0, Math.floor(full.length / 2)));
    const e = await expectCode(p, 'GZIP_CORRUPT');
    expect(e.details?.['truncated']).toBe(true);
  });

  it('GZIP com bytes corrompidos', async () => {
    const full = Buffer.from(await readFile(gzPath));
    for (let i = 40; i < 120; i++) full[i] = (full[i] ?? 0) ^ 0xff;
    const p = await writeTmp('corrupt.xml.gz', full);
    await expectCode(p, 'GZIP_CORRUPT');
  });

  it('XML truncado (texto puro)', async () => {
    const xml = await readFile(SYNTHETIC, 'utf8');
    const p = await writeTmp('trunc.xml', xml.slice(0, Math.floor(xml.length * 0.6)));
    await expectCode(p, 'XML_TRUNCATED');
  });

  it('XML truncado dentro de GZIP íntegro', async () => {
    const xml = await readFile(SYNTHETIC, 'utf8');
    const p = await writeTmp('trunc-inner.xml.gz', gzipSync(xml.slice(0, Math.floor(xml.length * 0.6))));
    await expectCode(p, 'XML_TRUNCATED');
  });

  it('XML malformado', async () => {
    const p = await writeTmp('bad.xml', '<savegame><info><game></info></savegame>');
    await expectCode(p, 'XML_MALFORMED');
  });

  it('arquivo vazio', async () => {
    const p = await writeTmp('empty.xml', '');
    await expectCode(p, 'XML_TRUNCATED');
  });

  it('raiz diferente de <savegame>', async () => {
    const p = await writeTmp('other.xml', '<?xml version="1.0"?><constructionplans/>');
    await expectCode(p, 'NOT_X4_SAVE');
  });
});

describe('XML sem DTD nem entidades externas', () => {
  it('rejeita XXE (DOCTYPE com entidade externa) sem ler o arquivo referenciado', async () => {
    const secret = await writeTmp('secret.txt', 'SEGREDO-NAO-DEVE-VAZAR');
    const xxe = `<?xml version="1.0"?><!DOCTYPE savegame [<!ENTITY xxe SYSTEM "file:///${secret.replace(/\\/g, '/')}">]><savegame><info><player money="&xxe;"/></info></savegame>`;
    const p = await writeTmp('xxe.xml', xxe);
    const e = await expectCode(p, 'XML_DOCTYPE_FORBIDDEN');
    expect(e.message).not.toContain('SEGREDO');
  });

  it('rejeita billion laughs', async () => {
    const lol = `<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;"><!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">]><savegame>&lol3;</savegame>`;
    const p = await writeTmp('lol.xml', lol);
    await expectCode(p, 'XML_DOCTYPE_FORBIDDEN');
  });

  it('entidade não declarada (sem DOCTYPE) é erro, não expansão', async () => {
    const p = await writeTmp('ent.xml', '<savegame><info><player money="&ext;"/></info></savegame>');
    await expectCode(p, 'XML_MALFORMED');
  });
});

describe('limites de tamanho, memória e tempo', () => {
  it('arquivo grande: memória de heap limitada e resultado correto', async () => {
    const p = path.join(tmp.dir, 'large.xml');
    await writeLargeSave(p, 400_000, 5); // ~85 MB of XML
    const { size } = await fingerprint(p);
    expect(size).toBeGreaterThan(60 * 1024 * 1024);
    // Measures RETAINED heap: a full GC runs before each sample, so garbage the GC simply has not
    // collected yet does not count. Requires --expose-gc (vitest.config.ts); fail loudly otherwise.
    const gc = globalThis.gc;
    expect(gc, 'teste requer node --expose-gc').toBeTypeOf('function');
    if (!gc) return;
    gc();
    const base = process.memoryUsage().heapUsed;
    let peakRetained = 0;
    let samples = 0;
    const sampler = setInterval(() => {
      gc();
      peakRetained = Math.max(peakRetained, process.memoryUsage().heapUsed - base);
      samples++;
    }, 25);
    const s = await readSaveSnapshot(p, { maxFileBytes: 512 * 1024 * 1024 });
    clearInterval(sampler);
    expect(s.ships).toHaveLength(5);
    expect(s.crossChecks[0]?.ok).toBe(true);
    expect(samples).toBeGreaterThan(3);
    const retainedMb = peakRetained / (1024 * 1024);
    // ~85 MB of XML; streaming keeps only parser buffers (~MiB chunks). 16 MB is >5x headroom.
    expect(retainedMb).toBeLessThan(16);
  });

  it('arquivo maior que --max-file-mb', async () => {
    await expectCode(SYNTHETIC, 'FILE_TOO_LARGE', { maxFileBytes: 100 });
  });

  it('bomba de descompressão: para no limite de bytes descompactados', async () => {
    const inner = `<savegame><info>${' '.repeat(50 * 1024 * 1024)}</info></savegame>`;
    const p = await writeTmp('bomb.xml.gz', gzipSync(inner));
    await expectCode(p, 'DECOMPRESSED_TOO_LARGE', { maxUncompressedBytes: 1024 * 1024 });
  });

  it('tempo limite', async () => {
    const p = path.join(tmp.dir, 'slow.xml');
    await writeLargeSave(p, 200_000, 1);
    await expectCode(p, 'TIMEOUT', { timeoutMs: 5 });
  });

  it('profundidade máxima', async () => {
    await expectCode(SYNTHETIC, 'XML_DEPTH_LIMIT', { maxDepth: 5 });
  });

  it('quantidade máxima de naves', async () => {
    await expectCode(SYNTHETIC, 'LIMIT_EXCEEDED', { maxShips: 2 });
  });
});

describe('caminhos explicitamente autorizados', () => {
  it('aceita arquivo dentro da raiz autorizada', async () => {
    const s = await readSaveSnapshot(gzPath, { allowedRoots: [tmp.dir] });
    expect(s.ships).toHaveLength(4);
  });

  it('recusa arquivo fora da raiz autorizada, sem expor o caminho completo', async () => {
    const other = path.join(tmp.dir, 'allowed');
    await mkdir(other, { recursive: true });
    const e = await expectCode(gzPath, 'PATH_NOT_AUTHORIZED', { allowedRoots: [other] });
    expect(e.message).not.toContain(tmp.dir);
  });

  it('recusa travessia com ..', async () => {
    const allowed = path.join(tmp.dir, 'allowed2');
    await mkdir(allowed, { recursive: true });
    await expectCode(path.join(allowed, '..', 'synthetic-save.xml.gz'), 'PATH_NOT_AUTHORIZED', { allowedRoots: [allowed] });
  });

  it('recusa extensão não suportada, diretório e arquivo inexistente', async () => {
    const txt = await writeTmp('save.txt', '<savegame/>');
    await expectCode(txt, 'UNSUPPORTED_EXTENSION');
    const dir = path.join(tmp.dir, 'dir.xml');
    await mkdir(dir, { recursive: true });
    await expectCode(dir, 'NOT_A_FILE');
    await expectCode(path.join(tmp.dir, 'nao-existe.xml.gz'), 'NOT_FOUND');
    await expectCode('', 'USAGE');
  });

  it('recusa symlink que aponta para fora da raiz autorizada', async (ctx) => {
    const { symlink } = await import('node:fs/promises');
    const allowed = path.join(tmp.dir, 'allowed3');
    await mkdir(allowed, { recursive: true });
    const link = path.join(allowed, 'link.xml.gz');
    try {
      await symlink(gzPath, link, 'file');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EPERM') ctx.skip(); // Windows sem privilégio de symlink
      throw e;
    }
    await expectCode(link, 'PATH_NOT_AUTHORIZED', { allowedRoots: [allowed] });
  });
});

describe('ausência de escrita no save', () => {
  it('hash, tamanho e mtime idênticos após leitura; arquivo somente leitura funciona', async () => {
    const p = path.join(tmp.dir, 'readonly.xml.gz');
    await copyFile(gzPath, p);
    await chmod(p, 0o444);
    const before = await fingerprint(p);
    const s = await readSaveSnapshot(p);
    const after = await fingerprint(p);
    expect(after).toEqual(before);
    expect(s.provenance.file.sha256).toBe(before.sha256);
    await chmod(p, 0o644);
  });
});
