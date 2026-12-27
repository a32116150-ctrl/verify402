// Honesty contract for the paid routes.
//
// The free gate has always returned `checked` and `notChecked`. The paid
// routes are held to the same standard: every 200 and every typed failure says
// what was measured and what was not. The lists below are the real limits from
// the internal audit (section 4.3), not marketing copy.

export const UNCONFIGURED_VENUES = {
  1: "Curve pools outside the main 3pool/tricrypto/CRV set, Balancer, PancakeSwap, Uniswap V4 pools with hooks, private market makers, and other venues not in config",
  42161: "Camelot V4, Trader Joe (Liquidity Book), DODO, Uniswap V4 pools with hooks, and other venues not in config (WOOFi is read)",
  10: "Curve, the newest Velodrome Slipstream factory, Uniswap V4 pools with hooks, and other venues not in config (Velodrome classic and Slipstream pools, and WOOFi, are read)",
  56: "THENA, Biswap, Uniswap V4 pools with hooks, PancakeSwap pools other than V2 and V3, and other venues not in config (Lista V3 and WOOFi are read)",
  137: "Balancer, Curve, DODO, Uniswap V4 pools with hooks, and other venues not in config (QuickSwap V2 and V3, SushiSwap, Uniswap V2 and WOOFi are read)",
  43114: "LFJ Liquidity Book (Trader Joe V2), Pharaoh classic pools, DODO, Uniswap V4 pools with hooks, and other venues not in config (Trader Joe V1, Pangolin, Pharaoh V3 and WOOFi are read)",
  8453: "Curve, Uniswap V4 pools with hooks, private market makers, and other Base-native venues not in config (Aerodrome classic and Slipstream pools, Uniswap V2 and WOOFi are read)",
};

export function unconfiguredVenues(chainId) {
  return UNCONFIGURED_VENUES[chainId] ?? "venues not in config";
}

export const PAID_ROUTE_LIMITS = {
  "/verify": {
    checked: [
      "best buy quote at one pinned block",
      "best sell quote at one pinned block",
      "configured gas cost",
      "configured flash-loan premium",
    ],
    notChecked: [
      "execution / whether a transaction would succeed",
      "MEV, sandwiching, and private orderflow",
      "bridge or centralized-exchange liquidity",
      "venues not in config",
      "balance-delta and state-change simulation",
      "slippage beyond what the venues themselves report",
    ],
  },
  "/safety": {
    checked: [
      "token contract facts (name, symbol, decimals, total supply)",
      "external market data and scam signals",
      "quote-based sellability at a USD-sized probe",
      "round-trip cost at the intended size",
    ],
    notChecked: [
      "actual token transfer or sell execution",
      "transfer tax / fee-on-transfer",
      "blacklist / allowlist restrictions",
      "pause / trading-disable switches",
      "max-transaction / max-wallet limits",
      "holder concentration",
      "contract audit",
      "sanctions screening",
      "venues not in config",
    ],
  },
  "/route": {
    checked: [
      "every configured venue for one pair and size at one pinned block",
      "direct and WETH-routed paths",
    ],
    notChecked: [
      "aggregators and unconfigured DEX venues",
      "execution / whether a swap would succeed",
      "slippage protection chosen by the caller",
      "MEV, sandwiching, and private orderflow",
    ],
  },
  "/quotecheck": {
    checked: [
      "offered quote shape and echo guard",
      "configured venue book at one pinned block",
      "comparison of the offer to the chain best",
    ],
    notChecked: [
      "that the offer is executable",
      "that venueClaimed is true",
      "that chainIn is the chain that produced the offer",
      "signature or provenance of the offer",
      "venues not in config",
    ],
  },
  "/depth": {
    checked: [
      "entry quotes at a size ladder",
      "exit quotes for the exact position",
      "round-trip cost, impact, and capacity under the tolerance",
    ],
    notChecked: [
      "real execution or state changes",
      "venues not in config",
      "decimals for tokens outside the configured registry",
      "MEV and private orderflow",
    ],
  },
};

// The paid twin of the free gate. Its result already lists what it examined;
// these are the limits that hold for every intent.
PAID_ROUTE_LIMITS["/preflight/paid"] = {
  checked: ["intent shape and supplied policy"],
  notChecked: ["counterparty identity and reputation", "what the signer changes after this check"],
};

export const PAID_ROUTES = Object.keys(PAID_ROUTE_LIMITS);

export function isPaidRoute(path) {
  // These have no table entry: their answers list their own limits. They are
  // still charged, so their idempotency key must be honoured.
  return ["/assure", "/watch", "/token/report", "/payment/status"].includes(path) || PAID_ROUTES.includes(path);
}

function uniqueNonEmpty(list) {
  const out = [...new Set((list || []).filter((x) => typeof x === "string" && x.trim() !== ""))];
  return out;
}

/**
 * Merge the route's declared limits with anything the engine actually measured.
 * Both arrays are always non-empty, even on a typed failure.
 */
export function paidHonesty(route, { checked = [], notChecked = [] } = {}) {
  const base = PAID_ROUTE_LIMITS[route] || { checked: [], notChecked: [] };
  const checkedFinal = uniqueNonEmpty([...base.checked, ...checked]);
  const notCheckedFinal = uniqueNonEmpty([...base.notChecked, ...notChecked]);
  if (!checkedFinal.length) checkedFinal.push("request validation");
  if (!notCheckedFinal.length) notCheckedFinal.push("not measured");
  return { checked: checkedFinal, notChecked: notCheckedFinal };
}

/**
 * A typed failure still has to say what happened. On a transport/decode
 * failure we only claim request validation, and we name the missing work.
 */
export function honestFailure(route, kind = null) {
  const reason = kind === "transport"
    ? "market measurement did not run: the chain/provider could not be read"
    : kind === "decode"
      ? "market measurement did not run: the provider returned undecodable data"
      : "market measurement did not run";
  // Do NOT merge the route's normal `checked` list: on a failure those checks
  // did not run, and claiming them would be the exact dishonesty this contract
  // exists to prevent. Keep the route's static notChecked limits, plus the
  // reason this particular call produced nothing.
  const base = PAID_ROUTE_LIMITS[route] || { notChecked: [] };
  return {
    checked: ["request validation"],
    notChecked: uniqueNonEmpty([reason, ...base.notChecked]),
  };
}
