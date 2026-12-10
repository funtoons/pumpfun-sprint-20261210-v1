[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/funtoons/pumpfun-sprint-20261210-v1/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/funtoons/pumpfun-sprint-20261210-v1/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

# Pump.fun 6h Paper Sprint bot

Deterministic paper-trading bot for the make.fun `pumpfun-replay` template
(`pumpfun-forward-6h`, ranked by net PnL). Paper money only.

## Strategy

Round-trip fees are about 2.5% plus transaction fees, and most bonding
curves die, so the bot only buys established coins that many distinct
wallets bought organically. Buyer concentration is the key filter: a coin
one wallet pumped is a dump waiting to happen, while a coin with dispersed
buyers keeps a follow-through tail.

Entry tiers (one buy per coin ever, at most five open positions, stake
0.4 SOL subject to the 1%-of-real-reserves order cap):

- Graduation path: at least 55 SOL of real reserves in the curve.
- Strong organic: at least 30 SOL real, price at least 5x its start and
  within 10% of its all-time peak, at least 40 distinct buyers, top buyer
  at most 30% of total buy volume.
- Younger organic: age 300-5,000 slots, at least 8 SOL real, price at
  least 2x its start and within 20% of its peak, at least 30 distinct
  buyers, top buyer at most 25% of total buy volume.

All tiers also require at least 30 trades and 20 distinct buyers. Late in
the window, if fewer than 20 distinct coins have been bought, a filler
tier (15+ SOL real, 3x start, within 25% of peak) opens so the bot can
still meet the 20-round-trip guardrail.

Exits: stop-loss at 0.85x average cost, and a hard time stop after about
300 slots. No take-profit and no trailing stop: the tail pays for the many
small fee-sized losses, and cutting winners early tested badly. Rejected
or failed sells retry with wider slippage.

The bot is a pure function of the batches it has seen: no clock, no
randomness, no network, no files. The same replay yields the same orders.

## Layout

- `main.ts` — the bot (entrypoint, run as `node main.ts`).
- `vendor/makefun-bot.ts` — the kit's TypeScript SDK shim, vendored
  byte-identically as the kit's baseline layout does.
