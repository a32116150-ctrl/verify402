---
name: verify402-contract-watch
description: Use when an agent keeps relying on a smart contract (a token, vault, router, bridge or lending pool) on Ethereum, Base, Arbitrum, OP Mainnet, BNB Chain, Polygon or Avalanche and must stop if it is upgraded, paused or changes owner. Sets up a 30-day verify402 watch ($0.50 via x402) that re-reads the contract about every hour and POSTs a signed webhook event on any change, and explains how to react.
license: Apache-2.0
---

# verify402 contract watch

## What this does

An agent that deposits into a vault or routes through a contract every day
trusts that contract not to change underneath it. Upgrades, pauses and owner
changes are how many exploits and rug pulls start. This skill sets up a watch
and tells the agent what to do when an alert arrives.

`POST https://vex402.online/watch` · $0.50 for 30 days, paid with x402.

About once an hour verify402 re-reads:
- the contract's code;
- its proxy implementation, and that implementation's code;
- who can upgrade it;
- `owner()` and `paused()`.

On any change it POSTs one signed JSON event to your webhook.

**The one rule:** this is detection after the fact, not prevention. When an
alert comes, stop using the contract first and investigate second.

## When to use it

- Your agent holds funds in, or keeps calling, the same contract for days or
  weeks.
- A user asks to be told if a token or protocol they use gets upgraded or
  paused.

Not for a one-off trade: use `verify402-swap-check` or `verify402-token-check`.

## Request

```http
POST https://vex402.online/watch
Content-Type: application/json

{ "chainId": 8453, "address": "0xContract",
  "webhookUrl": "https://your-agent.example/hooks/verify402",
  "label": "vault I deposit into" }
```

- `chainId`: 1 Ethereum · 8453 Base · 42161 Arbitrum · 10 OP Mainnet · 56 BNB
  Chain · 137 Polygon · 43114 Avalanche.
- `webhookUrl`: a public `https` URL you control. Local and private addresses
  are refused.
- Answer: a watch id and its expiry (30 days).

## Paying

The first call answers `402`. The `PAYMENT-REQUIRED` header (x402 v2) offers
500000 raw USDC (= $0.50) on Base `eip155:8453` or Solana. Check the payee
against https://vex402.online/.well-known/paycheck.json and sign once (see
`verify402-x402-pay-safely`). With the verify402 MCP bridge, raise
`MAX_PAYMENT_USD` to `0.50` first: the default is $0.25. Stablecoin-transfer
payment is not offered for watches.

## When an alert arrives

The event has `type: "contract_changed"`, `watchId`, `chainId`, `address`,
`label`, `blockNumber`, `detectedAt` and `changes` (old and new value per
field). verify402 retries a failed delivery once, so make your handler accept
the same `watchId` + `blockNumber` twice without acting twice.

1. **Verify it is from verify402.** The event carries a `signature` field
   (Ed25519, `verify402/signature@1`). Remove `signature`, serialize the rest
   as canonical JSON (keys sorted, no spaces), SHA-256 it, and verify the 32
   hash bytes against the key at
   https://vex402.online/.well-known/verify402-signing-key (cache the key; its
   `keyId` must match). Ignore anything that does not verify.
2. **Pause** new deposits, swaps or approvals through that contract.
3. **Tell the operator** what changed, in plain words: "The vault's code was
   upgraded", "Trading was paused", "Ownership moved to 0x…".
4. **Decide with a human** whether to withdraw. Don't auto-withdraw on every
   change: some upgrades are routine.
5. Optional: run `verify402-token-check` or `verify402-preflight` on the next
   action before resuming.

## What it does not cover

Role grants (AccessControl), timelock queues, multisig signer changes, token
balance moves and price changes are not watched. Checks run about hourly, so a
change can be acted on before you hear of it. It does not stop a change.

## Report template

```text
Watch set: <label> <address> on <chain> · id <id> · until <date>
Watched: code, proxy implementation, upgrade admin, owner, paused
Not watched: roles, timelocks, multisig signers
```

```text
ALERT <label> on <chain>: <field> changed <old> → <new> at <time>
Action taken: paused use · Next: operator decides whether to withdraw
```

## Related

`verify402-preflight` · `verify402-token-check` · `verify402-swap-check` ·
`verify402-arbitrage-check` · `verify402-x402-pay-safely`
