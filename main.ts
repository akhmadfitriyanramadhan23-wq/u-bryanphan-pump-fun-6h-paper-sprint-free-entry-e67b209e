// Crowd demand, final design — written fresh in this session.
//
// Idea: fresh pump.fun coins usually bleed slowly to zero, but a minority
// run hard in their first minutes. The runners' early demand looks a
// specific way: it is SPREAD OUT. Many different wallets buy in small size,
// no single buy dominates the volume, and the price grinds up steadily
// instead of spiking on one whale. (Offline signal study on the dev window:
// coins whose biggest single buy was <=30% of all buy volume averaged +5.7%
// over the next 200 slots, vs -10% when one buy was 30-60% of volume.)
// So: watch every coin from its CreateEvent, track its price band (low/high
// since creation), the set of distinct buyers, buy-trade count, total buy
// volume and the largest single buy. Buy one 0.03 SOL unit the first time:
//   - at least 4 distinct buyers, at least 5 buy trades
//   - no single buy exceeds 35% of all buy volume (crowd, not a whale)
//   - current price at most +35% above the coin's low since creation
//   - the coin never spiked more than +50% above its low
//   - decided while the coin is at most 600 slots old
//   - only when the per-reply size cap already allows a >= 0.01 SOL buy
//     (so every round trip counts toward the >=0.01 SOL guardrail)
// Then sell everything 200 slots later. No top-ups, no take-profit, no
// stop-loss: the edge is in the entry filter and the short hold (the crowd
// signal's edge decays fast after ~200 slots). Exits are retried until they
// land and take any fill price: a refused/failed sell must never strand a
// position and its slot. Fully deterministic: every decision is a pure
// function of the event stream (no clock, no randomness, no environment
// reads).

