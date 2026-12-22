# verify402-guard

Stops an AI agent from signing a bad x402 payment. It runs on your machine, needs no account or key, and has no dependencies.

```js
import { createGuard } from "verify402-guard";

const guard = createGuard({
  maxPerPaymentUsd: 0.10,
  maxPerDayUsd: 2,
  file: "./.agent/guard.json", // remember across restarts
});

guard.attach(client);                      // your @x402 client
const pay = guard.wrap(fetchWithPayment);  // your paying fetch

await pay("https://shop.example/report", {}, { purchaseId: "report-42" });
```

If a payment is refused, nothing is signed and the error says why.

## What it stops

| Problem | Reason code |
|---|---|
| Too expensive, or over the limit for 24 hours | `over_payment_limit`, `over_day_limit` |
| A shop you paid before now asks for another wallet | `seller_wallet_changed` |
| Paying twice for one purchase, also after a lost connection | `purchase_open`, `already_paid` |
| The site you asked is not the site being paid | `resource_mismatch` |
| A fake token, a burn address, or the token contract as receiver | `asset_not_usdc`, `burn_address`, `payee_is_token` |
| Terms changed between approval and signature | `signed_terms_differ` |
| On Solana, part of the money goes to other wallets (`splits`) | `split_payment`, or `seller_wallet_changed` for a known shop |
| Sudden price rise, a very long validity, an unusual signature type | cautions, refused unless listed in `accept` |

Cautions are refused by default. Accept one with `accept: ["price_jump"]`. A block cannot be accepted away.

## When something is refused

- **Wallet changed:** confirm with the seller, then `guard.acceptSeller(host, network, wallet)`. For shops that use a new wallet each time, list them in `rotatingSellers`.
- **Purchase open:** the payment was signed but the result is unknown. Check the chain. If it went through, `guard.markPaid(id)`. If not, `guard.markNotPaid(id)`; this is refused while the payment could still go through. On Solana it waits ten minutes, because a payment there normally dies within two.

## Optional live check

```js
import { createGuard, liveGate } from "verify402-guard";
createGuard({ live: liveGate() });
```

This also asks verify402's gate, which reads the blockchain. It sends the seller, amount, network and resource address to that server. The free gate has a daily limit. No answer counts as a caution, so the payment is refused unless you accept `live_check_unavailable`.

## What it does not do

- It cannot tell whether a seller will deliver.
- On a first payment it cannot know whether the wallet really belongs to the seller. Use `sellers` to set known wallets, and `onlyKnownSellers: true` to refuse the rest.
- It cannot stop code that signs without going through it.
- It supports USDC and the `exact` scheme. Anything else is refused. On Solana the signed transaction must be a plain USDC transfer; payments signed through a smart wallet are refused.
- `purchaseId` only works through `guard.wrap()`.
