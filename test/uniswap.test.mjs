// Uniswap routers in the free gate: batched SwapRouter02 calls and the
// Universal Router (V2, V3, V4). A batch is a swap only when every step is read.
//
//   node --test test/uniswap.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { concatHex, encodeAbiParameters, encodeFunctionData, encodePacked, parseAbi, parseAbiParameters } from "viem";
import { preflight } from "../src/preflight.mjs";
import { decodeUniswap, uniswapRouter } from "../src/uniswap.mjs";
import { openAdvisoryStore, setAdvisoryStore } from "../src/advisories.mjs";

const NOW = 1_800_000_000_000;
const DEADLINE = BigInt(NOW / 1000 + 300);
const SR02 = "0x2626664c2603336e57b271c5c0b26f421741e481";
const UR_OLD = "0x6ff5693b99212da76ad316178a184ab56d299b43";
const UR_NEW = "0xfdf682f51fe81aa4898f0ae2163d8a55c127fbc7";
const USDC = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913";
const WETH = "0x4200000000000000000000000000000000000006";
const DAI = "0x50c5725949a6f0c72e6c4a641f24049a917db0cb";
const ETH = "0x0000000000000000000000000000000000000000";
const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const ME = "0x1111111111111111111111111111111111111111";
const THIEF = "0x9999999999999999999999999999999999999999";
const FEE_WALLET = "0x7777777777777777777777777777777777777777";
const SENDER = "0x0000000000000000000000000000000000000001";
const SELF = "0x0000000000000000000000000000000000000002";
const ALL = 1n << 255n;
const IN = 100_000_000n;
const MIN = 59_000_000_000_000_000n;

const fakeClient = () => ({
  async getBlock() { return { number: 123n, hash: `0x${"ab".repeat(32)}`, timestamp: BigInt(NOW / 1000) }; },
  async getCode() { return "0x6000"; },
  async call() { return { data: "0x" }; },
  async readContract({ functionName }) { return functionName === "decimals" ? 6 : functionName === "symbol" ? "TOK" : 0n; },
});
const gate = (to, data, { value = 0n, quote, from = ME, policy } = {}) => preflight(
  { kind: "transaction", transaction: { chainId: 8453, to, data, value: String(value) }, ...(from ? { from } : {}), ...(quote ? { quote } : {}), ...(policy ? { policy } : {}) },
  { clientFactory: () => fakeClient(), now: NOW },
);
const codes = (r) => r.reasons.map((x) => x.code);
const read = (to, data, value = 0n, from = ME) => decodeUniswap(data, { chainId: 8453, to, from, value });
const quoteOf = (o = {}) => ({
  spender: o.spender ?? SR02,
  input: { amount: String(o.amountIn ?? IN), token: { address: o.tokenIn ?? USDC } },
  output: { amount: String((o.min ?? MIN) + (o.min ?? MIN) / 200n), minimumAmount: String(o.min ?? MIN), token: { address: o.tokenOut ?? WETH } },
});

// ------------------------------------------------------------ SwapRouter02 --
const A02 = parseAbi([
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 limit) p) payable",
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 limit) p) payable",
  "function multicall(uint256 deadline,bytes[] data) payable",
  "function unwrapWETH9(uint256 min,address recipient) payable",
  "function sweepToken(address token,uint256 min,address recipient) payable",
  "function refundETH() payable",
  "function approveMax(address token) payable",
]);
const f02 = (functionName, args = []) => encodeFunctionData({ abi: A02, functionName, args });
const single = (o = {}) => f02("exactInputSingle", [{ tokenIn: USDC, tokenOut: WETH, fee: 500, recipient: ME, amountIn: IN, amountOutMinimum: MIN, limit: 0n, ...o }]);
const batch = (...calls) => f02("multicall", [DEADLINE, calls]);

test("batch: a swap that matches its quote is PASS", async () => {
  const r = await gate(SR02, batch(single()), { quote: quoteOf() });
  assert.equal(r.verdict, "PASS", JSON.stringify(r.reasons));
  assert.ok(r.checked.includes("quote_binding"));
  assert.ok(r.checked.includes("known_router"));
  assert.match(JSON.stringify(r.advice), /Uniswap SwapRouter02/);
});

