// A swap's minimum output is compared with what the trial run really pays, so
// a lowered minimum is caught even when no quote is sent. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { encodeFunctionData, parseAbi, toEventSelector } from "viem";
import { preflight } from "../src/preflight.mjs";

const NOW = 1_800_000_000_000;
const [FROM, OUT, ROUTER, POOL, OTHER] = ["1", "2", "3", "4", "5"].map((c) => "0x" + c.repeat(40));
const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const ABI = parseAbi(["struct P { address tokenIn; address tokenOut; uint24 fee; address recipient; uint256 deadline; uint256 amountIn; uint256 amountOutMinimum; uint160 sqrtPriceLimitX96; }", "function exactInputSingle(P params) payable returns (uint256)"]);
const topic = (a) => "0x" + a.slice(2).padStart(64, "0");
const log = (token, from, to, v) => ({ address: token, topics: [toEventSelector("Transfer(address,address,uint256)"), topic(from), topic(to)], data: "0x" + BigInt(v).toString(16).padStart(64, "0") });
const ok = (logs) => async () => [{ calls: [{ status: "0x1", logs }] }];

async function swap(min, request, { recipient = FROM, extra = {}, returned = "0x" } = {}) {
  const data = encodeFunctionData({ abi: ABI, functionName: "exactInputSingle", args: [{ tokenIn: USDC, tokenOut: OUT, fee: 500, recipient, deadline: BigInt(NOW / 1000 + 600), amountIn: 1_000_000n, amountOutMinimum: BigInt(min), sqrtPriceLimitX96: 0n }] });
  let asked = 0;
  const client = {
    getBlock: async () => ({ number: 1n, hash: "0x" + "ab".repeat(32), timestamp: BigInt(NOW / 1000) }),
    getCode: async () => "0x6000", call: async () => ({ data: returned }),
    readContract: async ({ functionName }) => (functionName === "symbol" ? "OUT" : functionName === "decimals" ? 6 : 0n),
    ...(request ? { request: async (...a) => { asked++; return request(...a); } } : {}),
  };
  const r = await preflight({ kind: "transaction", from: FROM, transaction: { chainId: 8453, to: ROUTER, data, value: "0" }, ...extra }, { clientFactory: () => client, now: NOW, resolveHost: async () => ["93.184.216.34"] });
  return { r, asked, loose: r.reasons.find((x) => x.code === "loose_min_out") };
}
const pays = (v) => ok([log(OUT, POOL, FROM, v)]);

test("a halved minimum is CAUTION, with the amount to use instead", async () => {
  const { r, loose } = await swap(500_000, pays(1_000_000));
  assert.equal(loose.severity, "caution"); assert.match(loose.message, /50\.00% less/); assert.equal(r.verdict, "CAUTION");
  assert.equal(r.simulation.amountOut, "1000000"); assert.ok(r.checked.includes("simulated_output"));
  assert.equal(r.advice.fixes.find((f) => f.for === "loose_min_out").suggested.amountOutMinimum, "995000");
});
test("ordinary slippage up to 5% is not flagged", async () => {
  for (const min of [995_000, 980_000, 950_000]) assert.equal((await swap(min, pays(1_000_000))).loose, undefined);
  assert.ok((await swap(949_999, pays(1_000_000))).loose);
});
test("only what the recipient gets counts: other transfers, other tokens and other wallets do not", async () => {
  const noise = [log(USDC, FROM, POOL, 9e9), log(OUT, POOL, OTHER, 9e9), log(OUT, POOL, FROM, 1_000_000), { address: OUT, topics: ["0x" + "11".repeat(32)], data: "0x01" }];
  assert.equal((await swap(990_000, ok(noise))).loose, undefined);
});
test("a node that cannot answer means 'not checked', never a pass or a false alarm", async () => {
  for (const f of [null, async () => { throw new Error("method not found"); }, ok([]), async () => [{ calls: [{ status: "0x0", logs: [] }] }], async () => null]) {
    const { r, loose } = await swap(500_000, f);
    assert.equal(loose, undefined); assert.ok(r.notChecked.some((x) => /simulated output/.test(x))); assert.ok(!r.checked.includes("simulated_output"));
  }
});
test("with a matching quote the extra question is not asked", async () => {
  const { r, asked } = await swap(500_000, pays(1_000_000), { extra: { quote: { spender: ROUTER, input: { token: USDC, amount: "1000000" }, output: { token: OUT, amount: "505000", minimumAmount: "500000" } } } });
  assert.ok(r.checked.includes("quote_binding")); assert.equal(asked, 0);
});

test("a node without that feature: the amount the swap itself returns is used", async () => {
  const word = (v) => "0x" + BigInt(v).toString(16).padStart(64, "0");
  assert.ok((await swap(500_000, null, { returned: word(1_000_000) })).loose);
  assert.equal((await swap(990_000, null, { returned: word(1_000_000) })).loose, undefined);
  // Not an output amount: below the minimum the swap itself enforces, or the wrong shape.
  for (const returned of [word(1), word(1_000_000) + "00", "0x"]) assert.ok((await swap(500_000, null, { returned })).r.notChecked.some((x) => /simulated output/.test(x)));
});

test("a node that never answers cannot hold the check up", async () => {
  const started = Date.now();
  // Keeps the process alive as a server would; the wait itself is unref'd.
  const alive = setTimeout(() => {}, 5_000);
  const { r, loose } = await swap(500_000, () => new Promise(() => {}));
  clearTimeout(alive);
  assert.ok(Date.now() - started < 2_500); assert.equal(loose, undefined); assert.ok(r.notChecked.some((x) => /simulated output/.test(x)));
});
