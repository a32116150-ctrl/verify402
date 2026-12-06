---
name: verify402-safe-trade
description: "Use when an agent is asked to buy, swap into or ape into a crypto token, or runs a trading loop. One playbook from \"here is a token\" to \"trade done and monitored\": free token verdict, sellability at your size, fair quote and best route, a free pre-signing check of the approval and swap, then optional monitoring. Uses verify402's free checks first and its paid ones ($0.02-$0.50) only when the answer changes the decision. Never signs or trades for you."
license: Apache-2.0
---

# Safe trade playbook (verify402)

## What this does

Strings the verify402 checks into one order, so an agent trading on a user's
behalf doesn't skip a step or overpay for checks. Each step says when to stop.

**The one rule:** stop at the first hard red flag. More checks never turn an
AVOID into a buy.

## The playbook

| Step | Question | Check | Cost | Stop if |
|---|---|---|---|---|
| 1 | Is this token a scam? | `GET /token/verdict/{chain}/{address}` (`verify402-token-check`) | free | AVOID |
| 2 | Can I exit at my size? | `POST /safety` (`verify402-sellability-check`), EVM only | $0.02 | round trip over 15%, or phantom price |
| 3 | Is my quote fair, what's the best route? | `POST /quotecheck` or `/route` (`verify402-swap-check`) | $0.03-0.05 | `too_good_to_be_true` |
| 4 | How much should I trade? | `POST /depth` (`verify402-swap-check`) | $0.05 | your size above `capacityUsd` → trade smaller |
| 5 | Is the approval safe? | `POST /preflight` kind `transaction` (`verify402-approval-check`) | free | BLOCK |
| 6 | Is the swap transaction safe? | `POST /preflight` with the exact swap tx | free | BLOCK |
| 7 | Will I hear if it changes? | `POST /watch` (`verify402-contract-watch`), only if holding for weeks | $0.50 | — |

Base URL for all: `https://vex402.online`.

**Shortcuts:**
- Small trade (under ~$100) of a token with a CAUTION or TRUST verdict: steps
  1, 5 and 6 are enough. All free.
- Large trade: step 1, then `POST /assure` ($0.10) for steps 2-4 in one
  record, then steps 5 and 6.
- Non-EVM chain (Solana, Sui, TON, Tron, Starknet, Aptos…): step 1, and the
  $0.25 full report if the reasons matter. Steps 2-7 are EVM only.

## Budget and payment

- Set a check budget per trade, for example 1% of the trade, max $0.25.
  Skip paid steps that don't fit.
- Paid checks use x402 (USDC on Base or Solana) or a stablecoin transfer on 8
  chains. Follow `verify402-x402-pay-safely`: cap per payment, payee checked
  against https://vex402.online/.well-known/paycheck.json, one payment per
  call.
- You are charged only for a `200` answer.

## How to talk about the result

- Never say "safe", "guaranteed" or "it won't rug". Say what was checked, at
  which block or date, and what was not checked.
- CAUTION is the normal answer for new memecoins. Give the reasons and let the
  user decide the size.
- Quote results as of their block. Re-check before the next trade.

## Trade summary template

```text
<SYMBOL> on <chain>: <TRUST|CAUTION|AVOID> (score <s>, verify402 <date>)
Exit at $<size>: round trip <x%> · Quote: <fair|overpaying|n/a> · Best route: <venue>
Approval: <bounded amount> to <spender> — preflight <PASS|CAUTION|BLOCK>
Swap tx: preflight <verdict> · Watch: <id | none>
Checks cost: $<total> · Not checked: <key gaps>
Decision: <trade $X | trade smaller | don't trade>
```

## Related skills

`verify402-token-check` · `verify402-sellability-check` ·
`verify402-swap-check` · `verify402-approval-check` ·
`verify402-preflight` · `verify402-contract-watch` ·
`verify402-arbitrage-check` · `verify402-x402-pay-safely`