test("batch: any altered term is BLOCK against the quote", async () => {
  for (const [field, call] of [
    ["minimumAmount", single({ amountOutMinimum: (MIN * 8n) / 10n })],
    ["amountIn", single({ amountIn: IN * 2n })],
    ["tokenOut", single({ tokenOut: DAI })],
    ["tokenIn", single({ tokenIn: DAI })],
  ]) {
    const r = await gate(SR02, batch(call), { quote: quoteOf() });
    assert.equal(r.verdict, "BLOCK", field);
    assert.match(r.reasons.find((x) => x.code === "quote_terms_mismatch").message, new RegExp(field));
  }
});

test("batch: payout to a stranger, no minimum and an expired deadline are all caught", async () => {
  assert.ok(codes(await gate(SR02, batch(single({ recipient: THIEF })))).includes("swap_recipient_mismatch"));
  assert.ok(codes(await gate(SR02, batch(single({ amountOutMinimum: 0n })))).includes("zero_min_out"));
  const late = await gate(SR02, f02("multicall", [BigInt(NOW / 1000 - 1), [single()]]));
  assert.equal(late.verdict, "BLOCK");
  assert.ok(codes(late).includes("swap_deadline_expired"));
});

test("batch: token to ETH follows the unwrap to the real recipient and minimum", () => {
  const ok = read(SR02, batch(single({ recipient: SELF, amountOutMinimum: 0n }), f02("unwrapWETH9", [MIN, ME])));
  assert.equal(ok.tokenOut, ETH);
  assert.equal(ok.amountOutMinimum, MIN.toString());
  assert.equal(ok.recipient, ME);
  const stolen = read(SR02, batch(single({ recipient: SELF }), f02("unwrapWETH9", [MIN, THIEF])));
  assert.equal(stolen.recipient, THIEF);
});

test("batch: ETH in with a refund is read, and the amount is listed once", async () => {
  const eth = 10n ** 16n;
  const data = batch(single({ tokenIn: WETH, tokenOut: USDC, amountIn: eth, amountOutMinimum: 30_000_000n }), f02("refundETH"));
  const r = await gate(SR02, data, { value: eth, quote: quoteOf({ tokenIn: ETH, tokenOut: USDC, amountIn: eth, min: 30_000_000n }) });
  assert.equal(r.verdict, "PASS", JSON.stringify(r.reasons));
  assert.equal(r.advice.preview.effects.filter((e) => e.kind === "send").length, 1);
});

test("batch: output left on the router is BLOCK", async () => {
  const r = await gate(SR02, batch(single({ recipient: SELF })));
  assert.equal(r.verdict, "BLOCK");
  assert.ok(codes(r).includes("recipient_is_router"));
});

test("batch: one step that is not read makes the whole call CAUTION", async () => {
  for (const extra of [
    f02("approveMax", [USDC]),
    f02("exactOutputSingle", [{ tokenIn: USDC, tokenOut: WETH, fee: 500, recipient: ME, amountOut: 1n, amountInMaximum: IN, limit: 1n }]),
    single({ recipient: THIEF }),
    single({ tokenOut: DAI }),
    batch(single()),
    "0xdeadbeef",
  ]) {
    const r = await gate(SR02, batch(single(), extra), { quote: quoteOf() });
    assert.equal(r.verdict, "CAUTION", extra.slice(0, 10));
    assert.ok(codes(r).includes("swap_route_unverified"));
    assert.ok(codes(r).includes("quote_not_bound"));
  }
});

test("a split swap adds up its parts, and native coin beside a token swap is not read", () => {
  const d = read(SR02, batch(single(), single({ fee: 3000 })));
  assert.equal(d.amountIn, (IN * 2n).toString());
  assert.equal(d.amountOutMinimum, (MIN * 2n).toString());
  assert.equal(read(SR02, batch(single()), 5n).protocol, "unverified");
});

