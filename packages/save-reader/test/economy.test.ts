/**
 * C01 — extração econômica, receita por nave e estações (issue #3, R3/R4/R5).
 * Valores esperados calculados à mão a partir de fixtures/synthetic-save-c01.xml.
 */
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TradeLedger, validateTradeEvent, type TradeObservation } from '@aurora-x4/contracts';
import { DEFAULT_READ_LIMITS, SaveExtractor, readSaveSnapshot } from '../src/index.js';
import { C01, MINIMAL, makeTmp, writeGz } from './helpers.js';

let tmp: { dir: string; cleanup: () => Promise<void> };
beforeAll(async () => {
  tmp = await makeTmp();
});
afterAll(async () => tmp.cleanup());

const flow = (count: number, quantity: string, grossCents: string): { count: number; quantity: string; grossCents: string } => ({ count, quantity, grossCents });
const ZERO = flow(0, '0', '0');

describe('R4 — receita individual por nave', () => {
  it('vendas, compras, líquido e creditado por nave, na ordem de ships', async () => {
    const s = await readSaveSnapshot(C01);
    const e = s.economy;
    expect(e).not.toBeNull();
    if (!e) return;
    expect(e.ships.map((x) => x.rawId)).toEqual(s.ships.map((x) => x.rawId));
    expect(e.ships[0]).toEqual({
      rawId: '[0x1001]',
      id: '4097',
      kind: 'ship_m',
      sales: flow(2, '1960', '10808420'),
      purchases: ZERO,
      netCents: '10808420',
      // The ship's first retained money entry has no known previous balance: only trade 2 is credited.
      creditedCents: '5384100',
      creditedTrades: 1,
      creditDiffCents: '20',
      wares: [{ ware: 'ore', sold: flow(2, '1960', '10808420'), bought: ZERO }],
      firstTradeGameTimeMs: '1000500',
      lastTradeGameTimeMs: '1500250',
    });
    expect(e.ships[2]).toMatchObject({
      rawId: '[0x1003]',
      sales: flow(1, '500', '1050000'),
      purchases: flow(1, '500', '800000'),
      netCents: '250000',
      creditedCents: '250000',
      creditedTrades: 2,
      creditDiffCents: '0',
    });
  });

  it('nave sem trade na janela: zeros (não null) e sem creditado', async () => {
    const s = await readSaveSnapshot(C01);
    expect(s.economy?.ships[1]).toMatchObject({ rawId: '[0x1002]', sales: ZERO, purchases: ZERO, netCents: '0', creditedCents: null, creditedTrades: 0, creditDiffCents: null, wares: [], firstTradeGameTimeMs: null });
  });

  it('ativos não-nave com trade e trades sem parte do jogador (balde unattributed)', async () => {
    const s = await readSaveSnapshot(C01);
    expect(s.economy?.otherAssets).toEqual([
      expect.objectContaining({ rawId: '[0x2100]', id: '8448', kind: 'buildstorage', purchases: flow(1, '20', '304800'), netCents: '-304800', creditedCents: '-304800', creditedTrades: 1, creditDiffCents: '0' }),
    ]);
    expect(s.economy?.unattributed).toEqual({ count: 1, grossCents: '500000' });
  });

  it('janela coberta e comparação com stat trades_executed', async () => {
    const s = await readSaveSnapshot(C01);
    expect(s.economy?.window).toEqual({ fromGameTimeMs: '1000500', toGameTimeMs: '2700000', retainedTrades: 6, statTradesExecuted: '9' });
    expect(s.fields['economy']?.note).toMatch(/histórico limitado/);
  });
});

