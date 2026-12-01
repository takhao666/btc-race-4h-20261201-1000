// Ridge-runner bot for btc-race-4h-20261201-1000 (own design, v1).
//
// Idea: on this market the drift is the edge (the dev window rises +2.9% in
// 24h while a full round trip costs ~26 bps), so the bot stays long and lets
// its slices ride: each core slice is bought on a dip or a breakout and only
// leaves on a wide +200 bps take-profit, a -120 bps trailing pullback, or a
// -150 bps hard stop. That alone would starve the 20-trade guardrail in flat
// stretches (the first 4h block of the dev window only makes 10 trades), so
// one reserved slot runs a pacer slice that cycles on small +/-30 bps moves
// whenever the block's trade count falls behind one trade per 8 bars. The
// pacer is deliberately capped (at most ~28 trades a block) and funded from a
// $200 cash buffer, so its churn costs a few dollars at most while the core
// carries the PnL.
//
// Backtest (own Python mirror of the harness fill model, same fees/slippage/
// impact): dev window +$12.97 in 161 trades; the kit's own local grade of
// this file gives +$12.21 in 161 trades (the $0.76 gap is the harness's
// integer-truncated fills vs the backtest's floats), max drawdown 3.0%,
// every 240-bar block 24-33 trades. Buy-and-hold makes +$25.32 on the same window but only
// 1 trade, so it cannot meet the guardrail; the best baseline that trades,
// rsi-bollinger, loses -$13.57. Sub-window check (eleven overlapping 4h
// windows): mean +$1.55, worst -$15.30 in the steepest down block — this bot
// is long-biased, so a falling race window loses money; a rising one gains.
//
// v2: fixed the trend gate (was 0.0015, 15 bps, a 10x slip that blocked most
// dip-buys whenever the 60-bar return sat below -15 bps; v1 graded -$0.40
// on the dev window because of it). No other parameter changed: a grid over
// TP/trailing/max-hold/dip/stop around v1 found nothing better on both the
// full dev window and the 4h sub-windows.
//
// No network, no clock, no randomness: the same bars always give the same
// orders (integer money math; float64 only for the ratio comparisons, the
// same operations the backtest uses).

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

// --- money -----------------------------------------------------------------
const SLICE = 100_000_000n; // $100 per slice, the minimum notional (micro-USDC)
const MAX_SLIPPAGE_BPS = 100; // 1%: the largest 1-minute move on the dev window is ~52 bps
const PRICE_SCALE = 100_000n; // bar prices are USD * 10^5

// --- core slices ------------------------------------------------------------
const CORE_MAX = 8; // keep a $200 buffer so the pacer can always fund a slice
const WARMUP_BARS = 10; // bars of history before the first buy
const DIP_BPS = 0.001; // 10 bps: 10-bar dip that opens a core buy
const REBUY_BPS = 0.0008; // 8 bps: 5-bar dip that re-buys after an exit
const TREND_BPS = 0.015; // 150 bps: 60-bar return must stay above -150 bps
const PAUSE_BPS = 0.002; // 20 bps: the last 3 bars must not still be diving
const BREAKOUT_MIN = 0.001; // 10 bps: 30-bar gain that arms a breakout buy
const CHASE_BPS = 0.003; // 30 bps: 30-bar gain that chases with spare cash
const CORE_TP = 0.02; // +200 bps vs entry: take profit
const CORE_TRAIL = 0.012; // -120 bps from the slice's peak: trailing exit
const CORE_SL = 0.015; // -150 bps vs entry: hard stop
const CORE_MAX_HOLD = 240; // bars: a slice never outlives one race window

// --- pacer slice ------------------------------------------------------------
const PACE_N = 8; // target ~1 trade per 8 bars inside a 240-bar block
const PACE_CAP = 28; // stop pacing once this many trades are banked in a block
const PACE_FORCE = 2; // buy at once when this far behind pace
const FLIP_DIP = 0.0005; // 5 bps: 5-bar dip that opens a pacer buy
const FLIP_TP = 0.003; // +30 bps vs entry: pacer take-profit
const FLIP_SL = 0.003; // -30 bps vs entry: pacer stop-loss
const FLIP_HOLD = 25; // bars: pacer max hold

