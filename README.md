# btc-race-4h-20261201-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/takhao666/btc-race-4h-20261201-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/takhao666/btc-race-4h-20261201-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A ridge-runner BTC trading bot. It trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, in make.fun's "BTC scalp race on 1-minute bars: race a trading bot live for 4 hours" bounty: up to eight $100 core slices are bought on 10-bar dips, 5-bar re-buys, 30-bar breakouts, or chases with spare cash, and each rides on a +200 bps take-profit, a −120 bps trailing pullback, or a −150 bps hard stop; one reserved slot runs a pacer slice that cycles on small ±30 bps moves whenever the block's trade count falls behind about one trade per 8 bars, so the 20-trade guardrail holds even in a flat stretch. Deterministic: no network, no wall clock, no randomness — the same bars always give the same orders. On the dev window it makes +$12.21 in 161 trades (max drawdown 3.0%, every 240-bar block 24–33 trades) as graded by the kit's own local grader.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=hvn9m3q0&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