describe('R3 — log money', () => {
  it('resumo: tipos, vínculos tradeentry (1-based) e último saldo do jogador em centavos', async () => {
    const s = await readSaveSnapshot(C01);
    expect(s.economy?.moneyLog).toEqual({
      entries: 15,
      byType: { orderqueue_remove: 4, script_add: 1, trade: 6, transfer: 4 },
      tradeLinks: { valid: 5, invalid: 1, unknownDelta: 1 },
      playerLastBalanceCents: '25000000',
      playerLastBalanceGameTimeMs: '2900000',
    });
    expect(s.warnings).toContain('economylog: 1 movimentação(ões) com tradeentry que não aponta para trade do mesmo owner');
  });

  it('cross-checks: creditado ≈ bruto, vínculos inválidos e hipóteses de unidade (sem converter nada)', async () => {
    const s = await readSaveSnapshot(C01);
    const by = (prefix: string): unknown => s.crossChecks.find((c) => c.name.startsWith(prefix));
    expect(by('economy: creditado')).toMatchObject({ expected: '0', actual: '0', ok: true });
    expect(by('economy.moneyLog.tradeLinks.invalid')).toMatchObject({ expected: '0', actual: '1', ok: false });
    expect(by('hipótese créditos: saldo do jogador')).toMatchObject({ expected: '25000000', actual: '25000000', ok: true });
    expect(by('hipótese créditos: saldo do buildstorage')).toMatchObject({ expected: '1', actual: '1', ok: true });
    // The hypothesis never changes emitted values.
    expect(s.player.money).toEqual({ raw: '250000', unit: 'unknown', likelyUnit: 'credits', amountCents: null });
  });

  it('cargo, tradeoffer e grupos condensed não entram em trades nem em money', async () => {
    const s = await readSaveSnapshot(C01, { includeTrades: true });
    expect(s.economy?.trades).toHaveLength(6);
    expect(s.economy?.moneyLog.entries).toBe(15);
    expect(s.fields['economy.cargo']?.status).toBe('unsupported');
  });
});

