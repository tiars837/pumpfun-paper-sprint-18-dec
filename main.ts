// Pump.fun 6H paper sprint bot (Dec 16 window).
//
// Idea: most new pump.fun coins die within minutes; the few that run do it
// early, while the curve is still cheap. So this bot only buys coins in
// their first ~100 slots, only when several distinct wallets have already
// bought and the price has barely moved from creation, and it gets out
// fast: a hard stop, a trailing stop once a coin is up, and a time exit
// for anything that never moved. A pace guard loosens the entry rules
// with minimum-size buys whenever round trips fall behind the pace the
// 20-coin guardrail needs over a 6-hour final window (~100k slots).
//
// Deterministic: every decision comes from the hello/batch/orders/slot
// state the harness sends. No clock, no randomness, no environment.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// Entry (strict lane).
const STRICT_AGE_SLOTS = 150;
const STRICT_RISE = 1.12; // price at most +12% over creation
const STRICT_BUYERS = 8;
// Entry (pace filler lane, minimum size only).
const LOOSE_AGE_SLOTS = 250;
const LOOSE_RISE = 1.10;
const LOOSE_BUYERS = 4;
// Sizing.
const MAX_BUY_SOL = 0.02;
const MIN_BUY_SOL = 0.0105; // guardrail round trip is >= 0.01 SOL
const FILLER_SOL = 0.0101;
// Exits.
const STOP_RATIO = 0.97; // sell when proceeds would be <= 97% of cost
const TRAIL_ARM = 1.10; // arm the trailing stop at +10%
const TRAIL_KEEP = 0.92; // then sell at 92% of the peak value
const TIME_EXIT_SLOTS = 1800; // flat exit if it never armed
// Pace: one round trip per 4200 slots keeps ~24 in a 6h final.
const PACE_SLOTS = 3600;

interface CoinWatch {
  createdSlot: number;
  creator: string;
  createPrice: number; // virtual SOL per token at creation (scaled)
  buyers: Set<string>;
  creatorSold: boolean;
  lastWasBuy: boolean;
  bought: boolean;
}

interface Holding {
  entrySlot: number;
  peakRatio: number;
  armed: boolean;
  selling: boolean;
}

const watch = new Map<string, CoinWatch>();
const holdings = new Map<string, Holding>();
let firstSlot = -1;
let roundTrips = 0;
const countedTrips = new Set<string>();

function priceOf(vSol: bigint, vTok: bigint): number {
  if (vTok === 0n) return 0;
  return Number(vSol) / Number(vTok);
}

// What selling `tokens` would return right now, fees ignored (the ratios
// below compare against cost which includes fees, so this is slightly
// optimistic; the stop/trailing thresholds have room for that).
function sellValue(state: BotState, mint: string, tokens: bigint): number {
  const curve = state.curves.get(mint);
  if (!curve || tokens === 0n) return 0;
  const vSol = Number(curve.virtual_quote_reserves);
  const vTok = Number(curve.virtual_token_reserves);
  const t = Number(tokens);
  if (vTok <= 0) return 0;
  return (vSol * t) / (vTok + t);
}

function observe(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      watch.set(e.mint, {
        createdSlot: e.slot,
        creator: e.creator,
        createPrice: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        buyers: new Set(),
        creatorSold: false,
        lastWasBuy: false,
        bought: false,
      });
    } else if (e.event === 'TradeEvent') {
      const w = watch.get(e.mint);
      if (!w) continue;
      if (e.is_buy) w.buyers.add(e.user);
      if (!e.is_buy && e.user === w.creator) w.creatorSold = true;
      w.lastWasBuy = e.is_buy;
    }
  }
  for (const f of batch.fills) {
    if (f.status === 'filled' && f.side === 'sell' && !countedTrips.has(f.mint)) {
      countedTrips.add(f.mint);
      roundTrips += 1;
    }
    if (f.side === 'sell') {
      const h = holdings.get(f.mint);
      if (h) h.selling = false;
    }
  }
}

