// Website checkout on Solana: the browser wallet (Phantom, Solflare, Backpack)
// signs a USDC payment that the server prepares here, with the official x402
// client code, so its shape always matches what the facilitator verifies.
//
// The prepared transaction moves exactly the listed price of USDC from the
// buyer to our payout wallet. The facilitator pays the network fee (it is the
// fee payer), so the buyer needs no SOL. Nothing moves until the buyer's
// wallet signs it and the facilitator settles it.

import { ExactSvmScheme } from "@x402/svm/exact/client";
import { createNoopSigner, address as solAddress } from "@solana/kit";

export const SOL_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

/** Prepare the buyer's unsigned payment transaction (base64 wire format). */
export async function prepareSolanaPayment({ payer, requirement, rpcUrl }) {
  if (!SOL_ADDRESS.test(String(payer ?? ""))) throw new Error("bad_wallet");
  // Version 0 transactions: what every browser wallet signs today (the newer
  // v1 format is accepted by the facilitator but not yet by most wallets).
  const scheme = new ExactSvmScheme(createNoopSigner(solAddress(payer)), { ...(rpcUrl ? { rpcUrl } : {}), transactionVersions: [0] });
  const out = await scheme.createPaymentPayload(2, requirement);
  return out.payload.transaction;
}

/** The buyer's USDC balance for one mint, in raw units (BigInt). */
export async function solanaTokenBalance({ owner, mint, rpcUrl }) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getTokenAccountsByOwner", params: [owner, { mint }, { encoding: "jsonParsed" }] }),
    signal: AbortSignal.timeout(10_000),
  });
  const j = await res.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  let total = 0n;
  for (const a of j.result?.value ?? []) total += BigInt(a.account?.data?.parsed?.info?.tokenAmount?.amount ?? "0");
  return total;
}