import {
  LAMPORTS_PER_SOL,
  runBot,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bot.ts';

// ---- tunable parameters (v1) ----
const UNIT_LAMPORTS = 30_000_000n; // 0.03 SOL per unit (entry + each top-up)
const MIN_CAP_LAMPORTS = 10_000_000n; // 0.01 SOL: every entry buy counts toward the >=0.01 SOL round-trip guardrail
const MAX_AGE_SLOTS = 600; // entry window after creation
const MIN_BUYERS = 4; // distinct wallets that bought
const MIN_BUY_TRADES = 5; // buy trades seen
const RISE_TIGHT_BPS = 3500; // max rise above the coin's low (up to +35%)
const RISE_LOOSE_BPS = 3500; // max rise above the low with broad demand
const MIN_BUYERS_LOOSE = 6; // distinct buyers needed for the loose leg
const MAX_SPIKE_BPS = 5000; // coin must never have spiked >50% above its low
const MAX_WHALE_SHARE_BPS = 3500; // no single buy may exceed 35% of all buy volume
const TOPUP_SLOTS: number[] = []; // no top-ups (single unit, fast exit)
const EXIT_SLOTS = 200; // sell everything this many slots after entry
const MAX_SLIPPAGE_BPS = 1000; // 10%: refuse BUY fills far worse than decision price
const SELL_SLIPPAGE_BPS = 10_000; // exits always execute: a time exit that keeps being refused for slippage strands the position (and its slot) forever, so the sell takes whatever the market is at fill time

interface CoinWatch {
  createdSlot: number;
  lowQ: bigint; // virtual quote reserves at the lowest price seen
  lowT: bigint; // virtual token reserves at the lowest price seen
  highQ: bigint;
  highT: bigint;
  buyers: Set<string>;
  buyTrades: number;
  buyVol: bigint; // total SOL of buys since creation (lamports)
  maxBuy: bigint; // largest single buy since creation (lamports)
  decided: boolean;
}

interface OpenTrade {
  entrySlot: number;
  entryQ: bigint; // virtual quote reserves at entry (price numerator)
  entryT: bigint; // virtual token reserves at entry (price denominator)
  topups: number; // top-ups already attempted
  filled: boolean; // the entry buy's fill has landed (position seen at least once)
}

// price a/b <= (price c/d) * (10000 + bps) / 10000
function priceLEAbove(
  aQ: bigint,
  aT: bigint,
  cQ: bigint,
  cT: bigint,
  bps: number,
): boolean {
  return aQ * cT * 10_000n <= cQ * aT * BigInt(10_000 + bps);
}

const watch = new Map<string, CoinWatch>();
const open = new Map<string, OpenTrade>();

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const slot = state.slot;
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let slotsLeft = caps.max_open_positions - state.committedPositionCount();

    // --- fold this batch's events into the per-coin watch records ---
    const touched = new Set<string>();
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        // Initialise the price band from the CreateEvent's OWN reserves.
        // (Reading state.curves here would give the END-of-batch reserves,
        // after this slot's trades already pumped the price, which would
        // silently disable the rise/spike gates for the fastest coins.)
        const q = BigInt(e.virtual_quote_reserves);
        const t = BigInt(e.virtual_token_reserves);
        if (q > 0n && t > 0n) {
          watch.set(e.mint, {
            createdSlot: e.slot,
            lowQ: q,
            lowT: t,
            highQ: q,
            highT: t,
            buyers: new Set(),
            buyTrades: 0,
            buyVol: 0n,
            maxBuy: 0n,
            decided: false,
          });
        }
        touched.add(e.mint);
      } else if (e.event === 'TradeEvent') {
        const w = watch.get(e.mint);
        if (w !== undefined) {
          const q = BigInt(e.virtual_quote_reserves);
          const t = BigInt(e.virtual_token_reserves);
          if (q > 0n && t > 0n) {
            // new low? price q/t < lowQ/lowT
            if (q * w.lowT < w.lowQ * t) {
              w.lowQ = q;
              w.lowT = t;
            }
            // new high? price q/t > highQ/highT
            if (q * w.highT > w.highQ * t) {
              w.highQ = q;
              w.highT = t;
            }
          }
          if (e.is_buy) {
            w.buyers.add(e.user);
            w.buyTrades += 1;
            const vol = BigInt(e.sol_amount);
            w.buyVol += vol;
            if (vol > w.maxBuy) w.maxBuy = vol;
          }
        }
        touched.add(e.mint);
      } else if (e.event === 'CompleteEvent') {
        watch.delete(e.mint);
        open.delete(e.mint);
      }
    }

    // --- entries: decide on touched, still-undecided fresh coins ---
    for (const mint of touched) {
      if (orders.length >= caps.max_orders_per_batch) break;
      const w = watch.get(mint);
      if (w === undefined || w.decided) continue;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) {
        watch.delete(mint);
        continue;
      }
      if (slot - w.createdSlot > MAX_AGE_SLOTS) {
        watch.delete(mint);
        continue;
      }
      if (w.buyers.size < MIN_BUYERS || w.buyTrades < MIN_BUY_TRADES) continue;
      const cap = state.maxBuyLamports(mint);
      if (cap < MIN_CAP_LAMPORTS) continue;
      // calm: current price within the allowed rise above the coin's low,
      // and the coin never spiked far above its low.
      const curQ = curve.virtual_quote_reserves;
      const curT = curve.virtual_token_reserves;
      if (curQ <= 0n || curT <= 0n) continue;
      // whale guard: the biggest single buy must be a minority of all buy
      // volume — genuine crowd demand, not one wallet moving the price.
      if (w.buyVol <= 0n || w.maxBuy * 10_000n > w.buyVol * BigInt(MAX_WHALE_SHARE_BPS)) continue;
      // spike guard: high price <= low * (1 + MAX_SPIKE_BPS)
      if (!priceLEAbove(w.highQ, w.highT, w.lowQ, w.lowT, MAX_SPIKE_BPS)) continue;
      const broad = w.buyers.size >= MIN_BUYERS_LOOSE;
      const riseOk = broad
        ? priceLEAbove(curQ, curT, w.lowQ, w.lowT, RISE_LOOSE_BPS)
        : priceLEAbove(curQ, curT, w.lowQ, w.lowT, RISE_TIGHT_BPS);
      if (!riseOk) continue;
      if (slotsLeft <= 0) continue;
      const amount = cap < UNIT_LAMPORTS ? cap : UNIT_LAMPORTS;
      if (free < amount + tx) continue;
      const buy: BuyInput = {
        side: 'buy',
        mint,
        quote_lamports: amount,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      };
      orders.push(buy);
      free -= amount + tx;
      slotsLeft -= 1;
      w.decided = true;
      open.set(mint, {
        entrySlot: slot,
        entryQ: curQ,
        entryT: curT,
        topups: 0,
        filled: false,
      });
    }

    // --- manage open positions: top-ups, then time exit ---
    // NOTE: a buy decided on slot s only fills at s+2, so the position is
    // absent for the first batches after entry. Never drop the record while
    // the fill is still in flight: only forget a trade once its position
    // was seen and is now gone (sold, completed or flattened), or when the
    // entry clearly never filled (no position long after the decision).
    for (const [mint, tr] of open) {
      if (orders.length >= caps.max_orders_per_batch) break;
      const holding = state.positions.get(mint);
      if (holding === undefined) {
        if (tr.filled || slot - tr.entrySlot > 1000) open.delete(mint);
        continue;
      }
      tr.filled = true;
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const age = slot - tr.entrySlot;
      if (age >= EXIT_SLOTS) {
        // Time exit, retried until it lands: a sell refused (slippage) or
        // failed (seeded tx failure) must NOT strand the position — a
        // latched "exiting" flag did exactly that in v19, freezing all 5
        // position slots and ending buying for the last ~20% of the window.
        // Only one sell may be in flight per mint at a time.
        let sellPending = false;
        for (const p of state.pending.values()) {
          if (p.order.mint === mint && p.order.side === 'sell') {
            sellPending = true;
            break;
          }
        }
        if (!sellPending) {
          orders.push({
            side: 'sell',
            mint,
            token_amount: holding.token_amount,
            max_slippage_bps: SELL_SLIPPAGE_BPS,
          } as SellInput);
        }
        continue;
      }
      // top-up milestones: +150, +300 slots, only while price is above entry
      if (tr.topups < TOPUP_SLOTS.length && age >= TOPUP_SLOTS[tr.topups]) {
        tr.topups += 1;
        const curQ = curve.virtual_quote_reserves;
        const curT = curve.virtual_token_reserves;
        if (curQ <= 0n || curT <= 0n) continue;
        // price above entry? curQ/curT > entryQ/entryT
        if (curQ * tr.entryT <= tr.entryQ * curT) continue;
        // no second buy while one is still in flight on this mint
        let pendingBuy = false;
        for (const p of state.pending.values()) {
          if (p.order.mint === mint && p.order.side === 'buy') {
            pendingBuy = true;
            break;
          }
        }
        if (pendingBuy) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < MIN_CAP_LAMPORTS) continue;
        const amount = cap < UNIT_LAMPORTS ? cap : UNIT_LAMPORTS;
        if (free < amount + tx) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: amount,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        } as BuyInput);
        free -= amount + tx;
      }
    }

    // --- prune stale watches: coins long past the entry window ---
    if (watch.size > 4000) {
      for (const [mint, w] of watch) {
        if (slot - w.createdSlot > MAX_AGE_SLOTS && !open.has(mint)) {
          watch.delete(mint);
        }
      }
    }

    return orders;
  },
});
