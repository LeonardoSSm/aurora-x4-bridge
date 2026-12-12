import {
  normalizeX4Id,
  toGameTimeMs,
  toInt64String,
  type AssetRevenue,
  type EconomySnapshot,
  type EconomyTradeRecord,
  type Int64String,
  type MoneyEntryRecord,
  type TradeFlow,
  type WareFlow,
} from '@aurora-x4/contracts';
import { SaveReadError } from './errors.js';

/**
 * Collects `savegame/economylog/entries[@type=trade|money]/log` while streaming and aggregates it
 * per player asset at the end. Paths and semantics were verified on two real 9.00 saves
 * (docs/save-schema-x4-9.00.md, "economylog"):
 * - trade: `price` in cents (checked against wares.xml), `v` = quantity, `buyer`/`seller` object ids;
 * - money: `v` = balance of `owner` AFTER the event, in cents truncated to whole credits (absent = 0);
 *   `tradeentry` = 1-based index into the trade entries.
 * Groups `cargo` and `tradeoffer` (~1.7 M entries in a real save) and condensed groups are not retained.
 */

export interface EconomyLimits {
  maxTrades: number;
  maxMoneyEntries: number;
}

export interface AssetInfo {
  kind: string;
  id: string;
}

export interface EconomyContext {
  /** Player-owned components by raw id. */
  assets: ReadonlyMap<string, AssetInfo>;
  /** Raw ids of player ships, in snapshot order. */
  shipRawIds: readonly string[];
  /** Raw id of the `component[@class=player]`, owner of the player's balance in the money log. */
  playerEntityRawId: string | null;
  campaignGuid: string | null;
  statTradesExecuted: string | null;
  includeTrades: boolean;
  includeMoneyEntries: boolean;
}

interface RawTrade {
  time: string | undefined;
  ware: string | undefined;
  buyer: string | undefined;
  seller: string | undefined;
  price: string | undefined;
  qty: string | undefined;
}

interface ValidTrade {
  logIndex: number;
  gameTimeMs: string;
  ware: string;
  buyerRaw: string | null;
  sellerRaw: string | null;
  buyerId: string | null;
  sellerId: string | null;
  priceCents: bigint;
  quantity: bigint;
}

interface MoneyLink {
  tradeentry: string | undefined;
  owner: string;
  /** null when the previous balance is unknown (owner's first retained entry, or a malformed balance here or just before). */
  delta: bigint | null;
  /** Index of the matching draft in #entries, when entries are kept. */
  entry: number | null;
}

interface MoneyDraft {
  logIndex: number;
  time: string | undefined;
  type: string;
  owner: string;
  partner: string | undefined;
  balance: bigint | null;
  delta: bigint | null;
  tradeentry: string | undefined;
  link: 'valid' | 'invalid' | null;
}

class Flow {
  count = 0;
  quantity = 0n;
  gross = 0n;
  add(q: bigint, g: bigint): void {
    this.count++;
    this.quantity += q;
    this.gross += g;
  }
  out(): TradeFlow {
    return { count: this.count, quantity: this.quantity.toString(), grossCents: this.gross.toString() };
  }
}

class AssetAgg {
  readonly sales = new Flow();
  readonly purchases = new Flow();
  readonly wares = new Map<string, { sold: Flow; bought: Flow }>();
  credited: bigint | null = null;
  /** Signed gross (+ sold, − bought) of the trades included in credited. */
  creditedGross = 0n;
  creditedTrades = 0;
  first: bigint | null = null;
  last: bigint | null = null;

  ware(w: string): { sold: Flow; bought: Flow } {
    let x = this.wares.get(w);
    if (!x) {
      x = { sold: new Flow(), bought: new Flow() };
      this.wares.set(w, x);
    }
    return x;
  }

  touch(t: bigint): void {
    if (this.first === null || t < this.first) this.first = t;
    if (this.last === null || t > this.last) this.last = t;
  }
}

