// "Is it safe to pay again?" for one signed x402 payment in USDC, to any seller.
//
// The buyer signed, then lost the answer. Signing again can pay twice; not
// signing can leave the call unbought. The payment chain knows which it is, and
// this turns its answer into one of four:
//   paid                 the money moved: do not pay again
//   can_still_be_paid    unused, but a seller can still collect it: wait
//   cancelled_not_final  cancelled under a minute ago: wait until that is final
//   never_paid           it can no longer collect anything: safe to pay again
// When the chain proves none of them the caller gets an error and is not
// charged. There is no "probably".
//
// The signature itself is never needed on EVM, and it is dropped when sent.

import { solanaPaymentRef } from "./solana-payment.mjs";
import { FINALITY_SECONDS } from "./evm-payment.mjs";

export const PAYMENT_STATUS_SPEC = "verify402/payment-status@1";

/** The price in "$0.01" form, or "" when this check is not sold here. */
export const paymentStatusPrice = () => String(process.env.PAYMENT_STATUS_PRICE || "").trim();

export class PaymentStatusError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "PaymentStatusError";
    this.code = code;
  }
}
const bad = (code, message) => { throw new PaymentStatusError(code, message); };

function decodeProof(value) {
  if (value && typeof value === "object" && !Array.isArray(value)) return value;
  try {
    const proof = JSON.parse(Buffer.from(String(value), "base64").toString("utf8"));
    if (proof && typeof proof === "object") return proof;
  } catch { /* answered below */ }
  return bad("invalid_payment", "payment must be the PAYMENT-SIGNATURE value you sent (base64), or the same as a JSON object");
}

const seconds = (value) => {
  const n = typeof value === "string" && !/^\d+$/.test(value) ? Date.parse(value) / 1000 : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : null;
};

/**
 * What to ask the chain, from a request body. Throws PaymentStatusError.
 * The network must be named: the same payment looks unused, and "safe to pay
 * again", on every chain but its own.
 *
 * @param {object} body { payment } or { network, payer, nonce, validBefore } or { network, transaction, signedAt }
 * @param {{evmNetwork: string, svmNetwork: string, evmAsset: string}} rail the chains this service reads
 */
export function paymentToCheck(body, rail) {
  const proof = body?.payment == null ? null : decodeProof(body.payment);
  const network = proof?.accepted?.network ?? proof?.network ?? body?.network;
  if (typeof network !== "string" || !network) {
    bad("missing_network", `network is required (the chain the payment was signed for): ${rail.evmNetwork} or ${rail.svmNetwork}`);
  }
  if (network !== rail.evmNetwork && network !== rail.svmNetwork) {
    bad("unsupported_network", `this check reads ${rail.evmNetwork} and ${rail.svmNetwork} only`);
  }

  if (network === rail.svmNetwork) {
    const transaction = proof?.payload?.transaction ?? body?.transaction;
    if (typeof transaction !== "string" || !transaction) bad("missing_transaction", "on Solana, send payment, or transaction: the signed transaction in base64");
    let ref;
    try { ref = solanaPaymentRef(transaction); } catch { bad("invalid_transaction", "transaction is not a Solana transaction signed by the payer"); }
    const signedAt = seconds(body?.signedAt);
    if (!signedAt) bad("missing_signedAt", "on Solana, signedAt is required: when the payment was signed (ISO time or unix seconds)");
    return { rail: "svm", network, payer: ref.payerSigner, ...ref, observedAt: signedAt * 1000 };
  }

  const asset = proof?.accepted?.asset ?? body?.asset ?? rail.evmAsset;
  if (String(asset).toLowerCase() !== rail.evmAsset.toLowerCase()) bad("unsupported_asset", `this check reads USDC (${rail.evmAsset}) only`);
  const signed = proof ? proof.payload?.authorization : body;
  if (!signed) bad("unsupported_payment", "only the exact scheme with an EIP-3009 authorization can be checked; Permit2 payments cannot");
  const payer = signed.from ?? signed.payer;
  if (typeof payer !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(payer)) bad("invalid_payer", "payer must be the 0x address that signed the payment");
  if (typeof signed.nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(signed.nonce)) bad("invalid_nonce", "nonce must be the 32-byte 0x authorization nonce");
  const validBefore = seconds(signed.validBefore);
  if (!validBefore) bad("invalid_validBefore", "validBefore must be the deadline you signed (unix seconds)");
  return { rail: "evm", network, asset: rail.evmAsset, payer, nonce: signed.nonce, validBefore };
}

const ADVICE = {
  paid: "This payment went through. Do not pay again: ask the seller for the answer with the same payment and the same idempotency key.",
  can_still_be_paid: "Nothing was paid yet, but the seller can still collect this payment. Wait, then ask again. Paying now can pay twice.",
  cancelled_not_final: "This payment was cancelled and moved no money, but the cancellation is less than a minute old and the chain could still undo it. Ask again in a minute. Do not sign a new payment yet.",
  never_paid: "This payment moved no money and never can. It is safe to sign a new one.",
};

/** One answer from what the chain said (readAuthorization / findSolanaPayment). */
export function describePayment(ref, chainAnswer) {
  let found = chainAnswer;
  // Seconds after the deadline a reorganised chain could still take the payment.
  if (ref.rail === "evm" && found.status === "expired" && found.coveredThrough / 1000 - ref.validBefore < FINALITY_SECONDS) {
    found = { ...found, status: "pending" };
  }
  // Cancelled, but too recently to be final. The seller cannot collect it.
  if (found.status === "pending" && "cancellation" in found) {
    found = { ...found, status: "cancelled_not_final", transaction: found.cancellation };
  }
  const status = { paid: "paid", pending: "can_still_be_paid", cancelled_not_final: "cancelled_not_final" }[found.status] ?? "never_paid";
  const never = ref.rail === "svm" && ref.durableNonce;
  return {
    ok: true,
    spec: PAYMENT_STATUS_SPEC,
    status,
    safeToPayAgain: status === "never_paid",
    reason: found.status, // paid, pending, cancelled_not_final, cancelled, expired, failed
    advice: status === "can_still_be_paid" && never
      ? "Nothing was paid yet. This Solana transaction uses a durable nonce, so it has no deadline: paying again is safe only after you advance that nonce."
      : ADVICE[status],
    transaction: found.transaction ?? null,
    payment: {
      network: ref.network,
      payer: ref.payer,
      ...(ref.rail === "evm"
        ? { asset: ref.asset, nonce: ref.nonce, collectableUntil: new Date(ref.validBefore * 1000).toISOString() }
        : { payerSignature: ref.payerSignature, recentBlockhash: ref.recentBlockhash }),
    },
    chain: {
      ...(ref.rail === "evm" ? { blockNumber: found.blockNumber } : { slot: found.slot }),
      readUpTo: new Date(found.coveredThrough).toISOString(),
    },
    checked: ref.rail === "evm"
      ? ["whether the token contract has spent this authorization", "whether it paid or was cancelled, from the token's own event", "whether its deadline has passed, by the chain's clock"]
      : ["whether a finalized transaction carries the payer's signature", "whether that transaction succeeded", "whether its blockhash can still be used"],
    notChecked: [
      "whether the seller still has, or will give, the answer",
      "other payments you signed for the same call",
      ref.rail === "evm" ? "that validBefore is the deadline you really signed" : "that signedAt is when you really signed",
    ],
  };
}
