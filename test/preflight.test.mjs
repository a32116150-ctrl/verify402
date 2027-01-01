// Unit tests for the pre-signing gate. No network: the chain client is
// injected, so every verdict, reason code and receipt is deterministic.

import test from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { preflight, verifyReceipt, intentHash, PreflightError, SELLER_PAYOUT_MANIFEST_SPEC, SELLER_TERMS_MANIFEST_SPEC } from "../src/preflight.mjs";
import { canonicalStable } from "../src/recovery.mjs";

const NOW = 1_700_000_000_000;
const FROM = "0x1111111111111111111111111111111111111111";
const SPENDER = "0x2222222222222222222222222222222222222222";
const RECIPIENT = "0x3333333333333333333333333333333333333333";
const PAY_TO = "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb";
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const BLOCK_HASH = "0x" + "ab".repeat(32);
const SELLER_SIGNER = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");

const ABI_APPROVE = parseAbi(["function approve(address spender, uint256 amount)"]);
const ABI_TRANSFER = parseAbi(["function transfer(address to, uint256 amount)"]);

function fakeClient(overrides = {}) {
  return {
    async getBlock() {
      return { number: 123n, hash: BLOCK_HASH, timestamp: BigInt(NOW / 1000) };
    },
    async getCode() {
      return "0x6000";
    },
    async call() {
      return { data: "0x" };
    },
    async readContract({ functionName }) {
      if (functionName === "balanceOf") return 10_000_000n;
      if (functionName === "decimals") return 6;
      if (functionName === "symbol") return "USDC";
      return 0n;
    },
    ...overrides,
  };
}

function run(input, client = fakeClient(), opts = {}) {
  return preflight(input, {
    clientFactory: () => client,
    now: NOW,
    resolveHost: async () => ["93.184.216.34"],
    ...opts,
  });
}

async function sellerManifest(overrides = {}) {
  const payload = {
    spec: SELLER_PAYOUT_MANIFEST_SPEC,
    seller: "seller.example",
    chainId: 8453,
    payTo: [PAY_TO],
    issuedAt: new Date(NOW - 60_000).toISOString(),
    expiresAt: new Date(NOW + 3_600_000).toISOString(),
    signer: SELLER_SIGNER.address,
    ...overrides,
  };
  const signature = await SELLER_SIGNER.signMessage({ message: canonicalStable(payload) });
  return { ...payload, signature };
}

const NOW_MS = NOW;
function termsManifest(overrides = {}) {
  const payload = {
    spec: SELLER_TERMS_MANIFEST_SPEC,
    seller: "seller.example",
    chainId: 8453,
    terms: [
      {
        resource: "https://vex402.online/verify",
        network: "eip155:8453",
        asset: USDC,
        amount: "10000",
        maxTimeoutSeconds: 60,
      },
    ],
    issuedAt: new Date(NOW - 60_000).toISOString(),
    expiresAt: new Date(NOW + 3_600_000).toISOString(),
    signer: SELLER_SIGNER.address,
    ...overrides,
  };
  return SELLER_SIGNER
    .signMessage({ message: canonicalStable(payload) })
    .then((signature) => ({ ...payload, signature }));
}

function manifestFetch(manifest, { ok = true, status = 200 } = {}) {
  return async () => ({
    ok,
    status,
    async text() {
      return JSON.stringify(manifest);
    },
  });
}

function payment(overrides = {}) {
  return {
    kind: "payment",
    payment: {
      scheme: "exact",
      network: "eip155:8453",
      asset: USDC,
      amount: "10000",
      payTo: PAY_TO,
      resource: "https://vex402.online/verify",
      maxTimeoutSeconds: 60,
      ...overrides.payment,
    },
    from: FROM,
    policy: {
      maxAmountUsd: 0.25,
      allowedResourceHosts: ["vex402.online"],
      ...overrides.policy,
    },
  };
}

function tx(data, overrides = {}) {
  return {
    kind: "transaction",
    chainId: 8453,
    from: FROM,
    to: USDC,
    data,
    value: "0",
    ...overrides,
  };
}

test("payment: canonical USDC with enough balance is PASS and the receipt verifies", async () => {
  const out = await run(payment());
  assert.equal(out.verdict, "PASS");
  assert.equal(out.sign_allowed, true);
  assert.match(out.summary, /passed at this block/);
  assert.equal(out.requires_ack, false);
  assert.equal(out.intentHash, out.receipt.intentHash);
  assert.equal(out.block.number, 123);
  assert.equal(out.block.ageSeconds, 0);
  assert.ok(out.checked.includes("block_freshness"));
  assert.ok(out.checked.includes("payer_balance"));
  assert.ok(out.checked.includes("resource_host"));
  assert.ok(!out.notChecked.includes("resource identity"));
  assert.ok(out.notChecked.includes("sanctions screening"));
  assert.ok(out.notChecked.includes("counterparty identity / tool metadata"));
  assert.ok(out.notChecked.includes("payTo ownership / proven seller payout wallet"));
  assert.ok(out.notChecked.includes("obligation state (idempotency key, cumulative spend, grant balance)"));
  assert.ok(out.notChecked.includes("prompt injection / hidden Unicode in tool output"));
  assert.equal(verifyReceipt(out.receipt, { now: NOW }).valid, true);
});

