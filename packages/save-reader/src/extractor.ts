import {
  creditsToCents,
  normalizeX4Id,
  toInt64String,
  toGameTimeMs,
  type CampaignMetadata,
  type CrossCheck,
  type EconomySnapshot,
  type ExtensionRef,
  type FieldReport,
  type Freshness,
  type ModuleCount,
  type MoneyObservation,
  type MoneyUnit,
  type PlayerSnapshot,
  type ShipClass,
  type ShipSnapshot,
  type StationSnapshot,
} from '@aurora-x4/contracts';
import { EconomyCollector, type AssetInfo } from './economy.js';
import { SaveReadError } from './errors.js';

/**
 * Selectors below were taken from inspected X4: Foundations 9.00 saves (build 634655),
 * documented in docs/save-schema-x4-9.00.md. Anything not verified there is reported as
 * `unsupported` instead of being guessed.
 */
export const PATHS = {
  saveDate: 'savegame/info/save@date',
  game: 'savegame/info/game',
  playerMoney: 'savegame/info/player@money',
  patches: 'savegame/info/patches/patch',
  patchHistory: 'savegame/info/patches/history/patch',
  playerAccount: 'savegame/universe/factions/faction[@id=player]/account@amount',
  ships: 'savegame/universe//component[@owner=player][@class=ship_*]',
  stations: 'savegame/universe//component[@owner=player][@class=station]',
  stationModules: 'component[@class=station]/connections/connection/component',
  stationPlan: 'component[@class=station]/construction/sequence/entry@macro',
  stationBuildStorage: 'component[@class=station]/listeners/listener@listener → component[@class=buildstorage][@owner=player]',
  buildStorageAccount: 'component[@class=buildstorage][@owner=player]/account@amount',
  trades: 'savegame/economylog/entries[@type=trade]/log',
  money: 'savegame/economylog/entries[@type=money]/log',
  stats: 'savegame/stats/stat',
} as const;

const SHIP_CLASSES: ReadonlySet<string> = new Set<ShipClass>(['ship_xs', 'ship_s', 'ship_m', 'ship_l', 'ship_xl']);

/** Only these statistics are used; everything else under <stats> is discarded on sight. */
const USED_STATS: ReadonlySet<string> = new Set(['ships_owned', 'money_player', 'stations_owned', 'trades_executed']);

/**
 * Unit of `player@money` / `account@amount`. NOT CONFIRMED by the PO/Aurora, so values stay raw
 * (`amountCents: null`). Evidence points to credits (docs/save-schema-x4-9.00.md); the cross-check
 * "hipótese créditos" re-tests it on every read without changing these values.
 */
export const PLAYER_MONEY_UNIT: MoneyUnit | 'unknown' = 'unknown';
const PLAYER_MONEY_LIKELY_UNIT: MoneyUnit = 'credits';

export interface ExtractorLimits {
  maxDepth: number;
  maxShips: number;
  /** Max <patch> entries kept from info/patches (current + history). */
  maxExtensions: number;
  /** Max player-owned components remembered (ids used to attribute trades). */
  maxPlayerAssets: number;
  maxStations: number;
  /** Max distinct (class, macro) module groups and plan macros per station. */
  maxStationModules: number;
  maxTrades: number;
  maxMoneyEntries: number;
}

export interface ExtractorOptions {
  /** Include the full trade list in `economy.trades`. */
  includeTrades?: boolean;
  /** Include every money-log entry in economy.moneyEntries. */
  includeMoneyEntries?: boolean;
}

export interface ExtractionResult {
  freshness: Freshness;
  campaign: CampaignMetadata;
  player: PlayerSnapshot;
  ships: ShipSnapshot[];
  stations: StationSnapshot[];
  economy: EconomySnapshot | null;
  fields: Record<string, FieldReport>;
  crossChecks: CrossCheck[];
  warnings: string[];
}

type Attrs = Record<string, string>;

interface CompFrame {
  cls: string | undefined;
  macro: string | undefined;
}

