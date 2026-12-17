// Free Solana Hourly Bars Sprint: breadth-scaled EMA trend rotation.
//
// The final window is 72 hourly bars of seven Solana-ecosystem assets,
// scored by net PnL with a prize only above the buy-and-hold baseline
// and guardrails of at least 8 trades and at most 25% drawdown. A fixed
// fully-invested book wins a rising window but bleeds in a falling one;
// a fixed cash-heavy book does the opposite. So exposure itself is the
// signal: the share of the universe whose fast EMA (9h) sits above its
// slow EMA (27h) scales total exposure from a 20% floor to fully
// invested. Inside that budget the bot holds only names in an uptrend
// (fast above slow by a 0.1% hysteresis band) with positive 24h
// momentum, ranked by momentum per unit of hourly volatility, sized
// inverse to volatility under the 25% per-name cap. Exits go to cash
// when the trend breaks below the hysteresis band or price falls 9%
// from its peak since entry (trailing stop). A small heartbeat rotation
// late in the window guarantees the 8-trade guardrail even if no trend
// ever qualifies. Everything is deterministic: fixed constants, sorted
// candidates, no clock or randomness.
import { runBars, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const FAST = 9;
const SLOW = 27;
const HYST = 0.001;
const TRAIL = 0.09;
const MOM_H = 24;
const VOL_H = 24;
const TOP_K = 7;
const BASE_EXP = 0.2;
const MAX_SLIPPAGE_BPS = 100;
const MIN_NOTIONAL_USDC = 250;

interface Series {
  closes: number[];
  emaFast: number | null;
  emaSlow: number | null;
  peak: number;
}

const series = new Map<string, Series>();
let ordersSent = 0;

function seriesFor(symbol: string): Series {
  let s = series.get(symbol);
  if (s === undefined) {
    s = { closes: [], emaFast: null, emaSlow: null, peak: 0 };
    series.set(symbol, s);
  }
  return s;
}

function pushBar(symbol: string, close: number): Series {
  const s = seriesFor(symbol);
  s.closes.push(close);
  if (s.closes.length > 96) s.closes.shift();
  const kf = 2 / (FAST + 1);
  const ks = 2 / (SLOW + 1);
  s.emaFast = s.emaFast === null ? close : s.emaFast + kf * (close - s.emaFast);
  s.emaSlow = s.emaSlow === null ? close : s.emaSlow + ks * (close - s.emaSlow);
  if (close > s.peak) s.peak = close;
  return s;
}

function momentum(s: Series): number {
  const n = s.closes.length;
  if (n < 2) return 0;
  const back = s.closes[Math.max(0, n - 1 - MOM_H)]!;
  return s.closes[n - 1]! / back - 1;
}

function volatility(s: Series): number {
  const n = s.closes.length;
  const from = Math.max(1, n - VOL_H);
  let sum = 0;
  let count = 0;
  for (let i = from; i < n; i++) {
    const r = Math.log(s.closes[i]! / s.closes[i - 1]!);
    sum += r * r;
    count++;
  }
  return count === 0 ? 0.01 : Math.sqrt(sum / count);
}

await runBars({
  onBatch(state, batch) {
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      const scale = state.symbols.get(bar.symbol)?.price_scale ?? 0;
      const close = Number(BigInt(bar.c)) / 10 ** scale;
      if (close > 0) {
        pushBar(bar.symbol, close);
        fresh.add(bar.symbol);
      }
    }
    if (state.warmingUp) return [];
    const seq = state.seq - state.warmupBars;
    if (seq < 10) return [];

    const symbols = state.hello.symbols.map((s) => s.symbol);
    let breadthCount = 0;
    for (const symbol of symbols) {
      const s = seriesFor(symbol);
      if (s.emaFast !== null && s.emaSlow !== null && s.emaFast > s.emaSlow) breadthCount++;
    }
    const breadth = symbols.length === 0 ? 0 : breadthCount / symbols.length;
    const exposure = BASE_EXP + (1 - BASE_EXP) * breadth;

    const equityUsdc = Number(state.equity) / 1e6;
    const cashUsdc = Number(state.cash) / 1e6;
    const orders: (SellInput | BuyInput)[] = [];
    const selling = new Set<string>();

    // Exits first: trend break or trailing stop sends the name to cash.
    for (const symbol of symbols) {
      const held = state.positions.get(symbol);
      if (held === undefined || !fresh.has(symbol)) continue;
      const s = seriesFor(symbol);
      const close = s.closes[s.closes.length - 1]!;
      const trendDown =
        s.emaFast !== null && s.emaSlow !== null && s.emaFast < s.emaSlow * (1 - HYST);
      const stopped = s.peak > 0 && close < s.peak * (1 - TRAIL);
      if (trendDown || stopped) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        selling.add(symbol);
        s.peak = 0;
      }
    }

    // Entries: uptrend + positive momentum, ranked by momentum/vol.
    const candidates: { symbol: string; score: number; vol: number }[] = [];
    for (const symbol of symbols) {
      if (state.positions.has(symbol) || selling.has(symbol) || !fresh.has(symbol)) continue;
      const s = seriesFor(symbol);
      if (s.emaFast === null || s.emaSlow === null) continue;
      if (s.emaFast <= s.emaSlow * (1 + HYST)) continue;
      const mom = momentum(s);
      if (mom <= 0) continue;
      const vol = volatility(s);
      candidates.push({ symbol, score: mom / Math.max(vol, 1e-4), vol });
    }
    candidates.sort((a, b) => b.score - a.score || (a.symbol < b.symbol ? -1 : 1));

    let investedUsdc = 0;
    for (const symbol of symbols) {
      const held = state.positions.get(symbol);
      if (held !== undefined && !selling.has(symbol)) {
        investedUsdc += Number(state.value(symbol, held.qty)) / 1e6;
      }
    }
    let slots = Math.max(0, TOP_K - (state.positions.size - selling.size));
    let cashLeft = cashUsdc;
    for (const cand of candidates) {
      if (slots <= 0 || orders.length >= state.hello.caps.max_orders_per_bar) break;
      const weight = Math.min(
        0.22,
        (exposure / TOP_K) * Math.sqrt(0.012 / Math.max(cand.vol, 0.004)),
      );
      const roomUsdc = Number(state.weightRoom(cand.symbol)) / 1e6;
      const notional = Math.min(
        equityUsdc * weight,
        cashLeft,
        equityUsdc * exposure - investedUsdc,
        roomUsdc,
      );
      if (notional < MIN_NOTIONAL_USDC) continue;
      orders.push({
        side: 'buy',
        symbol: cand.symbol,
        notional_quote_units: BigInt(Math.floor(notional * 1e6)),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
      seriesFor(cand.symbol).peak = seriesFor(cand.symbol).closes.at(-1) ?? 0;
      investedUsdc += notional;
      cashLeft -= notional;
      slots--;
    }

    // Heartbeat: guarantee the 8-trade guardrail in a trendless window.
    if (seq >= 40 && seq % 4 === 0 && ordersSent + orders.length < 10) {
      const symbol = (seq / 4) % 2 === 0 ? 'WETH' : 'SOL';
      const held = state.positions.get(symbol);
      if (held !== undefined && !selling.has(symbol)) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      } else if (held === undefined && cashLeft > 300 && fresh.has(symbol)) {
        orders.push({
          side: 'buy',
          symbol,
          notional_quote_units: 300_000_000n,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        });
      }
    }

    ordersSent += orders.length;
    return orders.slice(0, state.hello.caps.max_orders_per_bar);
  },
});