test("payment: a known dollar stable other than USDC is recognized, not flagged", async () => {
  const out = await run(payment({ payment: { asset: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2" } })); // USDT on Base
  assert.equal(out.verdict, "PASS");
  assert.ok(!out.reasons.some((r) => r.code === "non_canonical_asset"));
  assert.ok(out.checked.includes("asset"));
  assert.ok(out.notChecked.some((n) => n.startsWith("USDT parity")));
});

test("payment: a stable above the policy cap blocks and states the parity assumption", async () => {
  const out = await run(payment({
    payment: { asset: "0xfde4c96c8593536e31f229ea8f37b2ada2699bb2", amount: "1000000" },
  }));
  const reason = out.reasons.find((r) => r.code === "amount_over_policy");
  assert.ok(reason, "expected the amount cap to block");
  assert.match(reason.message, /parity assumed/);
});

test("payment: a volatile token is cautioned because it cannot be priced in USD", async () => {
  const out = await run(payment({ payment: { asset: "0x4200000000000000000000000000000000000006" } })); // WETH on Base
  assert.ok(out.reasons.some((r) => r.code === "volatile_asset"));
});

test("payment: an unknown token on a known chain is still cautioned", async () => {
  const out = await run(payment({ payment: { asset: "0x1234567890123456789012345678901234567890" } }));
  assert.ok(out.reasons.some((r) => r.code === "non_canonical_asset"));
});

test("payment: a resource with no binding policy is CAUTION, not a claimed resource check", async () => {
  const out = await run(payment({
    payment: { resource: "https://evil.example/steal" },
    policy: { allowedResourceHosts: undefined },
  }));
  assert.equal(out.verdict, "CAUTION");
  assert.equal(out.sign_allowed, true);
  assert.equal(out.requires_ack, true);
  assert.ok(out.checked.includes("resource_url"));
  assert.ok(!out.checked.includes("resource"));
  assert.ok(!out.checked.includes("resource_host"));
  assert.ok(out.notChecked.includes("resource identity"));
  assert.ok(out.reasons.some((r) => r.code === "resource_identity_unverified"));
});

test("payment: allowedResourceHosts makes a foreign resource host BLOCK", async () => {
  const out = await run(payment({ payment: { resource: "https://evil.example/steal" } }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "resource_host_not_allowed"));
  assert.ok(out.checked.includes("resource_url"));
  assert.ok(!out.checked.includes("resource_host"));
});

test("payment: expectedResource binds the exact resource URL and passes", async () => {
  const out = await run(payment({
    policy: {
      allowedResourceHosts: undefined,
      expectedResource: "https://vex402.online/verify",
    },
  }));
  assert.equal(out.verdict, "PASS");
  assert.ok(out.checked.includes("resource"));
  assert.ok(!out.checked.includes("resource_host"));
  assert.ok(!out.notChecked.includes("resource identity"));
});

test("payment: a malformed allowedResourceHosts entry is a 400", async () => {
  await assert.rejects(
    () => run(payment({ policy: { allowedResourceHosts: ["https://vex402.online"] } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
});

test("payment: caller-supplied seller payout wallets are an allowlist, not a binding", async () => {
  const out = await run(payment({ policy: { sellerPayoutWallets: [PAY_TO] } }));
  assert.equal(out.verdict, "PASS");
  assert.ok(out.checked.includes("payee_payout_allowlist"));
  assert.ok(!out.checked.includes("payee_payout_binding"));
  assert.equal(out.payeeBinding.source, "caller_allowlist");
  assert.equal(out.payeeBinding.matched, true);
  assert.ok(out.notChecked.includes("payTo ownership / proven seller payout wallet"));
  assert.ok(out.notChecked.includes("independent payee ownership proof (caller-supplied payout allowlist only)"));
});

test("payment: a seller-signed manifest from a pinned HTTPS origin is a real binding", async () => {
  const manifest = await sellerManifest();
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "PASS");
  assert.ok(out.checked.includes("payee_payout_binding"));
  assert.equal(out.payeeBinding.source, "seller_manifest");
  assert.equal(out.payeeBinding.origin, "https://seller.example");
  assert.equal(out.payeeBinding.signer, SELLER_SIGNER.address.toLowerCase());
  assert.match(out.payeeBinding.manifestHash, /^[0-9a-f]{64}$/);
  assert.ok(out.notChecked.includes("payTo ownership / proven seller payout wallet"));
  assert.ok(out.notChecked.includes("payee wallet ownership (seller-signed manifest only)"));
  const verified = verifyReceipt(out.receipt, { now: NOW, intent: out.intent });
  assert.equal(verified.valid, true);
  assert.equal(verified.payeeBinding.source, "seller_manifest");
  assert.equal(verified.payeeBinding.origin, "https://seller.example");
});

test("payment: a seller-signed manifest naming a different payTo is BLOCK", async () => {
  const manifest = await sellerManifest({ payTo: [SPENDER] });
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_not_payout_wallet"));
  assert.equal(out.payeeBinding.source, "seller_manifest");
  assert.equal(out.payeeBinding.matched, false);
});

test("payment: a manifest with a bad signature is BLOCK, not a binding", async () => {
  const manifest = await sellerManifest();
  manifest.signature = "0x" + "11".repeat(65);
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_manifest_signature_invalid"));
  assert.ok(!out.checked.includes("payee_payout_binding"));
});

test("payment: an unavailable manifest is CAUTION and keeps payTo ownership unchecked", async () => {
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch({}, { ok: false, status: 503 }) },
  );
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "payee_manifest_unavailable"));
  assert.ok(!out.checked.includes("payee_payout_binding"));
  assert.ok(out.notChecked.includes("payTo ownership / proven seller payout wallet"));
});

test("payment: sellerTermsManifest matching the challenge records terms_match", async () => {
  const manifest = await termsManifest();
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "PASS");
  assert.ok(out.checked.includes("terms_match"));
  assert.equal(out.termsBinding.source, "seller_terms_manifest");
  assert.equal(out.termsBinding.matched, true);
  assert.equal(out.termsBinding.origin, "https://seller.example");
  assert.equal(out.termsBinding.signer, SELLER_SIGNER.address.toLowerCase());
  assert.match(out.termsBinding.manifestHash, /^[0-9a-f]{64}$/);
  assert.ok(out.notChecked.some((n) => n.startsWith("seller terms accuracy")));
});

test("payment: sellerTermsManifest amount mismatch blocks with terms_mismatch", async () => {
  const manifest = await termsManifest({ terms: [{ resource: "https://vex402.online/verify", network: "eip155:8453", asset: USDC, amount: "20000", maxTimeoutSeconds: 60 }] });
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "terms_mismatch"));
  assert.equal(out.termsBinding.matched, false);
  assert.equal(out.termsBinding.field, "amount");
});

