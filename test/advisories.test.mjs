// Emergency stop: flagged contracts are blocked by the gate as the called
// contract, the approved spender, or the recipient; keys are scoped.
//
//   node --test test/advisories.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { encodeFunctionData, parseAbi } from "viem";
import { preflight } from "../src/preflight.mjs";
import {
  openAdvisoryStore, setAdvisoryStore, activeAdvisory, loadAdvisoryKeys, mayAct, sourceLabel,
  ADVISORY_REASON_CODE,
} from "../src/advisories.mjs";

const NOW = 1_800_000_000_000;
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const WETH = "0x4200000000000000000000000000000000000006";
const ROUTER = "0x2626664c2603336E57B271c5C0b26F421741e481";
const FROM = "0x1111111111111111111111111111111111111111";
const BAD = "0x00000000000000000000000000000000000bad00";
const sha = (s) => createHash("sha256").update(s).digest("hex");

function fakeClient() {
  return {
    async getBlock() { return { number: 123n, hash: `0x${"ab".repeat(32)}`, timestamp: BigInt(NOW / 1000) }; },
    async getCode() { return "0x6000"; },
    async call() { return { data: "0x" }; },
    async readContract({ functionName }) {
      if (functionName === "decimals") return 6;
      if (functionName === "symbol") return "USDC";
      return 0n;
    },
    async estimateGas() { return 100_000n; },
    async getGasPrice() { return 1_000_000_000n; },
  };
}
const run = (tx) => preflight({ kind: "transaction", transaction: { chainId: 8453, value: "0", ...tx }, from: FROM }, { clientFactory: () => fakeClient(), now: NOW });

const V3 = parseAbi(["function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) params)"]);
const swap = (recipient = FROM) => encodeFunctionData({ abi: V3, functionName: "exactInputSingle", args: [{ tokenIn: USDC, tokenOut: WETH, fee: 500, recipient, deadline: BigInt(NOW / 1000 + 300), amountIn: 100_000_000n, amountOutMinimum: 59_000_000_000_000_000n, sqrtPriceLimitX96: 0n }] });
const approve = (spender) => encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), functionName: "approve", args: [spender, 1_000_000n] });
const transfer = (to) => encodeFunctionData({ abi: parseAbi(["function transfer(address,uint256)"]), functionName: "transfer", args: [to, 1_000_000n] });
const codes = (r) => r.reasons.map((x) => x.code);

test("store: flag, read, lift, list; reasons are cleaned", () => {
  const s = openAdvisoryStore();
  const a = s.flag({ chainId: 8453, address: ROUTER, reason: "exploit‮ in progress\n\n", source: "verify402", now: NOW });
  assert.equal(a.address, ROUTER.toLowerCase());
  assert.equal(a.status, "active");
  assert.equal(a.reason, "exploit in progress");
  assert.equal(s.active(8453, ROUTER.toUpperCase().replace("0X", "0x")).address, ROUTER.toLowerCase());
  assert.equal(s.active(1, ROUTER), null, "a flag is per chain");
  assert.deepEqual(s.list({ now: NOW }).active.map((x) => x.address), [ROUTER.toLowerCase()]);
  assert.equal(s.lift({ chainId: 8453, address: ROUTER, source: "verify402", now: NOW + 1 }), true);
  assert.equal(s.lift({ chainId: 8453, address: ROUTER, source: "verify402", now: NOW + 2 }), false, "lifting twice changes nothing");
  assert.equal(s.active(8453, ROUTER), null);
  const l = s.list({ now: NOW + 3 });
  assert.equal(l.active.length, 0);
  assert.equal(l.recentlyLifted[0].liftedBy, "verify402");
  assert.throws(() => s.flag({ chainId: 8453, address: ROUTER, reason: "   ", source: "x" }), /reason is required/);
  assert.throws(() => s.flag({ chainId: 8453, address: "0x123", reason: "r", source: "x" }), /address/);
  s.close();
});

test("gate: nothing is flagged until a store is installed", async () => {
  setAdvisoryStore(null);
  assert.equal(activeAdvisory(8453, ROUTER), null);
  const r = await run({ to: ROUTER, data: swap() });
  assert.ok(!codes(r).includes(ADVISORY_REASON_CODE));
  assert.ok(!r.checked.includes("emergency_advisories"));
});