export interface EconomyResult {
  economy: EconomySnapshot;
  warnings: string[];
  /** Balance (cents) of each owner at its last money entry. */
  lastBalances: ReadonlyMap<string, bigint>;
}

export class EconomyCollector {
  readonly #limits: EconomyLimits;
  readonly #trades: RawTrade[] = [];
  readonly #links: MoneyLink[] = [];
  readonly #balances = new Map<string, bigint>();
  readonly #balanceTime = new Map<string, string>();
  readonly #byType = new Map<string, number>();
  /** Every money entry, kept only when includeMoneyEntries (bounded by maxMoneyEntries). */
  readonly #entries: MoneyDraft[] | null;
  #moneyEntries = 0;
  #seen = false;

  constructor(limits: EconomyLimits, options: { includeMoneyEntries?: boolean } = {}) {
    this.#limits = limits;
    this.#entries = options.includeMoneyEntries === true ? [] : null;
  }

  get seen(): boolean {
    return this.#seen;
  }

  markSeen(): void {
    this.#seen = true;
  }

  onTrade(a: Record<string, string>): void {
    if (this.#trades.length >= this.#limits.maxTrades) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Mais trades no economylog que o limite (${this.#limits.maxTrades}).`, { maxTrades: this.#limits.maxTrades });
    }
    this.#trades.push({ time: a['time'], ware: a['ware'], buyer: a['buyer'], seller: a['seller'], price: a['price'], qty: a['v'] });
  }

