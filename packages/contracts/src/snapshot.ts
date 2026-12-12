import type { Int64String, UInt64IdString } from './primitives.js';

/**
 * Snapshot contract: data read from a save file at one point in game time.
 * Snapshot data is never merged with live data in the same object; live events carry
 * their own contract (see trade.ts) and their own freshness.
 */
export const SNAPSHOT_SCHEMA_VERSION = 'aurora-x4.snapshot/0.2' as const;
export const CLI_RESULT_SCHEMA_VERSION = 'aurora-x4.cli-result/0.1' as const;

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

export interface Provenance {
  source: 'save-file';
  file: FileProvenance;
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
  | 'IO_ERROR'
  | 'INTERNAL';

export interface CliError {
  code: ErrorCode;
  message: string;
  details?: Record<string, string | number | boolean | null>;
}

export type CliResult =
  | { schemaVersion: typeof CLI_RESULT_SCHEMA_VERSION; ok: true; snapshot: Snapshot }
  | { schemaVersion: typeof CLI_RESULT_SCHEMA_VERSION; ok: false; error: CliError };
