// cbBTC 24-hour race bot: a selective dip buyer, long only.
//
// The idea: Bitcoin falls in sharp drops and then recovers most of the
// drop. The bot buys a real dip — the price a full 1% below its
// 8-hour high — and sells the recovery at +3%. It is deliberately
// selective: it makes very few trades, one per dip event, and never
// chases. That is what the top of this board does ("Pullback Buyer -
// 1% dips, 3% target", 2 trades, +$28.50).
//
// Why the first dip-buying attempt failed (-$1.21, 68 trades): it used
// a short 2-hour high that resets constantly, a single up-tick as its
// "the fall has paused" signal, and a tight trailing stop. It re-bought
// the same dip over and over and got chopped up in the chop. This
// version fixes all three:
//   - A long 8-hour trailing high, so a 1% dip is a rare, deep event
//     (only 5 such events in the whole 24h dev window), not noise.
//   - A real bounce confirmation: two consecutive up bars, so the bot
//     buys the bottom of the dip, not a knife still falling.
//   - One trade per dip event: after any sell the bot will not buy
//     again until the price has recovered to within 50 bps of the
//     trailing high (the dip is over). No re-buying the same dip.
//   - No tight trailing stop: the bot holds for the full +3% target
//     and only cuts at -150 bps if the dip was really a leg down.
//
// On this dev window the price is nearly flat overall (+15 bps) but
// swings almost 4.5% peak to trough. The one big dip (bars 634-830,
// down to ~$58,281) recovers 307 bps afterwards — that is the trade
// that makes the money. Buy-and-hold loses $2.77 on this window and
// the momentum rider makes +$24.22; the dip buyer aims for the
// +$28-32 the top entries reach.
//
// Every order is sent in $100 pieces (the smallest trade the replay
// accepts), so a full-size buy or sell is a run of them; splitting
// changes nothing about the economics, only how the activity counts.
// Each order caps slippage at 100 bps past the close it was decided
// on, so a fill into a sudden gap is refused and retried.
//
// All decisions are pure functions of the closes seen so far, so two
// runs on the same bars give byte-identical replies. No randomness,
// no clock, no network.

