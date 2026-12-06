// Pay by stablecoin transfer: for people and AI agents holding USDC, USDT or
// another listed dollar stablecoin on a chain where the one-signature x402
// payment is not available.
//
// 1. Ask for a quote: product, chain and coin. The quote names our address and
//    an EXACT amount: the price plus a few millionths of a dollar, unique among
//    open quotes, so a transfer can be matched to the one quote it pays.
// 2. Send that exact amount of that coin to that address, from any wallet.
// 3. The quote turns "paid" once the transfer is found on chain: either we spot
//    it (we read our address's incoming transfers since the quote was made) or
//    the buyer gives us the transaction id. A transfer pays one quote, once.
// 4. Call the paid route with the header `X-Payment-Quote: <id>`. The quote is
//    used up only when the answer succeeds (HTTP 200); if the call fails, the
//    same paid quote can be used again for 7 days.
//
// Every coin contract below was checked on its own chain (chain id, contract
// code, symbol, name, decimals) on 2026-12-05.

import { randomBytes } from "node:crypto";
import { tokenDb } from "./tokencheck.mjs";

const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
export const QUOTE_TTL_MS = 30 * 60_000;
export const PAID_TTL_MS = 7 * 24 * 3600_000;

const env = (k) => process.env[k] || null;

/** Chains and coins accepted for transfers. `to` is filled in by configure(). */
export const CHAINS = {
  ethereum: { name: "Ethereum", chainId: 1, rpc: env("RPC_ETHEREUM") || "https://ethereum-rpc.publicnode.com", explorer: "https://etherscan.io/tx/", confirmations: 2, gas: "ETH",
    coins: { USDC: ["0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", 6], USDT: ["0xdAC17F958D2ee523a2206206994597C13D831ec7", 6], PYUSD: ["0x6c3ea9036406852006290770BEdFcAbA0e23A0e8", 6], DAI: ["0x6B175474E89094C44Da98b954EedeAC495271d0F", 18] } },
  base: { name: "Base", chainId: 8453, rpc: env("RPC_BASE") || "https://base-rpc.publicnode.com", explorer: "https://basescan.org/tx/", confirmations: 1, gas: "ETH",
    coins: { USDC: ["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", 6], USDT: ["0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2", 6] } },
  polygon: { name: "Polygon", chainId: 137, rpc: env("RPC_POLYGON") || "https://polygon-bor-rpc.publicnode.com", explorer: "https://polygonscan.com/tx/", confirmations: 3, gas: "POL",
    coins: { USDC: ["0x3c499c542cEF5E3811e1192ce70d8cC03d5c3359", 6], USDT: ["0xc2132D05D31c914a87C6611C10748AEb04B58e8F", 6] } },
  bsc: { name: "BNB Chain", chainId: 56, rpc: env("RPC_BSC") || "https://bsc-rpc.publicnode.com", explorer: "https://bscscan.com/tx/", confirmations: 2, gas: "BNB",
    coins: { USDT: ["0x55d398326f99059fF775485246999027B3197955", 18], USDC: ["0x8AC76a51cc950d9822D68b83fE1Ad97B32Cd580d", 18] } },
  hyperevm: { name: "HyperEVM", chainId: 999, rpc: env("RPC_HYPEREVM") || "https://rpc.hyperliquid.xyz/evm", explorer: "https://hyperevmscan.io/tx/", confirmations: 1, gas: "HYPE",
    coins: { USDC: ["0xb88339CB7199b77E23DB6E890353E22632Ba630f", 6], USDT: ["0xB8CE59FC3717ada4C02eaDF9682A9e934F625ebb", 6] } },
  robinhood: { name: "Robinhood Chain", chainId: 4663, rpc: env("RPC_ROBINHOOD") || "https://rpc.mainnet.chain.robinhood.com", explorer: "https://robinhoodchain.blockscout.com/tx/", confirmations: 1, gas: "ETH",
    coins: { USDG: ["0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", 6] } },
  arc: { name: "Arc", chainId: 5042, rpc: env("RPC_ARC") || "https://rpc.mainnet.arc.io", explorer: "https://explorer.arc.io/tx/", confirmations: 1, gas: "USDC",
    coins: { USDC: ["0x3600000000000000000000000000000000000000", 6] } },
  solana: { name: "Solana", solana: true, rpc: env("SOLANA_RPC_URL") || "https://api.mainnet-beta.solana.com", explorer: "https://solscan.io/tx/", gas: "SOL",
    coins: { USDC: ["EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", 6], USDT: ["Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB", 6], PYUSD: ["2b1kV6DkPAnxd5ixfnxCpjxmKwqjjaYmCZfHsFu24GXo", 6] } },
};