test("payment: sellerTermsManifest asset mismatch blocks with terms_mismatch", async () => {
  const OTHER = "0x1111111111111111111111111111111111111111";
  const manifest = await termsManifest({ terms: [{ resource: "https://vex402.online/verify", network: "eip155:8453", asset: OTHER, amount: "10000", maxTimeoutSeconds: 60 }] });
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "terms_mismatch"));
  assert.equal(out.termsBinding.field, "asset");
});

test("payment: sellerTermsManifest network mismatch blocks with terms_mismatch", async () => {
  const manifest = await termsManifest({ terms: [{ resource: "https://vex402.online/verify", network: "eip155:84532", asset: USDC, amount: "10000", maxTimeoutSeconds: 60 }] });
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "terms_mismatch"));
  assert.equal(out.termsBinding.field, "network");
});

test("payment: sellerTermsManifest a resource with no published terms is CAUTION", async () => {
  const manifest = await termsManifest({ terms: [{ resource: "https://other.example/other", network: "eip155:8453", asset: USDC, amount: "10000", maxTimeoutSeconds: 60 }] });
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "terms_resource_unlisted"));
  assert.equal(out.termsBinding.matched, false);
});

test("payment: sellerTermsManifest a bad signature blocks", async () => {
  const manifest = await termsManifest();
  manifest.signature = "0x" + "11".repeat(65);
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "terms_manifest_signature_invalid"));
});

test("payment: sellerTermsManifest expectedSigner mismatch blocks", async () => {
  const manifest = await termsManifest();
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: {
          url: "https://seller.example/.well-known/verify402.json",
          expectedSigner: "0x9999999999999999999999999999999999999999",
        },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "terms_manifest_signer_mismatch"));
});

test("payment: sellerTermsManifest an expired manifest blocks", async () => {
  const manifest = await termsManifest({ expiresAt: new Date(NOW - 1_000).toISOString() });
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "terms_manifest_expired"));
});

test("payment: sellerTermsManifest a fetch failure is CAUTION", async () => {
  const out = await run(
    payment({
      policy: {
        sellerTermsManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: async () => { throw new Error("connection reset"); } },
  );
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "terms_manifest_unavailable"));
});

