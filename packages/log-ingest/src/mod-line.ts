import { MOD_LINE_MARKER, MOD_LINE_VERSION, normalizeX4Id, toGameTimeMs, toInt64String, type Int64String, type ModTradeLine, type QuarantineReason } from '@aurora-x4/contracts';

/**
 * Proposed line protocol of the future Aurora probe mod (status: proposed, unverified; nothing here has
 * been seen in a real game log). One record per line, `|`-separated, strict `key=value` fields:
 *
 *   AURORA-X4|v1|session|campaign=<id>|session=<id>|event=start|loaded|t=<game seconds>
 *   AURORA-X4|v1|window-begin|read=<id>|from=<t>|to=<t>
 *   AURORA-X4|v1|trade|read=<id>|t=<t>|ware=<ware>|buyer=<id>|seller=<id>|price=<cents>|amount=<n>
 *   AURORA-X4|v1|window-end|read=<id>|count=<n>
 *   AURORA-X4|v1|status|<key>=<value>...
 *
 * A window is one read of the game's trade log (from the last fully seen instant, inclusive), so the
 * occurrence numbering of trade-event/0.1 applies to a complete window. The marker may start the line
 * or follow the line prefix documented by Lua Log API (`[UI     ] <time> [INFO   ] `), which is itself
 * unverified for this build.
 */
export type ModLine =
  | { kind: 'session'; event: 'start' | 'loaded'; campaignId: string; sessionId: string; gameTimeMs: Int64String }
  | { kind: 'window-begin'; readId: string; fromMs: Int64String; toMs: Int64String }
  | ({ kind: 'trade' } & ModTradeLine)
  | { kind: 'window-end'; readId: string; count: number }
  | { kind: 'status'; fields: Record<string, string> };

export type ParsedLine = { type: 'foreign' } | { type: 'mod'; line: ModLine } | { type: 'invalid'; reason: QuarantineReason; detail: string };

const PREFIX = `${MOD_LINE_MARKER}|`;
const LUA_LOG_PREFIX = /^\[[^\]]*\]\s+\S+\s+\[[^\]]*\]\s+/;
const KEY = /^[a-z]{1,16}$/;
const VALUE = /^[A-Za-z0-9_.:-]{0,128}$/;
const TOKEN = /^[A-Za-z0-9_.:-]{1,128}$/;
const WARE = /^[a-z0-9_]{1,64}$/;

const REQUIRED: Record<Exclude<ModLine['kind'], 'status'>, readonly string[]> = {
  session: ['campaign', 'session', 'event', 't'],
  'window-begin': ['read', 'from', 'to'],
  trade: ['read', 't', 'ware', 'buyer', 'seller', 'price', 'amount'],
  'window-end': ['read', 'count'],
};

function invalid(reason: QuarantineReason, detail: string): ParsedLine {
  return { type: 'invalid', reason, detail };
}

export function parseModLine(text: string): ParsedLine {
  let body: string;
  if (text.startsWith(PREFIX)) body = text;
  else {
    const m = LUA_LOG_PREFIX.exec(text);
    if (m !== null && text.startsWith(PREFIX, m[0].length)) body = text.slice(m[0].length);
    else if (text.includes(PREFIX)) return invalid('marker-unexpected-position', 'Marcador fora do início da linha e fora do prefixo documentado.');
    else return { type: 'foreign' };
  }
  const parts = body.split('|');
  const [, version, kind, ...rest] = parts;
  if (version !== MOD_LINE_VERSION) return invalid('unknown-version', `Versão de protocolo não suportada: ${String(version).slice(0, 16)}`);
  // Own properties only: `in` would accept inherited names such as `constructor` (Codex, PR #6).
  if (kind === undefined || !(Object.hasOwn(REQUIRED, kind) || kind === 'status')) return invalid('unknown-kind', `Tipo desconhecido: ${String(kind).slice(0, 32)}`);

  const fields: Record<string, string> = {};
  for (const kv of rest) {
    const eq = kv.indexOf('=');
    const key = eq === -1 ? kv : kv.slice(0, eq);
    const value = eq === -1 ? '' : kv.slice(eq + 1);
    if (eq === -1 || !KEY.test(key) || !VALUE.test(value)) return invalid('malformed-field', `Campo malformado: ${kv.slice(0, 32)}`);
    if (Object.hasOwn(fields, key)) return invalid('malformed-field', `Campo repetido: ${key}`);
    fields[key] = value;
  }
  if (kind === 'status') return { type: 'mod', line: { kind: 'status', fields } };

  const k = kind as keyof typeof REQUIRED;
  const required = REQUIRED[k];
  const missing = required.filter((r) => !Object.hasOwn(fields, r));
  const extra = Object.keys(fields).filter((f) => !required.includes(f));
  if (missing.length > 0 || extra.length > 0) return invalid('malformed-field', `Campos ausentes [${missing.join(',')}] ou desconhecidos [${extra.join(',')}]`);
  const f = fields as Record<string, string>;
  const time = (key: string): Int64String | null => toGameTimeMs(f[key] ?? '');
  const token = (key: string): string | null => (TOKEN.test(f[key] ?? '') ? (f[key] as string) : null);

  switch (k) {
    case 'session': {
      const campaignId = token('campaign');
      const sessionId = token('session');
      const gameTimeMs = time('t');
      const event = f['event'];
      if (campaignId === null || sessionId === null || gameTimeMs === null || (event !== 'start' && event !== 'loaded')) return invalid('malformed-field', 'session inválido');
      return { type: 'mod', line: { kind: 'session', event, campaignId, sessionId, gameTimeMs } };
    }
    case 'window-begin': {
      const readId = token('read');
      const fromMs = time('from');
      const toMs = time('to');
      if (readId === null || fromMs === null || toMs === null || BigInt(fromMs) > BigInt(toMs)) return invalid('malformed-field', 'window-begin inválido');
      return { type: 'mod', line: { kind: 'window-begin', readId, fromMs, toMs } };
    }
    case 'trade': {
      const readId = token('read');
      const gameTimeMs = time('t');
      const ware = WARE.test(f['ware'] ?? '') ? (f['ware'] as string) : null;
      const buyerId = normalizeX4Id(f['buyer'] ?? '');
      const sellerId = normalizeX4Id(f['seller'] ?? '');
      const price = toInt64String(f['price'] ?? '');
      const amount = toInt64String(f['amount'] ?? '');
      if (readId === null || gameTimeMs === null || ware === null || buyerId === undefined || sellerId === undefined || price === null || amount === null) {
        return invalid('malformed-field', 'trade inválido');
      }
      if (BigInt(price) < 0n || BigInt(amount) <= 0n) return invalid('malformed-field', 'trade: price >= 0 e amount > 0');
      return { type: 'mod', line: { kind: 'trade', readId, gameTimeMs, ware, buyerId, sellerId, unitPriceCents: price, quantity: amount } };
    }
    case 'window-end': {
      const readId = token('read');
      const count = /^\d{1,9}$/.test(f['count'] ?? '') ? Number(f['count']) : null;
      if (readId === null || count === null) return invalid('malformed-field', 'window-end inválido');
      return { type: 'mod', line: { kind: 'window-end', readId, count } };
    }
  }
}
