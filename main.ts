// xStocks 24h Trend Bot — make.fun stocks-race-24h-20261202-0400
//
// Long-only trend bot on 1-minute xStocks bars (NVDAX / QQQX / SPYX / TSLAX).
// Strategy: 240-bar Donchian breakout entries in tranches, scaled exits on
// profit, trailing stop / breakdown exits. One round trip costs ~42 bps, so
// entries need a real trend: the 240-bar breakout filters out 1-minute noise
// (median 1m move is 0 bps on this universe) and only rides multi-hour moves.
// All arithmetic is integer (bigint); no clock, no randomness, no I/O besides
// the protocol lines — the same data always yields the same orders.
//
// Backtested on the frozen 24h dev window (own scratch harness, fill model
// verified against the kit: buy-and-hold reproduces the kit grade exactly):
//   net PnL +$11.81, 21 trades, max drawdown 0.59%
// Kit baselines on the same window: buy-and-hold +$1.96, hold-cash $0,
// momentum -$36.40, ema-cross -$64.77, adx-momentum -$54.51,
// rsi-bollinger -$31.87.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

// --- strategy constants (all in basis points unless noted) ---
const LOOKBACK = 240; // bars for the Donchian high/low
const TARGET_WEIGHT_BPS = 4500; // target position size: 45% of equity
const MAX_SLIPPAGE_BPS = 300; // 1m moves are at most ~80 bps; 300 is safe headroom
const TRAIL_BPS = 100; // sell the rest when price falls 100 bps from its peak
const TOPUP1_BPS = 50; // buy 2nd tranche at +50 bps vs average cost
const TOPUP2_BPS = 120; // buy 3rd tranche at +120 bps vs average cost
const TP1_BPS = 120; // sell 1/4 of the position at +120 bps
const TP2_BPS = 220; // sell 1/3 of what is left at +220 bps
const TP3_BPS = 350; // sell 1/2 of what is left at +350 bps
const STOP_ENTRY_SEQ = 1400; // no new entries in the last ~40 bars of the window

interface SymState {
  closes: bigint[]; // closes seen so far, oldest first (current last)
  peak: bigint; // highest close seen while holding, 0n when flat
  topup1: boolean; // 2nd tranche bought
  topup2: boolean; // 3rd tranche bought
  tp1: boolean; // first profit tranche sold
  tp2: boolean; // second profit tranche sold
  tp3: boolean; // third profit tranche sold
}

function freshSym(): SymState {
  return { closes: [], peak: 0n, topup1: false, topup2: false, tp1: false, tp2: false, tp3: false };
}

/** (value - cost) in bps, integer-truncated; null when cost is 0. */
function retBps(value: bigint, cost: bigint): bigint | null {
  if (cost <= 0n) return null;
  return ((value - cost) * 10000n) / cost;
}

/** Max / min of the 240 closes before the current one; null until 240 exist. */
function prevHighLow(closes: bigint[]): { hi: bigint; lo: bigint } | null {
  if (closes.length < LOOKBACK + 1) return null;
  const prev = closes.slice(closes.length - LOOKBACK - 1, closes.length - 1);
  let hi = prev[0]!;
  let lo = prev[0]!;
  for (const c of prev) {
    if (c > hi) hi = c;
    if (c < lo) lo = c;
  }
  return { hi, lo };
}

/**
 * Decide the orders for one symbol on this batch. Returns at most one order.
 * `cashLeft` is the cash still unspent by earlier orders of this reply; the
 * caller deducts a buy's notional from it.
 */
