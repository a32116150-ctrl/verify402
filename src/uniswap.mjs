// Reads Uniswap's own routers: SwapRouter, SwapRouter02 and the Universal
// Router (V2, V3 and V4 swaps, batched calls, wrapping, interface fees).
//
// A router is recognised only by (chain, address). A look-alike contract with
// the same method never inherits this decoding.
//
// The reader follows the money through every step of the batch: what the signer
// pays, what the router holds, what is delivered, to whom, and the minimum the
// contracts enforce. Any step it does not fully understand makes the whole call
// "unverified" (CAUTION). It never reports a partly read batch as a swap.

import { decodeAbiParameters, decodeFunctionData, encodeAbiParameters, parseAbi, parseAbiParameters } from "viem";

export const NATIVE = "0x0000000000000000000000000000000000000000";
const MSG_SENDER = "0x0000000000000000000000000000000000000001";
const ADDRESS_THIS = "0x0000000000000000000000000000000000000002";
const CONTRACT_BALANCE = 1n << 255n;
const RESOLVED_AMOUNT = (1n << 128n) - 1n; // Universal Router 2.3 sentinel, resolved on chain
const BPS = 10_000n;
const HIGH_FEE_BPS = 100;
const E18 = 10n ** 18n;
const MAX_STEPS = 64;

const OP_WETH = "0x4200000000000000000000000000000000000006";
export const WRAPPED_NATIVE = {
  1: "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2",
  10: OP_WETH,
  56: "0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c",
  130: OP_WETH,
  137: "0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270",
  480: OP_WETH,
  1868: OP_WETH,
  8453: OP_WETH,
  42161: "0x82af49447d8a07e3bd95bd0d56f35241523fbab1",
  43114: "0xb31f66aa3c1e785363f0875a1b74e27b85fd66c7",
  57073: OP_WETH,
};

