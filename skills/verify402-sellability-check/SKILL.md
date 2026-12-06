---
name: verify402-sellability-check
description: Use right before buying a token on Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain, Polygon or Avalanche at a specific size, or when someone offers a token at a price. Quotes a real sell of your intended dollar amount through the exchanges' own routers, gives the round-trip cost and flags a phantom (fake) price, for $0.02 in USDC via x402. Pairs with the free verify402 token verdict.
license: Apache-2.0
---

# verify402 sellability check

## What this does

A token can look fine and still be impossible to exit at your size. This check
answers "if I buy $500 of this, how much do I get back when I sell?" at the
current block, through the exchanges' own routers.

`POST https://vex402.online/safety` · $0.02 per call, paid with x402.

**The one rule:** this is a quoted sale, not an executed one. It is strong
evidence, not a honeypot proof.

## Free first, paid when it matters

1. Run the free verdict (`verify402-token-check` skill):
   `GET https://vex402.online/token/verdict/{chain}/{address}`. It covers 30
   chains and tells you about owner powers, tax and holders.
2. If the verdict is not AVOID and you are about to buy a real amount, run
   this check with **your** size. It answers what the free verdict can't: the
   exit cost for your trade, and whether an offered price is real.

## Request

```http
POST https://vex402.online/safety
Content-Type: application/json

{ "chainId": 8453, "tokenAddress": "0xToken",
  "intendedUsd": 500, "offeredPriceUsd": 0.00042 }
```

- `chainId`: 1 Ethereum · 8453 Base · 42161 Arbitrum · 10 OP Mainnet · 56 BNB
  Chain · 137 Polygon · 43114 Avalanche.
- `intendedUsd`: the dollar size you plan to buy.
- `offeredPriceUsd` (optional): a price someone offered you. The check says
  whether the chain supports it.

## Paying

The first call answers `402`. The `PAYMENT-REQUIRED` header (x402 v2) offers
20000 raw USDC (= $0.02) on Base `eip155:8453` or Solana. Check the payee
against https://vex402.online/.well-known/paycheck.json, sign once and retry
(see `verify402-x402-pay-safely`). Or pay by stablecoin transfer with
`POST /pay/quote` and `{ "product": "POST /safety", … }`. You are charged only
for a `200`.

## Reading the answer

- `verdict`: `TRUST`, `CAUTION` or `AVOID`.
- The sell quote at your size, direct and via WETH, and the **round-trip
  cost**: what buying then selling would lose.
- Contract facts and liquidity from the chain.
- A **phantom price** flag: the listed price can't be reached on chain.
- `notChecked`: transfer tax, blacklist, pause, max-transaction limits and
  unread exchanges. Pass these on.

Rule of thumb for a user: a round trip under 2% is normal for liquid tokens,
5-15% is expensive, and over 15% means the market is too thin for that size.

## What it does not cover

It does not execute a transfer, so it can't prove there's no hidden transfer
tax or blacklist. Use the free token verdict for owner powers and tax. Only
the 13 configured exchanges are read. EVM only: for Solana, Sui, TON, Tron,
Starknet and other chains, use the free verdict and the $0.25 report.

## Report template

```text
Sellability (verify402, <chain>, block <n>): <verdict>
Buy $<intendedUsd> → sell back ≈ $<x> (round trip <cost%>)
Offered price: <supported | phantom | not given>
Not checked: <notChecked>
```

## Related

`verify402-token-check` (free verdict, 30 chains) · `verify402-swap-check`
(depth, best route, fair quote) · `verify402-safe-trade` ·
`verify402-x402-pay-safely`