describe('R3 — movimentações do log money (--money-log)', () => {
  it('sem a opção a lista não é emitida', async () => {
    expect((await readSaveSnapshot(C01)).economy?.moneyEntries).toBeUndefined();
  });

  it('cada movimentação: saldo após, delta por owner, tradeentry resolvido e tipo do owner', async () => {
    const s = await readSaveSnapshot(C01, { includeMoneyEntries: true });
    const m = s.economy?.moneyEntries ?? [];
    expect(m).toHaveLength(15);
    expect(m.map((x) => x.logIndex)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    expect(m[0]).toEqual({
      logIndex: 1,
      gameTimeMs: '1000500',
      type: 'trade',
      ownerRawId: '[0x1001]',
      ownerId: '4097',
      ownerKind: 'ship_m',
      partnerId: '12289',
      balanceAfterCents: '5424300',
      deltaCents: null, // first retained entry of this owner: previous balance unknown
      tradeentry: 1,
      tradeLink: 'valid',
    });
    // orderqueue_remove without v empties the ship: balance 0, delta = -previous.
    expect(m[2]).toMatchObject({ type: 'orderqueue_remove', ownerRawId: '[0x1001]', balanceAfterCents: '0', deltaCents: '-5424300', tradeLink: null });
    // Player's own balance: owner kind "player".
    expect(m[1]).toMatchObject({ ownerKind: 'player', balanceAfterCents: '10424300', deltaCents: null });
    expect(m[4]).toMatchObject({ ownerKind: 'player', balanceAfterCents: '15808400', deltaCents: '5384100' });
    // tradeentry 99 points nowhere.
    expect(m[13]).toMatchObject({ tradeentry: 99, tradeLink: 'invalid' });
    // Same counting as the summary.
    expect(m.filter((x) => x.tradeLink === 'valid')).toHaveLength(s.economy?.moneyLog.tradeLinks.valid ?? -1);
    expect(m.filter((x) => x.tradeLink === 'invalid')).toHaveLength(s.economy?.moneyLog.tradeLinks.invalid ?? -1);
    // First balance + Σ later deltas = last balance (per owner; no malformed balances here).
    const first = new Map<string, bigint>();
    const sum = new Map<string, bigint>();
    for (const x of m) {
      if (!first.has(x.ownerRawId)) first.set(x.ownerRawId, BigInt(x.balanceAfterCents ?? '0'));
      else sum.set(x.ownerRawId, (sum.get(x.ownerRawId) ?? 0n) + BigInt(x.deltaCents ?? 'x'));
    }
    const player = '[0x6dd60]';
    expect(((first.get(player) ?? 0n) + (sum.get(player) ?? 0n)).toString()).toBe(s.economy?.moneyLog.playerLastBalanceCents);
    expect(m.filter((x) => x.deltaCents === null)).toHaveLength(first.size);
  });
});

describe('R3 — lista de trades e ingestão no ledger', () => {
  it('sem --trades a lista não é emitida; com ela, TradeObservation + logIndex', async () => {
    expect((await readSaveSnapshot(C01)).economy?.trades).toBeUndefined();
    const s = await readSaveSnapshot(C01, { includeTrades: true });
    expect(s.economy?.trades?.[5]).toEqual({
      campaignId: '00000000-0000-4000-8000-0000000000c1',
      gameTimeMs: '2700000',
      ware: 'ore',
      buyerId: '12289',
      sellerId: '39321',
      unitPriceCents: '5000',
      quantity: '100',
      logIndex: 6,
    });
  });

  it('ler o mesmo save duas vezes não duplica eventos no ledger', async () => {
    const strip = ({ logIndex, ...o }: TradeObservation & { logIndex: number }): TradeObservation => {
      expect(logIndex).toBeGreaterThan(0);
      return o;
    };
    const a = (await readSaveSnapshot(C01, { includeTrades: true })).economy?.trades?.map(strip) ?? [];
    const b = (await readSaveSnapshot(C01, { includeTrades: true })).economy?.trades?.map(strip) ?? [];
    const l = new TradeLedger();
    expect(l.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-12-12T00:00:00Z', trades: a })).toEqual({ added: 6, duplicates: 0, revived: 0 });
    expect(l.ingest({ sessionId: 's1', source: 'save-economylog', observedAt: '2026-12-12T00:05:00Z', trades: b })).toEqual({ added: 0, duplicates: 6, revived: 0 });
    for (const ev of l.active()) expect(validateTradeEvent(ev)).toEqual([]);
  });

  it('XML e GZIP produzem a mesma economia e as mesmas estações', async () => {
    const gz = path.join(tmp.dir, 'c01.xml.gz');
    await writeGz(C01, gz);
    const [x, z] = await Promise.all([readSaveSnapshot(C01, { includeTrades: true }), readSaveSnapshot(gz, { includeTrades: true })]);
    expect(z.economy).toEqual(x.economy);
    expect(z.stations).toEqual(x.stations);
  });

  it('save sem economylog: economy null e campos absent', async () => {
    const s = await readSaveSnapshot(MINIMAL);
    expect(s.economy).toBeNull();
    expect(s.fields['economy']?.status).toBe('absent');
  });
});

describe('R3 — entradas malformadas', () => {
  async function save(body: string): Promise<string> {
    const p = path.join(tmp.dir, `m-${Math.random().toString(36).slice(2)}.xml`);
    await writeFile(
      p,
      `<savegame><info><game guid="g"/></info><universe><component class="ship_m" owner="player" id="[0x10]"/></universe><economylog>${body}</economylog><stats><stat id="ships_owned" value="1"/></stats></savegame>`,
    );
    return p;
  }

  it('trade sem preço, com quantidade zero, id inválido ou tempo inválido é ignorado com aviso', async () => {
    const p = await save(
      `<entries type="trade">` +
        `<log time="1" ware="ore" buyer="[0x20]" seller="[0x10]" v="5"/>` +
        `<log time="2" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="0"/>` +
        `<log time="3" ware="ore" buyer="[0xzz]" seller="[0x10]" price="10" v="5"/>` +
        `<log time="abc" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/>` +
        `<log time="5" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/>` +
        `</entries>`,
    );
    const s = await readSaveSnapshot(p);
    expect(s.economy?.window.retainedTrades).toBe(1);
    expect(s.economy?.ships[0]?.sales).toEqual(flow(1, '5', '50'));
    expect(s.warnings).toContain('economylog: 4 trade(s) ignorado(s) por campo ausente ou fora do formato');
  });

  it('tradeentry é índice no grupo bruto: trade malformado antes não desloca os vínculos seguintes', async () => {
    const p = await save(
      `<entries type="trade"><log time="1" ware="ore" buyer="[0x20]" seller="[0x10]" v="5"/><log time="2" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/></entries>` +
        `<entries type="money"><log time="1.5" owner="[0x10]" v="0"/><log time="2" type="trade" owner="[0x10]" v="50" tradeentry="2"/></entries>`,
    );
    const s = await readSaveSnapshot(p, { includeTrades: true });
    expect(s.economy?.moneyLog.tradeLinks).toEqual({ valid: 1, invalid: 0, unknownDelta: 0 });
    expect(s.economy?.ships[0]).toMatchObject({ creditedCents: '50', creditedTrades: 1, creditDiffCents: '0' });
    expect(s.economy?.trades?.map((t) => t.logIndex)).toEqual([2]);
  });

  it('tradeentry válido que aponta para trade de outros (owner não é parte) é vínculo inválido', async () => {
    const p = await save(
      `<entries type="trade"><log time="1" ware="ore" buyer="[0x20]" seller="[0x30]" price="10" v="5"/></entries>` +
        `<entries type="money"><log time="1" type="trade" owner="[0x10]" v="50" tradeentry="1"/></entries>`,
    );
    const s = await readSaveSnapshot(p);
    expect(s.economy?.moneyLog.tradeLinks).toEqual({ valid: 0, invalid: 1, unknownDelta: 0 });
    expect(s.economy?.ships[0]?.creditedCents).toBeNull();
  });

  it('primeiro lançamento retido de um owner: saldo anterior desconhecido, não vira receita (revisão Codex no PR #4)', async () => {
    // A 50-cent sale whose first retained balance is 1050 (the ship already had 1000 before the window).
    const p = await save(
      `<entries type="trade"><log time="1" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/><log time="2" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="7"/></entries>` +
        `<entries type="money"><log time="1" type="trade" owner="[0x10]" v="1050" tradeentry="1"/><log time="2" type="trade" owner="[0x10]" v="1120" tradeentry="2"/></entries>`,
    );
    const s = await readSaveSnapshot(p, { includeMoneyEntries: true });
    expect(s.economy?.moneyEntries?.map((x) => x.deltaCents)).toEqual([null, '70']);
    expect(s.economy?.moneyLog.tradeLinks).toEqual({ valid: 2, invalid: 0, unknownDelta: 1 });
    // Only trade 2 is credited and compared with trade 2's gross: no false "income" of 1050.
    expect(s.economy?.ships[0]).toMatchObject({ netCents: '120', creditedCents: '70', creditedTrades: 1, creditDiffCents: '0' });
    expect(s.crossChecks.find((c) => c.name.startsWith('economy: creditado'))).toMatchObject({ actual: '0', ok: true });
  });

  it('crédito que difere do bruto em mais de 99¢ por trade creditado reprova o cross-check', async () => {
    const p = await save(
      `<entries type="trade"><log time="1" ware="ore" buyer="[0x20]" seller="[0x10]" price="1000" v="5"/></entries>` +
        `<entries type="money"><log time="0.5" owner="[0x10]" v="0"/><log time="1" type="trade" owner="[0x10]" v="4800" tradeentry="1"/></entries>`,
    );
    const s = await readSaveSnapshot(p);
    expect(s.economy?.ships[0]).toMatchObject({ netCents: '5000', creditedCents: '4800', creditedTrades: 1, creditDiffCents: '200' });
    expect(s.crossChecks.find((c) => c.name.startsWith('economy: creditado'))).toMatchObject({ expected: '0', actual: '1', ok: false });
  });

  it('depois de um saldo malformado, o delta seguinte é desconhecido (null); o vínculo continua válido mas não é creditado', async () => {
    const p = await save(
      `<entries type="trade"><log time="1" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/><log time="2" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/></entries>` +
        `<entries type="money"><log time="1" owner="[0x10]" v="x1"/><log time="2" type="trade" owner="[0x10]" v="100" tradeentry="2"/><log time="3" owner="[0x10]" v="150"/></entries>`,
    );
    const s = await readSaveSnapshot(p, { includeMoneyEntries: true });
    expect(s.economy?.moneyEntries?.map((x) => [x.balanceAfterCents, x.deltaCents, x.tradeLink])).toEqual([
      [null, null, null],
      ['100', null, 'valid'],
      ['150', '50', null],
    ]);
    expect(s.economy?.moneyLog.tradeLinks).toEqual({ valid: 1, invalid: 0, unknownDelta: 1 });
    expect(s.economy?.ships[0]?.creditedCents).toBeNull();
  });

  it('tradeentry para trade ignorado ou 0 é inválido; saldo malformado deixa o vínculo válido sem crédito', async () => {
    const p = await save(
      `<entries type="trade"><log time="1" ware="ore" buyer="[0x20]" seller="[0x10]" v="5"/><log time="2" ware="ore" buyer="[0x20]" seller="[0x10]" price="10" v="5"/></entries>` +
        `<entries type="money"><log time="1" type="trade" owner="[0x10]" v="50" tradeentry="1"/><log time="2" type="trade" owner="[0x10]" v="abc" tradeentry="2"/><log time="3" type="trade" owner="[0x10]" v="50" tradeentry="0"/></entries>`,
    );
    const s = await readSaveSnapshot(p);
    expect(s.economy?.moneyLog.tradeLinks).toEqual({ valid: 1, invalid: 2, unknownDelta: 1 });
    expect(s.economy?.ships[0]?.creditedCents).toBeNull();
  });
});

describe('R5 — estações do jogador', () => {
  it('identificação, módulos construídos, plano e buildstorage vinculado', async () => {
    const s = await readSaveSnapshot(C01);
    expect(s.stations).toEqual([
      {
        rawId: '[0x2001]',
        id: '8193',
        code: 'FIX-201',
        name: 'Fixture Factory',
        macro: 'station_gen_factory_base_01_macro',
        sectorMacro: 'cluster_01_sector001_macro',
        state: null,
        modules: [
          { class: 'controlroom', macro: 'controlroom_gen_01_macro', count: 1, underConstruction: 0 },
          { class: 'dockarea', macro: 'dockarea_arg_m_station_01_lowtech_macro', count: 1, underConstruction: 0 },
          { class: 'production', macro: 'prod_gen_energycells_macro', count: 1, underConstruction: 0 },
          { class: 'storage', macro: 'storage_arg_m_solid_01_macro', count: 1, underConstruction: 0 },
        ],
        constructionPlan: {
          entries: 4,
          macros: [
            { macro: 'dockarea_arg_m_station_01_lowtech_macro', count: 1 },
            { macro: 'prod_gen_energycells_macro', count: 1 },
            { macro: 'storage_arg_m_solid_01_macro', count: 2 },
          ],
        },
        buildStorage: { rawId: '[0x2100]', id: '8448', account: { raw: '93822', unit: 'unknown', likelyUnit: 'credits', amountCents: null } },
      },
    ]);
    expect(s.crossChecks.find((c) => c.name.startsWith('stats.stations_owned'))).toMatchObject({ expected: '1', actual: '1', ok: true });
    expect(s.fields['stations.account']?.status).toBe('unsupported');
    expect(s.fields['stations.productionWare']?.status).toBe('unsupported');
  });

  it('canteiro de obras (state=construction) é listado, mas não conta contra stats.stations_owned (caso real do save 1)', async () => {
    const p = path.join(tmp.dir, 'site.xml');
    await writeFile(
      p,
      `<savegame><universe>` +
        `<component class="station" owner="player" id="[0x50]" state="construction"><connections>` +
        `<connection><component class="controlroom" macro="cr" state="construction" id="[0x51]"/></connection>` +
        `<connection><component class="dockarea" macro="dk" state="construction" id="[0x52]"/></connection>` +
        `</connections></component>` +
        `<component class="station" owner="player" id="[0x60]"><connections>` +
        `<connection><component class="production" macro="pr" state="construction" id="[0x61]"/></connection>` +
        `<connection><component class="production" macro="pr" id="[0x62]"/></connection>` +
        `</connections></component>` +
        `</universe><stats><stat id="stations_owned" value="1"/></stats></savegame>`,
    );
    const s = await readSaveSnapshot(p);
    expect(s.stations.map((x) => x.state)).toEqual(['construction', null]);
    expect(s.stations[0]?.modules.every((m) => m.underConstruction === m.count)).toBe(true);
    expect(s.stations[1]?.modules).toEqual([{ class: 'production', macro: 'pr', count: 2, underConstruction: 1 }]);
    const c = s.crossChecks.find((x) => x.name.startsWith('stats.stations_owned'));
    expect(c).toMatchObject({ expected: '1', actual: '1', ok: true });
    expect(c?.note).toMatch(/2 lida\(s\), 1 em construção/);
  });

  it('estação NPC e buildstorage NPC não aparecem; estação sem plano tem constructionPlan null', async () => {
    const p = path.join(tmp.dir, 'st.xml');
    await writeFile(p, `<savegame><universe><component class="station" owner="player" id="[0x50]"/><component class="station" owner="argon" id="[0x51]"/></universe></savegame>`);
    const s = await readSaveSnapshot(p);
    expect(s.stations).toHaveLength(1);
    expect(s.stations[0]).toMatchObject({ rawId: '[0x50]', modules: [], constructionPlan: null, buildStorage: null });
  });
});

describe('R2 — limites das coleções novas', () => {
  it.each([
    ['maxTrades', { maxTrades: 5 }],
    ['maxMoneyEntries', { maxMoneyEntries: 14 }],
    ['maxStations', { maxStations: 0 }],
    ['maxStationModules', { maxStationModules: 2 }],
    ['maxPlayerAssets', { maxPlayerAssets: 5 }],
  ])('%s excedido → LIMIT_EXCEEDED', async (key, opts) => {
    const err = await readSaveSnapshot(C01, opts).catch((e: unknown) => e as { code: string; details?: Record<string, unknown> });
    expect(err).toMatchObject({ code: 'LIMIT_EXCEEDED' });
    expect(Object.keys((err as { details?: Record<string, unknown> }).details ?? {})).toContain(key);
  });

  it('nos limites exatos a leitura passa', async () => {
    const s = await readSaveSnapshot(C01, { maxTrades: 6, maxMoneyEntries: 15, maxStations: 1, maxStationModules: 4 });
    expect(s.economy?.window.retainedTrades).toBe(6);
  });

  it('1 000 000 de entradas cargo/tradeoffer não ficam retidas', () => {
    const gc = globalThis.gc;
    expect(gc, 'teste requer node --expose-gc').toBeTypeOf('function');
    if (!gc) return;
    const x = new SaveExtractor(DEFAULT_READ_LIMITS);
    x.onOpen('savegame', {});
    x.onOpen('economylog', {});
    gc();
    const base = process.memoryUsage().heapUsed;
    for (const type of ['cargo', 'tradeoffer']) {
      x.onOpen('entries', { type });
      for (let i = 0; i < 500_000; i++) {
        x.onOpen('log', { time: String(i), type: 'buyoffer', owner: `[0x${i.toString(16)}]`, ware: 'ore', price: '5000', v: '10', t2: '1', v2: '2' });
        x.onClose('log');
      }
      x.onClose('entries');
    }
    gc();
    const retainedMb = (process.memoryUsage().heapUsed - base) / (1024 * 1024);
    expect(retainedMb).toBeLessThan(4);
  });
});
