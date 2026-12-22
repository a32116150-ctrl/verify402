// What a 402 can change about the signature without changing price, token or
// payee: the transfer method, the payment flow and the signing domain. Plus two
// payees that lose or waste the money, and revoking an approval. No network.

import test from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi } from "viem";
import { preflight } from "../src/preflight.mjs";
import { x402PaymentIntent } from "../examples/preflight-guard.mjs";

const NOW = 1_700_000_000_000;
const FROM = "0x1111111111111111111111111111111111111111";
const SPENDER = "0x2222222222222222222222222222222222222222";
const PAY_TO = "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const client = {
  getBlock: async () => ({ number: 123n, hash: "0x" + "ab".repeat(32), timestamp: BigInt(NOW / 1000) }),
  getCode: async () => "0x6000",
  call: async () => ({ data: "0x" }),
  readContract: async ({ functionName }) => (functionName === "balanceOf" ? 10_000_000n : 6),
};
const run = (body) => preflight(body, { clientFactory: () => client, now: NOW, resolveHost: async () => ["93.184.216.34"] });
const pay = (payment = {}) => run({
  kind: "payment", from: FROM, policy: { allowedResourceHosts: ["api.example"] },
  payment: {
    scheme: "exact", network: "eip155:8453", asset: USDC, amount: "10000", payTo: PAY_TO,
    resource: "https://api.example/data", maxTimeoutSeconds: 60, ...payment,
  },
});
const codes = (r) => r.reasons.map((x) => x.code);

test("an ordinary payment still passes, with the default fields left out or spelled out", async () => {
  assert.equal((await pay()).verdict, "PASS");
  const r = await pay({ extra: { name: "USD Coin", version: "2", assetTransferMethod: "eip3009", paymentFlow: "authorization" } });
  assert.equal(r.verdict, "PASS");
  for (const c of ["transfer_method", "payment_flow", "signing_domain"]) assert.ok(r.checked.includes(c), c);
});

for (const [name, extra, code] of [
  ["permit2", { assetTransferMethod: "permit2" }, "permit2_transfer"],
  ["an unknown transfer method", { assetTransferMethod: "other" }, "unknown_transfer_method"],
  ["a transfer method that is not text", { assetTransferMethod: { a: 1 } }, "unknown_transfer_method"],
  ["pay up front", { paymentFlow: "upfront" }, "payment_flow_not_authorization"],
  ["escrow", { paymentFlow: "escrow" }, "payment_flow_not_authorization"],
  ["another signing name", { name: "Evil Coin", version: "2" }, "signing_domain_mismatch"],
  ["another signing version", { name: "USD Coin", version: "1" }, "signing_domain_mismatch"],
]) {
  test(`${name} needs a decision before signing`, async () => {
    const r = await pay({ extra });
    assert.equal(r.verdict, "CAUTION");
    assert.deepEqual(codes(r), [code]);
  });
}

test("fields the gate does not read are named as not checked", async () => {
  const r = await pay({ extra: { captureAuthorizer: SPENDER } });
  assert.ok(r.notChecked.some((x) => x.includes("captureAuthorizer")));
});

test("the receipt's intent covers the signing fields", async () => {
  const a = await pay();
  const b = await pay({ extra: { assetTransferMethod: "permit2" } });
  assert.notEqual(a.intentHash, b.intentHash);
  assert.equal(b.intent.payment.extra.assetTransferMethod, "permit2");
});

test("paying the token contract itself is blocked, on Base and on Solana", async () => {
  assert.ok(codes(await pay({ payTo: USDC })).includes("payee_is_token"));
  const sol = await pay({ network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", asset: SOL_USDC, payTo: SOL_USDC });
  assert.equal(sol.verdict, "BLOCK");
  assert.ok(codes(sol).includes("payee_is_token"));
});

test("paying yourself needs a decision", async () => {
  assert.deepEqual(codes(await pay({ payTo: FROM })), ["payee_is_payer"]);
});

test("revoking an approval is never warned about or blocked by a spender list", async () => {
  const approve = (amount, policy) => run({
    kind: "transaction", chainId: 8453, from: FROM, to: USDC, value: "0", policy,
    data: encodeFunctionData({ abi: parseAbi(["function approve(address s, uint256 a)"]), functionName: "approve", args: [SPENDER, amount] }),
  });
  assert.equal((await approve(0n)).verdict, "PASS");
  assert.equal((await approve(0n, { allowedSpenders: [PAY_TO] })).verdict, "PASS");
  assert.equal((await approve(1n)).verdict, "CAUTION");
  assert.equal((await approve(1n, { allowedSpenders: [PAY_TO] })).verdict, "BLOCK");
});

test("the client hook sends every extra field to the gate", () => {
  const extra = { name: "USD Coin", version: "2", assetTransferMethod: "permit2", paymentFlow: "upfront", captureAuthorizer: SPENDER };
  const intent = x402PaymentIntent({
    paymentRequired: { resource: { url: "https://api.example/data" } },
    requirements: { scheme: "exact", network: "eip155:8453", asset: USDC, amount: "1", payTo: PAY_TO, extra },
  });
  assert.deepEqual(intent.payment.extra, extra);
});
