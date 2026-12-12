import {
  creditsToCents,
  normalizeX4Id,
  toInt64String,
  toGameTimeMs,
  type CampaignMetadata,
  type CrossCheck,
  type ExtensionRef,
  type FieldReport,
  type Freshness,
  type MoneyObservation,
  type MoneyUnit,
  type PlayerSnapshot,
  type ShipClass,
  type ShipSnapshot,
} from '@aurora-x4/contracts';
import { SaveReadError } from './errors.js';

/**
 * Selectors below were taken from an inspected X4: Foundations 9.00 save (build 634655),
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
  stats: 'savegame/stats/stat',
} as const;

const SHIP_CLASSES: ReadonlySet<string> = new Set<ShipClass>(['ship_xs', 'ship_s', 'ship_m', 'ship_l', 'ship_xl']);

/** Only these statistics are used (cross-checks); everything else under <stats> is discarded on sight. */
const USED_STATS: ReadonlySet<string> = new Set(['ships_owned', 'money_player']);

/**
 * Unit of `player@money` / `account@amount`. NOT CONFIRMED against the in-game UI of the same save,
 * so values stay raw (`amountCents: null`). Evidence points to credits (docs/save-schema-x4-9.00.md).
 * Change to 'credits' only after the PO confirms the UI value for an inspected save.
 */
export const PLAYER_MONEY_UNIT: MoneyUnit | 'unknown' = 'unknown';
const PLAYER_MONEY_LIKELY_UNIT: MoneyUnit = 'credits';

export interface ExtractorLimits {
  maxDepth: number;
  maxShips: number;
  /** Max <patch> entries kept from info/patches (current + history). */
  maxExtensions: number;
}

export interface ExtractionResult {
  freshness: Freshness;
  campaign: CampaignMetadata;
  player: PlayerSnapshot;
  ships: ShipSnapshot[];
  fields: Record<string, FieldReport>;
  crossChecks: CrossCheck[];
  warnings: string[];
}

type Attrs = Record<string, string>;

interface CompFrame {
  cls: string | undefined;
  macro: string | undefined;
}

/**
 * Streaming state machine fed with SAX open/close events. Keeps O(depth + ships) memory:
 * nothing else from the document is retained.
 */
export class SaveExtractor {
  readonly #limits: ExtractorLimits;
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
  readonly #stats = new Map<string, string>();
  readonly #warnings: string[] = [];
  #badShipIds = 0;

  constructor(limits: ExtractorLimits) {
    this.#limits = limits;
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
      if (name === 'component') {
        this.#comps.push({ cls: attrs['class'], macro: attrs['macro'] });
        const cls = attrs['class'];
        if (cls !== undefined && attrs['owner'] === 'player' && SHIP_CLASSES.has(cls)) this.#addShip(attrs, cls as ShipClass);
        return;
      }
      if (depth === 4 && name === 'faction' && s[2] === 'factions') {
        this.#inPlayerFaction = attrs['id'] === 'player';
      } else if (depth === 5 && this.#inPlayerFaction && name === 'account') {
        this.#accountAmount = attrs['amount'];
      }
      return;
    }

    if (top === 'stats' && depth === 3 && name === 'stat') {
      const id = attrs['id'];
      const value = attrs['value'];
      if (id !== undefined && value !== undefined && USED_STATS.has(id)) this.#stats.set(id, value);
    }
  }

  onClose(name: string): void {
    const s = this.#stack;
    if (name === 'component' && s[1] === 'universe') this.#comps.pop();
    if (name === 'faction' && s.length === 4) this.#inPlayerFaction = false;
    s.pop();
    if (s.length === 0) this.#rootClosed = true;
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
    let sectorMacro: string | null = null;
    // The ship's own frame is the last one; search enclosing components only.
    for (let i = this.#comps.length - 2; i >= 0; i--) {
      const f = this.#comps[i];
      if (f?.cls === 'sector') {
        sectorMacro = f.macro ?? null;
        break;
      }
    }
    this.#ships.push({
      rawId,
      id,
      code: attrs['code'] ?? null,
      class: cls,
      macro: attrs['macro'] ?? null,
      name: attrs['name'] ?? null,
      sectorMacro,
    });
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

    const money = this.#money(attr(this.#playerAttrs, 'money', PATHS.playerMoney, 'player.money'), 'player.money');
    const accountRaw = this.#accountAmount ?? null;
    fields['player.factionAccount'] = accountRaw === null ? { status: 'absent', sourcePath: PATHS.playerAccount } : { status: 'observed', sourcePath: PATHS.playerAccount };
    const factionAccount = this.#money(accountRaw, 'player.factionAccount');
    const unitNote = 'valor bruto; unidade não confirmada na UI do jogo (provável: créditos); amountCents=null';
    for (const f of ['player.money', 'player.factionAccount']) {
      const r = fields[f];
      if (r?.status === 'observed') fields[f] = { ...r, note: unitNote };
    }

    fields['ships'] = { status: 'observed', sourcePath: PATHS.ships, note: 'naves com owner="player" em qualquer profundidade do universo (inclui naves atracadas)' };
    if (this.#badShipIds > 0) warnings.push(`${this.#badShipIds} nave(s) do jogador ignorada(s) por id ausente ou inválido`);

    // Deliberately not extracted in C00.
    fields['player.name'] = { status: 'unsupported', sourcePath: 'savegame/info/player@name', note: 'omitido por privacidade' };
    fields['save.name'] = { status: 'unsupported', sourcePath: 'savegame/info/save@name', note: 'omitido por privacidade' };
    fields['stations'] = { status: 'unsupported', note: 'fora do escopo do C00 (C01)' };
    fields['trades'] = { status: 'unsupported', sourcePath: 'savegame/economylog/entries[@type=trade]/log', note: 'path verificado; parser incremental é C01' };
    fields['ships.revenue'] = { status: 'unsupported', note: 'requer economylog + atribuição por nave (C01/C03)' };

    const crossChecks: CrossCheck[] = [
      this.#check('stats.ships_owned == ships.length', this.#stats.get('ships_owned') ?? null, String(this.#ships.length)),
      this.#check('stats.money_player == player.money.raw', this.#stats.get('money_player') ?? null, money?.raw ?? null),
      this.#check('player.factionAccount.raw == player.money.raw', factionAccount?.raw ?? null, money?.raw ?? null),
    ];

    return {
      freshness: { kind: 'snapshot', gameTimeMs, savedAt },
      campaign,
      player: { money, factionAccount },
      ships: this.#ships,
      fields,
      crossChecks,
      warnings,
    };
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

  #check(name: string, expected: string | null, actual: string | null): CrossCheck {
    if (expected === null || actual === null) {
      return { name, expected, actual, ok: null, note: 'um dos lados não está presente no arquivo' };
    }
    return { name, expected, actual, ok: expected === actual };
  }
}