interface StationFrame {
  depth: number;
  rawId: string;
  id: string;
  code: string | null;
  name: string | null;
  macro: string | null;
  sectorMacro: string | null;
  state: string | null;
  modules: Map<string, ModuleCount>;
  plan: Map<string, number> | null;
  planEntries: number;
  listenerRefs: string[];
}

interface BuildStorageInfo {
  rawId: string;
  id: string;
  accountAmount: string | null;
}

const byText = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);

/**
 * Streaming state machine fed with SAX open/close events. Retained memory is bounded by explicit
 * limits: element stack, player ships, player assets, stations (aggregated modules), patches,
 * and the economy log's trade/money entries. Nothing else from the document is kept.
 */
export class SaveExtractor {
  readonly #limits: ExtractorLimits;
  readonly #options: ExtractorOptions;
  readonly #stack: string[] = [];
  readonly #comps: CompFrame[] = [];
  #rootSeen = false;
  #rootClosed = false;
  #inPlayerFaction = false;

  #saveAttrs: Attrs | undefined;
  #gameAttrs: Attrs | undefined;
  #playerAttrs: Attrs | undefined;
  #accountAmount: string | undefined;
  readonly #patches: ExtensionRef[] = [];
  readonly #patchHistory: ExtensionRef[] = [];
  readonly #ships: ShipSnapshot[] = [];
  readonly #assets = new Map<string, AssetInfo>();
  #playerEntityRawId: string | null = null;
  readonly #stations: StationFrame[] = [];
  #station: StationFrame | null = null;
  readonly #buildStorages = new Map<string, BuildStorageInfo>();
  #buildStorage: { depth: number; info: BuildStorageInfo } | null = null;
  readonly #economy: EconomyCollector;
  #economyGroup: string | null = null;
  readonly #stats = new Map<string, string>();
  readonly #warnings: string[] = [];
  #badShipIds = 0;
  #badAssetIds = 0;

  constructor(limits: ExtractorLimits, options: ExtractorOptions = {}) {
    this.#limits = limits;
    this.#options = options;
    this.#economy = new EconomyCollector({ maxTrades: limits.maxTrades, maxMoneyEntries: limits.maxMoneyEntries }, { includeMoneyEntries: options.includeMoneyEntries === true });
  }

  get rootClosed(): boolean {
    return this.#rootClosed;
  }

