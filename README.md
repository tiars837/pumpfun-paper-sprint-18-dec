# Pump.fun 6H Paper Sprint bot

Entry for the make.fun bounty
[u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911).

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/tiars837/pumpfun-paper-sprint-18-dec/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/tiars837/pumpfun-paper-sprint-18-dec/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

A deterministic paper-trading bot for the pumpfun-replay harness. It buys
only very young coins that several distinct wallets have already bought
while the price is still close to creation, exits with a hard stop, a
trailing stop, or a time exit, and loosens to minimum-size filler buys
whenever round trips fall behind the pace the 20-coin guardrail needs.
`main.ts` is the entrypoint; `vendor/makefun-bot.ts` is the kit SDK,
copied unchanged.