// What a wallet needs to add a chain it does not know yet (wallet_addEthereumChain).
const NATIVE = { ETH: ["Ether", "ETH", 18], POL: ["POL", "POL", 18], BNB: ["BNB", "BNB", 18], HYPE: ["HYPE", "HYPE", 18], USDC: ["USDC", "USDC", 18] };
const PUBLIC_RPC = { ethereum: "https://ethereum-rpc.publicnode.com", base: "https://mainnet.base.org", polygon: "https://polygon-rpc.com", bsc: "https://bsc-dataseed.bnbchain.org", hyperevm: "https://rpc.hyperliquid.xyz/evm", robinhood: "https://rpc.mainnet.chain.robinhood.com", arc: "https://rpc.mainnet.arc.io" };
const COIN_NAME = { USDC: "USD Coin", USDT: "Tether USD", PYUSD: "PayPal USD", DAI: "Dai", USDG: "Global Dollar" };
let PAY_TO = { evm: null, solana: null };

/** Set our receiving addresses (one EVM address works on every EVM chain). */
export function configure({ evm, solana, perChain = {} }) {
  PAY_TO = { evm, solana, perChain };
}
const payToFor = (chain) => PAY_TO.perChain?.[chain] || (CHAINS[chain]?.solana ? PAY_TO.solana : PAY_TO.evm);

/** What can be paid with, for the checkout and for agents (GET /pay/options). */
export function payOptions() {
  return Object.entries(CHAINS).filter(([k]) => payToFor(k)).map(([key, c]) => ({
    chain: key, name: c.name, chainId: c.chainId ?? null, kind: c.solana ? "solana" : "evm", networkFee: c.gas,
    payTo: payToFor(key), explorer: c.explorer,
    ...(c.solana ? {} : { addChain: { chainName: c.name, rpcUrls: [PUBLIC_RPC[key]], blockExplorerUrls: [c.explorer.replace(/\/tx\/$/, "")], nativeCurrency: { name: NATIVE[c.gas][0], symbol: NATIVE[c.gas][1], decimals: NATIVE[c.gas][2] } } }),
    coins: Object.entries(c.coins).map(([symbol, [address, decimals]]) => ({ symbol, name: COIN_NAME[symbol] ?? symbol, address, decimals })),
  }));
}

