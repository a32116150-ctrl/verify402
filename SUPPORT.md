# Support verify402

Honest funding state first, because that is how this project reports everything:
**there are no sponsors or donations yet.** The operator pays for everything.
Outside paid calls, starting with the first two on 19 November 2026 (0.03 USDC
each), are recorded with their transactions on the
[proof page](https://vex402.online/proof).

## What sponsorships would cover

verify402 runs on its own always-on server, paid for by the operator. Sponsorships
would go to, in order:

1. **Hosting** — the server behind the free routes (`/findings`, and the first 10
   `/preflight` checks a day) and the paid checks.
2. **Chain RPC allowances** — every measurement makes real on-chain calls; paid RPC
   tiers raise reliability at volume.
3. **Protocol work** — time spent answering auditors and maintaining the recovery
   contract proposed as an x402 extension (issue
   [x402-foundation/x402#3847](https://github.com/x402-foundation/x402/issues/3847)),
   plus external security review.

No promise of returns of any kind is attached. Sponsors fund honest measurement
infrastructure; the product stays exactly as open and as skeptical as today.

## Donate in crypto (voluntary, no perks)

You can fund continued development directly, in crypto, to the same public
wallets the service settles to in its x402 payment metadata. No accounts, no
forms, no perks — a donation buys nothing, changes no verdict, and carries no
promise of returns (same rule as above, in dollars or cents).

| Network | Address | What it receives |
|---|---|---|
| **EVM — Base** (and friends) | `0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb` | USDC, ETH |
| **Solana** | `BdcsYodhwWUhLTuL5FJ3m8D4u4wVy8KMw7vAvPVucAbJ` | USDC, SOL |

Every donation received is acknowledged publicly in this repo the same way
settlement receipts are — tx hash optional at the donor's choice, thanks
mandatory.

## Other ways to support

- **Use the service**: free verdicts at `GET /findings`, paid checks via x402 —
  an external paying call would be the single most valuable support signal,
  because it is the thing this project currently has zero of.
- **Audit it**: pull the repo, recompute the hashes, falsify a verdict and open an
  issue. Public failure-mode documentation is the part this rail is missing.
- **Say it publicly**: if a check saved you from a bad trade, saying so with the
  receipt hash is worth more than the money.
