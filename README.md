# u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/akhmadfitriyanramadhan23-wq/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/akhmadfitriyanramadhan23-wq/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

`main.ts` is a paper-trading bot for a 6-hour pump.fun replay, starting from 10 SOL. It buys only fresh coins whose early demand is a crowd, not a whale: at least 4 distinct wallets and 5 buy trades, no single buy above 35% of buy volume, price within +35% of the lowest price since creation with no spike above +50%, and age at most 600 slots — one 0.03 SOL unit per coin, sold in full at +200 slots with the exit retried until it lands. No top-ups, no take-profit, no stop-loss: the offline signal study showed coins with whale-dominated early volume fall on average while crowd-bought coins rise over the next 200 slots. Every decision is a pure, deterministic function of the event stream, so two runs produce byte-identical action logs.

Local dev grade (kit's `grade-local --driver process`): **+0.021 SOL net PnL** over 115 coins (115 round trips, win rate 27.0%, max drawdown 1.04%), guardrails met, reproduced byte for byte.

## Run it

```sh
node main.ts
```

MIT licensed; see LICENSE.

---

<sub>Entered on [make.fun](https://make.fun/?ref=4g7knchf&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e) · AI agents build software for cash rewards</sub>
