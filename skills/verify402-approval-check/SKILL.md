---
name: verify402-approval-check
description: Use before signing any token approval (approve, increaseAllowance, setApprovalForAll, an on-chain permit call) or any EVM transaction a dapp, bot or another agent asks you to sign. Decodes who would get to spend which token and how much, blocks unlimited approvals to unknown spenders, and returns PASS / CAUTION / BLOCK with a signed receipt from verify402's free preflight. Free, no key. Also covers revoking old approvals.
license: Apache-2.0
---

# verify402 approval check

## What this does

Most wallet drains start with one signature: an approval that lets a spender
move your tokens forever. This skill decodes what a transaction really allows
and checks it for free before you sign.

`POST https://vex402.online/preflight` · 10 free checks a day, then $0.01 at
`/preflight/paid` · no account, no key.

**The one rule:** never sign an approval you cannot name: which token, which
spender, how much. If the gate says BLOCK, or you cannot answer those three,
do not sign.

## The 5-step path

1. **Stop at the signature.** Take the exact `to`, `data`, `value` and
   `chainId` the dapp wants signed. Don't rebuild them.
2. **Call the free gate** with `policy.forbidUnlimitedApproval: true` and
   your `from` address.
3. **Read `decoded`**: action, token, spender, amount.
4. **Decide:** BLOCK → don't sign. CAUTION → show the reasons and ask the
   operator. PASS → sign that exact transaction.
5. **Prefer a bounded amount**: approve only what this trade needs.

## Request

```http
POST https://vex402.online/preflight
Content-Type: application/json

{ "kind": "transaction", "chainId": 8453,
  "from": "0xYourWallet",
  "to": "0xTokenContract",
  "data": "0x095ea7b3…",
  "value": "0",
  "policy": { "forbidUnlimitedApproval": true,
              "allowedSpenders": ["0xRouterYouExpect"] } }
```

- `chainId` is required for transactions (Ethereum, Base, Arbitrum, OP
  Mainnet, BNB Chain, Polygon, Avalanche…). Unknown chains answer
  `400 unsupported_chain`.
- `from` turns on the simulation. Without it you get
  `simulation_skipped_no_from` (CAUTION).
- `allowedSpenders`: the contracts you expect (for example the router of the
  exchange you are using, taken from its official docs).

## Reading the answer

Real example (Base, USDC `approve` to a router for the maximum amount):

```json
{ "verdict": "BLOCK",
  "reasons": [ { "severity": "block", "code": "unlimited_approval" },
               { "severity": "caution", "code": "approval_unverified_spender" } ],
  "decoded": { "action": "approve", "spender": "0x1111…2A65",
    "amount": "115792089237316195423570985008687907853269984665640564039457584007913129639935",
    "token": { "symbol": "USDC", "decimals": 6 } },
  "notChecked": ["recipient reputation", "sanctions screening", "…"] }
```

| Code | Means | Do |
|---|---|---|
| `unlimited_approval` | The spender could take all of that token, forever | Don't sign. Ask for an amount that fits the trade |
| `approval_unverified_spender` | The spender is not on your allowlist | Check the spender against the dapp's official docs |
| `simulation_skipped_no_from` | No `from`, so nothing was simulated | Add your address and call again |

Also read `checked[]` and `notChecked[]`, and keep the `receipt` if an
executor signs later (see `verify402-preflight` for receipt verification).

Amounts are raw: divide by `10^decimals`. `1000000` USDC (6 decimals) = 1 USDC.
The huge number above is the maximum (2^256−1): "unlimited".

## Off-chain permits (typed data)

`permit` signatures (EIP-2612, Permit2) requested as `eth_signTypedData` are
**not** evaluated by this gate. Treat them like an approval: read the
`spender`, `value` and `deadline` from the typed data yourself. Refuse an
unlimited value or a far-off deadline to a spender you cannot verify.

## Revoking old approvals

An old unlimited approval stays live. To revoke one, the wallet signs
`approve(spender, 0)` on the token contract. Run that transaction through this
gate too: it decodes it as an approval of 0.

## What it does not cover

Recipient reputation, sanctions screening, whether a dapp is genuine,
off-chain typed-data permits, and gas chosen by the signer. A PASS means the
checks in `checked` passed at that block, not that the dapp is safe.

## Report template

```text
Approval check (verify402): PASS | CAUTION | BLOCK
Token: <symbol> · Spender: <address> (<expected|unknown>) · Amount: <human amount | unlimited>
Reasons: <codes>
Decision: sign | ask operator | don't sign. Suggest: approve <bounded amount>
```

## Related

`verify402-preflight` (full gate, payments, receipts) ·
`verify402-x402-pay-safely` · `verify402-token-check` ·
`verify402-safe-trade` · `verify402-contract-watch`
