/**
 * Primitive value rules shared by every contract.
 *
 * - 64-bit identifiers and money are carried as decimal strings (never JS numbers),
 *   so nothing above 2^53 is ever silently rounded.
 * - Money is always integer cents. No float conversion anywhere in the pipeline.
 * - Game time is carried as integer milliseconds (decimal string), converted from the
 *   source's decimal text without going through floating point.
 */

/** Signed 64-bit integer as a canonical decimal string (no leading zeros, no "+", "-0" not allowed). */
export type Int64String = string;

const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const UINT64_MAX = 2n ** 64n - 1n;

const DECIMAL_INT = /^-?\d+$/;

/** Returns the canonical decimal form, or null if `raw` is not an integer that fits in signed 64 bits. */
export function toInt64String(raw: string | bigint): Int64String | null {
  let value: bigint;
  if (typeof raw === 'bigint') {
    value = raw;
  } else {
    const trimmed = raw.trim();
    if (!DECIMAL_INT.test(trimmed)) return null;
    value = BigInt(trimmed);
  }
  if (value < INT64_MIN || value > INT64_MAX) return null;
  return value.toString(10);
}

export function isInt64String(value: unknown): value is Int64String {
  return typeof value === 'string' && toInt64String(value) === value;
}

/** Money in integer cents. Rejects decimals, exponents, empty strings and out-of-range values. */
export function parseMoneyCents(raw: string): Int64String | null {
  return toInt64String(raw);
}

/**
 * Converts a whole-credit amount to cents (×100) in BigInt. Returns null for non-integers and when
 * the result does not fit in signed 64 bits. Only call this once the source unit is confirmed to be
 * credits: an unconfirmed raw value must stay raw (see MoneyObservation).
 */
export function creditsToCents(rawCredits: string): Int64String | null {
  const credits = toInt64String(rawCredits);
  if (credits === null) return null;
  return toInt64String(BigInt(credits) * 100n);
}

/** Unsigned 64-bit object id as a canonical decimal string, 1..2^64-1 (0 means "no object" → null). */
export type UInt64IdString = string;

const CANONICAL_UNSIGNED = /^[1-9]\d*$/;

/**
 * Canonical X4 object id: decimal string without sign or leading zeros, in 1..2^64-1.
 * This is exactly the set of non-null values `normalizeX4Id` can return.
 */
export function isUInt64IdString(value: unknown): value is UInt64IdString {
  if (typeof value !== 'string' || !CANONICAL_UNSIGNED.test(value)) return false;
  const v = BigInt(value);
  return v >= 1n && v <= UINT64_MAX;
}

const SAVE_ID = /^\[0x([0-9a-fA-F]{1,16})\]$/;

/**
 * Normalises an X4 object id to an unsigned 64-bit decimal string.
 *
 * Accepted forms:
 * - save-file form `"[0x25d7f]"` (observed in X4 9.00 saves);
 * - a bigint;
 * - a JS number only if it is a safe integer (Lua passes ids as doubles; above 2^53 they are
 *   already lossy and are refused instead of being guessed);
 * - a decimal string.
 *
 * `0` means "no object" in the Extra UI API trade log and is returned as null.
 * Returns undefined when the input is not a valid id at all (caller decides how to report it).
 */
export function normalizeX4Id(raw: string | number | bigint): UInt64IdString | null | undefined {
  let value: bigint;
  if (typeof raw === 'bigint') {
    value = raw;
  } else if (typeof raw === 'number') {
    if (!Number.isSafeInteger(raw)) return undefined;
    value = BigInt(raw);
  } else {
    const m = SAVE_ID.exec(raw.trim());
    if (m?.[1] !== undefined) {
      value = BigInt(`0x${m[1]}`);
    } else if (/^\d+$/.test(raw.trim())) {
      value = BigInt(raw.trim());
    } else {
      return undefined;
    }
  }
  if (value < 0n || value > UINT64_MAX) return undefined;
  if (value === 0n) return null;
  return value.toString(10);
}

const DECIMAL_SECONDS = /^(\d+)(?:\.(\d+))?$/;

/**
 * Converts game time in seconds to integer milliseconds.
 *
 * Strings are converted digit by digit (round half up on the 4th decimal), so `"29205.477"`
 * becomes exactly `"29205477"`. Numbers (Lua doubles) are rounded to the nearest millisecond.
 */
export function toGameTimeMs(raw: string | number): Int64String | null {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) return null;
    const ms = Math.round(raw * 1000);
    if (!Number.isSafeInteger(ms)) return null;
    return String(ms);
  }
  const m = DECIMAL_SECONDS.exec(raw.trim());
  if (!m?.[1]) return null;
  const frac = (m[2] ?? '').padEnd(4, '0');
  let ms = BigInt(m[1]) * 1000n + BigInt(frac.slice(0, 3));
  if (Number(frac[3]) >= 5) ms += 1n;
  return toInt64String(ms);
}