test("gate: a flagged router, spender or recipient is BLOCK; lifting restores the verdict", async () => {
  const s = openAdvisoryStore();
  setAdvisoryStore(s);
  try {
    const clean = await run({ to: ROUTER, data: swap() });
    assert.equal(clean.verdict, "PASS", JSON.stringify(clean.reasons));
    assert.ok(clean.checked.includes("emergency_advisories"));

    s.flag({ chainId: 8453, address: ROUTER, reason: "router exploit under investigation", source: "Example DEX (contract owner)", now: NOW });

    const called = await run({ to: ROUTER, data: swap() });
    assert.equal(called.verdict, "BLOCK");
    const reason = called.reasons.find((x) => x.code === ADVISORY_REASON_CODE);
    assert.match(reason.message, /called contract .* flagged unsafe by Example DEX \(contract owner\).*router exploit under investigation/);
    assert.equal(called.sign_allowed, false);
    assert.ok(called.advice.fixes.some((f) => f.for === ADVISORY_REASON_CODE), "the agent is told what to do");

    const approval = await run({ to: USDC, data: approve(ROUTER) });
    assert.equal(approval.verdict, "BLOCK");
    assert.match(approval.reasons.find((x) => x.code === ADVISORY_REASON_CODE).message, /approved spender/);

    // The same router on another chain is not flagged.
    const otherChain = await preflight({ kind: "transaction", transaction: { chainId: 42161, to: ROUTER, data: swap(), value: "0" }, from: FROM }, { clientFactory: () => fakeClient(), now: NOW });
    assert.ok(!codes(otherChain).includes(ADVISORY_REASON_CODE));

    s.flag({ chainId: 8453, address: BAD, reason: "known drainer", source: "verify402", now: NOW });
    const sendTo = await run({ to: USDC, data: transfer(BAD) });
    assert.equal(sendTo.verdict, "BLOCK");
    assert.match(sendTo.reasons.find((x) => x.code === ADVISORY_REASON_CODE).message, /recipient/);

    s.lift({ chainId: 8453, address: ROUTER, source: "verify402", now: NOW + 10 });
    const after = await run({ to: ROUTER, data: swap() });
    assert.equal(after.verdict, "PASS", JSON.stringify(after.reasons));
  } finally {
    setAdvisoryStore(null);
    s.close();
  }
});

test("keys: operator acts on anything, an owner key only on its own contracts", () => {
  const keys = loadAdvisoryKeys({
    operatorToken: "op-secret",
    keysJson: [{ name: "Example DEX", tokenSha256: sha("owner-secret"), contracts: [{ chainId: 8453, address: ROUTER }] }],
  });
  assert.equal(keys.authorize(""), null);
  assert.equal(keys.authorize("wrong"), null);
  const op = keys.authorize("op-secret");
  const owner = keys.authorize("owner-secret");
  assert.equal(op.kind, "operator");
  assert.equal(owner.name, "Example DEX");
  assert.equal(mayAct(op, 1, BAD), true);
  assert.equal(mayAct(owner, 8453, ROUTER.toLowerCase()), true);
  assert.equal(mayAct(owner, 1, ROUTER), false, "same address, other chain");
  assert.equal(mayAct(owner, 8453, BAD), false, "someone else's contract");
  assert.equal(mayAct(null, 8453, ROUTER), false);
  assert.equal(sourceLabel(owner), "Example DEX (contract owner)");
  assert.equal(sourceLabel(op), "verify402");
});

test("keys: a bad keys file is refused, not half-loaded", () => {
  assert.throws(() => loadAdvisoryKeys({ keysJson: [{ name: "x", tokenSha256: "abc", contracts: [] }] }), /tokenSha256/);
  assert.throws(() => loadAdvisoryKeys({ keysJson: [{ name: "x", tokenSha256: sha("k"), contracts: [] }] }), /lists no contracts/);
  assert.throws(() => loadAdvisoryKeys({ keysJson: { name: "x" } }), /array/);
  assert.equal(loadAdvisoryKeys().configured, false);
});
