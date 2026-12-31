import { bindQuote, knownRouter, routerExample } from "./routers.mjs";

function requireValid(condition) {
  if (!condition) throw Error("Cannot verify example");
}

// Show the quoted path separately from the terms we decode. Never forward
// arbitrary upstream fields, token logos, API credentials or executable bytes.
function quotedPaths(routes) {
  if (!Array.isArray(routes)) return [];
  const label = value => typeof value === "string" ? value.slice(0, 64) : "";
  const hex = value => /^0x([a-f0-9]{40}|[a-f0-9]{64})$/i.test(value) ? value : "";
  return routes.map(route => route.hops.map(hop => ({
    dex: label(hop.dex),
    tokenIn: label(hop.tokenInSymbol),
    tokenOut: label(hop.tokenOutSymbol),
    pool: hex(hop.pool),
    poolId: hex(hop.poolId),
  })));
}

function check(id, { quote, swap, recipient, changedData }, nowMs) {
  const { chainId, to, value } = swap;
  const { createdAt, expiresAt, blockNumber, output } = quote;
  const router = knownRouter(chainId, to);
  requireValid(router?.id === id && router.decode && chainId === quote.chainId &&
    to.toLowerCase() === quote.spender.toLowerCase() && String(value) === "0");
  requireValid(!quote.stale && Number.isSafeInteger(blockNumber) && blockNumber > 0 &&
    Number.isSafeInteger(createdAt) && Number.isSafeInteger(expiresAt) && createdAt * 1000 <= nowMs + 5000 &&
    /^[1-9]\d*$/.test(output.amount) && /^[1-9]\d*$/.test(output.minimumAmount) &&
    BigInt(output.minimumAmount) <= BigInt(output.amount));
  const until = Math.min(createdAt + 120, expiresAt) * 1000;
  requireValid(until > nowMs);

  function verify(data) {
    const decoded = router.decode(data, { chainId, value: 0n });
    requireValid(decoded?.action === "swap" && !decoded.bridge && decoded.deadline * 1000 >= until &&
      decoded.tokenIn && decoded.tokenOut && decoded.amountIn && /^0x[0-9a-f]{40}$/i.test(decoded.recipient));
    const binding = bindQuote(quote, { to, decoded, value: 0n, nowMs });
    requireValid(binding.bound && !binding.problems.length);
    const matches = decoded.recipient.toLowerCase() === recipient.toLowerCase();
    return { verdict: matches ? "GO" : "STOP", recipient: decoded.recipient };
  }

  const original = verify(swap.data);
  const changed = verify(changedData);
  requireValid(original.recipient !== changed.recipient && changed.verdict === "STOP");
  return {
    until, blockNumber, amount: output.amount, minimum: output.minimumAmount,
    paths: quotedPaths(quote.routes), router: to, recipient, original, changed,
  };
}

// Share a single quote across requests, including concurrent first visits.
export function createExample(id, build = routerExample, now = Date.now) {
  let cached, pending, retryAt = 0;
  async function refresh() {
    try {
      cached = check(id, await build(id), now());
    } catch (error) {
      retryAt = now() + 30000;
      throw error;
    }
  }
  return async () => {
    if (!cached || cached.until <= now()) {
      if (now() < retryAt) throw Error("Please retry later");
      pending ??= refresh().finally(() => { pending = null; });
      await pending;
    }
    const remainingMs = cached.until - now();
    requireValid(remainingMs > 0);
    return { ...cached, remainingMs };
  };
}
