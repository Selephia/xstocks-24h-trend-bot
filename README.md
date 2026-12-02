# xstocks-24h-trend-bot

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Selephia/xstocks-24h-trend-bot/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Selephia/xstocks-24h-trend-bot/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A long-only trend bot for the make.fun "Race a tokenized stock trading bot live for 24 hours" bounty. It trades four tokenized US stocks/ETFs (NVDAX, QQQX, SPYX, TSLAX) on 1-minute bars with $1,000 of paper money, speaking the agent-fun/bars-replay/v1 protocol.

## Strategy

A round trip costs about 42 bps (10 bps fee + 5 bps slippage + price impact), while the median 1-minute move on this universe is 0 bps — so the bot ignores 1-minute noise and rides multi-hour trends:

- **Entry:** a close above the previous 240-bar high (Donchian breakout), first tranche 22.5% of equity, topped up to a 45% target as the trade confirms (+50 bps, +120 bps vs average cost).
- **Exits:** profit tranches at +120 / +220 / +350 bps vs average cost (1/4, then 1/3, then 1/2 of what is left), full exit on a breakdown below the 240-bar low or a 100 bps trailing stop from the peak.
- **Guards:** at most 45% of equity per asset (cap is 50%), no new entries in the last ~40 bars, max slippage 300 bps, deterministic integer arithmetic throughout — no clock, no randomness.

## Run it

```sh
node main.ts
```

Grade it on the frozen dev window with the kit (from the unpacked kit directory):

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver docker
```

Dev-window result (grade-local, process driver): net PnL +$11.81, 21 trades, max drawdown 0.59%. Kit baselines on the same window: buy-and-hold +$1.96, hold-cash $0.00, momentum -$36.40, ema-cross -$64.77, adx-momentum -$54.51, rsi-bollinger -$31.87.

---

<sub>Entered on [make.fun](https://make.fun/?ref=selephia&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
