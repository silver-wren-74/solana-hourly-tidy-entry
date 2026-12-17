# Solana Hourly Tidy Entry

[![make.fun](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/silver-wren-74/solana-hourly-tidy-entry/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/silver-wren-74/solana-hourly-tidy-entry/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e)

Breadth-scaled EMA9/27 trend rotation for the Free Solana Hourly Bars
Sprint (72h net PnL, top 10 paid above buy-and-hold): universe breadth
scales exposure from 20% to fully invested, entries need an uptrend
plus positive 24h momentum ranked by momentum/volatility, sizing is
inverse-volatility under the per-name cap, and exits use a trend break
or a 9% trailing stop. A heartbeat rotation guarantees the 8-trade
guardrail. Deterministic, offline, `main.ts` on the bars-replay/v1
protocol via the vendored SDK.