test("a look-alike contract never inherits the decoding", async () => {
  assert.equal(uniswapRouter(8453, THIEF), null);
  assert.equal(uniswapRouter(1, SR02), null, "an address counts only on its own chain");
  const r = await gate(THIEF, batch(single()));
  assert.equal(r.verdict, "CAUTION");
  assert.ok(codes(r).includes("multicall_unverified"));
});

// -------------------------------------------------------- Universal Router --
const AUR = parseAbi(["function execute(bytes commands,bytes[] inputs,uint256 deadline) payable", "function execute(bytes commands,bytes[] inputs) payable"]);
const enc = (types, values) => encodeAbiParameters(parseAbiParameters(types), values);
const path = (a, b) => encodePacked(["address", "uint24", "address"], [a, 500, b]);
const v3 = (o = {}) => ["0x00", enc("address,uint256,uint256,bytes,bool", [o.to ?? SENDER, o.amountIn ?? IN, o.min ?? MIN, path(o.a ?? USDC, o.b ?? WETH), o.user ?? true])];
const v2 = (o = {}) => ["0x08", enc("address,uint256,uint256,address[],bool", [o.to ?? SENDER, o.amountIn ?? IN, o.min ?? MIN, [o.a ?? USDC, o.b ?? WETH], o.user ?? true])];
const sweep = (token, to, min) => ["0x04", enc("address,address,uint256", [token, to, min])];
const portion = (token, to, bips) => ["0x06", enc("address,address,uint256", [token, to, bips])];
const wrap = (amount) => ["0x0b", enc("address,uint256", [SELF, amount])];
const unwrap = (to, min) => ["0x0c", enc("address,uint256", [to, min])];
const ur = (...steps) => encodeFunctionData({ abi: AUR, functionName: "execute", args: [concatHex(steps.map((s) => s[0])), steps.map((s) => s[1]), DEADLINE] });

test("universal router: V2 and V3 swaps bind to the quote, with either spender", async () => {
  for (const step of [v3(), v2()]) {
    for (const spender of [UR_OLD, PERMIT2]) {
      const r = await gate(UR_OLD, ur(step), { quote: quoteOf({ spender }) });
      assert.equal(r.verdict, "PASS", JSON.stringify(r.reasons));
    }
  }
  const low = await gate(UR_OLD, ur(v3({ min: MIN - 1n })), { quote: quoteOf({ spender: UR_OLD }) });
  assert.equal(low.verdict, "BLOCK");
  const other = await gate(UR_OLD, ur(v3()), { quote: quoteOf({ spender: THIEF }) });
  assert.equal(other.verdict, "BLOCK");
});

test("universal router: ETH in, wrapped, then swapped from the router's balance", () => {
  const d = read(UR_OLD, ur(wrap(ALL), v3({ a: WETH, b: USDC, amountIn: ALL, min: 5n, user: false })), 10n ** 16n);
  assert.equal(d.tokenIn, ETH);
  assert.equal(d.amountIn, (10n ** 16n).toString());
  assert.equal(d.recipient, ME);
});

test("universal router: a fee lowers the minimum, is shown, and is CAUTION above 1%", async () => {
  const small = await gate(UR_OLD, ur(v3({ to: SELF }), portion(WETH, FEE_WALLET, 25n), sweep(WETH, SENDER, 0n)));
  assert.equal(small.decoded.amountOutMinimum, (MIN - (MIN * 25n) / 10_000n).toString());
  assert.equal(small.verdict, "PASS", JSON.stringify(small.reasons));
  assert.match(JSON.stringify(small.advice), /0\.25% fee/);
  const large = await gate(UR_OLD, ur(v3({ to: SELF }), portion(WETH, FEE_WALLET, 3000n), sweep(WETH, SENDER, 0n)));
  assert.equal(large.verdict, "CAUTION");
  assert.ok(codes(large).includes("high_swap_fee"));
});

