import type { Int64String, UInt64IdString } from './primitives.js';
import type { TradeObservation } from './trade.js';

/**
 * Snapshot contract: data read from a save file at one point in game time.
 * Snapshot data is never merged with live data in the same object; live events carry
 * their own contract (see trade.ts) and their own freshness.
 */
export const SNAPSHOT_SCHEMA_VERSION = 'aurora-x4.snapshot/0.3' as const;
export const CLI_RESULT_SCHEMA_VERSION = 'aurora-x4.cli-result/0.2' as const;

/**
 * - observed: value read from the file at `sourcePath`.
 * - absent: the path is known for this schema but the element/attribute was not in this file.
 * - unsupported: not extracted by this reader version (not implemented or path not verified).
 */
export type FieldStatus = 'observed' | 'absent' | 'unsupported';

export interface FieldReport {
  status: FieldStatus;
  /** Path in the save XML, e.g. `savegame/info/game@modified`. */
  sourcePath?: string;
  note?: string;
}

export interface FileProvenance {
  /** File name only. Full paths are never emitted (they can contain personal data). */
  basename: string;
  sizeBytes: number;
  /** SHA-256 of the file bytes as stored on disk (compressed bytes for .gz). */
  sha256: string;
  /** File modification time (ISO 8601). */
  mtime: string;
  compression: 'gzip' | 'none';
  uncompressedBytes: number;
}

/**
 * Evidence that the bytes parsed are one consistent version of the file: the identity of the file
 * (size, mtime, ctime, inode/volume) was compared at open and after the last byte was read, through
 * the open descriptor and through the path. Any difference aborts the read (SAVE_CHANGED_DURING_READ).
 */
export interface ReadStability {
  verified: true;
  checks: string[];
}

export interface Provenance {
  source: 'save-file';
  file: FileProvenance;
  stability: ReadStability;
  reader: { name: string; version: string };
  /** Wall-clock time the extraction finished (ISO 8601). */
  observedAt: string;
  durationMs: number;
}

export interface Freshness {
  kind: 'snapshot';
  /** Game time in integer milliseconds, from `savegame/info/game@time`. */
  gameTimeMs: Int64String | null;
  /** Real-world save time, from `savegame/info/save@date` (Unix seconds), as ISO 8601. */
  savedAt: string | null;
}

export interface ExtensionRef {
  id: string;
  version: string | null;
}

export interface CampaignMetadata {
  gameId: string | null;
  version: string | null;
  build: string | null;
  originalVersion: string | null;
  originalBuild: string | null;
  gameStart: string | null;
  /** `savegame/info/game@guid`: stable per campaign across saves (used as campaignId). */
  campaignGuid: string | null;
  /** `savegame/info/game@modified`: true = "1", false = "0", null = attribute absent or unknown value. */
  modified: boolean | null;
  /** Extensions currently patched into the save (`savegame/info/patches/patch`). */
  extensions: ExtensionRef[];
  /** Extensions that were ever patched into the save (`savegame/info/patches/history/patch`). */
  extensionHistory: ExtensionRef[];
}

export type MoneyUnit = 'credits' | 'cents';

/**
 * A monetary value as written in the save. Canonical cents exist only when the unit is confirmed:
 * - unit 'unknown': `raw` is the exact integer from the file and `amountCents` is null. Nothing
 *   downstream may treat `raw` as cents or credits;
 * - unit 'credits' | 'cents': confirmed, `amountCents` is the canonical value (credits ×100 in BigInt).
 * `likelyUnit` records the current hypothesis and its evidence lives in docs/save-schema-x4-9.00.md.
 */
export interface MoneyObservation {
  /** Exact integer from the save, signed 64-bit decimal string. */
  raw: Int64String;
  unit: MoneyUnit | 'unknown';
  likelyUnit?: MoneyUnit;
  amountCents: Int64String | null;
}

export interface PlayerSnapshot {
  /** `savegame/info/player@money`. */
  money: MoneyObservation | null;
  /** `faction[@id=player]/account@amount` inside `savegame/universe/factions`. */
  factionAccount: MoneyObservation | null;
}

export type ShipClass = 'ship_xs' | 'ship_s' | 'ship_m' | 'ship_l' | 'ship_xl';