test("payment: sellerPayoutManifest rejects HTTP and private hosts", async () => {
  await assert.rejects(
    () => run(payment({ policy: { sellerPayoutManifest: { url: "http://seller.example/manifest.json" } } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
  await assert.rejects(
    () => run(payment({ policy: { sellerPayoutManifest: { url: "https://localhost/manifest.json" } } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
});

test("payment: a manifest host that resolves to a private address is BLOCK before fetch", async () => {
  let fetched = false;
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    {
      resolveHost: async () => ["127.0.0.1"],
      fetchImpl: async () => {
        fetched = true;
        throw new Error("should not fetch");
      },
    },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_manifest_invalid"));
  assert.equal(fetched, false);
});

test("payment: an oversized manifest is BLOCK without parsing", async () => {
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async text() { return "x".repeat(70 * 1024); },
      }),
    },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_manifest_invalid"));
  assert.ok(!out.checked.includes("payee_payout_binding"));
});

test("payment: expectedSigner mismatch is BLOCK", async () => {
  const manifest = await sellerManifest();
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: {
          url: "https://seller.example/.well-known/verify402.json",
          expectedSigner: SPENDER,
        },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_manifest_signer_mismatch"));
  assert.ok(!out.checked.includes("payee_payout_binding"));
});

test("payment: expired manifest is BLOCK", async () => {
  const manifest = await sellerManifest({ expiresAt: new Date(NOW - 1_000).toISOString() });
  const out = await run(
    payment({
      policy: {
        sellerPayoutManifest: { url: "https://seller.example/.well-known/verify402.json" },
      },
    }),
    fakeClient(),
    { fetchImpl: manifestFetch(manifest) },
  );
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_manifest_expired"));
  assert.ok(!out.checked.includes("payee_payout_binding"));
});

test("payment: payTo outside the seller payout wallets is BLOCK", async () => {
  const out = await run(payment({ policy: { sellerPayoutWallets: [SPENDER] } }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_not_payout_wallet"));
});

test("payment: a settled idempotency key is BLOCK", async () => {
  const out = await run(payment({
    payment: { idempotencyKey: "pay-1" },
    policy: { obligation: { settledKeys: ["pay-1"] } },
  }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "obligation_already_settled"));
  assert.equal(out.obligation.settled, true);
  assert.ok(out.notChecked.includes("obligation ledger persistence / cross-process enforcement"));
});

test("payment: cumulative spend over the grant is BLOCK", async () => {
  const out = await run(payment({
    payment: { idempotencyKey: "pay-2" },
    policy: { obligation: { spentUsd: 0.25, grantUsd: 0.25 } },
  }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "cumulative_spend_over_grant"));
  assert.equal(out.obligation.projectedSpentUsd, 0.26);
});

test("payment: cumulative spend inside the grant is checked and PASS", async () => {
  const out = await run(payment({
    payment: { idempotencyKey: "pay-3" },
    policy: { obligation: { spentUsd: 0.24, grantUsd: 0.25 } },
  }));
  assert.equal(out.verdict, "PASS");
  assert.ok(out.checked.includes("obligation_key"));
  assert.ok(out.checked.includes("cumulative_spend"));
  assert.ok(out.checked.includes("grant_balance"));
  assert.ok(!out.notChecked.includes("obligation state (idempotency key, cumulative spend, grant balance)"));
  assert.ok(out.notChecked.includes("obligation replay ledger (no settledKeys supplied)"));
  assert.equal(out.obligation.projectedSpentUsd, 0.25);
  assert.equal(out.obligation.remainingUsd, 0.01);
});

test("payment: settled keys without an idempotency key is CAUTION, not PASS", async () => {
  const out = await run(payment({
    policy: { obligation: { settledKeys: ["pay-1"] } },
  }));
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "obligation_key_missing"));
});

test("payment: obligation state with an unpriceable asset does not claim a spend check", async () => {
  const out = await run(payment({
    payment: { asset: SPENDER },
    policy: { maxAmountUsd: null, obligation: { spentUsd: 0, grantUsd: 1 } },
  }));
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "obligation_amount_unavailable"));
  assert.ok(out.notChecked.includes("obligation spend in USD"));
  assert.ok(!out.checked.includes("cumulative_spend"));
});

test("payment: malformed obligation policy is a 400", async () => {
  await assert.rejects(
    () => run(payment({ policy: { obligation: { settledKeys: "pay-1" } } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
  await assert.rejects(
    () => run(payment({ policy: { obligation: { spentUsd: 0.1 } } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
  await assert.rejects(
    () => run(payment({ policy: { sellerPayoutWallets: [PAY_TO, 7] } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
});

test("payment: obligation state is bound into the receipt", async () => {
  const body = payment({
    payment: { idempotencyKey: "pay-bound" },
    policy: { obligation: { settledKeys: ["pay-old"], spentUsd: 0.01, grantUsd: 1 } },
  });
  const out = await run(body);
  assert.equal(out.verdict, "PASS");
  assert.equal(verifyReceipt(out.receipt, { now: NOW, intent: out.intent, request: body }).valid, true);

  const changed = {
    ...out.intent,
    policy: {
      ...out.intent.policy,
      obligation: { ...out.intent.policy.obligation, spentUsd: 0.02 },
    },
  };
  assert.equal(
    verifyReceipt(out.receipt, { now: NOW, intent: changed, request: body }).reason,
    "intent_mismatch",
  );
});

test("payment: an unsupported but real network gets a reason that says so", async () => {
  const out = await run(payment({ payment: { network: "eip155:56" } }));
  assert.equal(out.verdict, "BLOCK");
  const reason = out.reasons.find((r) => r.code === "unsupported_network");
  assert.ok(reason);
  assert.match(reason.message, /not supported by this instance/);
  assert.match(reason.message, /eip155:8453/);
  assert.doesNotMatch(reason.message, /not a known x402/);
});

test("payment: non-canonical asset is CAUTION; an explicit asset allowlist makes it BLOCK", async () => {
  const out = await run(payment({ payment: { asset: SPENDER }, policy: { maxAmountUsd: null } }));
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "non_canonical_asset"));

  const blocked = await run(payment({ payment: { asset: SPENDER }, policy: { allowedAssets: [USDC], maxAmountUsd: null } }));
  assert.equal(blocked.verdict, "BLOCK");
  assert.ok(blocked.reasons.some((r) => r.code === "asset_not_allowed"));
});

test("payment: amount above the policy cap is BLOCK", async () => {
  const out = await run(payment({ payment: { amount: "100000000" } }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "amount_over_policy"));
});

test("payment: insufficient payer balance is BLOCK", async () => {
  const client = fakeClient({
    async readContract() {
      return 1n;
    },
  });
  const out = await run(payment(), client);
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "insufficient_balance"));
});

test("payment: expired authorization is BLOCK", async () => {
  const out = await run(payment({ payment: { extra: { validBefore: Math.floor(NOW / 1000) - 1 } } }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "authorization_expired"));
});

test("payment: payTo outside the allowlist is BLOCK", async () => {
  const out = await run(payment({ policy: { allowedPayTo: [SPENDER] } }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "payee_not_allowed"));
});

test("payment: a mixed-case address with a bad checksum is BLOCK", async () => {
  const out = await run(payment({ payment: { payTo: "0xAAEF086DD4e436c69d6d0F684b4c9F43392df9cb" } }));
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "invalid_payee"));
});

test("payment: chainId that contradicts the network is BLOCK", async () => {
  const out = await run({ ...payment(), chainId: 1 });
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "chain_mismatch"));
});

test("payment: malformed policy is a 400, not a verdict", async () => {
  await assert.rejects(
    () => run(payment({ policy: { maxAmountUsd: "nope" } })),
    (e) => e instanceof PreflightError && e.status === 400 && e.code === "invalid_policy",
  );
});

test("payment: Solana request is validated structurally without an EVM RPC", async () => {
  const out = await run({
    kind: "payment",
    payment: {
      scheme: "exact",
      network: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
      asset: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      amount: "10000",
      payTo: "BdcsYodhwWUhLTuL5FJ3m8D4u4wVy8KMw7vAvPVucAbJ",
      resource: "https://vex402.online/verify",
      maxTimeoutSeconds: 60,
    },
    policy: { maxAmountUsd: 0.25, allowedResourceHosts: ["vex402.online"] },
  }, null);
  assert.equal(out.verdict, "PASS");
  assert.equal(out.block, null);
  assert.doesNotMatch(out.summary, /at this block/, "no block was read");
  assert.ok(out.notChecked.includes("solana slot binding"));
  assert.ok(out.checked.includes("asset"));
  assert.ok(out.checked.includes("resource_host"));
});

test("transaction: a plain ERC-20 transfer that simulates is PASS", async () => {
  const data = encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1_000_000n] });
  const out = await run(tx(data));
  assert.equal(out.verdict, "PASS");
  assert.equal(out.decoded.action, "transfer");
  assert.equal(out.simulation.status, "ok");
});

test("transaction: an unlimited approval is CAUTION by default and BLOCK under policy", async () => {
  const data = encodeFunctionData({ abi: ABI_APPROVE, functionName: "approve", args: [SPENDER, 2n ** 256n - 1n] });
  const cautioned = await run(tx(data));
  assert.equal(cautioned.verdict, "CAUTION");
  assert.ok(cautioned.reasons.some((r) => r.code === "unlimited_approval"));

  const blocked = await run(tx(data, { policy: { forbidUnlimitedApproval: true } }));
  assert.equal(blocked.verdict, "BLOCK");
  assert.ok(blocked.reasons.some((r) => r.code === "unlimited_approval" && r.severity === "block"));
});

test("transaction: an amount just below the maximum is still unlimited, a large real one is not", async () => {
  const at = (amount) => run(tx(encodeFunctionData({ abi: ABI_APPROVE, functionName: "approve", args: [SPENDER, amount] }), { policy: { forbidUnlimitedApproval: true } }));
  for (const amount of [2n ** 256n - 2n, 2n ** 255n - 1n, 2n ** 160n - 1n, 2n ** 128n]) assert.equal((await at(amount)).verdict, "BLOCK", String(amount));
  const real = await at(10n ** 33n); // more base units than the whole supply of SHIB
  assert.ok(!real.reasons.some((r) => r.code === "unlimited_approval"));
});

test("transaction: a revert is BLOCK", async () => {
  const data = encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1n] });
  const client = fakeClient({
    async call() {
      const err = new Error("execution reverted");
      err.name = "CallExecutionError";
      throw err;
    },
  });
  const out = await run(tx(data), client);
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "simulation_revert"));
});

