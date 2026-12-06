---
name: verify402-swap-check
description: Use before executing or accepting a token swap on Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain, Polygon or Avalanche. Checks whether a quote from a bot, aggregator, broker or another agent is fair or invented, what the on-chain exchanges would really pay, and how large a position can be before the round trip costs too much. Reads 13 exchanges' own quoters at one pinned block through verify402's paid checks ($0.03-$0.10 in USDC via x402). Does not sign or send the trade.
license: Apache-2.0
---

# verify402 swap check

## What this does

Before a swap, three questions decide whether to go ahead:

1. **Is the quote I was given fair?** (`POST /quotecheck`, $0.05)
2. **What would the chain really pay, and where?** (`POST /route`, $0.03)
3. **How big can I go before getting out costs too much?** (`POST /depth`, $0.05)

Or all of them in one evidence record: `POST /assure`, $0.10.

Base URL `https://vex402.online`. Each call is paid per use with x402 (USDC on
Base or Solana). No account, no key. Answers are read straight from each
exchange's on-chain quoter at one pinned block: no outside price feed.

**The one rule:** a quote is true at one block. Use it for the decision in
front of you, then let it go. Never present it as "the price" later.

## Pick the check

| Situation | Call | Price |
|---|---|---|
| Someone gave you a number ("you'll get 1.74 WETH") | `/quotecheck` | $0.05 |
| You are about to swap and want the best route | `/route` | $0.03 |
| You are choosing how much to buy or sell | `/depth` | $0.05 |
| A large trade, or you need one record for an audit trail | `/assure` | $0.10 |
| An unknown token: can it be sold at all? | the `verify402-token-check` skill (free verdict) | free |

Spend only when the answer changes the decision. One call per decision.

## Networks

`chainId`: 1 Ethereum · 8453 Base · 42161 Arbitrum · 10 OP Mainnet · 56 BNB
Chain · 137 Polygon · 43114 Avalanche.

Tokens: a contract address, or a known symbol (`USDC`, `USDT`, `WETH`, `DAI`…).
Amounts are **raw integer strings** in the token's smallest unit: 1,000 USDC
(6 decimals) is `"1000000000"`.

## Requests

```http
POST https://vex402.online/quotecheck
{ "chainId": 8453, "tokenIn": "USDC", "tokenOut": "WETH",
  "amountIn": "5000000000", "quotedOut": "1740000000000000000",
  "venueClaimed": "some-aggregator" }
```
→ `verdict`: `fair`, `overpaying`, `too_good_to_be_true` or `unknown`, with
the exchange book at that block as evidence.

```http
POST https://vex402.online/route
{ "chainId": 8453, "tokenIn": "USDC", "tokenOut": "WETH", "amountIn": "2000000000" }
```
→ every configured exchange's quote, direct and via WETH, best first.

```http
POST https://vex402.online/depth
{ "chainId": 8453, "tokenAddress": "0xToken", "baseSymbol": "USDC",
  "sizesUsd": [100, 1000, 10000, 100000], "maxRoundTripPct": 1.0 }
```
→ entry and exit quotes per size, impact and round-trip cost, and
`capacityUsd`: the largest size under your tolerance. Up to 6 sizes.

```http
POST https://vex402.online/assure
{ "chainId": 8453,
  "route": { "tokenIn": "USDC", "tokenOut": "WETH", "amountIn": "500000000" },
  "quotecheck": { "tokenIn": "USDC", "tokenOut": "WETH", "amountIn": "500000000", "quotedOut": "…" },
  "depth": { "tokenAddress": "WETH", "sizesUsd": [100, 500, 1000] },
  "safety": { "tokenAddress": "0xToken", "intendedUsd": 500 } }
```
→ one record (`spec: verify402/assurance@1`) at one pinned block. Include only
the parts you need.

## Paying

1. Call the route. The answer is `402`. The `PAYMENT-REQUIRED` header (x402
   v2, base64 JSON) offers USDC on Base `eip155:8453` or Solana. Raw amounts:
   30000 = $0.03, 50000 = $0.05, 100000 = $0.10.
2. Before signing, check the offer: the payee is the one in
   https://vex402.online/.well-known/paycheck.json, the resource is the route
   you called on `vex402.online`, and the amount is the listed price. See the
   `verify402-x402-pay-safely` skill.
3. Sign with your x402 client and retry with the payment header.

Or pay by stablecoin transfer on 8 chains: `GET /pay/options`, then
`POST /pay/quote` with `{ "product": "POST /route", "chain": "polygon", "coin": "USDT" }`,
send the exact amount, then call the route with `X-Payment-Quote: {id}`.

You are charged only for a `200`. A `503` means no answer and no charge.
Inspect it before retrying.

## Reading the answer

- **`fair`**: the quote is in line with the chain at that block. It does not
  guarantee your fill.
- **`overpaying`**: you would get less than the exchanges offer. Show the
  better route.
- **`too_good_to_be_true`**: the chain does not support that number. Treat it
  as a warning (a fake quote, a stale price or a bait), never as free money.
- **`capacityUsd`**: a measured size at one block, not a promise you can exit
  that size later.
- `notChecked` names the exchanges and conditions that were not read. Always
  pass it on.

## What it does not cover

13 exchanges are read (Uniswap V2/V3/V4, SushiSwap, Curve main pools,
PancakeSwap, Aerodrome, Velodrome, Camelot, QuickSwap, Trader Joe V1, Pangolin,
Pharaoh, Lista, WOOFi, per network). Not read: DODO, Balancer, Trader Joe
Liquidity Book, THENA, Uniswap V4 pools with hooks, private market makers and
RFQ desks. Nothing is simulated or executed. No MEV protection.

## Report template

```text
Swap check (verify402, block <n>): <verdict>
Quote given: <x> · Best on-chain: <y> on <venue> · Difference: <z%>
Round trip at $<size>: <cost%> · Capacity under <tol%>: $<capacityUsd>
Not read: <notChecked>
Decision: go | renegotiate | don't trade
```

## Related

`verify402-token-check` (free token verdict, 30 chains) ·
`verify402-x402-pay-safely` · `verify402-arbitrage-check` ·
`verify402-contract-watch` · `verify402-preflight`