export interface ShipSnapshot {
  /** Raw id as written in the save, e.g. `[0x25d7f]`. */
  rawId: string;
  /** Same id as unsigned 64-bit decimal string (1..2^64-1). */
  id: UInt64IdString;
  /** Ship id code such as `RWC-094`. */
  code: string | null;
  class: ShipClass;
  macro: string | null;
  /** Player-given or generated name; null when absent. Stays local (never sent anywhere). */
  name: string | null;
  /** Macro of the nearest enclosing `component[@class=sector]`, null if none. */
  sectorMacro: string | null;
}

/** Count, quantity and gross value (price in cents × quantity) of one side of trading. */
export interface TradeFlow {
  count: number;
  quantity: Int64String;
  grossCents: Int64String;
}

export interface WareFlow {
  ware: string;
  sold: TradeFlow;
  bought: TradeFlow;
}

/**
 * Trading of one player asset inside the window retained by the save's economy log.
 * Values come from `economylog/entries[@type=trade]/log` (price in cents, verified) and are
 * gross revenue, not profit. `creditedCents` is the sum of balance deltas of the asset's money-log
 * entries linked to its trades, counting only links whose delta is known (an owner's first retained
 * entry has no known previous balance). It is compared with the gross of those same trades; the game
 * credits whole credits, so |creditDiffCents| <= 99 per credited trade.
 */
export interface AssetRevenue {
  rawId: string;
  id: UInt64IdString;
  /** Component class of the asset, e.g. `ship_m`, `buildstorage`. */
  kind: string;
  sales: TradeFlow;
  purchases: TradeFlow;
  /** sales.grossCents - purchases.grossCents. */
  netCents: Int64String;
  /** null when no linked money-log entry with a known delta exists for this asset. */
  creditedCents: Int64String | null;
  /** How many of the asset's trades are in creditedCents (linked, with a known delta). */
  creditedTrades: number;
  /**
   * (signed gross of the credited trades: + sold, − bought) − creditedCents; null when creditedCents
   * is null. Equal to netCents − creditedCents only when every trade is credited.
   */
  creditDiffCents: Int64String | null;
  wares: WareFlow[];
  firstTradeGameTimeMs: Int64String | null;
  lastTradeGameTimeMs: Int64String | null;
}

export interface EconomyWindow {
  /** Earliest and latest retained trade (the game keeps a limited history). */
  fromGameTimeMs: Int64String | null;
  toGameTimeMs: Int64String | null;
  retainedTrades: number;
  /** `stat trades_executed` as written in the save (all-time count), for comparison. */
  statTradesExecuted: string | null;
}

export interface MoneyLogSummary {
  entries: number;
  byType: Record<string, number>;
  /**
   * Money entries with `tradeentry` (1-based index into the trade log): valid = points to a retained
   * trade where the owner is a party. unknownDelta = valid links whose balance change is unknown
   * (owner's first retained entry, or a malformed balance here or just before); not credited.
   */
  tradeLinks: { valid: number; invalid: number; unknownDelta: number };
  /** Last balance (cents, from the money log) of the player entity, and when it was logged. */
  playerLastBalanceCents: Int64String | null;
  playerLastBalanceGameTimeMs: Int64String | null;
}

/** A trade as listed in the save, with its 1-based position in the trade log. */
export interface EconomyTradeRecord extends TradeObservation {
  logIndex: number;
}

export interface EconomySnapshot {
  window: EconomyWindow;
  /** Every player ship, in the order of `ships`; zero flows mean "no trade inside the window". */
  ships: AssetRevenue[];
  /** Non-ship player assets with at least one trade in the window (stations, build storages…). */
  otherAssets: AssetRevenue[];
  /** Trades in which no party is a known player asset (e.g. sold or destroyed ships). */
  unattributed: { count: number; grossCents: Int64String };
  moneyLog: MoneyLogSummary;
  /** Present only when requested (`--trades`). */
  trades?: EconomyTradeRecord[];
  /** Every money-log entry, only with `--money-log` (`includeMoneyEntries`). */
  moneyEntries?: MoneyEntryRecord[];
}

