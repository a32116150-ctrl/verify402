// Free-gate plug-ins (known routers and advice enrichers), and quote binding.
//
// The public tree ships no plug-ins. An operator can load private modules with
// VERIFY402_ROUTER_PLUGINS=/path/a.mjs,/path/b.mjs. A module may export
// `enrichers`, an array of async functions (ctx) => ({ involved?, risk? }) that
// add advice to a transaction preflight (they never change the verdict), and/or
// `routers`, an array of:
//   {
//     id, name,
//     upgradeable?: boolean,                 // disclosed in notChecked
//     deployments: { [lowercaseAddress]: [chainId, ...] },
//     decode?(data, { chainId, value, from }): decodedSwap | null,  // null = not decoded
//       // or { action: "router_call", selector, danger }: read, and known to be wrong
//   }
// A router is recognised only by (chainId, address). Decoding is keyed on the
// router, not on the selector alone, so a look-alike contract never inherits a
// trusted router's decoding.

const registry = new Map();
const enricherList = [];
let pluginsLoaded = null;

export function registerEnricher(fn) {
  if (typeof fn !== "function") throw new Error("an enricher must be a function");
  enricherList.push(fn);
}

export function enrichers() {
  return [...enricherList];
}

export function registerRouter(def) {
  if (!def || typeof def.id !== "string" || !def.deployments) throw new Error("router plug-in needs id and deployments");
  registry.set(def.id, def);
}

export function clearRouters() {
  registry.clear();
  enricherList.length = 0;
}

/** Load VERIFY402_ROUTER_PLUGINS once. A plug-in that fails to load is skipped and reported. */
export function loadRouterPlugins(spec = process.env.VERIFY402_ROUTER_PLUGINS) {
  if (pluginsLoaded) return pluginsLoaded;
  pluginsLoaded = (async () => {
    const paths = String(spec || "").split(",").map((s) => s.trim()).filter(Boolean);
    for (const p of paths) {
      try {
        const mod = await import(p.startsWith("file:") ? p : `file://${p}`);
        for (const def of mod.routers || []) registerRouter(def);
        for (const fn of mod.enrichers || []) registerEnricher(fn);
      } catch (e) {
        console.error(JSON.stringify({ event: "verify402.router_plugin_failed", error: e.message }));
      }
    }
    return registry.size;
  })();
  return pluginsLoaded;
}

/** The known router at `to` on `chainId`, or null. */
export function knownRouter(chainId, to) {
  if (typeof to !== "string") return null;
  const address = to.toLowerCase();
  for (const def of registry.values()) {
    const chains = def.deployments[address];
    if (chains && chains.includes(Number(chainId))) {
      return {
        id: def.id,
        name: def.name,
        address,
        upgradeable: Boolean(def.upgradeable),
        decode: typeof def.decode === "function" ? def.decode : null,
      };
    }
  }
  return null;
}

// ----------------------------------------------------------- quote binding --
// An integrator that got a transaction from a swap API usually also holds the
// quote it was built from. Passing that quote lets the gate prove the bytes
// about to be signed are the terms that were quoted: same contract as the
// quoted spender, same tokens, same amount in, same minimum out.

function tokenAddress(t) {
  if (typeof t === "string") return t.toLowerCase();
  if (t && typeof t === "object" && typeof t.address === "string") return t.address.toLowerCase();
  return null;
}

const PERMIT2 = "0x000000000022d473030f116ddee9f6b43ac78ba3";
const NATIVE_ALIASES = new Set(["0x0000000000000000000000000000000000000000", "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"]);

// Native coin has two conventional addresses. When the decoder names the
// chain's wrapped token, that counts as the same asset (it converts 1:1).
function sameToken(a, b, wrapped) {
  const norm = (t) => {
    const x = t.toLowerCase();
    return NATIVE_ALIASES.has(x) || (wrapped && x === wrapped.toLowerCase()) ? "native" : x;
  };
  return norm(a) === norm(b);
}

function rawAmount(v) {
  if (v == null) return null;
  const s = String(v);
  return /^\d+$/.test(s) ? BigInt(s) : null;
}

export const DEFAULT_MAX_FLOOR_GAP_BPS = 300;

/**
 * Compare a decoded swap and its target against a supplied quote. Returns
 * { mismatches, problems: [{code, severity, message}], bound }.
 * Quote shape: spender, input {amount, maximumAmount?, token}, output {amount, minimumAmount,
 * token, chainId?}, expiresAt (unix seconds). Tokens may be addresses or {address}.
 */