  onMoney(a: Record<string, string>): void {
    if (this.#moneyEntries >= this.#limits.maxMoneyEntries) {
      throw new SaveReadError('LIMIT_EXCEEDED', `Mais movimentações no economylog que o limite (${this.#limits.maxMoneyEntries}).`, { maxMoneyEntries: this.#limits.maxMoneyEntries });
    }
    this.#moneyEntries++;
    const type = a['type'] ?? '';
    this.#byType.set(type, (this.#byType.get(type) ?? 0) + 1);
    const owner = a['owner'];
    if (owner === undefined) return;
    const rawV = a['v'];
    const exact = rawV === undefined ? '0' : toInt64String(rawV);
    let balance: bigint | null = null;
    let delta: bigint | null = null;
    if (exact === null) {
      // Malformed balance: this delta is unknown, and so is the next one (no known previous balance).
      this.#balances.delete(owner);
    } else {
      balance = BigInt(exact);
      // An owner's first retained entry has no known previous balance: the log is a limited window,
      // so the absence of an earlier entry does not mean the balance was 0.
      const previous = this.#balances.get(owner);
      if (previous !== undefined) delta = balance - previous;
      this.#balances.set(owner, balance);
      const time = a['time'];
      if (time !== undefined) this.#balanceTime.set(owner, time);
    }
    let entry: number | null = null;
    if (this.#entries) {
      entry = this.#entries.length;
      this.#entries.push({ logIndex: this.#moneyEntries, time: a['time'], type, owner, partner: a['partner'], balance, delta, tradeentry: a['tradeentry'], link: null });
    }
    if (type === 'trade' && a['tradeentry'] !== undefined) this.#links.push({ tradeentry: a['tradeentry'], owner, delta, entry });
  }

  finish(ctx: EconomyContext): EconomyResult {
    const warnings: string[] = [];
    const valid: (ValidTrade | null)[] = this.#trades.map((t, i) => this.#validate(t, i + 1));
    const invalidTrades = valid.filter((t) => t === null).length;
    if (invalidTrades > 0) warnings.push(`economylog: ${invalidTrades} trade(s) ignorado(s) por campo ausente ou fora do formato`);

    const aggs = new Map<string, AssetAgg>();
    const agg = (raw: string): AssetAgg => {
      let x = aggs.get(raw);
      if (!x) {
        x = new AssetAgg();
        aggs.set(raw, x);
      }
      return x;
    };
    let unattributedCount = 0;
    let unattributedGross = 0n;
    let from: bigint | null = null;
    let to: bigint | null = null;
    for (const t of valid) {
      if (t === null) continue;
      const time = BigInt(t.gameTimeMs);
      if (from === null || time < from) from = time;
      if (to === null || time > to) to = time;
      const gross = t.priceCents * t.quantity;
      const sellerIsPlayer = t.sellerRaw !== null && ctx.assets.has(t.sellerRaw);
      const buyerIsPlayer = t.buyerRaw !== null && ctx.assets.has(t.buyerRaw);
      if (sellerIsPlayer && t.sellerRaw !== null) {
        const a = agg(t.sellerRaw);
        a.sales.add(t.quantity, gross);
        a.ware(t.ware).sold.add(t.quantity, gross);
        a.touch(time);
      }
      if (buyerIsPlayer && t.buyerRaw !== null) {
        const a = agg(t.buyerRaw);
        a.purchases.add(t.quantity, gross);
        a.ware(t.ware).bought.add(t.quantity, gross);
        a.touch(time);
      }
      if (!sellerIsPlayer && !buyerIsPlayer) {
        unattributedCount++;
        unattributedGross += gross;
      }
    }

    let validLinks = 0;
    let invalidLinks = 0;
    let unknownDeltaLinks = 0;
    for (const l of this.#links) {
      const idx = l.tradeentry !== undefined && /^[1-9]\d{0,9}$/.test(l.tradeentry) ? Number(l.tradeentry) : 0;
      const t = idx > 0 ? valid[idx - 1] : undefined;
      const draft = l.entry === null || !this.#entries ? undefined : this.#entries[l.entry];
      if (!t || (t.sellerRaw !== l.owner && t.buyerRaw !== l.owner)) {
        invalidLinks++;
        if (draft) draft.link = 'invalid';
        continue;
      }
      validLinks++;
      if (draft) draft.link = 'valid';
      if (l.delta === null) {
        unknownDeltaLinks++;
        continue;
      }
      if (ctx.assets.has(l.owner)) {
        const a = agg(l.owner);
        const gross = t.priceCents * t.quantity;
        a.credited = (a.credited ?? 0n) + l.delta;
        a.creditedGross += t.sellerRaw === l.owner ? gross : -gross;
        a.creditedTrades++;
      }
    }
    if (invalidLinks > 0) warnings.push(`economylog: ${invalidLinks} movimentação(ões) com tradeentry que não aponta para trade do mesmo owner`);

    const revenue = (raw: string, info: AssetInfo): AssetRevenue => {
      const a = aggs.get(raw) ?? new AssetAgg();
      const net = a.sales.gross - a.purchases.gross;
      const wares: WareFlow[] = [...a.wares.entries()]
        .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))
        .map(([ware, f]) => ({ ware, sold: f.sold.out(), bought: f.bought.out() }));
      return {
        rawId: raw,
        id: info.id,
        kind: info.kind,
        sales: a.sales.out(),
        purchases: a.purchases.out(),
        netCents: net.toString(),
        creditedCents: a.credited === null ? null : a.credited.toString(),
        creditedTrades: a.creditedTrades,
        creditDiffCents: a.credited === null ? null : (a.creditedGross - a.credited).toString(),
        wares,
        firstTradeGameTimeMs: a.first === null ? null : a.first.toString(),
        lastTradeGameTimeMs: a.last === null ? null : a.last.toString(),
      };
    };

    const shipSet = new Set(ctx.shipRawIds);
    const ships: AssetRevenue[] = [];
    for (const raw of ctx.shipRawIds) {
      const info = ctx.assets.get(raw);
      if (info) ships.push(revenue(raw, info));
    }
    const otherAssets: AssetRevenue[] = [];
    for (const [raw, a] of aggs) {
      const info = ctx.assets.get(raw);
      if (!info || shipSet.has(raw) || a.sales.count + a.purchases.count === 0) continue;
      otherAssets.push(revenue(raw, info));
    }
    otherAssets.sort((x, y) => (x.rawId < y.rawId ? -1 : x.rawId > y.rawId ? 1 : 0));

    const playerRaw = ctx.playerEntityRawId;
    const playerBalance = playerRaw === null ? undefined : this.#balances.get(playerRaw);
    const playerBalanceTime = playerRaw === null ? undefined : this.#balanceTime.get(playerRaw);

    const economy: EconomySnapshot = {
      window: {
        fromGameTimeMs: from === null ? null : from.toString(),
        toGameTimeMs: to === null ? null : to.toString(),
        retainedTrades: valid.length - invalidTrades,
        statTradesExecuted: ctx.statTradesExecuted,
      },
      ships,
      otherAssets,
      unattributed: { count: unattributedCount, grossCents: unattributedGross.toString() },
      moneyLog: {
        entries: this.#moneyEntries,
        byType: Object.fromEntries([...this.#byType.entries()].sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0))),
        tradeLinks: { valid: validLinks, invalid: invalidLinks, unknownDelta: unknownDeltaLinks },
        playerLastBalanceCents: playerBalance === undefined ? null : playerBalance.toString(),
        playerLastBalanceGameTimeMs: playerBalanceTime === undefined ? null : toGameTimeMs(playerBalanceTime),
      },
    };

    if (ctx.includeTrades) {
      if (ctx.campaignGuid === null) {
        warnings.push('economy.trades omitido: campanha sem game@guid (campaignId é obrigatório no contrato de trade)');
        economy.trades = [];
      } else {
        const campaignId = ctx.campaignGuid;
        economy.trades = valid
          .filter((t): t is ValidTrade => t !== null)
          .map(
            (t): EconomyTradeRecord => ({
              campaignId,
              gameTimeMs: t.gameTimeMs,
              ware: t.ware,
              buyerId: t.buyerId,
              sellerId: t.sellerId,
              unitPriceCents: t.priceCents.toString(),
              quantity: t.quantity.toString(),
              logIndex: t.logIndex,
            }),
          );
      }
    }
    if (ctx.includeMoneyEntries && this.#entries) {
      const id = (raw: string | undefined): string | null => (raw === undefined ? null : (normalizeX4Id(raw) ?? null));
      economy.moneyEntries = this.#entries.map(
        (d): MoneyEntryRecord => ({
          logIndex: d.logIndex,
          gameTimeMs: d.time === undefined ? null : toGameTimeMs(d.time),
          type: d.type,
          ownerRawId: d.owner,
          ownerId: id(d.owner),
          ownerKind: ctx.assets.get(d.owner)?.kind ?? null,
          partnerId: id(d.partner),
          balanceAfterCents: d.balance === null ? null : d.balance.toString(),
          deltaCents: d.delta === null ? null : d.delta.toString(),
          tradeentry: d.tradeentry !== undefined && /^[1-9]\d{0,9}$/.test(d.tradeentry) ? Number(d.tradeentry) : null,
          tradeLink: d.link,
        }),
      );
    }
    return { economy, warnings, lastBalances: this.#balances };
  }

  #validate(t: RawTrade, logIndex: number): ValidTrade | null {
    if (t.time === undefined || t.ware === undefined || t.ware === '' || t.price === undefined || t.qty === undefined) return null;
    const gameTimeMs = toGameTimeMs(t.time);
    const price: Int64String | null = toInt64String(t.price);
    const qty: Int64String | null = toInt64String(t.qty);
    if (gameTimeMs === null || price === null || qty === null) return null;
    const priceCents = BigInt(price);
    const quantity = BigInt(qty);
    if (priceCents < 0n || quantity <= 0n) return null;
    const buyerId = t.buyer === undefined ? null : normalizeX4Id(t.buyer);
    const sellerId = t.seller === undefined ? null : normalizeX4Id(t.seller);
    if (buyerId === undefined || sellerId === undefined) return null;
    return {
      logIndex,
      gameTimeMs,
      ware: t.ware,
      buyerRaw: buyerId === null ? null : (t.buyer ?? null),
      sellerRaw: sellerId === null ? null : (t.seller ?? null),
      buyerId,
      sellerId,
      priceCents,
      quantity,
    };
  }
}