test("universal router: hidden transfers, optional steps and stray permits are not read as a swap", () => {
  const permitFor = (token, spender) => ["0x0a", enc("((address token,uint160 amount,uint48 expiration,uint48 nonce) d,address spender,uint256 sigDeadline),bytes", [{ d: { token, amount: 1n, expiration: 1, nonce: 0 }, spender, sigDeadline: 1n }, "0x"])];
  assert.equal(read(UR_OLD, ur(permitFor(USDC, UR_OLD), v3())).protocol, "uniswap-universal-router");
  for (const [name, steps] of Object.entries({
    transfer: [v3(), ["0x05", enc("address,address,uint256", [USDC, THIEF, 1n])]],
    pullToThief: [v3(), ["0x02", enc("address,address,uint160", [DAI, THIEF, 1n])]],
    mayFail: [["0x80", v3()[1]]],
    permitOtherSpender: [permitFor(USDC, THIEF), v3()],
    permitOtherToken: [permitFor(DAI, UR_OLD), v3()],
    drain: [v3({ to: SELF }), ["0x05", enc("address,address,uint256", [WETH, THIEF, ALL])]],
    overPay: [v3({ to: SELF }), ["0x05", enc("address,address,uint256", [WETH, THIEF, MIN])], sweep(WETH, SENDER, 0n)],
    changeLeftBehind: [wrap(ALL), ["0x01", enc("address,uint256,uint256,bytes,bool", [SENDER, 5n, 9n, path(USDC, WETH), false])]],
    secondRecipient: [v3(), v2({ to: THIEF })],
    secondToken: [v3(), v3({ a: DAI })],
    strangeCommand: [v3(), ["0x3f", "0x"]],
    overspend: [wrap(5n), v3({ a: WETH, b: USDC, amountIn: 6n, user: false })],
  })) assert.equal(read(UR_OLD, ur(...steps)).protocol, "unverified", name);
});

test("universal router: an unwrap to a stranger is reported as the recipient", async () => {
  const r = await gate(UR_OLD, ur(v3({ to: SELF }), unwrap(THIEF, MIN)), { quote: quoteOf({ spender: UR_OLD, tokenOut: ETH }) });
  assert.ok(codes(r).includes("swap_recipient_mismatch"));
  assert.notEqual(r.verdict, "PASS");
});

// V4 -------------------------------------------------------------------------
const KEY = { c0: WETH, c1: USDC, fee: 500, spacing: 10, hooks: ETH };
const OLD = "((address c0,address c1,uint24 fee,int24 spacing,address hooks) key,bool zeroForOne,uint128 amountIn,uint128 min,bytes hookData)";
const NEW = "((address c0,address c1,uint24 fee,int24 spacing,address hooks) key,bool zeroForOne,uint128 amountIn,uint128 min,uint256 hopPrice,bytes hookData)";
const swap4 = (layout, o = {}) => enc(layout, [{ key: KEY, zeroForOne: false, amountIn: IN, min: MIN, hopPrice: 0n, hookData: "0x", ...o }]);
const plan = (actions, params) => ["0x10", enc("bytes,bytes[]", [actions, params])];
const settleAll = enc("address,uint256", [USDC, IN]);
const takeAll = enc("address,uint256", [WETH, MIN]);

test("universal router V4: both swap layouts are read on the router that uses them", () => {
  for (const [router, layout] of [[UR_OLD, OLD], [UR_NEW, NEW]]) {
    const d = read(router, ur(plan("0x060c0f", [swap4(layout), settleAll, takeAll])));
    assert.equal(d.protocol, "uniswap-universal-router");
    assert.deepEqual([d.tokenIn, d.tokenOut, d.amountIn, d.amountOutMinimum, d.recipient], [USDC, WETH, IN.toString(), MIN.toString(), ME]);
  }
  assert.equal(read(UR_OLD, ur(plan("0x060c0f", [swap4(NEW), settleAll, takeAll]))).protocol, "unverified");
});

