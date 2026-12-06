---
name: verify402-arbitrage-check
description: Use when someone (a user, a bot, a signal channel or another agent) claims a crypto arbitrage opportunity between exchanges, or before an agent acts on a price gap on Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain, Polygon or Avalanche. Checks whether the edge is real at the current block after gas and flash-loan costs, using verify402's $0.05 paid check (USDC via x402). "No edge" is the usual honest answer.
license: Apache-2.0
---

# verify402 arbitrage check

## What this does

"Buy on A, sell on B, pocket 2%" claims are common and almost always wrong
after costs, or already gone. This skill checks the claim at one pinned block:
the real buy and sell quotes from each exchange's on-chain quoter, minus gas
and flash-loan costs.

`POST https://vex402.online/verify` · $0.05 per call, paid with x402.

**The one rule:** a positive result at one block is not a trade you can still
make. Latency, competition and MEV take most edges. Never tell a user they
"found profit".

## When to use it

- Someone shares an "arb opportunity" or a price gap between two DEXs.
- Your own agent spots a gap and is about to trade or borrow for it.
- A user asks whether an arbitrage bot's claims are real.

Do not call it in a loop hoping for a different answer: that only spends money.

## Request

```http
POST https://vex402.online/verify
Content-Type: application/json

{ "chainId": 1, "target": "WETH", "base": "USDC", "size": 100000 }
```

- `chainId` (required): 1 Ethereum · 8453 Base · 42161 Arbitrum · 10 OP
  Mainnet · 56 BNB Chain · 137 Polygon · 43114 Avalanche.
- `target`: the token bought and sold back (symbol or address).
- `base`: what you start and end in (default USDC).
- `size`: in whole base units (100000 = $100,000 of USDC).

## Paying

The first call answers `402`. The `PAYMENT-REQUIRED` header (x402 v2) offers
50000 raw USDC (= $0.05) on Base `eip155:8453` or Solana. Check the payee
against https://vex402.online/.well-known/paycheck.json, sign once and retry
(see `verify402-x402-pay-safely`). Or pay by stablecoin transfer:
`POST /pay/quote` with `{ "product": "POST /verify", … }` and then send
`X-Payment-Quote: {id}`. You are charged only for a `200`.

## Reading the answer

| `verdict` | Means | Say |
|---|---|---|
| `no_edge` | No gap between the read exchanges at that block | "No arbitrage at block N." This is the normal answer |
| `no_edge_costs_ate_it` | A gap exists, but gas and the flash-loan fee eat it | "There is a gap, but costs remove the profit" |
| `edge` | Net positive at that block | "A net gap of $X existed at block N; it is likely gone or contested by now" |

Also returned: the buy and sell exchange quotes, gross, costs (gas,
flash-loan premium), net, `method` and `caveats`.

## What it does not cover

Only the configured on-chain exchanges are read (13 across the 7 networks).
Centralized exchanges, private market makers, Balancer, DODO, Trader Joe
Liquidity Book and Uniswap V4 pools with hooks are not. Nothing is executed. No
MEV or ordering protection. Cross-chain gaps are not checked.

## Report template

```text
Arbitrage check (verify402, <chain>, block <n>): <verdict>
Buy <target> on <venue> · Sell on <venue> · Size <size> <base>
Gross <g> · Costs <c> · Net <n>
Caveats: <caveats>
This was true at one block; it is not a trade you can still make.
```

## Related

`verify402-swap-check` (fair quote, best route, depth) ·
`verify402-token-check` · `verify402-x402-pay-safely` ·
`verify402-contract-watch` · `verify402-preflight`
