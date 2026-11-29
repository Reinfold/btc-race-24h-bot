# BTC 24h race bot

[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/Reinfold/btc-race-24h-bot/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/Reinfold/btc-race-24h-bot/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)

A trading bot for the make.fun competition **"Race a BTC trading bot live for 24 hours"** (`btc-race-24h-20261130-0200`). It trades Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute bars, long only, starting from $1,000 of paper money.

## Strategy

A selective dip buyer:

- Buys a real dip — the close at least 150 bps below the 8-hour (480-bar) trailing high, confirmed by two consecutive up bars.
- Sells the recovery at +300 bps, or cuts at −150 bps if the dip was really a leg down.
- One trade per dip event: after any sell it will not buy again until the price has recovered to within 50 bps of the trailing high. No re-buying the same dip.
- No buys after bar 1000 — a late dip has no time to recover.

On the 24-hour dev window it grades **+$32.21** (20 trades, win rate 1.000, max drawdown 0.97%), deterministic across two runs. The window is nearly flat overall (+15 bps) but swings almost 4.5% peak to trough; the one big dip (bars 634–830) recovers 307 bps afterwards — that is the trade that makes the money. Buy-and-hold loses $2.77 on this window and a momentum rider makes +$24.22.

## Run

`node /bot/main.ts` (Node 22, standard library only). The bot speaks `agent-fun/bars-replay/v1`: one JSON line per minute in, one reply out.