test("transaction: unknown calldata is CAUTION, not a silent pass", async () => {
  const out = await run(tx("0xdeadbeef" + "00".repeat(32)));
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "unrecognized_calldata"));
});

test("transaction: calldata sent to an EOA is BLOCK", async () => {
  const data = encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1n] });
  const client = fakeClient({ async getCode() { return "0x"; } });
  const out = await run(tx(data), client);
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "target_not_contract"));
});

test("transaction: no from address means no simulation, so CAUTION", async () => {
  const data = encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1n] });
  const out = await run({ ...tx(data), from: undefined });
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "simulation_skipped_no_from"));
});

test("transaction: an empty, valueless call is a CAUTION no-op", async () => {
  const out = await run({ kind: "transaction", chainId: 8453, from: FROM, to: USDC, data: "0x", value: "0" });
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "noop_transaction"));
});

test("chain unavailable: the gate fails closed with no receipt", async () => {
  const client = fakeClient({
    async getBlock() {
      throw new Error("rpc down");
    },
  });
  await assert.rejects(
    () => run(payment(), client),
    (e) => e instanceof PreflightError && e.status === 503 && e.code === "chain_unavailable",
  );
});

test("block freshness: a block older than 30s is CAUTION", async () => {
  const client = fakeClient({
    async getBlock() {
      return { number: 123n, hash: BLOCK_HASH, timestamp: BigInt(NOW / 1000 - 31) };
    },
  });
  const out = await run(payment(), client);
  assert.equal(out.verdict, "CAUTION");
  assert.equal(out.requires_ack, true);
  assert.equal(out.block.ageSeconds, 31);
  assert.ok(out.checked.includes("block_freshness"));
  assert.ok(out.reasons.some((r) => r.code === "stale_block" && r.severity === "caution"));
});

test("block freshness: a block older than 120s is BLOCK", async () => {
  const client = fakeClient({
    async getBlock() {
      return { number: 123n, hash: BLOCK_HASH, timestamp: BigInt(NOW / 1000 - 121) };
    },
  });
  const out = await run(payment(), client);
  assert.equal(out.verdict, "BLOCK");
  assert.equal(out.sign_allowed, false);
  assert.equal(out.block.ageSeconds, 121);
  assert.ok(out.reasons.some((r) => r.code === "stale_block" && r.severity === "block"));
});

test("block freshness: a block without a timestamp fails closed", async () => {
  const client = fakeClient({
    async getBlock() {
      return { number: 123n, hash: BLOCK_HASH };
    },
  });
  await assert.rejects(
    () => run(payment(), client),
    (e) => e instanceof PreflightError && e.status === 503 && e.code === "chain_unavailable",
  );
});

test("transaction: a value cap is enforced and the response stays JSON-safe", async () => {
  const out = await run({
    kind: "transaction",
    chainId: 8453,
    to: USDC,
    data: "0x",
    value: "1000000000000000000",
    policy: { maxValueEth: 0.1 },
  });
  assert.equal(out.verdict, "BLOCK");
  assert.ok(out.reasons.some((r) => r.code === "value_over_policy"));
  assert.equal(typeof out.intent.policy.maxValueWei, "string");
  assert.doesNotThrow(() => JSON.stringify(out));
});