/** One `economylog/entries[@type=money]/log` entry (non-condensed groups, document order). */
export interface MoneyEntryRecord {
  /** 1-based position among the money entries of the save. */
  logIndex: number;
  gameTimeMs: Int64String | null;
  type: string;
  ownerRawId: string;
  ownerId: UInt64IdString | null;
  /** Component class when the owner is a player asset ("player" = the player's own balance); null otherwise. */
  ownerKind: string | null;
  partnerId: UInt64IdString | null;
  /** Owner's balance after the event, in cents (attribute `v`; absent = 0); null when malformed. */
  balanceAfterCents: Int64String | null;
  /** Change from the owner's previous entry; null when this or the previous balance was malformed. */
  deltaCents: Int64String | null;
  /** 1-based index into the trade group, as written in the save. */
  tradeentry: number | null;
  /**
   * For a "trade" entry that is a link (has tradeentry, or a broken balance): does it resolve to a trade
   * where the owner is a party? Same counting as moneyLog.tradeLinks. null for every other entry.
   */
  tradeLink: 'valid' | 'invalid' | null;
}

export interface ModuleCount {
  class: string;
  macro: string | null;
  count: number;
  /** How many of `count` carry `state="construction"` (still being built). */
  underConstruction: number;
}

export interface StationSnapshot {
  rawId: string;
  id: UInt64IdString;
  code: string | null;
  /** Stays local (never sent anywhere). */
  name: string | null;
  macro: string | null;
  sectorMacro: string | null;
  /**
   * Raw `state` attribute of the station component; null when absent. Observed in 9.00:
   * "construction" while the station is a construction site (the game then leaves it out of
   * stats.stations_owned); absent once it is operational.
   */
  state: string | null;
  /** Modules present at `connections/connection/component` of the station (built or being built). */
  modules: ModuleCount[];
  /** Planned modules: `construction/sequence/entry`; null when the station has no plan element. */
  constructionPlan: { entries: number; macros: { macro: string; count: number }[] } | null;
  /** Player build storage referenced by `listeners/listener@listener`. */
  buildStorage: { rawId: string; id: UInt64IdString; account: MoneyObservation | null } | null;
}

export interface CrossCheck {
  name: string;
  expected: string | null;
  actual: string | null;
  ok: boolean | null;
  note?: string;
}

export interface Snapshot {
  schemaVersion: typeof SNAPSHOT_SCHEMA_VERSION;
  kind: 'snapshot';
  provenance: Provenance;
  freshness: Freshness;
  campaign: CampaignMetadata;
  player: PlayerSnapshot;
  ships: ShipSnapshot[];
  stations: StationSnapshot[];
  /** null when the save has no economy log. */
  economy: EconomySnapshot | null;
  fields: Record<string, FieldReport>;
  crossChecks: CrossCheck[];
  warnings: string[];
}

export type ErrorCode =
  | 'USAGE'
  | 'PATH_NOT_AUTHORIZED'
  | 'NOT_FOUND'
  | 'NOT_A_FILE'
  | 'UNSUPPORTED_EXTENSION'
  | 'FILE_TOO_LARGE'
  | 'DECOMPRESSED_TOO_LARGE'
  | 'GZIP_CORRUPT'
  | 'XML_MALFORMED'
  | 'XML_TRUNCATED'
  | 'XML_DOCTYPE_FORBIDDEN'
  | 'XML_DEPTH_LIMIT'
  | 'NOT_X4_SAVE'
  | 'LIMIT_EXCEEDED'
  | 'TIMEOUT'
  | 'SAVE_CHANGED_DURING_READ'
  | 'SAVE_UNSTABLE'
  | 'IO_ERROR'
  | 'INTERNAL';

export interface CliError {
  code: ErrorCode;
  message: string;
  details?: Record<string, string | number | boolean | null>;
}

/** `attempts`: how many reads were made (retries happen only for SAVE_CHANGED_DURING_READ / SAVE_UNSTABLE). */
/** A read that failed and was retried (SAVE_CHANGED_DURING_READ or SAVE_UNSTABLE). */
export interface RetriedAttempt {
  attempt: number;
  error: CliError;
}

/**
 * `attempts`: reads performed (0 when the arguments were rejected). `retried`: every earlier attempt
 * that failed and was retried, in order; empty when the first attempt decided the result.
 */
export type CliResult =
  | { schemaVersion: typeof CLI_RESULT_SCHEMA_VERSION; ok: true; attempts: number; retried: RetriedAttempt[]; snapshot: Snapshot }
  | { schemaVersion: typeof CLI_RESULT_SCHEMA_VERSION; ok: false; attempts: number; retried: RetriedAttempt[]; error: CliError };