// Universal Router addresses: github.com/Uniswap/universal-router/deploy-addresses.
// v4: "old" = swap structs without per-hop prices, "new" = with them.
const UR_231 = "0x0000000000f3c8b616435bd4cf6fd1486afd02c8";
const UR_211 = "0x8b844f885672f333bc0042cb669255f93a4c1e6b";
const DEPLOYMENTS = {
  1: {
    "0xe592427a0aece92de3edee1f18e0157c05861564": "v1",
    "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "02",
    "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad": "ur",
    "0x66a9893cc07d91d95644aedd05d03f95e1dba8af": "ur-v4-old",
    "0x4c82d1fbfe28c977cbb58d8c7ff8fcf9f70a2cca": "ur-v4-new",
    "0x23617e59a5925b2a4bf75d73ff6711cd0b29de85": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  10: {
    "0xe592427a0aece92de3edee1f18e0157c05861564": "v1",
    "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "02",
    "0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4": "ur",
    "0xcb1355ff08ab38bbce60111f1bb2b784be25d7e8": "ur",
    "0x851116d9223fabed8e56c0e6b8ad0c31d98b3507": "ur-v4-old",
    [UR_211]: "ur-v4-new",
    "0xc09255d86db563cbc11c2fcf4a0c512e160111b4": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  56: {
    "0xb971ef87ede563556b2ed4b1c0b0019111dd85d2": "02",
    "0x4dae2f939acf50408e13d58534ff8c2776d45265": "ur",
    "0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4": "ur",
    "0x1906c1d672b88cd1b9ac7593301ca990f94eae07": "ur-v4-old",
    [UR_211]: "ur-v4-new",
    "0xdc264714f68d84cf29bc605589405e78bdbe7c9f": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  130: {
    "0xef740bf23acae26f6492b10de645d6b98dc8eaf3": "ur-v4-old",
    "0xfdf682f51fe81aa4898f0ae2163d8a55c127fbc7": "ur-v4-new",
    "0xd1b797d92d87b688193a2b976efc8d577d204343": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  137: {
    "0xe592427a0aece92de3edee1f18e0157c05861564": "v1",
    "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "02",
    "0x643770e279d5d0733f21d6dc03a8efbabf3255b4": "ur",
    "0xec7be89e9d109e7e3fec59c222cf297125fefda2": "ur",
    "0x1095692a6237d83c6a72f3f5efedb9a670c49223": "ur-v4-old",
    [UR_211]: "ur-v4-new",
    "0xdc264714f68d84cf29bc605589405e78bdbe7c9f": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  480: {
    "0x8ac7bee993bb44dab564ea4bc9ea67bf9eb5e743": "ur-v4-old",
    [UR_211]: "ur-v4-new",
    "0xf025e0fe9e331a0ef05c2ad3c4e9c64b625cda6f": "ur-v4-new",
  },
  1868: {
    [UR_211]: "ur-v4-new",
    "0x661e93cca42afacb172121ef892830ca3b70f08d": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  8453: {
    "0x2626664c2603336e57b271c5c0b26f421741e481": "02",
    "0x3fc91a3afd70395cd496c647d5a6cc9d4b2b7fad": "ur",
    "0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4": "ur",
    "0x6ff5693b99212da76ad316178a184ab56d299b43": "ur-v4-old",
    "0xfdf682f51fe81aa4898f0ae2163d8a55c127fbc7": "ur-v4-new",
    "0xd6145b2d3f379919e8cdeda7b97e37c4b2ca9c40": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  42161: {
    "0xe592427a0aece92de3edee1f18e0157c05861564": "v1",
    "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "02",
    "0xec8b0f7ffe3ae75d7ffab09429e3675bb63503e4": "ur",
    "0x5e325eda8064b456f4781070c0738d849c824258": "ur",
    "0xa51afafe0263b40edaef0df8781ea9aa03e381a3": "ur-v4-old",
    [UR_211]: "ur-v4-new",
    "0x2d01411773c8c24805306e89a41f7855c3c4fe65": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  43114: {
    "0xbb00ff08d01d300023c629e8ffffcb65a5a578ce": "02",
    "0x4dae2f939acf50408e13d58534ff8c2776d45265": "ur",
    [UR_211]: "ur-v4-new",
    "0x661e93cca42afacb172121ef892830ca3b70f08d": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
  57073: {
    "0x112908dac86e20e7241b0927479ea3bf935d1fa0": "ur-v4-old",
    "0x661e93cca42afacb172121ef892830ca3b70f08d": "ur-v4-new",
    [UR_231]: "ur-v4-new",
  },
};

const PROTOCOL = { v1: "uniswap-swaprouter", "02": "uniswap-swaprouter02" };
const NAME = { v1: "Uniswap SwapRouter", "02": "Uniswap SwapRouter02" };

/** Which Uniswap router lives at `to` on this chain, or null. */
export function uniswapRouter(chainId, to) {
  return DEPLOYMENTS[Number(chainId)]?.[String(to ?? "").toLowerCase()] ?? null;
}

/** Display name for a Uniswap router kind. */
export const uniswapRouterName = (kind) => NAME[kind] ?? "Uniswap Universal Router";

class Unread extends Error {}
const unread = (why) => { throw new Unread(why); };
const lc = (a) => String(a).toLowerCase();

// ------------------------------------------------------------------ ledger --
// Amounts here are lower bounds. `exact` marks an amount known to the unit (it
// came from the signer); swap outputs are only known to be at least a minimum.

class Ledger {
  constructor({ self, from, wrapped, value }) {
    this.self = lc(self);
    this.from = from ? lc(from) : null;
    this.wrapped = wrapped;
    this.paid = new Map();
    this.held = new Map();
    this.delivered = [];
    this.fees = [];
    this.swaps = [];
    this.permits = [];
    this.notes = new Set();
    this.value = value;
    this.exactOutput = false;
    if (value > 0n) this.hold(NATIVE, value, true);
  }

  who(address) {
    const a = lc(address);
    if (a === MSG_SENDER || (this.from && a === this.from)) return "signer";
    if (a === ADDRESS_THIS || a === this.self) return "router";
    return a;
  }

  pay(token, amount) {
    if (amount <= 0n || amount >= RESOLVED_AMOUNT) unread("an input amount is decided on chain");
    this.paid.set(token, (this.paid.get(token) ?? 0n) + amount);
  }

  hold(token, min, exact) {
    const h = this.held.get(token);
    this.held.set(token, h ? { min: h.min + min, exact: h.exact && exact } : { min, exact });
  }

  /** Spend from the router's own balance. amount null = all of it. */
  spend(token, amount) {
    const h = this.held.get(token);
    if (!h) unread("a step spends a balance this transaction did not create");
    if (amount == null) {
      this.held.delete(token);
      return h;
    }
    if (amount <= 0n || amount >= RESOLVED_AMOUNT) unread("a step amount is decided on chain");
    if (h.exact && amount > h.min) unread("a step spends more than the transaction provides");
    const left = h.min > amount ? h.min - amount : 0n;
    if (h.exact && left === 0n) this.held.delete(token);
    else this.held.set(token, { min: left, exact: h.exact, spent: true });
    return { min: amount, exact: true };
  }

  /** An exact-output step takes up to `max` from the router; the rest is change. */
  spendUpTo(token, max) {
    const h = this.held.get(token);
    if (!h) unread("a step spends a balance this transaction did not create");
    if (max <= 0n) unread("a step has no input limit");
    this.held.set(token, { min: h.min > max ? h.min - max : 0n, exact: false, change: true });
  }

  send(token, min, who, via) {
    if (who === "router") this.hold(token, min, false);
    else this.delivered.push({ token, min, who, via });
  }

  swap(tokenIn, tokenOut, min, who) {
    if (tokenIn === tokenOut) unread("a step swaps a token for itself");
    this.swaps.push({ tokenIn, tokenOut });
    this.send(tokenOut, min, who, "swap");
  }

  /** The router pays out its whole balance of a token. */
  flush(token, min, who, payAs = token) {
    if (who === "router") {
      if (payAs === token) return;
      const r = this.spend(token, null);
      this.hold(payAs, r.min > min ? r.min : min, r.exact);
      return;
    }
    const h = this.held.get(token);
    if (!h) {
      if (min > 0n) unread("a payout step has no matching balance");
      return; // sweeping an empty balance does nothing
    }
    this.held.delete(token);
    this.delivered.push({ token: payAs, min: h.min > min ? h.min : min, who, via: "flush" });
  }

  portion(token, who, share, whole = BPS) {
    if (who === "signer" || who === "router") unread("a fee step pays the signer or the router");
    if (share <= 0n || share >= whole) unread("a fee step takes an implausible share");
    const h = this.held.get(token);
    if (!h) unread("a fee step has no matching balance");
    this.held.set(token, { ...h, min: h.min - (h.min * share) / whole });
    this.fees.push({ token, recipient: who, bps: Number((share * BPS * 1000n) / whole) / 1000 });
  }

  /** A fixed payment out of the router's balance: a flat fee, or a payout. */
  transfer(token, who, amount) {
    if (who === "router") return;
    const h = this.held.get(token);
    if (!h) unread("a transfer step has no matching balance");
    if (who === "signer") {
      this.delivered.push({ token, min: this.spend(token, amount).min, who, via: "transfer" });
      return;
    }
    if (amount == null || amount <= 0n || amount >= RESOLVED_AMOUNT) unread("a step sends a whole balance to a third party");
    if (amount >= h.min) unread("a step sends a third party more than the guaranteed balance");
    this.held.set(token, { ...h, min: h.min - amount });
    const bps = Number((amount * BPS * 1000n + h.min - 1n) / h.min) / 1000;
    this.fees.push({ token, recipient: who, amount: amount.toString(), bps });
  }

  result(protocol, deadline) {
    const norm = (t) => (t === NATIVE ? this.wrapped : t);
    if (!this.swaps.length) unread("no swap step was found");
    const ins = new Set(this.swaps.map((s) => norm(s.tokenIn)));
    const outs = new Set(this.swaps.map((s) => norm(s.tokenOut)));
    const first = [...ins].filter((t) => !outs.has(t));
    const last = [...outs].filter((t) => !ins.has(t));
    if (first.length !== 1 || last.length !== 1) unread("the batch does not have one input token and one output token");
    const [tokenIn] = first;
    const [tokenOut] = last;

    const out = this.delivered.filter((d) => norm(d.token) === tokenOut);
    const other = this.delivered.filter((d) => norm(d.token) !== tokenOut);
    if (other.some((d) => d.who !== "signer")) unread("a step sends another token to a third party");

    // Native coin in: what was sent with the call, less what comes back.
    let nativeUsed = 0n;
    if (this.value > 0n) {
      if (tokenIn !== this.wrapped) unread("native coin is sent with a swap of another token");
      if (this.paid.size) unread("the signer pays in both native coin and tokens");
      const back = other.filter((d) => norm(d.token) === tokenIn).reduce((n, d) => n + d.min, 0n);
      nativeUsed = this.value - back;
      if (nativeUsed <= 0n) unread("the native coin sent is returned");
    } else {
      if (this.paid.size !== 1 || !this.paid.has(tokenIn)) unread("the signer pays a token the swap does not use");
    }
    for (const p of this.permits) if (p !== tokenIn) unread("the call carries a spending permit for another token");

    // Anything left on a router can be taken by the next caller.
    const leftOut = [...this.held.entries()].filter(([t]) => norm(t) === tokenOut);
    const leftOther = [...this.held.entries()].filter(([t]) => norm(t) !== tokenOut);
    if (leftOther.some(([, h]) => h.exact || h.change || !h.spent)) unread("a step leaves funds on the router");
    if (leftOther.length) this.notes.add("small leftovers of an intermediate token may stay on the router");
    const stranded = leftOut.length > 0;
    if (!out.length && !stranded) unread("no step delivers the output");

    const recipients = new Set(out.map((d) => d.who));
    const kinds = new Set(out.map((d) => d.token));
    if (recipients.size > 1 || kinds.size > 1) unread("the output is split between recipients or token forms");
    const who = stranded ? "router" : out[0].who;
    const amountIn = this.value > 0n ? nativeUsed : this.paid.get(tokenIn);

    return {
      action: "swap",
      protocol,
      tokenIn: this.value > 0n ? NATIVE : tokenIn,
      tokenOut: kinds.has(NATIVE) ? NATIVE : tokenOut,
      wrappedNative: this.wrapped,
      amountIn: amountIn.toString(),
      amountOutMinimum: out.reduce((n, d) => n + d.min, 0n).toString(),
      recipient: who === "signer" ? this.from : who === "router" ? this.self : who,
      ...(this.exactOutput ? { exactOutput: true } : {}),
      ...(who === "signer" ? { recipientIsSigner: true } : {}),
      ...(stranded ? { outputLeftOnRouter: true } : {}),
      deadline,
      swapSteps: this.swaps.length,
      ...(this.fees.length ? { fees: this.fees, feeBps: this.fees.reduce((n, f) => n + f.bps, 0) } : {}),
      nativeValueExpected: this.value > 0n,
      // With a refund step the full value is expected, so it is not an excess.
      ...(this.value > 0n ? { nativeAmountIn: this.value.toString() } : {}),
      notChecked: [...this.notes, ...(deadline == null ? ["the transaction has no deadline"] : [])],
    };
  }
}

export const isHighFee = (bps) => Number(bps ?? 0) > HIGH_FEE_BPS;

// V3 path: token (20 bytes), then fee (3) + token (20) per hop.
function v3Path(path) {
  const hex = lc(path).slice(2);
  if (hex.length < 86 || (hex.length - 40) % 46 !== 0) unread("a V3 path is malformed");
  return [`0x${hex.slice(0, 40)}`, `0x${hex.slice(-40)}`];
}
function v2Path(path) {
  if (path.length < 2) unread("a V2 path is malformed");
  return [lc(path[0]), lc(path[path.length - 1])];
}

// -------------------------------------------------- SwapRouter, SwapRouter02 --

const PERIPHERY = [
  "function unwrapWETH9(uint256 min,address recipient) payable",
  "function sweepToken(address token,uint256 min,address recipient) payable",
  "function unwrapWETH9WithFee(uint256 min,address recipient,uint256 feeBips,address feeRecipient) payable",
  "function sweepTokenWithFee(address token,uint256 min,address recipient,uint256 feeBips,address feeRecipient) payable",
  "function refundETH() payable",
  "function selfPermit(address token,uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s) payable",
  "function selfPermitIfNecessary(address token,uint256 value,uint256 deadline,uint8 v,bytes32 r,bytes32 s) payable",
  "function selfPermitAllowed(address token,uint256 nonce,uint256 expiry,uint8 v,bytes32 r,bytes32 s) payable",
  "function selfPermitAllowedIfNecessary(address token,uint256 nonce,uint256 expiry,uint8 v,bytes32 r,bytes32 s) payable",
];
const ABI_V1 = parseAbi([
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) p) payable",
  "function exactInput((bytes path,address recipient,uint256 deadline,uint256 amountIn,uint256 amountOutMinimum) p) payable",
  "function multicall(bytes[] data) payable",
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 deadline,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) p) payable",
  "function exactOutput((bytes path,address recipient,uint256 deadline,uint256 amountOut,uint256 amountInMaximum) p) payable",
  ...PERIPHERY,
]);
const ABI_02 = parseAbi([
  "function exactInputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountIn,uint256 amountOutMinimum,uint160 sqrtPriceLimitX96) p) payable",
  "function exactInput((bytes path,address recipient,uint256 amountIn,uint256 amountOutMinimum) p) payable",
  "function swapExactTokensForTokens(uint256 amountIn,uint256 amountOutMin,address[] path,address to) payable",
  "function multicall(bytes[] data) payable",
  "function multicall(uint256 deadline,bytes[] data) payable",
  "function exactOutputSingle((address tokenIn,address tokenOut,uint24 fee,address recipient,uint256 amountOut,uint256 amountInMaximum,uint160 sqrtPriceLimitX96) p) payable",
  "function exactOutput((bytes path,address recipient,uint256 amountOut,uint256 amountInMaximum) p) payable",
  "function swapTokensForExactTokens(uint256 amountOut,uint256 amountInMax,address[] path,address to) payable",
  "function unwrapWETH9(uint256 min) payable",
  "function sweepToken(address token,uint256 min) payable",
  "function unwrapWETH9WithFee(uint256 min,uint256 feeBips,address feeRecipient) payable",
  "function sweepTokenWithFee(address token,uint256 min,uint256 feeBips,address feeRecipient) payable",
  "function wrapETH(uint256 value) payable",
  "function pull(address token,uint256 value) payable",
  ...PERIPHERY,
]);

function readSwapRouter(version, data, ctx) {
  const abi = version === "v1" ? ABI_V1 : ABI_02;
  const L = new Ledger(ctx);
  let deadline = null;
  const limit = (d) => { deadline = deadline == null || d < deadline ? d : deadline; };
  let steps = 0;

  // pay(): the router uses native coin it holds when the input is the wrapped
  // native token, its own balance when told to, else the signer's allowance.
  const take = (token, amount) => {
    if (amount === 0n) {
      if (version === "v1") unread("a swap amount is zero");
      L.spend(token, null);
      return;
    }
    const native = L.held.get(NATIVE);
    if (token === L.wrapped && native && native.min >= amount) L.spend(NATIVE, amount);
    else L.pay(token, amount);
  };
  // Exact output: the signer pays at most `max`.
  const takeUpTo = (token, max) => {
    const native = L.held.get(NATIVE);
    if (token === L.wrapped && native) {
      if (native.min < max) unread("the native coin sent may not cover the input limit");
      L.spendUpTo(NATIVE, max);
    } else L.pay(token, max);
    L.exactOutput = true;
  };
  const withFee = (token, min, bips, feeTo, who, payAs) => {
    const h = L.held.get(token);
    if (!h) unread("a payout step has no matching balance");
    L.held.set(token, { ...h, min: h.min > min ? h.min : min });
    if (bips > 0n) L.portion(token, L.who(feeTo), bips);
    L.flush(token, 0n, who, payAs);
  };
  const dest = (a) => (version === "v1" ? (lc(a) === NATIVE ? "router" : lc(a) === MSG_SENDER || lc(a) === ADDRESS_THIS ? lc(a) : L.who(a)) : L.who(a));

  const run = (call, depth) => {
    if (++steps > MAX_STEPS) unread("the batch is too long");
    let f;
    try { f = decodeFunctionData({ abi, data: call }); } catch { unread(`step ${call.slice(0, 10)} is not one verify402 reads`); }
    const { functionName: name, args = [] } = f;
    if (name === "multicall") {
      if (depth > 0) unread("a batch is nested inside a batch");
      if (args.length === 2) limit(Number(args[0]));
      for (const inner of args[args.length - 1]) run(inner, depth + 1);
    } else if (name === "exactInputSingle") {
      const p = args[0];
      if (p.deadline != null) limit(Number(p.deadline));
      if (p.sqrtPriceLimitX96 !== 0n) {
        // The minimum still holds; only input taken from the router could be stranded.
        if (L.held.size) unread("the swap has a price limit and may leave funds on the router");
        L.notes.add("the swap has a price limit, so it may spend less than the full input");
      }
      take(lc(p.tokenIn), p.amountIn);
      L.swap(lc(p.tokenIn), lc(p.tokenOut), p.amountOutMinimum, dest(p.recipient));
    } else if (name === "exactInput") {
      const p = args[0];
      if (p.deadline != null) limit(Number(p.deadline));
      const [tokenIn, tokenOut] = v3Path(p.path);
      take(tokenIn, p.amountIn);
      L.swap(tokenIn, tokenOut, p.amountOutMinimum, dest(p.recipient));
    } else if (name === "swapExactTokensForTokens") {
      const [tokenIn, tokenOut] = v2Path(args[2]);
      take(tokenIn, args[0]);
      L.swap(tokenIn, tokenOut, args[1], dest(args[3]));
    } else if (name === "exactOutputSingle") {
      const p = args[0];
      if (p.deadline != null) limit(Number(p.deadline));
      if (p.sqrtPriceLimitX96 !== 0n) unread("the swap has a price limit and may deliver less than asked");
      takeUpTo(lc(p.tokenIn), p.amountInMaximum);
      L.swap(lc(p.tokenIn), lc(p.tokenOut), p.amountOut, dest(p.recipient));
    } else if (name === "exactOutput") {
      const p = args[0];
      if (p.deadline != null) limit(Number(p.deadline));
      const [tokenOut, tokenIn] = v3Path(p.path); // written backwards
      takeUpTo(tokenIn, p.amountInMaximum);
      L.swap(tokenIn, tokenOut, p.amountOut, dest(p.recipient));
    } else if (name === "swapTokensForExactTokens") {
      const [tokenIn, tokenOut] = v2Path(args[2]);
      takeUpTo(tokenIn, args[1]);
      L.swap(tokenIn, tokenOut, args[0], dest(args[3]));
    } else if (name.startsWith("selfPermit")) {
      L.permits.push(lc(args[0])); // the spender is always this router
      L.notes.add("the token permit signed earlier and submitted with this call");
    } else if (name === "wrapETH") {
      const h = L.spend(NATIVE, args[0]);
      L.hold(L.wrapped, h.min, h.exact);
    } else if (name === "pull") {
      L.pay(lc(args[0]), args[1]);
      L.hold(lc(args[0]), args[1], true);
    } else if (name === "unwrapWETH9WithFee") {
      const own = args.length > 3;
      withFee(L.wrapped, args[0], args[own ? 2 : 1], args[own ? 3 : 2], own ? L.who(args[1]) : "signer", NATIVE);
    } else if (name === "sweepTokenWithFee") {
      const own = args.length > 4;
      withFee(lc(args[0]), args[1], args[own ? 3 : 2], args[own ? 4 : 3], own ? L.who(args[2]) : "signer");
    } else if (name === "unwrapWETH9") {
      L.flush(L.wrapped, args[0], args.length > 1 ? L.who(args[1]) : "signer", NATIVE);
    } else if (name === "sweepToken") {
      L.flush(lc(args[0]), args[1], args.length > 2 ? L.who(args[2]) : "signer");
    } else if (name === "refundETH") {
      L.flush(NATIVE, 0n, "signer");
    }
  };
  run(data, 0);
  return L.result(PROTOCOL[version], deadline);
}

// --------------------------------------------------------- Universal Router --

const ABI_UR = parseAbi([
  "function execute(bytes commands,bytes[] inputs,uint256 deadline) payable",
  "function execute(bytes commands,bytes[] inputs) payable",
]);
const T = {
  v3In: parseAbiParameters("address,uint256,uint256,bytes,bool"),
  v2In: parseAbiParameters("address,uint256,uint256,address[],bool"),
  three: parseAbiParameters("address,address,uint256"),
  two: parseAbiParameters("address,uint256"),
  permit: parseAbiParameters("((address token,uint160 amount,uint48 expiration,uint48 nonce) details,address spender,uint256 sigDeadline),bytes"),
  plan: parseAbiParameters("bytes,bytes[]"),
  settle: parseAbiParameters("address,uint256,bool"),
  v4SingleOld: parseAbiParameters("((address c0,address c1,uint24 fee,int24 spacing,address hooks) key,bool zeroForOne,uint128 amountIn,uint128 min,bytes hookData)"),
  v4SingleNew: parseAbiParameters("((address c0,address c1,uint24 fee,int24 spacing,address hooks) key,bool zeroForOne,uint128 amountIn,uint128 min,uint256 hopPrice,bytes hookData)"),
  v4PathOld: parseAbiParameters("(address currencyIn,(address to,uint256 fee,int24 spacing,address hooks,bytes hookData)[] path,uint128 amountIn,uint128 min)"),
  v4PathNew: parseAbiParameters("(address currencyIn,(address to,uint256 fee,int24 spacing,address hooks,bytes hookData)[] path,uint256[] hopPrices,uint128 amountIn,uint128 min)"),
};
const bytesOf = (hex) => hex.slice(2).match(/../g)?.map((x) => parseInt(x, 16)) ?? [];

// V4 structs changed between router versions. Re-encoding must give the same
// bytes back, so one version's struct is never read with the other's layout.
function strict(type, data) {
  let v;
  try { v = decodeAbiParameters(type, data); } catch { return null; }
  return lc(encodeAbiParameters(type, v)) === lc(data) ? v : null;
}

function readUniversalRouter(kind, data, ctx) {
  const L = new Ledger(ctx);
  let f;
  try { f = decodeFunctionData({ abi: ABI_UR, data }); } catch { unread("the method is not a Universal Router execute"); }
  let steps = 0;
  const amt = (x) => (x === CONTRACT_BALANCE ? null : x);

  const v4 = (input) => {
    if (!kind.startsWith("ur-v4")) unread("this router version has no V4 swaps");
    const [actions, params] = decodeAbiParameters(T.plan, input);
    const codes = bytesOf(actions);
    if (codes.length !== params.length) unread("a V4 plan is malformed");
    // Open balance per currency with the pool manager. min is signed.
    const delta = new Map();
    const get = (c) => delta.get(c) ?? { min: 0n, exact: true };
    const add = (c, min, exact) => { const d = get(c); delta.set(c, { min: d.min + min, exact: d.exact && exact }); };
    const credit = (c) => {
      const d = get(c);
      if (d.min < 0n || !delta.has(c)) unread("a V4 step takes a balance that is not there");
      delta.delete(c);
      return d;
    };
    const debt = (c) => {
      const d = get(c);
      if (d.min >= 0n || !(d.exact || d.upTo)) unread("a V4 step pays an amount decided on chain");
      return -d.min;
    };
    const settle = (c, amount, user) => {
      // Native coin is always paid from what was sent with the call.
      if (user && c !== NATIVE) L.pay(c, amount);
      else L.spend(c, amount);
      add(c, amount, true);
    };
    // Pay a whole debt. After an exact-output swap it is only known as a limit.
    const settleDebt = (c, user, max = null) => {
      const upTo = get(c).upTo;
      const due = debt(c);
      if (!upTo) {
        if (max != null && due > max) unread("a V4 payment is above its own maximum");
        settle(c, due, user);
        return;
      }
      const most = max != null && max < due ? max : due;
      if (user && c !== NATIVE) L.pay(c, most);
      else L.spendUpTo(c, most);
      delta.delete(c);
    };
    const swapOut = (tokenIn, tokenOut, amountOut, max) => {
      if (amountOut <= 0n || amountOut === RESOLVED_AMOUNT || max <= 0n) unread("a V4 amount is decided on chain");
      if (tokenIn === tokenOut) unread("a V4 step swaps a token for itself");
      const d = get(tokenIn);
      if (delta.has(tokenIn) && !d.upTo) unread("a V4 step mixes known and unknown balances");
      if (get(tokenOut).upTo) unread("a V4 step mixes known and unknown balances");
      delta.set(tokenIn, { min: d.min - max, exact: false, upTo: true });
      L.swaps.push({ tokenIn, tokenOut });
      L.exactOutput = true;
      add(tokenOut, amountOut, true);
    };
    const swap = (tokenIn, tokenOut, amountIn, min) => {
      if (get(tokenOut).upTo || get(tokenIn).upTo) unread("a V4 step mixes known and unknown balances");
      if (amountIn === RESOLVED_AMOUNT) unread("a V4 amount is decided on chain");
      if (amountIn === 0n) credit(tokenIn);
      else {
        if (delta.has(tokenIn) && !get(tokenIn).exact) unread("a V4 step spends part of an unknown balance");
        add(tokenIn, -amountIn, true);
      }
      if (tokenIn === tokenOut) unread("a V4 step swaps a token for itself");
      L.swaps.push({ tokenIn, tokenOut });
      add(tokenOut, min, false);
    };
    codes.forEach((code, i) => {
      if (++steps > MAX_STEPS) unread("the batch is too long");
      // Some bots leave out the leading offset word. It then reads as currency0,
      // which is zero for native coin, and the router follows it the same way.
      const raw = params[i];
      const p = (code === 0x06 || code === 0x08) && /^0x0{64}/.test(raw) ? `0x${"20".padStart(64, "0")}${raw.slice(2)}` : raw;
      if (code === 0x06 || code === 0x08) {
        const v = strict(kind === "ur-v4-old" ? T.v4SingleOld : T.v4SingleNew, p) ?? strict(T.v4SingleOld, p);
        if (!v) unread("a V4 swap is encoded in a way verify402 does not read");
        const s = v[0];
        const [a, b] = s.zeroForOne ? [s.key.c0, s.key.c1] : [s.key.c1, s.key.c0];
        if (lc(s.key.hooks) !== NATIVE) L.notes.add("code of the V4 pool hook");
        // Exact output has the same layout: amount out, then the most to pay in.
        (code === 0x06 ? swap : swapOut)(lc(a), lc(b), s.amountIn, s.min);
      } else if (code === 0x07 || code === 0x09) {
        const v = strict(kind === "ur-v4-old" ? T.v4PathOld : T.v4PathNew, p);
        if (!v) unread("a V4 route is encoded in a way verify402 does not read");
        const s = v[0];
        if (!s.path.length) unread("a V4 route is empty");
        if (s.path.some((h) => lc(h.hooks) !== NATIVE)) L.notes.add("code of the V4 pool hook");
        if (code === 0x07) swap(lc(s.currencyIn), lc(s.path[s.path.length - 1].to), s.amountIn, s.min);
        else swapOut(lc(s.path[0].to), lc(s.currencyIn), s.amountIn, s.min); // the route is written from the output back
      } else if (code === 0x0b) {
        const [c, amount, user] = decodeAbiParameters(T.settle, p);
        const cur = lc(c);
        if (amount === CONTRACT_BALANCE) {
          const h = L.spend(cur, null);
          add(cur, h.min, h.exact);
        } else if (amount === 0n) settleDebt(cur, user);
        else settle(cur, amount, user);
      } else if (code === 0x0c) {
        const [c, max] = decodeAbiParameters(T.two, p);
        settleDebt(lc(c), true, max);
      } else if (code === 0x0e) {
        const [c, to, amount] = decodeAbiParameters(T.three, p);
        if (amount !== 0n) unread("a V4 step takes a fixed part of the output");
        L.send(lc(c), credit(lc(c)).min, L.who(to), "v4");
      } else if (code === 0x0f) {
        const [c, min] = decodeAbiParameters(T.two, p);
        const d = credit(lc(c));
        L.send(lc(c), d.min > min ? d.min : min, "signer", "v4");
      } else if (code === 0x10) {
        const [c, to, bips] = decodeAbiParameters(T.three, p);
        const cur = lc(c);
        const who = L.who(to);
        if (who === "signer" || who === "router" || bips <= 0n || bips >= BPS) unread("a V4 fee step is implausible");
        const d = credit(cur);
        delta.set(cur, { min: d.min - (d.min * bips) / BPS, exact: false });
        L.fees.push({ token: cur, recipient: who, bps: Number(bips) });
      } else unread(`V4 action 0x${code.toString(16).padStart(2, "0")} is not one verify402 reads`);
    });
    for (const d of delta.values()) if (d.min !== 0n || !d.exact) unread("a V4 balance is left open");
  };

  const run = (commands, inputs, depth) => {
    const codes = bytesOf(commands);
    if (codes.length !== inputs.length) unread("commands and inputs do not match");
    codes.forEach((byte, i) => {
      if (++steps > MAX_STEPS) unread("the batch is too long");
      const input = inputs[i];
      const mayFail = byte >= 0x80;
      const code = byte & 0x7f;
      if (mayFail && code !== 0x0a) unread("a step is allowed to fail without stopping the rest");
      if (code === 0x00 || code === 0x08) {
        const [to, amountIn, min, path, user] = decodeAbiParameters(code === 0x00 ? T.v3In : T.v2In, input);
        const [tokenIn, tokenOut] = code === 0x00 ? v3Path(path) : v2Path(path);
        if (user) L.pay(tokenIn, amountIn);
        else L.spend(tokenIn, amt(amountIn));
        L.swap(tokenIn, tokenOut, min, L.who(to));
      } else if (code === 0x01 || code === 0x09) {
        const [to, amountOut, max, path, user] = decodeAbiParameters(code === 0x01 ? T.v3In : T.v2In, input);
        const [tokenIn, tokenOut] = code === 0x01 ? v3Path(path).reverse() : v2Path(path);
        if (amountOut >= RESOLVED_AMOUNT) unread("an output amount is decided on chain");
        if (user) L.pay(tokenIn, max);
        else L.spendUpTo(tokenIn, max);
        L.exactOutput = true;
        L.swap(tokenIn, tokenOut, amountOut, L.who(to));
      } else if (code === 0x10) v4(input);
      else if (code === 0x05) {
        const [token, to, amount] = decodeAbiParameters(T.three, input);
        L.transfer(lc(token), L.who(to), amt(amount));
      } else if (code === 0x07 && kind === "ur-v4-new") {
        const [token, to, share] = decodeAbiParameters(T.three, input);
        L.portion(lc(token), L.who(to), share, E18);
      } else if (code === 0x0e) {
        decodeAbiParameters(T.three, input); // reverts below a balance; moves nothing
      } else if (code === 0x02) {
        const [token, to, amount] = decodeAbiParameters(T.three, input);
        if (L.who(to) !== "router") unread("a step moves the signer's tokens straight to another address");
        L.pay(lc(token), amount);
        L.hold(lc(token), amount, true);
      } else if (code === 0x04) {
        const [token, to, min] = decodeAbiParameters(T.three, input);
        L.flush(lc(token), min, L.who(to));
      } else if (code === 0x06) {
        const [token, to, bips] = decodeAbiParameters(T.three, input);
        L.portion(lc(token), L.who(to), bips);
      } else if (code === 0x0a) {
        const [p] = decodeAbiParameters(T.permit, input);
        if (lc(p.spender) !== L.self) unread("the call carries a spending permit for another contract");
        L.permits.push(lc(p.details.token));
        L.notes.add("the Permit2 allowance signed earlier and submitted with this call");
      } else if (code === 0x0b) {
        const [to, amount] = decodeAbiParameters(T.two, input);
        if (L.who(to) !== "router") unread("a wrap step pays another address");
        const h = L.spend(NATIVE, amt(amount));
        L.hold(L.wrapped, h.min, h.exact);
      } else if (code === 0x0c) {
        const [to, min] = decodeAbiParameters(T.two, input);
        L.flush(L.wrapped, min, L.who(to), NATIVE);
      } else if (code === 0x21) {
        if (depth > 1) unread("a batch is nested too deeply");
        const [c, n] = decodeAbiParameters(T.plan, input);
        run(c, n, depth + 1);
      } else unread(`command 0x${code.toString(16).padStart(2, "0")} is not one verify402 reads`);
    });
  };
  run(f.args[0], f.args[1], 0);
  return L.result("uniswap-universal-router", f.args.length > 2 ? Number(f.args[2]) : null);
}

// Methods this reader owns. Any other method on these routers keeps the
// ordinary handling (approvals, position calls: CAUTION).
const METHODS = {
  v1: new Set(["0x414bf389", "0xc04b8d59", "0xdb3e2198", "0xf28c0498", "0xac9650d8"]),
  "02": new Set(["0x04e45aaf", "0xb858183f", "0x472b43f3", "0x5023b4df", "0x09b81346", "0x42712a67", "0xac9650d8", "0x5ae401dc"]),
  ur: new Set(["0x3593564c", "0x24856bc3"]),
};

/**
 * Decode a call to a Uniswap router. Returns null when `to` is not one, a
 * decoded swap when every step was read, and otherwise an "unverified" swap
 * whose `unread` names the step that stopped the reading.
 */
export function decodeUniswap(data, { chainId, to, from = null, value = 0n }) {
  const kind = uniswapRouter(chainId, to);
  const wrapped = WRAPPED_NATIVE[Number(chainId)];
  if (!kind || !wrapped) return null;
  const d = lc(data);
  if (!/^0x([0-9a-f]{2})*$/.test(d) || d.length < 10) return null;
  if (!METHODS[kind.startsWith("ur") ? "ur" : kind].has(d.slice(0, 10))) return null;
  try {
    const ctx = { self: to, from, wrapped, value: BigInt(value) };
    return kind.startsWith("ur") ? readUniversalRouter(kind, d, ctx) : readSwapRouter(kind, d, ctx);
  } catch (e) {
    const why = e instanceof Unread ? e.message : "a step is malformed or not encoded in the usual way";
    return { action: "swap", protocol: "unverified", selector: d.slice(0, 10), unread: why };
  }
}