test("transaction: a V3 exactInputSingle decodes and a 1-wei minimum is CAUTION", async () => {
  const ABI_V3 = parseAbi([
    "function exactInputSingle((address tokenIn, address tokenOut, uint24 fee, address recipient, uint256 deadline, uint256 amountIn, uint256 amountOutMinimum, uint160 sqrtPriceLimitX96) params) payable returns (uint256 amountOut)",
  ]);
  const data = encodeFunctionData({
    abi: ABI_V3,
    functionName: "exactInputSingle",
    args: [{
      tokenIn: USDC,
      tokenOut: RECIPIENT,
      fee: 500,
      recipient: FROM,
      deadline: Math.floor(NOW / 1000) + 600,
      amountIn: 1_000_000n,
      amountOutMinimum: 1n,
      sqrtPriceLimitX96: 0n,
    }],
  });
  const out = await run(tx(data));
  assert.equal(out.decoded.action, "swap");
  assert.equal(out.decoded.protocol, "uniswap-v3");
  assert.equal(out.decoded.amountOutMinimum, "1");
  assert.equal(out.verdict, "CAUTION");
  assert.ok(out.reasons.some((r) => r.code === "minimal_min_out"));
});

test("receipt: tampering invalidates the signature and expiry is enforced", async () => {
  const out = await run(payment());
  const tampered = { ...out.receipt, verdict: "BLOCK" };
  assert.deepEqual(verifyReceipt(tampered, { now: NOW }), { valid: false, reason: "bad_signature" });

  const expired = verifyReceipt(out.receipt, { now: NOW + 10 * 60 * 1000 });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, "expired");
});

test("receipt: a missing or unknown receipt is rejected", () => {
  assert.equal(verifyReceipt(null).valid, false);
  assert.equal(verifyReceipt({ spec: "something-else", signature: "00" }).reason, "unknown_spec");
});

test("H-8: a receipt verifies only against the exact intent and request it covered", async () => {
  const body = payment();
  const out = await run(body);

  const bound = verifyReceipt(out.receipt, { now: NOW, intent: out.intent, request: body });
  assert.equal(bound.valid, true);
  assert.equal(bound.reason, null);
  assert.equal(bound.intentBound, true);
  assert.equal(bound.requestBound, true);
  assert.equal(bound.intentHash, intentHash(out.intent));
  assert.equal(bound.requestHash, out.receipt.requestHash);

  // A changed request field must fail even when the gate's normalized intent
  // is supplied: the signed request hash covers the caller's original body.
  const changedBody = {
    ...body,
    payment: { ...body.payment, amount: "20000" },
  };
  assert.equal(
    verifyReceipt(out.receipt, { now: NOW, intent: out.intent, request: changedBody }).reason,
    "request_mismatch",
  );

  // A changed normalized intent must fail independently.
  const changedIntent = {
    ...out.intent,
    payment: { ...out.intent.payment, amount: "20000" },
  };
  assert.equal(
    verifyReceipt(out.receipt, { now: NOW, intent: changedIntent, request: body }).reason,
    "intent_mismatch",
  );

  // A missing caller field is not a wildcard.
  const missingField = { ...body, payment: { ...body.payment } };
  delete missingField.payment.payTo;
  assert.equal(
    verifyReceipt(out.receipt, { now: NOW, request: missingField }).reason,
    "request_mismatch",
  );

  // The old form stays valid, but it explicitly says it was not bound.
  const legacy = verifyReceipt(out.receipt, { now: NOW });
  assert.equal(legacy.valid, true);
  assert.equal(legacy.intentBound, false);
  assert.equal(legacy.requestBound, false);

  assert.equal(verifyReceipt(out.receipt, { now: NOW, intent: null }).reason, "invalid_intent");
  assert.equal(verifyReceipt(out.receipt, { now: NOW, request: [] }).reason, "invalid_request");
  assert.equal(
    verifyReceipt(out.receipt, { now: NOW, intent: { ...out.intent, kind: "transaction" } }).reason,
    "intent_mismatch",
  );
});

test("H-8: expired receipts fail even when the intent and request match", async () => {
  const body = payment();
  const out = await run(body);
  const expired = verifyReceipt(out.receipt, {
    now: NOW + 10 * 60 * 1000,
    intent: out.intent,
    request: body,
  });
  assert.equal(expired.valid, false);
  assert.equal(expired.reason, "expired");
});

// --- H-4: transaction chainId is mandatory and typed ------------------------

test("H-4: transaction without chainId returns 400 missing_chain (no Ethereum default)", async () => {
  const input = tx("0x");
  delete input.chainId;
  await assert.rejects(
    () => run(input),
    (err) => err instanceof PreflightError && err.status === 400 && err.code === "missing_chain",
  );
});

test("H-4: numeric-string chainId is rejected as invalid_chain", async () => {
  await assert.rejects(
    () => run(tx("0x", { chainId: "8453" })),
    (err) => err.status === 400 && err.code === "invalid_chain",
  );
});

test("H-4: unsupported chainId is 400 unsupported_chain, not a guessed simulation", async () => {
  await assert.rejects(
    () => run(tx("0x", { chainId: 999999 })),
    (err) => err.status === 400 && err.code === "unsupported_chain",
  );
});

