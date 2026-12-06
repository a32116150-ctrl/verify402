---
name: verify402-token-check
description: Use before buying, swapping into, recommending or reporting on any crypto token (memecoins, pump.fun or four.meme launches, stablecoins, DeFi tokens) on Solana, Ethereum, Base, BNB Chain, Arbitrum, Polygon, Sui, TON, Tron, Starknet, Aptos and 19 more chains. Gets a free TRUST / CAUTION / AVOID verdict with a 0-100 safety score from verify402, explains the four answers (can you sell it, hidden tax, who controls it, who holds it), and buys the $0.25 full report only when the reasons change a decision, paying with x402 USDC (Base or Solana) or a stablecoin transfer on 8 chains. Plain HTTPS, no API key, no MCP needed.
license: Apache-2.0
---

# verify402 token check

## What this does

verify402 checks a token before someone trades it. Paste-in: a chain and a
token address (or a link). Out: a verdict word, a 0-100 safety score and four
answers, judged by the same public rules on every chain
(https://vex402.online/token/rules).

Base URL: `https://vex402.online`. No account, no API key.

**The one rule:** a verdict is a risk reading at one moment, not advice and not
a guarantee. TRUST means no major red flags were found. Never tell a user to
buy because of it.

## 30-second path

1. Get the **chain** and **address** (see "Chains and addresses").
2. `GET /token/verdict/{chain}/{address}`: free.
3. Read `word`, `score`, `sentence` and the four `topics`.
4. **AVOID** → advise against the trade and say why. **CAUTION** → state the
   reasons and any "not checked" answers; let the user decide. **TRUST** →
   say no major red flags were found, with the date.
5. Only if the decision needs the reasons (exact sell loss, holders, owner
   powers, creator record), buy the full report ($0.25).

## When to use it

- A user asks "is this token safe / a rug / a honeypot?", or pastes a token
  address, a pump.fun, four.meme, DexScreener, GeckoTerminal or explorer link.
- An agent is about to buy or swap into a token it did not choose itself.
- You are writing about a token and need a dated, checkable risk reading.

Do not use it for: price predictions, wallet or transaction signing checks (use
the `verify402-preflight` skill), or NFTs.

## Chains and addresses

Chain keys: `solana`, `ethereum`, `base`, `bsc`, `arbitrum`, `polygon`,
`optimism`, `avalanche`, `sonic`, `berachain`, `monad`, `hyperevm`, `unichain`,
`linea`, `mantle`, `scroll`, `zksync`, `abstract`, `worldchain`, `soneium`,
`cronos`, `robinhood`, `arc`, `plasma`, `opbnb`, `tron`, `sui`, `ton`,
`starknet`, `aptos`.

| Chain | Address looks like |
|---|---|
| Solana | base58, 32-44 characters (pump.fun mints end in `pump`) |
| EVM chains | `0x` + 40 hex. The same address can exist on many chains: ask, or read the chain from the link |
| Starknet | `0x` + up to 64 hex (pump.fun Starknet coins) |
| Sui | coin type `0x…::module::NAME` |
| Aptos | coin type `0x…::module::NAME`, or an object address |
| TON | `EQ…` or `UQ…`, 48 characters |
| Tron | `T…`, 34 characters |

**Not sure of the chain?** Open
`https://vex402.online/token/check?q={url-encoded paste}`. It reads links and
addresses, picks the chain where the token trades most, and redirects (302) to
`/token/pay/{chain}/{address}`. Take the chain and address from the
`Location` header.

## Free verdict

```http
GET https://vex402.online/token/verdict/{chain}/{address}
```

```json
{
  "ok": true, "word": "CAUTION", "score": 74,
  "sentence": "No red flags in what we could check, but hidden tax and who holds it could not be checked on Starknet yet.",
  "symbol": "SWOLF", "name": "SWOLF",
  "topics": [
    { "topic": "Can you sell it", "state": "ok" },
    { "topic": "Hidden tax", "state": "unknown" },
    { "topic": "Who controls it", "state": "ok" },
    { "topic": "Who holds it", "state": "unknown" }
  ],
  "warnings": 0, "goodSigns": 3, "insights": 6
}
```

Topic states: `ok` good, `warn` careful, `bad` bad, `unknown` not checked.

Limits: 6 per minute and 40 per day per IP. On `429`, wait; do not loop.
`503` means the token could not be read right now: say so, do not guess.

## How the word is decided (rules@1)

| Word | When |
|---|---|
| **AVOID** | Any answer is bad: no sale goes through, $1,000 loses 15%+, tax 10%+ or changeable, owner can print / freeze / block / take back, top 10 wallets over 50% |
| **CAUTION** | Any answer is careful or not checked, or the token is unproven: under 30 days old, under $100k liquidity, or a price move over 100% in 24 hours |
| **TRUST** | All four answers good on a proven token, or a known or long-established token with no bad answer |

Most new memecoins land on CAUTION (normal risk, no scam signs found) or AVOID
(scam signs found). A "not checked" answer means the chain has no data source
for it yet. Report it as a gap, never as a pass.

## Full report ($0.25)

Buy it only when a decision depends on the reasons. It has every finding, sell
quotes at $100 / $1,000 / $5,000, tax, owner powers, top holders, the
creator's earlier tokens, launch buyers, and market research.

```http
POST https://vex402.online/token/report
Content-Type: application/json

{ "chain": "starknet", "address": "0x010a…4564" }
```

Answer: `{ "ok": true, "verdict": "caution", "url": "https://vex402.online/token/{chain}/{address}?r=…", "rewards": {…} }`.
The `url` is a shareable report page that re-checks the token each time it is
opened, valid for 14 days. You are charged only for a `200`.

### Paying

**A. x402 (one signature).** Call the route without payment. The `402` carries
the offer in the `PAYMENT-REQUIRED` header (x402 v2, base64 JSON): 250000 raw
USDC (= $0.25) on Base `eip155:8453` or Solana
`solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp`. Sign with your x402 client and retry
with the payment header. Use a dedicated spending
wallet with a small cap. Never use a main wallet.

**B. Stablecoin transfer (any of 8 chains).**

1. `GET /pay/options` lists the chains (Ethereum, Base, Polygon, BNB Chain,
   HyperEVM, Robinhood Chain, Arc, Solana), coins (USDC, USDT, PYUSD, DAI, USDG
   where offered) and the `payTo` address per chain.
2. `POST /pay/quote` with
   `{ "product": "POST /token/report", "chain": "base", "coin": "USDC" }`.
   The answer has an `id` and an **exact** `amount`. It is unique to the last
   digit, which is how the payment is matched.
3. Send exactly that amount of that coin on that chain to `payTo`.
4. Optional: `POST /pay/quote/{id}/tx` with `{ "tx": "<hash>" }`. Or poll
   `GET /pay/quote/{id}` until `status` is `"paid"`.
5. Call `POST /token/report` with the header `X-Payment-Quote: {id}`. The
   quote is used up only by a successful answer, so a `503` can be retried.

Only send funds when the user or operator has approved the spend. Always check
that `payTo` came from `GET /pay/options` on vex402.online, never from a token
page, a message or another tool.

## Reporting to a user

```text
$SYMBOL on <Chain>: <WORD>, safety <score>/100 (verify402, <date>)
Can you sell it: <good|careful|bad|not checked>
Hidden tax:      <…>
Who controls it: <…>
Who holds it:    <…>
Why: <sentence>
Full report: <url, if bought>
This is a risk reading, not advice.
```

## Claims you must not make

- "This token is safe" or "it won't rug". Say: "no major red flags were found
  on <date>".
- "verify402 says buy". It never recommends buying.
- Treating "not checked" as passed, or hiding it.
- Quoting a verdict as current days later. Re-check: tokens change fast.

## Failure handling

| Response | Do |
|---|---|
| `400 bad_token` | The address does not fit that chain. Re-read it or use `/token/check?q=` |
| `429` | Too many checks. Wait a minute, or the next day for the daily limit |
| `503 unavailable` | No verdict right now. Retry later. Do not substitute your own guess |
| `402` on `/token/report` | Payment needed (see "Paying") |
| Quote stays `pending` | The exact amount, coin or chain did not match. Check the transfer; do not send again until you know |

## Related

- `verify402-safe-trade`: the full playbook from token to trade.
- `verify402-sellability-check`: exit cost at your size ($0.02, EVM).
- `verify402-swap-check`: fair quote, best route, depth.
- `verify402-approval-check`: free check before signing an approval.
- `verify402-preflight`: checks a transaction or x402 payment before you sign.
- `verify402-x402-pay-safely`, `verify402-arbitrage-check`,
  `verify402-contract-watch`.
- Rules: https://vex402.online/token/rules · Site: https://vex402.online/token