let ready = false;
function db() {
  const d = tokenDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS pay_quotes (
        id TEXT PRIMARY KEY, product TEXT NOT NULL, price_usd TEXT NOT NULL,
        chain TEXT NOT NULL, coin TEXT NOT NULL, amount TEXT NOT NULL, pay_to TEXT NOT NULL,
        status TEXT NOT NULL, created_at INTEGER NOT NULL, start_block INTEGER, scanned_to INTEGER,
        tx TEXT, payer TEXT, paid_at INTEGER, used_at INTEGER, meta TEXT);
      CREATE UNIQUE INDEX IF NOT EXISTS pay_quotes_tx ON pay_quotes (chain, tx);
      CREATE INDEX IF NOT EXISTS pay_quotes_open ON pay_quotes (chain, coin, status);
    `);
    ready = true;
  }
  return d;
}

// ── chain reads ──────────────────────────────────────────────────────────
async function rpc(url, method, params) {
  const r = await fetch(url, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(12_000),
  });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message || "rpc error");
  return j.result;
}
const addrTopic = (a) => "0x" + a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
const topicAddr = (t) => "0x" + String(t).slice(-40);

const toRaw = (usd, decimals) => {
  const [i, f = ""] = String(usd).replace(/^\$/, "").split(".");
  return BigInt(i + (f + "0".repeat(decimals)).slice(0, decimals));
};
export const fmtAmount = (raw, decimals) => {
  const s = BigInt(raw).toString().padStart(decimals + 1, "0");
  const frac = s.slice(-decimals).replace(/0+$/, "");
  return frac ? `${s.slice(0, -decimals)}.${frac}` : s.slice(0, -decimals);
};

/**
 * Make a quote. The amount is the price plus 1-999 millionths of a dollar,
 * unique among this chain+coin's open or unused quotes.
 */
export async function createQuote({ product, priceUsd, chain, coin, meta = null, now = Date.now() }) {
  const c = CHAINS[chain];
  if (!c || !payToFor(chain)) throw Object.assign(new Error("We do not take payments on that chain."), { code: "bad_chain" });
  const spec = c.coins[String(coin).toUpperCase()];
  if (!spec) throw Object.assign(new Error(`${c.name} payments take ${Object.keys(c.coins).join(", ")}.`), { code: "bad_coin" });
  const sym = String(coin).toUpperCase();
  const [, decimals] = spec;
  const base = toRaw(priceUsd, decimals);
  const micro = 10n ** BigInt(decimals - 6);
  const d = db();
  let amount = null;
  for (let i = 0; i < 40 && !amount; i++) {
    const k = BigInt(1 + Math.floor(Math.random() * 999));
    const a = (base + k * micro).toString();
    if (!d.prepare("SELECT 1 FROM pay_quotes WHERE chain = ? AND coin = ? AND amount = ? AND status IN ('open', 'paid')").get(chain, sym, a)) amount = a;
  }
  if (!amount) throw Object.assign(new Error("Too many payments are waiting on this coin right now. Try another coin or try again in a few minutes."), { code: "busy" });
  let startBlock = null;
  if (!c.solana) {
    try { startBlock = Number(BigInt(await rpc(c.rpc, "eth_blockNumber", []))); } catch { throw Object.assign(new Error(`${c.name} cannot be reached right now. Try another chain.`), { code: "chain_down" }); }
  }
  const id = `pq_${randomBytes(10).toString("hex")}`;
  d.prepare(`INSERT INTO pay_quotes (id, product, price_usd, chain, coin, amount, pay_to, status, created_at, start_block, scanned_to, meta)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?)`).run(id, product, String(priceUsd), chain, sym, amount, payToFor(chain), now, startBlock, startBlock ? startBlock - 1 : null, meta ? JSON.stringify(meta) : null);
  return quoteView(getQuote(id), now);
}

export const getQuote = (id) => (/^pq_[0-9a-f]{20}$/.test(String(id)) ? db().prepare("SELECT * FROM pay_quotes WHERE id = ?").get(String(id)) : null);

export function quoteView(q, now = Date.now()) {
  if (!q) return null;
  const c = CHAINS[q.chain];
  const [coinAddress, decimals] = c.coins[q.coin];
  let status = q.status;
  if (status === "open" && now - q.created_at > QUOTE_TTL_MS) status = "expired";
  if (status === "paid" && now - (q.paid_at ?? now) > PAID_TTL_MS) status = "expired";
  return {
    id: q.id, product: q.product, status, chain: q.chain, chainName: c.name, chainId: c.chainId ?? null,
    coin: q.coin, coinAddress, decimals, amount: fmtAmount(q.amount, decimals), amountRaw: q.amount, payTo: q.pay_to,
    priceUsd: q.price_usd, networkFee: `paid by the sender, in ${c.gas}`,
    expiresAt: new Date(q.created_at + QUOTE_TTL_MS).toISOString(),
    tx: q.tx, txUrl: q.tx ? `${c.explorer}${q.tx}` : null, payer: q.payer,
    meta: q.meta ? JSON.parse(q.meta) : null,
  };
}

function markPaid(q, { tx, payer, now }) {
  try {
    const r = db().prepare("UPDATE pay_quotes SET status = 'paid', tx = ?, payer = ?, paid_at = ? WHERE id = ? AND status = 'open'").run(tx, payer, now, q.id);
    return r.changes === 1;
  } catch {
    return false; // this transfer already paid another quote
  }
}

// ── EVM: read our incoming Transfer logs for the quoted coin ───────────────
async function evmFind(q, c, { tx = null } = {}) {
  const [coinAddress] = c.coins[q.coin];
  const latest = Number(BigInt(await rpc(c.rpc, "eth_blockNumber", [])));
  const safe = latest - (c.confirmations - 1);
  const match = (log) => log.address.toLowerCase() === coinAddress.toLowerCase()
    && log.topics?.[0] === TRANSFER_TOPIC && log.topics?.[2]?.toLowerCase() === addrTopic(q.pay_to)
    && BigInt(log.data) === BigInt(q.amount);
  if (tx) {
    const rc = await rpc(c.rpc, "eth_getTransactionReceipt", [tx]);
    if (!rc) return { pending: true };
    if (rc.status !== "0x1") return { error: "That transaction failed on chain." };
    const block = Number(BigInt(rc.blockNumber));
    if (block < (q.start_block ?? 0)) return { error: "That transaction was made before this payment request." };
    if (block > safe) return { pending: true };
    const log = rc.logs.find(match);
    if (!log) return { error: `That transaction does not send exactly ${fmtAmount(q.amount, c.coins[q.coin][1])} ${q.coin} to ${q.pay_to}.` };
    return { tx: rc.transactionHash, payer: topicAddr(log.topics[1]) };
  }
  // Scan forward in chunks (public RPCs cap the block range of one log query).
  let from = (q.scanned_to ?? q.start_block) + 1;
  while (from <= safe) {
    const to = Math.min(safe, from + 1999);
    const logs = await rpc(c.rpc, "eth_getLogs", [{ address: coinAddress, fromBlock: "0x" + from.toString(16), toBlock: "0x" + to.toString(16), topics: [TRANSFER_TOPIC, null, addrTopic(q.pay_to)] }]);
    for (const log of logs) {
      if (!match(log)) continue;
      if (db().prepare("SELECT 1 FROM pay_quotes WHERE chain = ? AND tx = ?").get(q.chain, log.transactionHash)) continue;
      return { tx: log.transactionHash, payer: topicAddr(log.topics[1]) };
    }
    db().prepare("UPDATE pay_quotes SET scanned_to = ? WHERE id = ?").run(to, q.id);
    q.scanned_to = to;
    from = to + 1;
  }
  return { pending: true };
}

// ── Solana: compare our token balance before/after in each transaction ─────
async function solanaCheckTx(q, c, sig) {
  const [mint] = c.coins[q.coin];
  const t = await rpc(c.rpc, "getTransaction", [sig, { encoding: "jsonParsed", commitment: "confirmed", maxSupportedTransactionVersion: 0 }]);
  if (!t) return { pending: true };
  if (t.meta?.err) return { error: "That transaction failed on chain." };
  if ((t.blockTime ?? 0) * 1000 < q.created_at - 120_000) return { error: "That transaction was made before this payment request." };
  const bal = (list, owner) => (list ?? []).filter((b) => b.mint === mint && b.owner === owner).reduce((n, b) => n + BigInt(b.uiTokenAmount.amount), 0n);
  const got = bal(t.meta.postTokenBalances, q.pay_to) - bal(t.meta.preTokenBalances, q.pay_to);
  if (got !== BigInt(q.amount)) return { error: `That transaction does not send exactly ${fmtAmount(q.amount, c.coins[q.coin][1])} ${q.coin} to ${q.pay_to}.` };
  const payer = (t.meta.preTokenBalances ?? []).find((b) => b.mint === mint && b.owner !== q.pay_to
    && bal(t.meta.postTokenBalances, b.owner) < bal(t.meta.preTokenBalances, b.owner))?.owner ?? null;
  return { tx: sig, payer };
}
async function solanaFind(q, c, { tx = null } = {}) {
  if (tx) return solanaCheckTx(q, c, tx);
  const [mint] = c.coins[q.coin];
  const accounts = await rpc(c.rpc, "getTokenAccountsByOwner", [q.pay_to, { mint }, { encoding: "jsonParsed" }]);
  for (const a of accounts?.value ?? []) {
    const sigs = await rpc(c.rpc, "getSignaturesForAddress", [a.pubkey, { limit: 25, commitment: "confirmed" }]);
    for (const s of sigs) {
      if (s.err || (s.blockTime ?? 0) * 1000 < q.created_at - 120_000) continue;
      if (db().prepare("SELECT 1 FROM pay_quotes WHERE chain = ? AND tx = ?").get(q.chain, s.signature)) continue;
      const r = await solanaCheckTx(q, c, s.signature).catch(() => null);
      if (r?.tx) return r;
    }
  }
  return { pending: true };
}

const lastScan = new Map();
/**
 * Look for the quote's payment on chain (or check the given transaction id).
 * Returns the quote view; `message` explains a transaction that does not match.
 */
export async function checkQuote(id, { tx = null, now = Date.now(), minGapMs = 4000 } = {}) {
  const q = getQuote(id);
  if (!q) return null;
  const view0 = quoteView(q, now);
  if (view0.status !== "open") return view0;
  if (tx) {
    const t = String(tx).trim();
    const okFormat = CHAINS[q.chain].solana ? /^[1-9A-HJ-NP-Za-km-z]{64,90}$/.test(t) : /^0x[0-9a-fA-F]{64}$/.test(t);
    if (!okFormat) return { ...view0, message: "That does not look like a transaction id on this chain." };
    tx = t;
  } else {
    if (now - (lastScan.get(id) ?? 0) < minGapMs) return view0;
    lastScan.set(id, now);
  }
  const c = CHAINS[q.chain];
  let r;
  try { r = c.solana ? await solanaFind(q, c, { tx }) : await evmFind(q, c, { tx }); } catch (e) { return { ...view0, message: `${c.name} could not be read right now. We will keep checking.` }; }
  if (r.error) return { ...view0, message: r.error };
  if (r.pending) return { ...view0, message: tx ? "Seen, waiting for the network to confirm it." : null };
  if (!markPaid(q, { tx: r.tx, payer: r.payer, now })) return { ...quoteView(getQuote(id), now), message: "That transaction already paid for something else." };
  return quoteView(getQuote(id), now);
}

/** A paid route is being called with this quote: is it paid, for this product? */
export async function quoteForUse(id, product, { now = Date.now() } = {}) {
  let v = quoteView(getQuote(id), now);
  if (!v) return { ok: false, status: 400, error: "unknown_quote", message: "Unknown payment quote." };
  if (v.product !== product) return { ok: false, status: 400, error: "wrong_product", message: `This quote pays for ${v.product}, not ${product}.` };
  if (v.status === "open") v = await checkQuote(id, { now, minGapMs: 0 });
  if (v.status === "used") return { ok: false, status: 402, error: "quote_used", message: "This payment was already used." };
  if (v.status === "expired") return { ok: false, status: 402, error: "quote_expired", message: "This payment request expired before a payment arrived." };
  if (v.status === "using") return { ok: false, status: 409, error: "quote_in_use", message: "This payment is being used by another request right now." };
  if (v.status !== "paid") return { ok: false, status: 402, error: "not_paid_yet", message: `No payment found yet. Send exactly ${v.amount} ${v.coin} on ${v.chainName} to ${v.payTo}, or pass the transaction id to POST /pay/quote/${v.id}/tx.` };
  // Hold it for this request: only one request at a time can use a paid quote.
  if (db().prepare("UPDATE pay_quotes SET status = 'using' WHERE id = ? AND status = 'paid'").run(id).changes !== 1) {
    return { ok: false, status: 409, error: "quote_in_use", message: "This payment is being used by another request right now." };
  }
  return { ok: true, quote: v };
}

// ── background sweep and payment watch ─────────────────────────────────────
// The checkout page polls checkQuote while it is open. A buyer who sends the
// coins and closes the tab, or pays after the 30-minute window, would never be
// matched. The sweep looks for those payments on its own: open quotes every
// minute while fresh, then every 15 minutes for 48 hours after they expire.
export const SWEEP_LOOKBACK_MS = 48 * 3600_000;
const sweepLast = new Map();
export async function sweepOpenQuotes({ now = Date.now(), lookbackMs = SWEEP_LOOKBACK_MS } = {}) {
  const rows = db().prepare("SELECT * FROM pay_quotes WHERE status = 'open' AND created_at > ?").all(now - lookbackMs);
  const found = [];
  for (const q of rows) {
    const c = CHAINS[q.chain];
    if (!c || !c.coins[q.coin]) continue;
    const fresh = now - q.created_at <= QUOTE_TTL_MS;
    if (now - (sweepLast.get(q.id) ?? 0) < (fresh ? 60_000 : 15 * 60_000)) continue;
    sweepLast.set(q.id, now);
    let r;
    try { r = c.solana ? await solanaFind(q, c) : await evmFind(q, c); } catch { continue; }
    if (r?.tx && markPaid(q, { tx: r.tx, payer: r.payer, now })) found.push({ id: q.id, chain: q.chain, late: !fresh });
  }
  for (const id of sweepLast.keys()) if (!rows.some((q) => q.id === id)) sweepLast.delete(id);
  return found;
}

/**
 * What an operator should look at (last 7 days): paid but never used (the
 * buyer may not have their report), stuck mid-use, and unpaid expired quotes.
 */
export function paymentAttention({ now = Date.now(), lookbackMs = 7 * 24 * 3600_000 } = {}) {
  const rows = db().prepare("SELECT id, product, price_usd, chain, coin, amount, status, created_at, tx, paid_at FROM pay_quotes WHERE created_at > ? ORDER BY created_at DESC").all(now - lookbackMs);
  const iso = (ms) => (ms ? new Date(ms).toISOString() : null);
  const needsAction = rows
    .filter((r) => (r.status === "paid" && now - (r.paid_at ?? now) > 15 * 60_000) || (r.status === "using" && now - (r.paid_at ?? r.created_at) > 10 * 60_000))
    .map((r) => {
      const c = CHAINS[r.chain];
      return {
        id: r.id, product: r.product, price: r.price_usd, chain: r.chain, coin: r.coin,
        amount: c?.coins[r.coin] ? fmtAmount(r.amount, c.coins[r.coin][1]) : r.amount,
        status: r.status === "using" ? "stuck_in_use" : "paid_not_used",
        tx: r.tx, txUrl: r.tx && c ? `${c.explorer}${r.tx}` : null, createdAt: iso(r.created_at), paidAt: iso(r.paid_at),
      };
    });
  const count = (s) => rows.filter((r) => r.status === s).length;
  return {
    lookbackDays: Math.round(lookbackMs / 86_400_000),
    quotes: rows.length,
    used: count("used"),
    openFresh: rows.filter((r) => r.status === "open" && now - r.created_at <= QUOTE_TTL_MS).length,
    unpaidExpired: rows.filter((r) => r.status === "open" && now - r.created_at > QUOTE_TTL_MS).length,
    needsAction,
  };
}

// Optional push for the operator: POST one short plain-text line per new
// problem to PAYMENT_ALERT_URL (an ntfy.sh topic URL works as is). Off when unset.
const alerted = new Set();
export async function alertPaymentProblems(attention, { url = process.env.PAYMENT_ALERT_URL, fetchImpl = fetch } = {}) {
  const fresh = (attention?.needsAction ?? []).filter((p) => !alerted.has(p.id));
  if (!url || !fresh.length) return 0;
  let sent = 0;
  for (const p of fresh) {
    const text = `verify402: ${p.status === "stuck_in_use" ? "payment stuck mid-use" : "paid but report not delivered"} - ${p.price} ${p.product}, ${p.amount} ${p.coin} on ${p.chain}. Quote ${p.id}. ${p.txUrl ?? ""}`.trim();
    try {
      const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "text/plain", title: "verify402 payment needs action" }, body: text, signal: AbortSignal.timeout(10_000) });
      if (r.ok) { alerted.add(p.id); sent++; }
    } catch { /* try again next sweep */ }
  }
  return sent;
}

/** After the paid call: used up on success (HTTP 200), otherwise usable again. */
export function finishQuote(id, success, now = Date.now()) {
  if (success) db().prepare("UPDATE pay_quotes SET status = 'used', used_at = ? WHERE id = ? AND status = 'using'").run(now, id);
  else db().prepare("UPDATE pay_quotes SET status = 'paid' WHERE id = ? AND status = 'using'").run(id);
}