test("universal router V4: a redirected take is reported, an open balance is not read", () => {
  const take = (to) => enc("address,address,uint256", [WETH, to, 0n]);
  assert.equal(read(UR_OLD, ur(plan("0x060c0e", [swap4(OLD), settleAll, take(THIEF)]))).recipient, THIEF);
  assert.equal(read(UR_OLD, ur(plan("0x060c", [swap4(OLD), settleAll]))).protocol, "unverified");
  assert.equal(read(UR_OLD, ur(plan("0x060c0f", [swap4(OLD), enc("address,uint256", [USDC, IN - 1n]), takeAll]))).protocol, "unverified");
});

// --------------------------------------------------- around the new decoder --
test("V2 swaps: the quote's tokens and native amount are compared", async () => {
  const abi = parseAbi(["function swapExactETHForTokens(uint256 amountOutMin,address[] path,address to,uint256 deadline) payable"]);
  const data = encodeFunctionData({ abi, functionName: "swapExactETHForTokens", args: [MIN, [WETH, USDC], ME, DEADLINE] });
  const router = "0x4752ba5dbc23f44d87826276bf6fd6b1c372ad24";
  const q = (o) => quoteOf({ spender: router, tokenIn: ETH, tokenOut: USDC, amountIn: 7n, ...o });
  assert.equal((await gate(router, data, { value: 7n, quote: q() })).verdict, "PASS");
  assert.equal((await gate(router, data, { value: 7n, quote: q({ tokenIn: WETH }) })).verdict, "PASS");
  for (const o of [{ tokenOut: DAI }, { tokenIn: DAI }, { amountIn: 8n }]) {
    const r = await gate(router, data, { value: 7n, quote: q(o) });
    assert.equal(r.verdict, "BLOCK", JSON.stringify(o, (_, v) => String(v)));
    assert.ok(codes(r).includes("quote_terms_mismatch"));
  }
});

test("a flagged fee wallet is BLOCK", async () => {
  const store = openAdvisoryStore();
  setAdvisoryStore(store);
  try {
    store.flag({ chainId: 8453, address: FEE_WALLET, reason: "drainer", source: "verify402", now: NOW });
    const r = await gate(UR_OLD, ur(v3({ to: SELF }), portion(WETH, FEE_WALLET, 25n), sweep(WETH, SENDER, 0n)));
    assert.equal(r.verdict, "BLOCK");
  } finally {
    setAdvisoryStore(null);
    store.close();
  }
});

test("without a signer the recipient is described, never guessed", async () => {
  const r = await gate(UR_OLD, ur(v3()), { from: null });
  assert.equal(r.decoded.recipient, null);
  assert.match(JSON.stringify(r.advice), /the wallet that signs/);
});

// ----------------------------------------------- exact output, fees, permits --
const out02 = (o = {}) => f02("exactOutputSingle", [{ tokenIn: USDC, tokenOut: WETH, fee: 500, recipient: ME, amountOut: MIN, amountInMaximum: IN, limit: 0n, ...o }]);
const outQuote = (o = {}) => ({ spender: SR02, input: { amount: "99500000", token: { address: USDC }, ...o }, output: { amount: String(MIN), token: { address: WETH } } });

test("exact output: the most to pay and the fixed output are read and bound", async () => {
  const ok = await gate(SR02, batch(out02()), { quote: outQuote() });
  assert.equal(ok.verdict, "PASS", JSON.stringify(ok.reasons));
  assert.equal(ok.decoded.exactOutput, true);
  assert.match(JSON.stringify(ok.advice), /Swap up to 100 USDC/);
  const short = await gate(SR02, batch(out02({ amountOut: MIN - 1n })), { quote: outQuote() });
  assert.equal(short.verdict, "BLOCK");
  const wide = await gate(SR02, batch(out02({ amountInMaximum: IN * 3n })), { quote: outQuote() });
  assert.equal(wide.verdict, "CAUTION");
  assert.ok(codes(wide).includes("wide_input_limit"));
  const over = await gate(SR02, batch(out02({ amountInMaximum: IN + 1n })), { quote: outQuote({ maximumAmount: String(IN) }) });
  assert.equal(over.verdict, "BLOCK");
});