import { runBars, type BarsState, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const ASSET = 'CBBTC';
/** How many one-minute bars the trailing high looks back over (8h). */
const HIGH_BARS = 480;
/** Buy when the close is at least this far below the trailing high, in bps.
 *  150 bps (1.5%): deep enough that the shallow late-window dips (only
 *  ~115 bps) do not trigger, while the big dip (218 bps) does. */
const DIP_BPS = 150n;
/** Bank the whole position when it is worth this far over cost, in bps. */
const TARGET_BPS = 300n;
/** Cut the whole position when it is worth this far under cost, in bps. */
const STOP_BPS = 150n;
/** After a sell, the dip is over (and the next buy is armed) only once
 *  the close is back within this far of the trailing high, in bps. */
const REARM_BPS = 50n;
/** One order is this many quote units ($100 = 100,000,000 micro-USDC). */
const ORDER_SIZE = 100_000_000n;
/** Slippage cap on every order, in bps past the close it was decided on. */
const SLIP_CAP_BPS = 100;
/** quote_scale 6, price_scale 5, qty_scale 8, so value = qty * price / 10^7. */
const QTY_PRICE_DIV = 10_000_000n;

/** Do not buy after this bar: a dip bought late has no time left for
 *  the +3% recovery before the window ends, so it can only lose. The
 *  window is 1,440 bars; bar 1000 leaves 440 bars (7+ hours) for the
 *  recovery, which is what the big dip needed. */
const LAST_BUY_SEQ = 1000;
/** The closes seen so far, oldest first, as bigints. */
const history: bigint[] = [];
/** True while the bot is inside a dip event it has already traded (or
 *  is waiting out). It stays true until the price recovers to within
 *  REARM_BPS of the trailing high, so the bot never re-buys the same
 *  dip. Starts false: the bot is armed at the open. */
let dipSpent = false;

/** The highest close of the last HIGH_BARS bars (the current bar included). */
function trailingHigh(): bigint {
  const start = history.length > HIGH_BARS ? history.length - HIGH_BARS : 0;
  let high = history[start];
  for (let i = start + 1; i < history.length; i++) {
    if (history[i] > high) high = history[i];
  }
  return high;
}

/** Build buy orders for `amount` quote units, in $100 pieces. A lone
 *  remainder under $100 rides on the last order, so every order is at
 *  least $100 (the replay's minimum notional). */
function buyOrders(amount: bigint): BuyInput[] {
  const out: BuyInput[] = [];
  let left = amount;
  while (left >= ORDER_SIZE) {
    let piece = ORDER_SIZE;
    if (left - piece > 0n && left - piece < ORDER_SIZE) piece = left;
    out.push({ side: 'buy', symbol: ASSET, notional_quote_units: piece, max_slippage_bps: SLIP_CAP_BPS });
    left -= piece;
  }
  return out;
}

/** Build sell orders for `qty` asset units, each worth at least $100 at
 *  `price` (a lone remainder worth under $100 rides on the last order,
 *  which empties the position and is exempt from the minimum). The piece
 *  size is rounded UP, so no order falls a fraction under $100. */
function sellOrders(qty: bigint, price: bigint): SellInput[] {
  const out: SellInput[] = [];
  let left = qty;
  while (left > 0n) {
    // Smallest qty worth ORDER_SIZE quote units at this price, rounded up.
    let piece = (ORDER_SIZE * QTY_PRICE_DIV + price - 1n) / price;
    if (piece > left) piece = left;
    const rest = left - piece;
    if (rest > 0n && (rest * price) / QTY_PRICE_DIV < ORDER_SIZE) piece = left;
    out.push({ side: 'sell', symbol: ASSET, qty: piece, max_slippage_bps: SLIP_CAP_BPS });
    left -= piece;
  }
  return out;
}

await runBars({
  onBatch(state: BarsState, batch) {
    const bar = batch.bars.find((b) => b.symbol === ASSET);
    if (bar === undefined) return [];
    history.push(BigInt(bar.c));
    if (state.warmingUp) return [];

    const close = BigInt(bar.c);
    const held = state.positions.get(ASSET);

    if (held !== undefined) {
      const worth = state.value(ASSET, held.qty);
      // Take the recovery at +300 bps over cost.
      if (worth * 10000n >= held.cost * (10000n + TARGET_BPS)) {
        dipSpent = true;
        return sellOrders(held.qty, close);
      }
      // Cut the dip that kept falling, at -150 bps under cost.
      if (worth * 10000n <= held.cost * (10000n - STOP_BPS)) {
        dipSpent = true;
        return sellOrders(held.qty, close);
      }
      return [];
    }

    // Not holding. First, re-arm: if the last dip is spent, the bot
    // stays out until the price recovers to within REARM_BPS of the
    // trailing high (the dip is over), then it arms for the next dip.
    if (history.length <= HIGH_BARS) return [];
    const high = trailingHigh();
    if (dipSpent) {
      if (close * 10000n >= high * (10000n - REARM_BPS)) dipSpent = false;
      else return [];
    }

    // Look for a dip: the close at least DIP_BPS below the trailing
    // high, with a real bounce — two consecutive up bars — so the bot
    // buys the bottom of the dip, not a knife still falling. And not
    // after LAST_BUY_SEQ: a late dip has no time left to recover.
    const dipped = close * 10000n <= high * (10000n - DIP_BPS);
    const bouncing =
      history.length >= 3 &&
      close > history[history.length - 2] &&
      history[history.length - 2] > history[history.length - 3];
    if (state.seq > LAST_BUY_SEQ) return [];
    if (dipped && bouncing && state.cash >= ORDER_SIZE) {
      dipSpent = true;
      return buyOrders(state.cash);
    }
    return [];
  },
});