export function bindQuote(quote, { to, decoded, value = null, chainId = null, nowMs, maxFloorGapBps = DEFAULT_MAX_FLOOR_GAP_BPS }) {
  const problems = [];
  const mismatches = [];
  if (!quote || typeof quote !== "object" || Array.isArray(quote)) {
    problems.push({ code: "invalid_quote", severity: "block", message: "quote must be an object (the quote returned with the transaction)" });
    return { mismatches, problems, bound: false };
  }

  const spender = typeof quote.spender === "string" ? quote.spender.toLowerCase() : null;
  // The Universal Router is paid through Permit2, so its quotes name either one.
  const viaPermit2 = spender === PERMIT2 && decoded?.protocol === "uniswap-universal-router";
  if (spender && to && spender !== String(to).toLowerCase() && !viaPermit2) mismatches.push("spender");

  const expiresAt = Number(quote.expiresAt);
  if (Number.isFinite(expiresAt) && expiresAt > 0 && Math.floor(nowMs / 1000) > expiresAt) {
    problems.push({ code: "quote_expired", severity: "caution", message: `the quote expired at ${expiresAt}; ask for a fresh one before signing` });
  }

  const quotedOut = rawAmount(quote.output?.amount);
  const quotedMin = rawAmount(quote.output?.minimumAmount);
  if (quotedOut && quotedMin != null && quotedOut > 0n) {
    const gapBps = Number(((quotedOut - quotedMin) * 10_000n) / quotedOut);
    if (gapBps > maxFloorGapBps) {
      problems.push({
        code: "wide_slippage_floor",
        severity: "caution",
        message: `the quoted minimum is ${(gapBps / 100).toFixed(2)}% below the quoted output (limit ${(maxFloorGapBps / 100).toFixed(2)}%)`,
      });
    }
  }

  if (!decoded || decoded.action !== "swap" || decoded.protocol === "unverified" || decoded.amountOutMinimum == null) {
    problems.push({
      code: "quote_not_bound",
      severity: "caution",
      message: "the transaction's calldata could not be decoded, so it was not matched against the quote",
    });
    if (mismatches.length) {
      problems.push({ code: "quote_terms_mismatch", severity: "block", message: `the transaction does not match the quote: ${mismatches.join(", ")}` });
    }
    return { mismatches, problems, bound: false };
  }

  const qIn = tokenAddress(quote.input?.token);
  const qOut = tokenAddress(quote.output?.token);
  const qAmountIn = rawAmount(quote.input?.amount);
  if (qIn && decoded.tokenIn && !sameToken(qIn, decoded.tokenIn, decoded.wrappedNative)) mismatches.push("tokenIn");
  if (qOut && decoded.tokenOut && !sameToken(qOut, decoded.tokenOut, decoded.wrappedNative)) mismatches.push("tokenOut");
  // ETH on Base and ETH on Ethereum share one placeholder address, so a quote
  // may also name the chain it pays out on.
  if (quote.output?.chainId != null) {
    const paysOn = decoded.bridge ? decoded.bridge.destinationChainId ?? null : chainId;
    if (paysOn == null || Number(quote.output.chainId) !== Number(paysOn)) mismatches.push("outputChain");
  }
  // An ETH-in swap has no amount in its calldata: the native value is the amount.
  const amountIn = decoded.amountIn ?? (decoded.protocol === "uniswap-v2-eth-in" ? value : null);
  const min = BigInt(decoded.amountOutMinimum);
  if (decoded.exactOutput) {
    // The output is fixed and the calldata carries the most that may be paid.
    const most = BigInt(decoded.amountIn);
    const quotedMost = rawAmount(quote.input?.maximumAmount);
    if (quotedMost != null) {
      if (most > quotedMost) mismatches.push("amountIn");
    } else if (qAmountIn != null && (most - qAmountIn) * 10_000n > qAmountIn * BigInt(maxFloorGapBps)) {
      problems.push({
        code: "wide_input_limit",
        severity: "caution",
        message: `the transaction may spend up to ${most}, more than ${(maxFloorGapBps / 100).toFixed(2)}% above the quoted input ${qAmountIn}`,
      });
    }
    const wanted = quotedMin ?? quotedOut;
    if (wanted != null && min < wanted) mismatches.push("minimumAmount");
  } else if (qAmountIn != null && amountIn != null && qAmountIn !== BigInt(amountIn)) mismatches.push("amountIn");
  if (quotedMin != null && !decoded.exactOutput) {
    // A split or fee-taking batch enforces several rounded minimums, so it may
    // land one raw unit per step under the quote; more than that is a mismatch.
    const steps = (decoded.swapSteps ?? 1) + (decoded.fees?.length ?? 0);
    if (steps > 1 ? min + BigInt(steps) < quotedMin : min !== quotedMin) mismatches.push("minimumAmount");
  }

  if (mismatches.length) {
    problems.push({
      code: "quote_terms_mismatch",
      severity: "block",
      message: `the transaction does not match the quote it came with: ${mismatches.join(", ")}`,
    });
  }
  return { mismatches, problems, bound: mismatches.length === 0 };
}

// Only server-selected plug-ins can supply a worked example.
export async function routerExample(id) {
  await loadRouterPlugins();
  const router = registry.get(id);
  if (!router?.example) throw Error("Example unavailable");
  return router.example();
}