function exits(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, pos] of state.positions) {
    let h = holdings.get(mint);
    if (!h) {
      h = { entrySlot: batch.slot, peakRatio: 1, armed: false, selling: false };
      holdings.set(mint, h);
    }
    if (h.selling) continue;
    const cost = Number(pos.cost_lamports);
    if (cost <= 0) continue;
    const ratio = sellValue(state, mint, pos.token_amount) / cost;
    if (ratio > h.peakRatio) h.peakRatio = ratio;
    if (h.peakRatio >= TRAIL_ARM) h.armed = true;
    const age = batch.slot - h.entrySlot;
    const stop = ratio <= STOP_RATIO;
    const trail = h.armed && ratio <= h.peakRatio * TRAIL_KEEP;
    const stale = !h.armed && age >= TIME_EXIT_SLOTS;
    if (stop || trail || stale) {
      h.selling = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: pos.token_amount,
        max_slippage_bps: 5000,
      });
    }
  }
  // Forget holdings that are gone.
  for (const mint of [...holdings.keys()]) {
    if (!state.positions.has(mint)) holdings.delete(mint);
  }
  return orders;
}

function entries(state: BotState, batch: Batch, slotsUsed: number): OrderInput[] {
  const orders: OrderInput[] = [];
  const maxPositions = state.hello.caps.max_open_positions;
  let committed = state.committedPositionCount() - slotsUsed;
  if (committed >= maxPositions) return orders;
  const elapsed = firstSlot < 0 ? 0 : batch.slot - firstSlot;
  // Behind pace once the first pace window has passed with too few trips.
  const behindPace = roundTrips * PACE_SLOTS < elapsed;
  let freeCash = Number(state.freeCashLamports());

  // Youngest first: the strict lane wants coins as new as possible.
  const candidates = [...watch.entries()]
    .filter(([, w]) => !w.bought && batch.slot - w.createdSlot <= LOOSE_AGE_SLOTS)
    .sort((a, b) => b[1].createdSlot - a[1].createdSlot);

  for (const [mint, w] of candidates) {
    if (committed >= maxPositions) break;
    if (state.positions.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete || w.createPrice <= 0) continue;
    const age = batch.slot - w.createdSlot;
    const rise = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) / w.createPrice;
    const strict =
      age <= STRICT_AGE_SLOTS &&
      rise <= STRICT_RISE &&
      w.buyers.size >= STRICT_BUYERS &&
      !w.creatorSold &&
      w.lastWasBuy;
    const loose =
      behindPace &&
      age <= LOOSE_AGE_SLOTS &&
      rise <= LOOSE_RISE &&
      w.buyers.size >= LOOSE_BUYERS &&
      !w.creatorSold;
    if (!strict && !loose) continue;
    const capSol = Number(state.maxBuyLamports(mint)) / SOL;
    let sizeSol = strict ? Math.min(capSol * 0.95, MAX_BUY_SOL) : Math.min(capSol * 0.95, FILLER_SOL);
    // The strict lane must clear the guardrail size with room; the filler
    // lane buys the guardrail minimum itself (0.0101 > 0.01 round trip).
    if (sizeSol < (strict ? MIN_BUY_SOL : 0.01005)) continue;
    if (sizeSol * SOL > freeCash) continue;
    w.bought = true;
    committed += 1;
    freeCash -= sizeSol * SOL;
    orders.push({
      side: 'buy',
      mint,
      quote_lamports: BigInt(Math.floor(sizeSol * SOL)),
      max_slippage_bps: 1000,
    });
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    if (firstSlot < 0) firstSlot = batch.slot;
    observe(batch);
    const sellOrders = exits(state, batch);
    const buyOrders = entries(state, batch, sellOrders.length);
    return [...sellOrders, ...buyOrders].slice(0, state.hello.caps.max_orders_per_batch);
  },
});
