/**
 * Regressões da revisão de homologação do C00 (PR #2).
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_READ_LIMITS, SaveExtractor, readSaveSnapshot } from '../src/index.js';
import { SYNTHETIC, makeTmp } from './helpers.js';

let tmp: { dir: string; cleanup: () => Promise<void> };
beforeAll(async () => {
  tmp = await makeTmp();
});
afterAll(async () => tmp.cleanup());

describe('P1 — unidade do saldo não confirmada: raw preservado, nada tratado como centavos', () => {
  it('player.money e factionAccount expõem raw com unidade desconhecida e amountCents null', async () => {
    const s = await readSaveSnapshot(SYNTHETIC);
    expect(s.schemaVersion).toBe('aurora-x4.snapshot/0.3');
    for (const m of [s.player.money, s.player.factionAccount]) {
      expect(m).toEqual({ raw: '123456789', unit: 'unknown', likelyUnit: 'credits', amountCents: null });
    }
    expect(s.fields['player.money']?.note).toMatch(/não confirmada/);
  });

  it('nenhum campo do snapshot afirma centavos para o saldo', async () => {
    const s = await readSaveSnapshot(SYNTHETIC);
    const json = JSON.stringify(s.player);
    expect(json).not.toContain('"cents"');
    expect(json).not.toContain('unitConfidence');
  });

  it('cross-checks comparam valores brutos na mesma unidade', async () => {
    const s = await readSaveSnapshot(SYNTHETIC);
    const c = s.crossChecks.find((x) => x.name === 'stats.money_player == player.money.raw');
    expect(c).toMatchObject({ expected: '123456789', actual: '123456789', ok: true });
  });
});

describe('memória retida independe de entradas que não usamos (comentário Codex)', () => {
  it('500 000 <stat> distintos não ficam retidos no extrator', () => {
    const gc = globalThis.gc;
    expect(gc, 'teste requer node --expose-gc').toBeTypeOf('function');
    if (!gc) return;
    const x = new SaveExtractor({ ...DEFAULT_READ_LIMITS, maxDepth: 64, maxShips: 10, maxExtensions: 1000 });
    x.onOpen('savegame', {});
    x.onOpen('stats', {});
    gc();
    const base = process.memoryUsage().heapUsed;
    for (let i = 0; i < 500_000; i++) {
      x.onOpen('stat', { id: `custom_stat_${i}`, value: String(i * 7919) });
      x.onClose('stat');
    }
    gc();
    const retainedMb = (process.memoryUsage().heapUsed - base) / (1024 * 1024);
    expect(retainedMb).toBeLessThan(4);
    x.onOpen('stat', { id: 'ships_owned', value: '0' });
    x.onClose('stat');
    x.onClose('stats');
    x.onClose('savegame');
    expect(x.finish().crossChecks[0]).toMatchObject({ expected: '0', actual: '0', ok: true });
  });

  it('quantidade de extensões em info/patches é limitada', async () => {
    const patches = Array.from({ length: 50 }, (_, i) => `<patch extension="ext_${i}" version="1"/>`).join('');
    const p = path.join(tmp.dir, 'many-patches.xml');
    await writeFile(p, `<savegame><info><game version="900"/><patches>${patches}</patches></info></savegame>`);
    const err = await readSaveSnapshot(p, { maxExtensions: 10 }).catch((e: unknown) => e as { code: string });
    expect(err).toMatchObject({ code: 'LIMIT_EXCEEDED' });
    const ok = await readSaveSnapshot(p, { maxExtensions: 50 });
    expect(ok.campaign.extensions).toHaveLength(50);
  });
});