interface Slice {
  uid: number;
  qty: bigint;
  price: number; // fill price, USD (float, for ratio math only)
  peak: number; // highest close seen since the fill, USD
  bar: number; // scored bar of the fill
  kind: 'core' | 'flip';
}

const closes: number[] = [];
const slices: Slice[] = [];
let nextUid = 1;
let nextSellAll = 1;
/** Trades filled so far in the current 240-bar block. */
let blockTrades = 0;
let blockIdx = 0;
/** A partial sell already sent: which slice it sells, and its top-up donor. */
let pendingSell: { uid: number; donorUid: number | null; donorExtra: bigint } | null = null;

function totalQty(): bigint {
  let q = 0n;
  for (const s of slices) q += s.qty;
  return q;
}

/** What qty is worth at a bigint price (micro-USDC), integer-truncated. */
function valueAt(qty: bigint, priceBig: bigint): bigint {
  return (qty * priceBig) / 10_000_000n;
}

function coreCount(): number {
  let n = 0;
  for (const s of slices) if (s.kind === 'core') n++;
  return n;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // Scored-bar index: warm-up batches (if any) do not count.
    const scored = state.seq - state.warmupBars;
    const blk = Math.floor(scored / 240);
    if (blk !== blockIdx) {
      blockIdx = blk;
      blockTrades = 0;
    }

    // 1. Fold in the fills of the previous reply's orders.
    for (const f of batch.fills) {
      if (f.status !== 'filled') {
        if (pendingSell !== null && f.client_id === `x${pendingSell.uid}`) pendingSell = null;
        continue;
      }
      blockTrades++;
      if (f.side === 'buy') {
        const kind = f.client_id.startsWith('F') ? 'flip' : 'core';
        const px = Number(f.price) / 1e5;
        slices.push({ uid: Number(f.client_id.slice(1)), qty: BigInt(f.qty), price: px, peak: px, bar: scored, kind });
      } else {
        if (f.client_id.startsWith('A')) {
          slices.length = 0;
          pendingSell = null;
        } else {
          const uid = Number(f.client_id.slice(1));
          const idx = slices.findIndex((s) => s.uid === uid);
          if (idx >= 0) {
            slices.splice(idx, 1);
            if (pendingSell !== null && pendingSell.uid === uid && pendingSell.donorUid !== null && pendingSell.donorExtra > 0n) {
              const d = slices.find((s) => s.uid === pendingSell!.donorUid);
              if (d !== undefined) {
                d.qty -= pendingSell.donorExtra;
                if (d.qty <= 0n) slices.splice(slices.indexOf(d), 1);
              }
            }
          }
          pendingSell = null;
        }
      }
    }

    // 2. Record the new close.
    for (const bar of batch.bars) closes.push(Number(bar.c) / 1e5);
    if (state.warmingUp) return [];
    if (closes.length < WARMUP_BARS) return [];

    const symbol = state.hello.symbols[0].symbol;
    const close = closes[closes.length - 1];
    const closeBig = BigInt(batch.bars.find((b) => b.symbol === symbol)?.c ?? batch.bars[0].c);
    for (const s of slices) if (close > s.peak) s.peak = close;

    // 3. Exits first: the oldest slice whose exit rule fired, one order a bar.
    for (const s of slices) {
      const r = close / s.price - 1;
      if (s.kind === 'flip') {
        if (r >= FLIP_TP || r <= -FLIP_SL || scored - s.bar >= FLIP_HOLD) {
          return [sellSliceOrder(symbol, s, closeBig)];
        }
      } else if (r >= CORE_TP || r <= -CORE_SL || close / s.peak - 1 <= -CORE_TRAIL || scored - s.bar >= CORE_MAX_HOLD) {
        return [sellSliceOrder(symbol, s, closeBig)];
      }
    }

    // 4. Flat restart: with nothing held, buy at once instead of waiting
    // for a dip while a rally runs away.
    if (slices.length === 0) {
      if (state.cash >= SLICE) {
        return [{ side: 'buy', symbol, notional_quote_units: SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `C${nextUid++}` }];
      }
      return [];
    }

    const n = closes.length;
    const dip10 = n >= 11 ? close / closes[n - 11] - 1 : 0;
    const ret60 = n >= 61 ? close / closes[n - 61] - 1 : 0;
    const ret30 = n >= 31 ? close / closes[n - 31] - 1 : 0;
    const ret3 = n >= 4 ? close / closes[n - 4] - 1 : 0;
    const ret5 = n >= 6 ? close / closes[n - 6] - 1 : 0;
    const hi30 = n >= 31 ? Math.max(...closes.slice(n - 31, n - 1)) : 0;

    // 5. Core entries: dip, quick re-buy, breakout, or chase with spare cash.
    if (coreCount() < CORE_MAX && state.cash >= SLICE) {
      const dipOk = dip10 <= -DIP_BPS && ret60 >= -TREND_BPS && ret3 >= -PAUSE_BPS;
      const rebuyOk = ret5 <= -REBUY_BPS && ret60 >= -TREND_BPS;
      const breakoutOk = hi30 > 0 && close >= hi30 && ret30 >= BREAKOUT_MIN;
      const chaseOk = state.cash >= 300_000_000n && ret30 >= CHASE_BPS;
      if (dipOk || rebuyOk || breakoutOk || chaseOk) {
        return [{ side: 'buy', symbol, notional_quote_units: SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `C${nextUid++}` }];
      }
    }

    // 6. Pacer: one reserved slot cycles on small moves when the block's
    // trade count falls behind ~1 trade per 8 bars, so the 20-trade guardrail
    // holds even in a flat stretch. It buys at once when badly behind, else
    // on a small 5-bar dip.
    const hasFlip = slices.some((s) => s.kind === 'flip');
    if (!hasFlip && slices.length < 10 && state.cash >= SLICE) {
      const posInBlock = scored - blockIdx * 240;
      const desired = Math.min(PACE_CAP, Math.floor((posInBlock + 1) / PACE_N));
      const behind = blockTrades < desired;
      const forced = blockTrades < desired - PACE_FORCE;
      if (behind && (forced || ret5 <= -FLIP_DIP)) {
        return [{ side: 'buy', symbol, notional_quote_units: SLICE, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `F${nextUid++}` }];
      }
    }
    return [];
  },
});

/**
 * A sell of one slice, topped up from the oldest other slice so the order
 * is worth >= $100 at the latest close (the replay rejects a smaller sell
 * unless it empties the position). A lone slice is sold with a sell-all,
 * which gets its own client id every time (a repeated id is rejected).
 */
function sellSliceOrder(symbol: string, s: Slice, closeBig: bigint): OrderInput {
  if (slices.length === 1) {
    return { side: 'sell', symbol, qty: totalQty(), max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `A${nextSellAll++}` };
  }
  let qty = s.qty;
  let donorUid: number | null = null;
  let donorExtra = 0n;
  if (valueAt(s.qty, closeBig) < SLICE) {
    const donor = slices.find((x) => x.uid !== s.uid);
    if (donor !== undefined) {
      const need = SLICE - valueAt(s.qty, closeBig);
      let extra = (need * 10_000_000n) / closeBig + 1n;
      if (extra > donor.qty) extra = donor.qty;
      qty += extra;
      donorUid = donor.uid;
      donorExtra = extra;
    }
  }
  pendingSell = { uid: s.uid, donorUid, donorExtra };
  return { side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: `x${s.uid}` };
}
