// Pump.fun 6h Paper Sprint bot.
//
// Idea: round-trip fees are ~2.5% plus tx fees, and most bonding curves
// die, so the only coins worth buying are established ones that many
// distinct wallets bought organically (no single wallet dominating buy
// volume), still near their peak, with real SOL in the curve. The bot
// holds each for at most ~300 slots with a -15% stop and no take-profit:
// the follow-through tail pays for the many small fee-sized losses. One
// buy per coin ever: the guardrail needs 20 distinct round trips, and
// re-entering the same coin only pays the fees twice.
//
// Everything is a pure function of the batches seen so far: no clock, no
// randomness, no network. The same replay produces the same orders.

import { LAMPORTS_PER_SOL, runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// Entry gates, three tiers (see the entry loop): graduation-path coins
// (55+ SOL real), strong organic coins (30+ SOL real, 5x start, near peak,
// dispersed buyers), and younger organic coins (8+ SOL real, 2x start, 30+
// buyers, top buyer at most 25% of buy volume). Young-coin momentum and
// whale-following both tested deeply negative once batch timing and the
// 2-slot fill latency were accounted for.
const GRADUATION_REAL_SOL = 55.0;
const STRONG_REAL_SOL = 30.0;
const STRONG_PRICE_MULT = 5.0; // vs the coin's first seen price
const STRONG_MIN_DIP = 0.9; // price at least this share of its all-time peak
const STAKE_SOL = 0.4; // order cap is 1% of real reserves and usually binds
const MIN_TRADES = 30;
const MIN_BUYERS = 20;
const MAX_AGE_SLOTS = 40_000;
const BUY_SLIPPAGE_BPS = 500;

// Exit gates. Ratios are curve price over the average cost per token
// (fees included), so 1.0 is roughly break-even before sell-side fees.
// Hold up to ~300 slots for the tail and cut at -15%.
const STOP_RATIO = 0.85;
const TRAIL_ARM_RATIO = 99; // no trailing stop: it amputates the tail
const TRAIL_DROP = 0.85; // sell when price falls to this share of the peak
const TAKE_RATIO = 99; // no hard take-profit; the tail pays for the losers
const TIME_STOP_SLOTS = 300;
const TIME_STOP_MAX_RATIO = 99; // leave at the time stop whatever the ratio
const MAX_HOLD_SLOTS = 300;
const SELL_SLIPPAGE_BPS = [1_200, 3_000, 10_000];

interface RecentTrade {
  slot: number;
  isBuy: boolean;
  sol: number;
  price: number;
}

interface Coin {
  createdSlot: number | null;
  firstSlot: number;
  firstPrice: number;
  peakPrice: number;
  trades: number;
  buyers: Set<string>;
  buyVolByUser: Map<string, number>;
  totalBuyVol: number;
  recent: RecentTrade[];
  complete: boolean;
}

interface Held {
  entryPrice: number; // lamports per token, fees included
  entrySlot: number;
  peakPrice: number;
  sellAttempts: number;
  forceSell: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const attempted = new Set<string>(); // mints with a buy sent (filled or pending)
const bought = new Set<string>(); // mints whose buy filled at >= 0.01 SOL
let firstSlot: number | null = null;

function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return Number(virtualQuote) / Number(virtualToken);
}

function coinFor(mint: string, slot: number, price: number): Coin {
  let c = coins.get(mint);
  if (c === undefined) {
    c = {
      createdSlot: null,
      firstSlot: slot,
      firstPrice: price,
      peakPrice: price,
      trades: 0,
      buyers: new Set(),
      buyVolByUser: new Map(),
      totalBuyVol: 0,
      recent: [],
      complete: false,
    };
    coins.set(mint, c);
  }
  return c;
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot === null) firstSlot = batch.slot;
    const orders: OrderInput[] = [];
    const maxOrders = state.hello.caps.max_orders_per_batch;

    // Fold fills into position bookkeeping.
    for (const f of batch.fills) {
      if (f.side === 'buy') {
        if (f.status === 'filled' && BigInt(f.token_amount) > 0n) {
          if (BigInt(f.quote_lamports) >= LAMPORTS_PER_SOL / 100n) bought.add(f.mint);
          const entryPrice = Number(BigInt(f.quote_lamports)) / Number(BigInt(f.token_amount));
          held.set(f.mint, {
            entryPrice,
            entrySlot: batch.slot,
            peakPrice: entryPrice,
            sellAttempts: 0,
            forceSell: false,
          });
        } else if (f.status !== 'filled') {
          attempted.delete(f.mint); // rejected/failed: may try again later
        }
      } else if (f.status !== 'filled') {
        const h = held.get(f.mint);
        if (h !== undefined) {
          h.sellAttempts += 1;
          h.forceSell = true; // retry wider next batch
        }
      } else {
        held.delete(f.mint);
      }
    }

    // Fold events into per-coin statistics.
    const touched = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const c = coinFor(e.mint, e.slot, p);
        c.createdSlot = e.slot;
        c.firstPrice = p;
        c.firstSlot = e.slot;
      } else if (e.event === 'TradeEvent') {
        const p = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const c = coinFor(e.mint, e.slot, p);
        c.trades += 1;
        if (e.is_buy) {
          c.buyers.add(e.user);
          const v = Number(BigInt(e.sol_amount)) / SOL;
          c.buyVolByUser.set(e.user, (c.buyVolByUser.get(e.user) ?? 0) + v);
          c.totalBuyVol += v;
        }
        const solAmt = Number(BigInt(e.sol_amount)) / SOL;
        if (p > c.peakPrice) c.peakPrice = p;
        c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol: solAmt, price: p });
        if (c.recent.length > 90) c.recent.splice(0, c.recent.length - 90);
        touched.add(e.mint);
      } else {
        const c = coins.get(e.mint);
        if (c !== undefined) c.complete = true;
      }
    }

    // Exits first: they free position slots and cash.
    for (const [mint, h] of held) {
      if (orders.length >= maxOrders) break;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined || pos.token_amount === 0n || curve === undefined || curve.complete) continue;
      // A sell already in flight: wait for its fill.
      let sellPending = false;
      for (const p of state.pending.values()) {
        if (p.order.side === 'sell' && p.order.mint === mint) sellPending = true;
      }
      if (sellPending) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || h.entryPrice <= 0) continue;
      if (price > h.peakPrice) h.peakPrice = price;
      const ratio = price / h.entryPrice;
      const peakRatio = h.peakPrice / h.entryPrice;
      const age = batch.slot - h.entrySlot;

      let exit = h.forceSell;
      if (ratio <= STOP_RATIO) exit = true;
      if (ratio >= TAKE_RATIO) exit = true;
      if (peakRatio >= TRAIL_ARM_RATIO && price <= h.peakPrice * TRAIL_DROP) exit = true;
      if (age >= TIME_STOP_SLOTS && ratio < TIME_STOP_MAX_RATIO) exit = true;
      if (age >= MAX_HOLD_SLOTS) exit = true;
      if (!exit) continue;
      const slip = SELL_SLIPPAGE_BPS[Math.min(h.sellAttempts, SELL_SLIPPAGE_BPS.length - 1)] ?? 10_000;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: slip });
    }

    // Entries: established strong coins only (see the gates above). Late
    // in a 6h window, if the 20-coin guardrail is still far away, relax to
    // the next tier down rather than finish below the bar.
    const elapsed = batch.slot - (firstSlot ?? batch.slot);
    const guardrailShort = bought.size + held.size < 20;
    const urgent = guardrailShort && elapsed > 30_000;

    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    // Sells sent this batch will free their slots once filled, not now.
    let free = state.freeCashLamports();
    const tx = state.txFeeLamports();

    // Deepest curve first when several coins qualify in one batch.
    const candidates = [...touched].sort(
      (a, b) =>
        Number(state.curves.get(b)?.real_quote_reserves ?? 0n) -
        Number(state.curves.get(a)?.real_quote_reserves ?? 0n),
    );
    for (const mint of candidates) {
      if (orders.length >= maxOrders || slots <= 0) break;
      if (attempted.has(mint) || held.has(mint)) continue;
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (c === undefined || curve === undefined || curve.complete || c.complete) continue;
      if (c.createdSlot !== null && batch.slot - c.createdSlot > MAX_AGE_SLOTS) continue;
      if (c.trades < MIN_TRADES || c.buyers.size < MIN_BUYERS) continue;
      const realSol = Number(curve.real_quote_reserves) / SOL;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price <= 0 || c.firstPrice <= 0 || c.peakPrice <= 0) continue;
      const mult = price / c.firstPrice;
      const dip = price / c.peakPrice;
      // Buyer concentration: a coin one wallet pumped is a dump waiting to
      // happen; a coin many wallets bought organically keeps its tail.
      let topShare = 1;
      if (c.totalBuyVol > 0) {
        let top = 0;
        for (const v of c.buyVolByUser.values()) if (v > top) top = v;
        topShare = top / c.totalBuyVol;
      }
      const age = c.createdSlot === null ? null : batch.slot - c.createdSlot;
      const graduationTier = realSol >= GRADUATION_REAL_SOL;
      const strongTier =
        realSol >= STRONG_REAL_SOL &&
        mult >= STRONG_PRICE_MULT &&
        dip >= STRONG_MIN_DIP &&
        topShare <= 0.3 &&
        c.buyers.size >= 40;
      const organicTier =
        age !== null &&
        age >= 300 &&
        age <= 5_000 &&
        realSol >= 8 &&
        mult >= 2 &&
        c.buyers.size >= 30 &&
        topShare <= 0.25 &&
        dip >= 0.8;
      const fillerTier = urgent && realSol >= 15 && mult >= 3 && dip >= 0.75;
      if (!graduationTier && !strongTier && !organicTier && !fillerTier) continue;

      const cap = state.maxBuyLamports(mint);
      const stake = BigInt(Math.round(STAKE_SOL * SOL));
      const amount = cap < stake ? cap : stake;
      if (amount < LAMPORTS_PER_SOL / 100n) continue; // at least 0.01 SOL
      if (free < amount + tx) continue;
      orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: BUY_SLIPPAGE_BPS });
      attempted.add(mint);
      free -= amount + tx;
      slots -= 1;
    }

    return orders;
  },
});