  onOpen(name: string, attrs: Attrs): void {
    if (!this.#rootSeen) {
      if (name !== 'savegame') {
        throw new SaveReadError('NOT_X4_SAVE', `Elemento raiz inesperado <${name}>; esperado <savegame>.`);
      }
      this.#rootSeen = true;
    }
    const s = this.#stack;
    s.push(name);
    const depth = s.length;
    if (depth > this.#limits.maxDepth) {
      throw new SaveReadError('XML_DEPTH_LIMIT', `Profundidade XML acima do limite (${this.#limits.maxDepth}).`, { maxDepth: this.#limits.maxDepth });
    }
    const top = s[1];

    if (top === 'info') {
      if (depth === 3) {
        if (name === 'save') this.#saveAttrs = attrs;
        else if (name === 'game') this.#gameAttrs = attrs;
        else if (name === 'player') this.#playerAttrs = attrs;
      } else if (name === 'patch' && s[2] === 'patches') {
        if (this.#patches.length + this.#patchHistory.length >= this.#limits.maxExtensions) {
          throw new SaveReadError('LIMIT_EXCEEDED', `Mais extensões em info/patches que o limite (${this.#limits.maxExtensions}).`, { maxExtensions: this.#limits.maxExtensions });
        }
        const ref: ExtensionRef = { id: attrs['extension'] ?? '', version: attrs['version'] ?? null };
        if (depth === 4) this.#patches.push(ref);
        else if (depth === 5 && s[3] === 'history') this.#patchHistory.push(ref);
      }
      return;
    }

    if (top === 'universe') {
      this.#onUniverse(name, attrs, depth);
      return;
    }

    if (top === 'economylog') {
      if (depth === 2) this.#economy.markSeen();
      else if (depth === 3 && name === 'entries') {
        // Condensed groups are aggregated series, not individual events: not used.
        this.#economyGroup = attrs['condensed'] === undefined ? (attrs['type'] ?? null) : null;
      } else if (depth === 4 && name === 'log' && s[2] === 'entries') {
        if (this.#economyGroup === 'trade') this.#economy.onTrade(attrs);
        else if (this.#economyGroup === 'money') this.#economy.onMoney(attrs);
      }
      return;
    }

    if (top === 'stats' && depth === 3 && name === 'stat') {
      const id = attrs['id'];
      const value = attrs['value'];
      if (id !== undefined && value !== undefined && USED_STATS.has(id)) this.#stats.set(id, value);
    }
  }

  #onUniverse(name: string, attrs: Attrs, depth: number): void {
    const s = this.#stack;
    const st = this.#station;
    if (name === 'component') {
      this.#comps.push({ cls: attrs['class'], macro: attrs['macro'] });
      const cls = attrs['class'];
      if (st && depth === st.depth + 3 && s[st.depth] === 'connections' && s[st.depth + 1] === 'connection') {
        this.#addModule(st, cls ?? 'unknown', attrs['macro'] ?? null, attrs['state'] === 'construction');
      }
      if (attrs['owner'] !== 'player' || cls === undefined) return;
      const rawId = attrs['id'];
      if (rawId !== undefined) this.#registerAsset(rawId, cls);
      if (cls === 'player' && rawId !== undefined) this.#playerEntityRawId = rawId;
      if (SHIP_CLASSES.has(cls)) this.#addShip(attrs, cls as ShipClass);
      else if (cls === 'station') this.#openStation(attrs, depth);
      else if (cls === 'buildstorage' && rawId !== undefined) {
        const id = normalizeX4Id(rawId);
        if (id !== undefined && id !== null) {
          const info: BuildStorageInfo = { rawId, id, accountAmount: null };
          this.#buildStorages.set(rawId, info);
          this.#buildStorage = { depth, info };
        }
      }
      return;
    }
    if (st && depth > st.depth) {
      const rel = depth - st.depth;
      const first = s[st.depth];
      if (first === 'construction') {
        if (rel === 1) st.plan ??= new Map();
        else if (rel === 3 && name === 'entry' && s[st.depth + 1] === 'sequence') {
          st.plan ??= new Map();
          st.planEntries++;
          const macro = attrs['macro'] ?? 'unknown';
          if (!st.plan.has(macro) && st.plan.size >= this.#limits.maxStationModules) {
            throw new SaveReadError('LIMIT_EXCEEDED', `Mais macros no plano de construção que o limite (${this.#limits.maxStationModules}).`, { maxStationModules: this.#limits.maxStationModules });
          }
          st.plan.set(macro, (st.plan.get(macro) ?? 0) + 1);
        }
      } else if (first === 'listeners' && rel === 2 && name === 'listener') {
        const ref = attrs['listener'];
        if (ref !== undefined && st.listenerRefs.length < this.#limits.maxStationModules) st.listenerRefs.push(ref);
      }
    }
    const bs = this.#buildStorage;
    if (bs && depth === bs.depth + 1 && name === 'account') bs.info.accountAmount = attrs['amount'] ?? null;
    if (depth === 4 && name === 'faction' && s[2] === 'factions') {
      this.#inPlayerFaction = attrs['id'] === 'player';
    } else if (depth === 5 && this.#inPlayerFaction && name === 'account') {
      this.#accountAmount = attrs['amount'];
    }
  }

  onClose(name: string): void {
    const s = this.#stack;
    if (name === 'component' && s[1] === 'universe') {
      this.#comps.pop();
      const st = this.#station;
      if (st && s.length === st.depth) {
        this.#stations.push(st);
        this.#station = null;
      }
      if (this.#buildStorage && s.length === this.#buildStorage.depth) this.#buildStorage = null;
    }
    if (name === 'faction' && s.length === 4) this.#inPlayerFaction = false;
    if (name === 'entries' && s.length === 3 && s[1] === 'economylog') this.#economyGroup = null;
    s.pop();
    if (s.length === 0) this.#rootClosed = true;
  }

  #registerAsset(rawId: string, cls: string): void {
    const id = normalizeX4Id(rawId);
    if (id === undefined || id === null) {
      this.#badAssetIds++;
      return;
    }
    if (!this.#assets.has(rawId) && this.#assets.size >= this.#limits.maxPlayerAssets) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Mais componentes do jogador que o limite (${this.#limits.maxPlayerAssets}).`, { maxPlayerAssets: this.#limits.maxPlayerAssets });
    }
    this.#assets.set(rawId, { kind: cls, id });
  }

  #enclosingSector(): string | null {
    // The component's own frame is the last one; search enclosing components only.
    for (let i = this.#comps.length - 2; i >= 0; i--) {
      const f = this.#comps[i];
      if (f?.cls === 'sector') return f.macro ?? null;
    }
    return null;
  }

  #addShip(attrs: Attrs, cls: ShipClass): void {
    const rawId = attrs['id'];
    const id = rawId === undefined ? undefined : normalizeX4Id(rawId);
    if (rawId === undefined || id === undefined || id === null) {
      this.#badShipIds++;
      return;
    }
    if (this.#ships.length >= this.#limits.maxShips) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Mais naves do jogador que o limite (${this.#limits.maxShips}).`, { maxShips: this.#limits.maxShips });
    }
    this.#ships.push({
      rawId,
      id,
      code: attrs['code'] ?? null,
      class: cls,
      macro: attrs['macro'] ?? null,
      name: attrs['name'] ?? null,
      sectorMacro: this.#enclosingSector(),
    });
  }

  #openStation(attrs: Attrs, depth: number): void {
    const rawId = attrs['id'];
    const id = rawId === undefined ? undefined : normalizeX4Id(rawId);
    if (rawId === undefined || id === undefined || id === null) {
      this.#warnings.push('estação do jogador ignorada por id ausente ou inválido');
      return;
    }
    if (this.#station) {
      this.#warnings.push('estação do jogador aninhada em outra estação ignorada');
      return;
    }
    if (this.#stations.length >= this.#limits.maxStations) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Mais estações do jogador que o limite (${this.#limits.maxStations}).`, { maxStations: this.#limits.maxStations });
    }
    this.#station = {
      depth,
      rawId,
      id,
      code: attrs['code'] ?? null,
      name: attrs['name'] ?? null,
      macro: attrs['macro'] ?? null,
      sectorMacro: this.#enclosingSector(),
      state: attrs['state'] ?? null,
      modules: new Map(),
      plan: null,
      planEntries: 0,
      listenerRefs: [],
    };
  }

  #addModule(st: StationFrame, cls: string, macro: string | null, underConstruction: boolean): void {
    const key = `${cls}\u001f${macro ?? ''}`;
    const m = st.modules.get(key);
    if (m) {
      m.count++;
      if (underConstruction) m.underConstruction++;
      return;
    }
    if (st.modules.size >= this.#limits.maxStationModules) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Mais tipos de módulo na estação que o limite (${this.#limits.maxStationModules}).`, { maxStationModules: this.#limits.maxStationModules });
    }
    st.modules.set(key, { class: cls, macro, count: 1, underConstruction: underConstruction ? 1 : 0 });
  }

  finish(): ExtractionResult {
    const fields: Record<string, FieldReport> = {};
    const warnings = this.#warnings;
    const g = this.#gameAttrs;

    const attr = (a: Attrs | undefined, key: string, sourcePath: string, field: string): string | null => {
      const v = a?.[key];
      fields[field] = v === undefined ? { status: 'absent', sourcePath } : { status: 'observed', sourcePath };
      return v ?? null;
    };

    const gameTime = attr(g, 'time', `${PATHS.game}@time`, 'freshness.gameTimeMs');
    let gameTimeMs: string | null = null;
    if (gameTime !== null) {
      gameTimeMs = toGameTimeMs(gameTime);
      if (gameTimeMs === null) warnings.push(`game@time com formato inesperado: ${JSON.stringify(gameTime)}`);
    }
    const saveDate = attr(this.#saveAttrs, 'date', PATHS.saveDate, 'freshness.savedAt');
    let savedAt: string | null = null;
    if (saveDate !== null) {
      if (/^\d{1,12}$/.test(saveDate)) savedAt = new Date(Number(saveDate) * 1000).toISOString();
      else warnings.push(`save@date com formato inesperado: ${JSON.stringify(saveDate)}`);
    }

    const modifiedRaw = attr(g, 'modified', `${PATHS.game}@modified`, 'campaign.modified');
    let modified: boolean | null = null;
    if (modifiedRaw === '0') modified = false;
    else if (modifiedRaw === '1') modified = true;
    else if (modifiedRaw !== null) {
      warnings.push(`game@modified com valor desconhecido: ${JSON.stringify(modifiedRaw)}`);
      fields['campaign.modified'] = { status: 'unsupported', sourcePath: `${PATHS.game}@modified`, note: 'valor diferente de 0/1' };
    }

    const campaign: CampaignMetadata = {
      gameId: attr(g, 'id', `${PATHS.game}@id`, 'campaign.gameId'),
      version: attr(g, 'version', `${PATHS.game}@version`, 'campaign.version'),
      build: attr(g, 'build', `${PATHS.game}@build`, 'campaign.build'),
      originalVersion: attr(g, 'original', `${PATHS.game}@original`, 'campaign.originalVersion'),
      originalBuild: attr(g, 'originalbuild', `${PATHS.game}@originalbuild`, 'campaign.originalBuild'),
      gameStart: attr(g, 'start', `${PATHS.game}@start`, 'campaign.gameStart'),
      campaignGuid: attr(g, 'guid', `${PATHS.game}@guid`, 'campaign.campaignGuid'),
      modified,
      extensions: this.#patches,
      extensionHistory: this.#patchHistory,
    };
    fields['campaign.extensions'] = { status: 'observed', sourcePath: PATHS.patches, note: 'lista vazia = nenhum <patch> no arquivo' };
    fields['campaign.extensionHistory'] = { status: 'observed', sourcePath: PATHS.patchHistory, note: 'lista vazia = nenhum <patch> no histórico' };

    const unitNote = 'valor bruto; unidade não confirmada (provável: créditos); amountCents=null';
    const money = this.#money(attr(this.#playerAttrs, 'money', PATHS.playerMoney, 'player.money'), 'player.money');
    const accountRaw = this.#accountAmount ?? null;
    fields['player.factionAccount'] = accountRaw === null ? { status: 'absent', sourcePath: PATHS.playerAccount } : { status: 'observed', sourcePath: PATHS.playerAccount };
    const factionAccount = this.#money(accountRaw, 'player.factionAccount');
    for (const f of ['player.money', 'player.factionAccount']) {
      const r = fields[f];
      if (r?.status === 'observed') fields[f] = { ...r, note: unitNote };
    }

    fields['ships'] = { status: 'observed', sourcePath: PATHS.ships, note: 'naves com owner="player" em qualquer profundidade do universo (inclui naves atracadas)' };
    if (this.#badShipIds > 0) warnings.push(`${this.#badShipIds} nave(s) do jogador ignorada(s) por id ausente ou inválido`);
    if (this.#badAssetIds > 0) warnings.push(`${this.#badAssetIds} componente(s) do jogador sem id válido (não atribuíveis em trades)`);

    const stations = this.#stations.map((st) => this.#stationSnapshot(st));
    fields['stations'] = { status: 'observed', sourcePath: PATHS.stations, note: 'módulos: connections/connection/component; plano: construction/sequence/entry' };
    fields['stations.modules'] = { status: 'observed', sourcePath: PATHS.stationModules };
    fields['stations.constructionPlan'] = { status: 'observed', sourcePath: PATHS.stationPlan, note: 'null = estação sem elemento <construction>' };
    fields['stations.buildStorage'] = { status: 'observed', sourcePath: PATHS.stationBuildStorage, note: `conta: ${PATHS.buildStorageAccount}; ${unitNote}` };
    fields['stations.account'] = { status: 'unsupported', sourcePath: 'component[@class=station]/account', note: 'no save 9.00 a conta da estação tem só id/own, sem amount' };
    fields['stations.productionWare'] = { status: 'unsupported', note: 'o ware não é deduzido do nome do macro de produção' };

    let economy: EconomySnapshot | null = null;
    let lastBalances: ReadonlyMap<string, bigint> = new Map();
    if (this.#economy.seen) {
      const r = this.#economy.finish({
        assets: this.#assets,
        shipRawIds: this.#ships.map((sh) => sh.rawId),
        playerEntityRawId: this.#playerEntityRawId,
        campaignGuid: campaign.campaignGuid,
        statTradesExecuted: this.#stats.get('trades_executed') ?? null,
        includeTrades: this.#options.includeTrades === true,
        includeMoneyEntries: this.#options.includeMoneyEntries === true,
      });
      economy = r.economy;
      lastBalances = r.lastBalances;
      warnings.push(...r.warnings);
      fields['economy'] = { status: 'observed', sourcePath: 'savegame/economylog', note: 'histórico limitado: só a janela retida pelo jogo' };
    } else {
      fields['economy'] = { status: 'absent', sourcePath: 'savegame/economylog' };
    }
    fields['economy.trades'] = { status: economy ? 'observed' : 'absent', sourcePath: PATHS.trades, note: 'price em centavos (verificado); v = quantidade' };
    fields['economy.moneyLog'] = { status: economy ? 'observed' : 'absent', sourcePath: PATHS.money, note: 'v = saldo do owner após o evento, em centavos; tradeentry 1-based' };
    fields['economy.trades.b'] = { status: 'unsupported', sourcePath: `${PATHS.trades}@b|@bmax`, note: 'semântica desconhecida' };
    fields['economy.cargo'] = { status: 'unsupported', sourcePath: 'savegame/economylog/entries[@type=cargo]', note: 'não retido (candidato ao C03)' };
    fields['economy.tradeoffer'] = { status: 'unsupported', sourcePath: 'savegame/economylog/entries[@type=tradeoffer]', note: 'não retido (candidato ao C03)' };

    // Deliberately not extracted.
    fields['player.name'] = { status: 'unsupported', sourcePath: 'savegame/info/player@name', note: 'omitido por privacidade' };
    fields['save.name'] = { status: 'unsupported', sourcePath: 'savegame/info/save@name', note: 'omitido por privacidade' };

    const crossChecks: CrossCheck[] = [
      this.#check('stats.ships_owned == ships.length', this.#stats.get('ships_owned') ?? null, String(this.#ships.length)),
      this.#check('stats.money_player == player.money.raw', this.#stats.get('money_player') ?? null, money?.raw ?? null),
      this.#check('player.factionAccount.raw == player.money.raw', factionAccount?.raw ?? null, money?.raw ?? null),
      this.#stationsCheck(stations),
    ];
    if (economy) crossChecks.push(...this.#economyChecks(economy, money, stations, lastBalances));

    return {
      freshness: { kind: 'snapshot', gameTimeMs, savedAt },
      campaign,
      player: { money, factionAccount },
      ships: this.#ships,
      stations,
      economy,
      fields,
      crossChecks,
      warnings,
    };
  }

  #stationSnapshot(st: StationFrame): StationSnapshot {
    const modules = [...st.modules.values()].sort((a, b) => byText(a.class, b.class) || byText(a.macro ?? '', b.macro ?? ''));
    const constructionPlan =
      st.plan === null
        ? null
        : {
            entries: st.planEntries,
            macros: [...st.plan.entries()].sort(([a], [b]) => byText(a, b)).map(([macro, count]) => ({ macro, count })),
          };
    let buildStorage: StationSnapshot['buildStorage'] = null;
    for (const ref of st.listenerRefs) {
      const bs = this.#buildStorages.get(ref);
      if (bs) {
        buildStorage = { rawId: bs.rawId, id: bs.id, account: this.#money(bs.accountAmount, `stations[${st.rawId}].buildStorage.account`) };
        break;
      }
    }
    return { rawId: st.rawId, id: st.id, code: st.code, name: st.name, macro: st.macro, sectorMacro: st.sectorMacro, state: st.state, modules, constructionPlan, buildStorage };
  }

  #economyChecks(economy: EconomySnapshot, money: MoneyObservation | null, stations: StationSnapshot[], lastBalances: ReadonlyMap<string, bigint>): CrossCheck[] {
    const assets = [...economy.ships, ...economy.otherAssets];
    const checkable = assets.filter((a) => a.creditDiffCents !== null);
    const outOfTolerance = checkable.filter((a) => {
      const diff = BigInt(a.creditDiffCents ?? '0');
      const bound = 99n * BigInt(a.creditedTrades);
      return diff > bound || -diff > bound;
    });
    const checks: CrossCheck[] = [
      checkable.length === 0
        ? { name: 'economy: creditado (log money) ≈ bruto (log trade), |Δ| ≤ 99¢ por trade creditado', expected: '0', actual: null, ok: null, note: 'nenhum ativo com movimentação vinculada de delta conhecido' }
        : this.#check('economy: creditado (log money) ≈ bruto (log trade), |Δ| ≤ 99¢ por trade creditado', '0', String(outOfTolerance.length)),
      this.#check('economy.moneyLog.tradeLinks.invalid == 0', '0', String(economy.moneyLog.tradeLinks.invalid)),
    ];
    const hypothesisNote = 'teste da hipótese "saldo em créditos"; não altera nenhum valor emitido (unit continua unknown)';
    const playerExpected = money === null ? null : (BigInt(money.raw) * 100n).toString();
    const playerCheck = this.#check('hipótese créditos: saldo do jogador no log money (centavos) == player.money.raw × 100', playerExpected, economy.moneyLog.playerLastBalanceCents);
    checks.push({ ...playerCheck, note: hypothesisNote });
    let bsCheckable = 0;
    let bsMatching = 0;
    for (const st of stations) {
      const bs = st.buildStorage;
      const last = bs ? lastBalances.get(bs.rawId) : undefined;
      if (!bs || bs.account === null || last === undefined) continue;
      bsCheckable++;
      if (BigInt(bs.account.raw) * 100n === last) bsMatching++;
    }
    const bsCheck =
      bsCheckable === 0
        ? { name: 'hipótese créditos: saldo do buildstorage no log money == account.raw × 100', expected: null, actual: null, ok: null, note: 'nenhum buildstorage com conta e movimentação' }
        : this.#check('hipótese créditos: saldo do buildstorage no log money == account.raw × 100', String(bsCheckable), String(bsMatching));
    checks.push({ ...bsCheck, note: hypothesisNote });
    return checks;
  }

  #money(raw: string | null, field: string): MoneyObservation | null {
    if (raw === null) return null;
    const exact = toInt64String(raw);
    if (exact === null) {
      this.#warnings.push(`${field}: valor monetário não inteiro ou fora de int64: ${JSON.stringify(raw)}`);
      return null;
    }
    const unit = PLAYER_MONEY_UNIT as MoneyUnit | 'unknown';
    if (unit === 'unknown') return { raw: exact, unit, likelyUnit: PLAYER_MONEY_LIKELY_UNIT, amountCents: null };
    const amountCents = unit === 'credits' ? creditsToCents(exact) : exact;
    if (amountCents === null) {
      this.#warnings.push(`${field}: conversão para centavos excede int64: ${JSON.stringify(raw)}`);
      return { raw: exact, unit, amountCents: null };
    }
    return { raw: exact, unit, amountCents };
  }

  #stationsCheck(stations: readonly StationSnapshot[]): CrossCheck {
    const building = stations.filter((x) => x.state === 'construction').length;
    const c = this.#check('stats.stations_owned == estações operacionais (state != construction)', this.#stats.get('stations_owned') ?? null, String(stations.length - building));
    const why = `${stations.length} lida(s), ${building} em construção; regra observada em 2 saves 9.00: canteiro de obras não entra na stat`;
    return { ...c, note: c.note === undefined ? why : `${c.note}; ${why}` };
  }

  #check(name: string, expected: string | null, actual: string | null): CrossCheck {
    if (expected === null || actual === null) {
      return { name, expected, actual, ok: null, note: 'um dos lados não está presente no arquivo' };
    }
    return { name, expected, actual, ok: expected === actual };
  }
}