test("H-4: contract code is read on the named chain, not a default chain", async () => {
  const data = encodeFunctionData({
    abi: ABI_TRANSFER,
    functionName: "transfer",
    args: [RECIPIENT, 1n],
  });
  const clientFor = (chainId) => fakeClient({
    async getCode() { return chainId === 8453 ? "0x6000" : "0x"; },
  });

  const onBase = await preflight(tx(data), { clientFactory: clientFor, now: NOW });
  assert.ok(onBase.checked.includes("contract_code"), "Base sees bytecode");
  assert.ok(!onBase.reasons.some((r) => r.code === "target_not_contract"), "Base is not called an EOA");

  const onMainnet = await preflight(tx(data, { chainId: 1 }), { clientFactory: clientFor, now: NOW });
  assert.equal(onMainnet.verdict, "BLOCK");
  assert.ok(onMainnet.reasons.some((r) => r.code === "target_not_contract"), "mainnet sees an EOA at the same address");
});

// --- Gate-only chains (OP Mainnet) ------------------------------------------

test("OP Mainnet (10): a transaction intent is read and simulated on chain 10", async () => {
  const data = encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1n] });
  const asked = [];
  const clientFor = (chainId) => { asked.push(chainId); return fakeClient(); };
  const out = await preflight(tx(data, { chainId: 10 }), { clientFactory: clientFor, now: NOW });
  assert.deepEqual([...new Set(asked)], [10], "only chain 10 is read");
  assert.ok(out.checked.includes("chain"));
  assert.ok(out.checked.includes("contract_code"));
  assert.ok(!out.reasons.some((r) => r.code === "unsupported_chain"));
});

test("OP, BNB, Polygon, Avalanche: paid routes and the gate accept them, payment rails still refuse them", async () => {
  const { requireChainId, gateChain, GATE_CHAINS, CHAINS } = await import("../src/config.mjs");
  const { clientFor, gateClientFor } = await import("../src/measure.mjs");
  for (const [id, native] of [[10, "ETH"], [56, "BNB"], [137, "POL"], [43114, "AVAX"]]) {
    assert.ok(gateChain(id), `the gate can read chain ${id}`);
    assert.equal(gateChain(id).nativeSymbol, native, `chain ${id} names its native coin`);
    assert.equal(requireChainId({ chainId: id }), id, `paid routes accept chain ${id}`);
    assert.equal(clientFor(id).chain.id, id, `the measurement client targets chain ${id}`);
    assert.equal(gateClientFor(id).chain.id, id, `the gate client targets chain ${id}`);
    assert.ok(!GATE_CHAINS[id], `chain ${id} is listed once`);
    const out = await run(payment({ payment: { network: `eip155:${id}` } }));
    assert.equal(out.verdict, "BLOCK");
    assert.ok(out.reasons.some((r) => r.code === "unsupported_network"), `chain ${id} is not an x402 payment rail`);
  }
  for (const id of Object.keys(GATE_CHAINS)) assert.ok(!CHAINS[id], `gate-only chain ${id} is not a measurement venue`);
});

test("every gate-only chain: right viem chain, a client, tokens, and refused by paid routes", async () => {
  const { requireChainId, GATE_CHAINS } = await import("../src/config.mjs");
  const { gateClientFor } = await import("../src/measure.mjs");
  const { TOKEN_REGISTRY, knownNetworks } = await import("../src/tokens.mjs");
  const payment = new Set(knownNetworks().map((n) => n.id));
  assert.equal(Object.keys(GATE_CHAINS).length, 15, "15 gate-only chains (OP, BNB, Polygon, Avalanche moved to paid checks in 3.5.0)");
  for (const [id, c] of Object.entries(GATE_CHAINS)) {
    const n = Number(id);
    assert.equal(gateClientFor(n).chain.id, n, `${c.name}: the client targets chain ${id}`);
    assert.ok(c.nativeSymbol, `${c.name}: native coin named`);
    assert.ok(c.rpcEnv.endsWith("_RPC_URL") && c.rpcDefault.startsWith("https://"), `${c.name}: rpc config`);
    assert.throws(() => requireChainId({ chainId: n }), (e) => e.code === "unsupported_chain", `${c.name}: paid routes refuse it`);
    const reg = TOKEN_REGISTRY[`eip155:${id}`];
    assert.ok(reg?.gateOnly, `${c.name}: gate-only token entry`);
    assert.ok(Object.values(reg.tokens).some((t) => t.kind === "stable"), `${c.name}: at least one dollar coin`);
    assert.ok(!payment.has(`eip155:${id}`), `${c.name}: not listed as a payment network`);
  }
});

test("a gate-only chain transaction is read on that chain (BNB Chain 56)", async () => {
  const data = encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1n] });
  const asked = [];
  const out = await preflight(tx(data, { chainId: 56 }), { clientFactory: (id) => { asked.push(id); return fakeClient(); }, now: NOW });
  assert.deepEqual([...new Set(asked)], [56]);
  assert.ok(out.checked.includes("contract_code"));
});

// --- M-5: payment PASS must disclose that it is structural-only -------------

test("M-5: payment with no from is PASS but structural_only and names the gap", async () => {
  const input = payment({ from: undefined });
  delete input.from;
  const out = await run(input);
  assert.equal(out.verdict, "PASS", "backward-compatible verdict");
  assert.equal(out.structural_only, true);
  assert.ok(out.structural_only_reasons.some((r) => /no payer/i.test(r)));
});

test("M-5: payment with no proof is PASS but structural_only and names the gap", async () => {
  const out = await run(payment());
  assert.equal(out.verdict, "PASS");
  assert.equal(out.structural_only, true);
  assert.ok(out.structural_only_reasons.some((r) => /no payment proof/i.test(r)));
  assert.ok(out.notChecked.includes("payment proof / signed payload"));
});