test("exact output with ETH in: unspent ETH must come back", () => {
  const swap = out02({ tokenIn: WETH, tokenOut: USDC, amountInMaximum: 100n, amountOut: 7n });
  const d = read(SR02, batch(swap, f02("refundETH")), 100n);
  assert.deepEqual([d.tokenIn, d.amountIn, d.amountOutMinimum], [ETH, "100", "7"]);
  assert.match(read(SR02, batch(swap), 100n).unread, /leaves funds on the router/);
});

test("exact output on the Universal Router: the V3 path is backwards, V4 is bounded", () => {
  const d = read(UR_OLD, ur(["0x01", enc("address,uint256,uint256,bytes,bool", [SENDER, MIN, IN, path(WETH, USDC), true])]));
  assert.deepEqual([d.tokenIn, d.tokenOut, d.amountIn, d.amountOutMinimum], [USDC, WETH, IN.toString(), MIN.toString()]);
  for (const [router, layout] of [[UR_OLD, OLD], [UR_NEW, NEW]]) {
    const v = read(router, ur(plan("0x080c0f", [swap4(layout, { amountIn: MIN, min: IN }), settleAll, takeAll])));
    assert.deepEqual([v.tokenIn, v.tokenOut, v.amountIn, v.amountOutMinimum], [USDC, WETH, IN.toString(), MIN.toString()]);
  }
});

test("a flat fee is measured against the swap; a tiny one passes, a large one is CAUTION", async () => {
  const pay = (amount) => ["0x05", enc("address,address,uint256", [WETH, FEE_WALLET, amount])];
  const small = await gate(UR_OLD, ur(v3({ to: SELF }), pay(MIN / 1000n), sweep(WETH, SENDER, 0n)));
  assert.equal(small.verdict, "PASS", JSON.stringify(small.reasons));
  assert.equal(small.decoded.amountOutMinimum, (MIN - MIN / 1000n).toString());
  const large = await gate(UR_OLD, ur(v3({ to: SELF }), pay(MIN / 2n), sweep(WETH, SENDER, 0n)));
  assert.ok(codes(large).includes("high_swap_fee"));
});

test("high-precision fees are read only on routers that have them", () => {
  const steps = [v3({ to: SELF }), ["0x07", enc("address,address,uint256", [WETH, FEE_WALLET, 2_500_000_000_000_000n])], sweep(WETH, SENDER, 0n)];
  assert.equal(read(UR_NEW, ur(...steps)).feeBps, 25);
  assert.equal(read(UR_OLD, ur(...steps)).protocol, "unverified");
});

test("batch: a fee sweep and a permit for the input token are read, another permit is not", () => {
  const abi = parseAbi(["function sweepTokenWithFee(address token,uint256 min,address to,uint256 bips,address feeTo) payable", "function selfPermit(address token,uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s) payable"]);
  const z = `0x${"0".repeat(64)}`;
  const permit = (t) => encodeFunctionData({ abi, functionName: "selfPermit", args: [t, IN, 1n, 27, z, z] });
  const fee = encodeFunctionData({ abi, functionName: "sweepTokenWithFee", args: [WETH, MIN, ME, 100n, FEE_WALLET] });
  const d = read(SR02, batch(permit(USDC), single({ recipient: SELF, amountOutMinimum: 0n }), fee));
  assert.equal(d.amountOutMinimum, (MIN - MIN / 100n).toString());
  assert.equal(d.feeBps, 100);
  assert.equal(read(SR02, batch(permit(DAI), single())).protocol, "unverified");
});

test("universal router V4: the compact native-coin layout is read", () => {
  const full = swap4(OLD, { key: { ...KEY, c0: ETH }, min: 9n });
  const d = read(UR_OLD, ur(plan("0x060c0f", [`0x${full.slice(66)}`, settleAll, enc("address,uint256", [ETH, 9n])])));
  assert.deepEqual([d.tokenIn, d.tokenOut, d.amountOutMinimum], [USDC, ETH, "9"]);
});