function decideSymbol(
  state: BarsState,
  sym: string,
  s: SymState,
  cashLeft: bigint,
): { order: OrderInput | null; spend: bigint } {
  const none = { order: null as OrderInput | null, spend: 0n };
  const close = state.close(sym);
  if (close === null) return none;
  const px = close;
  const pos = state.positions.get(sym);
  const qty = pos?.qty ?? 0n;
  const cost = pos?.cost ?? 0n;
  const range = prevHighLow(s.closes);

  if (qty > 0n) {
    // --- holding: track the peak, then top-ups, profit tranches, exits ---
    if (px > s.peak) s.peak = px;
    const value = state.value(sym, qty);
    const ret = retBps(value, cost);
    if (ret === null) return none;
    const target = (state.equity * BigInt(TARGET_WEIGHT_BPS)) / 10000n;
    // Top-up tranches while the trend confirms (cheapest first).
    if (!s.topup1 && ret >= BigInt(TOPUP1_BPS)) {
      const want = target / 4n;
      const room = target - value;
      const amt = want < room ? want : room;
      const spend = spendable(state, sym, amt, cashLeft);
      if (spend > 0n) {
        s.topup1 = true;
        return { order: buy(sym, spend), spend };
      }
    }
    if (!s.topup2 && ret >= BigInt(TOPUP2_BPS)) {
      const want = target / 4n;
      const room = target - value;
      const amt = want < room ? want : room;
      const spend = spendable(state, sym, amt, cashLeft);
      if (spend > 0n) {
        s.topup2 = true;
        return { order: buy(sym, spend), spend };
      }
    }
    // Profit tranches, cheapest target first.
    if (!s.tp1 && ret >= BigInt(TP1_BPS)) {
      s.tp1 = true;
      return sellQty(state, sym, qty / 4n);
    }
    if (!s.tp2 && ret >= BigInt(TP2_BPS)) {
      s.tp2 = true;
      return sellQty(state, sym, qty / 3n);
    }
    if (!s.tp3 && ret >= BigInt(TP3_BPS)) {
      s.tp3 = true;
      return sellQty(state, sym, qty / 2n);
    }
    // Full exit: breakdown below the 240-bar low, or trailing stop.
    if (range !== null) {
      const trailHit = s.peak > 0n && ((s.peak - px) * 10000n) / s.peak >= BigInt(TRAIL_BPS);
      if (px < range.lo || trailHit) {
        const fresh = freshSym();
        fresh.closes = s.closes;
        Object.assign(s, fresh);
        return sellQty(state, sym, qty);
      }
    }
    return none;
  }

  // --- flat: enter on a 240-bar breakout, first tranche only ---
  if (range === null) return none;
  if (state.warmingUp) return none;
  if (state.seq >= state.warmupBars + STOP_ENTRY_SEQ) return none;
  if (px <= range.hi) return none;
  const target = (state.equity * BigInt(TARGET_WEIGHT_BPS)) / 10000n;
  const spend = spendable(state, sym, target / 2n, cashLeft);
  if (spend <= 0n) return none;
  s.peak = px;
  return { order: buy(sym, spend), spend };
}

/** A buy notional clipped to the weight cap, the cash left and the $1 minimum. */
function spendable(state: BarsState, sym: string, want: bigint, cashLeft: bigint): bigint {
  let amt = want;
  const room = state.weightRoom(sym);
  if (amt > room) amt = room;
  if (amt > cashLeft) amt = cashLeft;
  if (amt < 1000000n) return 0n; // below the $1 minimum notional
  return amt;
}

function buy(sym: string, notional: bigint): OrderInput {
  return { side: 'buy', symbol: sym, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS };
}

/** A sell of `qty` raw units; skipped when it would be below the $1 minimum. */
function sellQty(
  state: BarsState,
  sym: string,
  qty: bigint,
): { order: OrderInput | null; spend: bigint } {
  if (qty <= 0n) return { order: null, spend: 0n };
  const held = state.positions.get(sym)?.qty ?? 0n;
  const emptying = qty >= held;
  if (!emptying && state.value(sym, qty) < 1000000n) return { order: null, spend: 0n };
  return {
    order: { side: 'sell', symbol: sym, qty, max_slippage_bps: MAX_SLIPPAGE_BPS },
    spend: 0n,
  };
}

const states = new Map<string, SymState>();

function symState(sym: string): SymState {
  let s = states.get(sym);
  if (s === undefined) {
    s = freshSym();
    states.set(sym, s);
  }
  return s;
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold the new closes into each symbol's history first.
    for (const bar of batch.bars) {
      symState(bar.symbol).closes.push(BigInt(bar.c));
    }
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    // Fixed hello order, so the reply is deterministic.
    for (const sym of state.hello.symbols.map((x) => x.symbol)) {
      const s = symState(sym);
      const { order, spend } = decideSymbol(state, sym, s, cashLeft);
      if (order !== null) {
        orders.push(order);
        cashLeft -= spend;
      }
    }
    return orders;
  },
});