test("M-5: testnet payment is structural_only even with from and proof", async () => {
  const input = payment({
    payment: { network: "eip155:84532", asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" },
  });
  input.proof = "0xsigned";
  const out = await run(input);
  assert.equal(out.verdict, "PASS");
  assert.equal(out.structural_only, true);
  assert.ok(out.structural_only_reasons.some((r) => /testnet/i.test(r)));
});

test("M-5: mainnet payment with from and proof is not marked structural_only", async () => {
  const input = payment();
  input.proof = "0xsigned";
  const out = await run(input);
  assert.equal(out.verdict, "PASS");
  assert.equal(out.structural_only, false);
});

// ---- second audit: what a token call can hide ----

const GRANTS = parseAbi([
  "function increaseAllowance(address spender, uint256 amount)",
  "function setApprovalForAll(address operator, bool approved)",
  "function approve(address token, address spender, uint160 amount, uint48 expiration)",
  "function permit(address owner, address spender, uint256 value, uint256 deadline, uint8 v, bytes32 r, bytes32 s)",
  "function permit(address holder, address spender, uint256 nonce, uint256 expiry, bool allowed, uint8 v, bytes32 r, bytes32 s)",
  "function multicall(bytes[] data)",
]);
const grant = (functionName, args) => encodeFunctionData({ abi: GRANTS, functionName, args });
const WORD = `0x${"11".repeat(32)}`;
const PERMIT2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const MAX = 2n ** 256n - 1n;

test("native coin sent beside a token call is a hard stop and is named", async () => {
  const calls = [
    encodeFunctionData({ abi: ABI_TRANSFER, functionName: "transfer", args: [RECIPIENT, 1n] }),
    encodeFunctionData({ abi: ABI_APPROVE, functionName: "approve", args: [SPENDER, 0n] }),
    grant("setApprovalForAll", [SPENDER, false]),
  ];
  for (const data of calls) {
    const bad = await run(tx(data, { transaction: { value: "5000000000000000000" } }));
    assert.equal(bad.verdict, "BLOCK");
    assert.ok(bad.reasons.some((r) => r.code === "native_value_with_token_call"));
    assert.match(bad.advice.explanation, /also sends 5 ETH/);
    const good = await run(tx(data));
    assert.ok(!good.reasons.some((r) => r.code === "native_value_with_token_call"));
  }
});

test("forbidUnlimitedApproval covers every common way to grant one", async () => {
  const calls = {
    increaseAllowance: [grant("increaseAllowance", [SPENDER, MAX])],
    setApprovalForAll: [grant("setApprovalForAll", [SPENDER, true])],
    permit: [grant("permit", [FROM, SPENDER, MAX, MAX, 27, WORD, WORD])],
    "dai permit": [grant("permit", [FROM, SPENDER, 0n, MAX, true, 27, WORD, WORD])],
    permit2: [grant("approve", [USDC, SPENDER, 2n ** 160n - 1n, 1]), PERMIT2],
    "96-bit maximum": [encodeFunctionData({ abi: ABI_APPROVE, functionName: "approve", args: [SPENDER, 2n ** 96n - 1n] })],
    "inside a multicall": [grant("multicall", [[encodeFunctionData({ abi: ABI_APPROVE, functionName: "approve", args: [SPENDER, MAX] })]])],
  };
  for (const [name, [data, to = USDC]] of Object.entries(calls)) {
    const input = tx(data, { transaction: { to } });
    const open = await run(input);
    assert.equal(open.verdict, "CAUTION", `${name} is never a pass`);
    assert.ok(open.reasons.some((r) => r.code === "unlimited_approval"), name);
    const strict = await run({ ...input, policy: { forbidUnlimitedApproval: true } });
    assert.equal(strict.verdict, "BLOCK", name);
    const listed = await run({ ...input, policy: { allowedSpenders: [RECIPIENT] } });
    assert.ok(listed.reasons.some((r) => r.code === "spender_not_allowed"), name);
  }
});

test("taking an NFT approval away is not reported as giving one", async () => {
  const out = await run(tx(grant("setApprovalForAll", [SPENDER, false])));
  assert.ok(!out.reasons.some((r) => /unlimited|spender/.test(r.code)));
  assert.match(out.advice.explanation, /Take away/);
});

const signInText = (extra = "", statement = "Log in.") => `example.com wants you to sign in with your Ethereum account:\n${FROM}\n\n${statement}\n\nURI: https://example.com\nVersion: 1\nChain ID: 1\nNonce: abcdefgh1234\nIssued At: ${new Date(NOW - 1000).toISOString()}\nExpiration Time: ${new Date(NOW + 600_000).toISOString()}${extra}`;
const signIn = (message) => run({ kind: "sign-in", signIn: { message }, expected: { host: "example.com" } });

test("a sign-in that grants more, or can be read two ways, is not a pass", async () => {
  assert.equal((await signIn(signInText())).verdict, "PASS");
  const grants = await signIn(signInText("\nResources:\n- urn:recap:abc"));
  assert.equal(grants.verdict, "CAUTION");
  assert.ok(grants.reasons.some((r) => r.code === "siwx_resources_granted"));
  const twice = [
    signInText("\nURI: https://evil.example"),
    signInText(`\n\nevil.example wants you to sign in with your Ethereum account:\n${SPENDER}`),
    signInText("", "Log in.\u200b"),
  ];
  for (const m of twice) {
    const out = await signIn(m);
    assert.equal(out.verdict, "BLOCK");
    assert.ok(out.reasons.some((r) => r.code === "siwx_ambiguous_message"));
  }
});
