// Token check product layer: free daily quota, Pro subscriptions paid in USDC
// on Solana (Solana Pay, no account, no card), Telegram watch list, and the
// plain-text formatting shared by the web page and the Telegram bot.
//
// The analysis itself runs in the private engine ("memecheck"); this module
// never measures a token.

import { DatabaseSync } from "node:sqlite";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { remoteEngine } from "./engine-client.mjs";

export const TOKENCHECK_DB = process.env.TOKENCHECK_DB || "/var/lib/verify402/tokencheck.sqlite";
export const FREE_DAILY = Number(process.env.TOKENCHECK_FREE_DAILY || 5);
export const PRO_PRICE_USDC = Number(process.env.TOKENCHECK_PRO_PRICE_USDC || 9);
export const PRO_DAYS = 30;
export const MAX_WATCHES = 20;
export const USDC_SOLANA = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const INVOICE_TTL_MS = 60 * 60_000;

// ── storage ─────────────────────────────────────────────────────────────
let db = null;
export function tokenDb(path = TOKENCHECK_DB) {
  if (db) return db;
  mkdirSync(dirname(path), { recursive: true });
  db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS usage (subject TEXT NOT NULL, day TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (subject, day));
    CREATE TABLE IF NOT EXISTS pro (subject TEXT PRIMARY KEY, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY, reference TEXT UNIQUE NOT NULL, subject TEXT NOT NULL, amount_usdc REAL NOT NULL,
      created_at INTEGER NOT NULL, status TEXT NOT NULL, tx TEXT UNIQUE, paid_at INTEGER);
    CREATE TABLE IF NOT EXISTS watches (
      chat TEXT NOT NULL, chain TEXT NOT NULL, address TEXT NOT NULL, label TEXT, snapshot TEXT,
      created_at INTEGER NOT NULL, checked_at INTEGER, PRIMARY KEY (chat, chain, address));
    CREATE TABLE IF NOT EXISTS tg_state (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS users (
      chat TEXT PRIMARY KEY, username TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL,
      checks_total INTEGER NOT NULL DEFAULT 0, checks_pro INTEGER NOT NULL DEFAULT 0);
  `);
  if (!db.prepare("PRAGMA table_info(users)").all().some((c) => c.name === "source")) db.exec("ALTER TABLE users ADD COLUMN source TEXT");
  return db;
}
export function closeTokenDb() { db?.close(); db = null; }

function salt() {
  const d = tokenDb();
  const row = d.prepare("SELECT v FROM meta WHERE k = 'salt'").get();
  if (row) return row.v;
  const v = randomBytes(16).toString("hex");
  d.prepare("INSERT INTO meta (k, v) VALUES ('salt', ?)").run(v);
  return v;
}
/** A visitor id that never stores the IP itself. */
export const ipSubject = (ip) => `ip:${createHash("sha256").update(`${salt()}|${ip}`).digest("hex").slice(0, 24)}`;
export const tgSubject = (chatId) => `tg:${chatId}`;
export const keySubject = (key) => `key:${key}`;
const today = () => new Date().toISOString().slice(0, 10);

// ── Pro ─────────────────────────────────────────────────────────────────
export function proUntil(subject, now = Date.now()) {
  const row = tokenDb().prepare("SELECT expires_at FROM pro WHERE subject = ?").get(subject);
  return row && row.expires_at > now ? row.expires_at : null;
}
export function grantPro(subject, days = PRO_DAYS, now = Date.now()) {
  const current = proUntil(subject, now) ?? now;
  const until = current + days * 86_400_000;
  tokenDb().prepare("INSERT INTO pro (subject, expires_at, created_at) VALUES (?, ?, ?) ON CONFLICT(subject) DO UPDATE SET expires_at = excluded.expires_at").run(subject, until, now);
  return until;
}
export const isProKey = (key) => typeof key === "string" && /^v402_[1-9A-HJ-NP-Za-km-z]{20,40}$/.test(key) && proUntil(keySubject(key)) != null;

// ── quota ───────────────────────────────────────────────────────────────
/** Returns { allowed, used, left, pro }. Pro is never limited. Counts only when allowed. */
export function takeQuota(subjects, { now = Date.now() } = {}) {
  const list = (Array.isArray(subjects) ? subjects : [subjects]).filter(Boolean);
  for (const s of list) if (proUntil(s, now)) return { allowed: true, pro: true, used: 0, left: Infinity };
  const primary = list[0];
  const d = tokenDb();
  const day = today();
  const used = d.prepare("SELECT n FROM usage WHERE subject = ? AND day = ?").get(primary, day)?.n ?? 0;
  if (used >= FREE_DAILY) return { allowed: false, pro: false, used, left: 0 };
  d.prepare("INSERT INTO usage (subject, day, n) VALUES (?, ?, 1) ON CONFLICT(subject, day) DO UPDATE SET n = n + 1").run(primary, day);
  if (Math.random() < 0.01) d.prepare("DELETE FROM usage WHERE day < ?").run(new Date(now - 7 * 86_400_000).toISOString().slice(0, 10));
  return { allowed: true, pro: false, used: used + 1, left: FREE_DAILY - used - 1 };
}

/** Lifetime usage per Telegram account (kept forever, unlike the daily counter). */
export function recordUser(chat, { username = null, checked = false, pro = false, source = null, now = Date.now() } = {}) {
  tokenDb().prepare(`INSERT INTO users (chat, username, first_seen, last_seen, checks_total, checks_pro) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(chat) DO UPDATE SET username = COALESCE(excluded.username, users.username), last_seen = excluded.last_seen,
      checks_total = users.checks_total + excluded.checks_total, checks_pro = users.checks_pro + excluded.checks_pro`)
    .run(String(chat), username, now, now, checked ? 1 : 0, checked && pro ? 1 : 0);
  // First touch wins: where a user came from is recorded once.
  if (source) tokenDb().prepare("UPDATE users SET source = ? WHERE chat = ? AND source IS NULL").run(source, String(chat));
}

// ── Telegram links and signed report links ──────────────────────────────
export const BOT_USERNAME = process.env.TELEGRAM_BOT_USERNAME || "Vex402_bot";
/** t.me deep link that opens the bot and runs a check (or "pro"). Payload: [A-Za-z0-9_-], max 64. */
export function botLink(chain, address) {
  if (!address) return `https://t.me/${BOT_USERNAME}${chain ? `?start=${chain}` : ""}`;
  return `https://t.me/${BOT_USERNAME}?start=${chain === "solana" ? address : `${chain}_${address}`}`;
}
/** Read a /start payload back into { chain, address } or { pro: true }. */
export function parseStartPayload(p) {
  const v = String(p ?? "");
  if (v === "pro") return { pro: true };
  const src = v.match(/^src_([a-z0-9]{1,24})$/i);
  if (src) return { source: src[1].toLowerCase() };
  const m = v.match(/^(base|bsc)_(0x[0-9a-fA-F]{40})$/);
  if (m) return { chain: m[1], address: m[2] };
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return { chain: "solana", address: v };
  return null;
}

function reportSecret() {
  const d = tokenDb();
  const row = d.prepare("SELECT v FROM meta WHERE k = 'report_secret'").get();
  if (row) return row.v;
  const v = randomBytes(32).toString("hex");
  d.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('report_secret', ?)").run(v);
  return d.prepare("SELECT v FROM meta WHERE k = 'report_secret'").get().v;
}
const REPORT_LINK_DAYS = 14;
const sig = (chain, address, exp, tier) => createHmac("sha256", reportSecret()).update(`${chain}|${address}|${exp}|${tier}`).digest("base64url").slice(0, 22);
/**
 * A report link that works for 14 days for anyone who has it. It carries the
 * plan it was made for: f = free, p = Pro (both from the Telegram bot),
 * w = one report paid on the website (full report, website wording).
 */
export function reportUrl(chain, address, { pro = false, web = false, now = Date.now() } = {}) {
  const exp = Math.floor(now / 1000 + REPORT_LINK_DAYS * 86400).toString(36);
  const tier = web ? "w" : pro ? "p" : "f";
  return `${SITE_URL}/token/${chain}/${address}?r=${exp}.${tier}.${sig(chain, address, exp, tier)}`;
}
/** Returns { pro, web } for a valid, unexpired report link, otherwise null. */
export function checkReportSig(chain, address, r, now = Date.now()) {
  const [exp, tier, s] = String(r ?? "").split(".");
  if (!exp || !s || !["p", "f", "w"].includes(tier) || parseInt(exp, 36) * 1000 < now) return null;
  const want = Buffer.from(sig(chain, address, exp, tier));
  const got = Buffer.from(s);
  return want.length === got.length && timingSafeEqual(want, got) ? { pro: tier !== "f", web: tier === "w" } : null;
}

/** Give back a free check that produced no result (engine busy, bad address). */
export function refundQuota(subjects) {
  const primary = (Array.isArray(subjects) ? subjects : [subjects]).filter(Boolean)[0];
  if (primary) tokenDb().prepare("UPDATE usage SET n = MAX(0, n - 1) WHERE subject = ? AND day = ?").run(primary, today());
}

// ── the check ───────────────────────────────────────────────────────────
export async function runTokenCheck({ chain, address }) {
  try {
    const r = await remoteEngine("memecheck", null, { chain, address });
    if (r == null) return { ok: false, kind: "unavailable", error: "the token checker is not configured on this server" };
    return r;
  } catch (e) {
    return { ok: false, kind: "unavailable", error: "the token checker is busy; try again in a few seconds" };
  }
}

/** Guess the chain from an address; "bsc" must be chosen explicitly for 0x addresses. */
export function detectChain(address, hint) {
  const a = String(address ?? "").trim();
  const h = String(hint ?? "").toLowerCase();
  if (["solana", "base", "bsc"].includes(h)) return h;
  if (h === "bnb") return "bsc";
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return "base";
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return "solana";
  return null;
}

/** Pull a chain + address out of free text or a pasted link (Dexscreener, pump.fun, Birdeye, BscScan...). */
/** Remove what phones and apps add when copying: zero-width and other invisible characters, odd spaces. */
export function cleanPaste(text) {
  return String(text ?? "").normalize("NFKC").replace(/[\p{Cf}\u00AD\u034F\u115F\u1160\u3164\uFFA0]/gu, "").replace(/[\p{Zs}\t\r\n]+/gu, " ").trim();
}

export function extractToken(text) {
  const t = cleanPaste(text);
  let hint = null;
  if (/bsc|bnb|four\.meme|bscscan|pancake/i.test(t)) hint = "bsc";
  else if (/\bbase\b|basescan|\/base\//i.test(t)) hint = "base";
  else if (/solana|pump\.fun|solscan|birdeye|jup\.ag|raydium/i.test(t)) hint = "solana";
  // A longer 0x address is another chain (Starknet, Sui, Aptos): say so plainly,
  // never cut it down to 40 characters and check a token that does not exist.
  const long = t.match(/(?<![0-9a-fA-F])0x[0-9a-fA-F]{41,64}(?![0-9a-fA-F])(::)?/);
  if (long) {
    const other = long[1] || /sui|suiscan|suivision/i.test(t) ? "Sui or Aptos" : /aptos/i.test(t) ? "Aptos" : "Starknet";
    return { unsupported: other, address: long[0].replace(/::$/, ""), error: `This looks like a ${other} token. verify402 checks tokens on Solana, Base and BNB Chain only.` };
  }
  const evm = t.match(/(?<![0-9a-fA-F])0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/);
  if (evm) return { chain: hint === "solana" ? "base" : hint ?? "base", address: evm[0], guessed: !hint };
  const sol = t.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g)?.find((x) => !/^[a-z]+$/i.test(x));
  if (sol) return { chain: "solana", address: sol, guessed: false };
  return null;
}

// ── Solana Pay invoices ─────────────────────────────────────────────────
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58(bytes) {
  let n = BigInt(`0x${Buffer.from(bytes).toString("hex") || "0"}`);
  let out = "";
  while (n > 0n) { out = B58[Number(n % 58n)] + out; n /= 58n; }
  for (const b of bytes) { if (b === 0) out = `1${out}`; else break; }
  return out;
}
export const newProKey = () => `v402_${base58(randomBytes(18))}`;

export function payTo() { return process.env.PAY_TO_SVM || null; }

// Each invoice gets a unique amount (price + a few millionths of a dollar), so
// a plain USDC transfer from any wallet still matches it: no memo needed.
function uniqueAmount() {
  const d = tokenDb();
  for (let i = 0; i < 50; i++) {
    const micro = 1 + (randomBytes(2).readUInt16BE(0) % 9999);
    const amount = Math.round((PRO_PRICE_USDC + micro / 1e6) * 1e6) / 1e6;
    if (!d.prepare("SELECT 1 FROM invoices WHERE status = 'open' AND amount_usdc = ?").get(amount)) return amount;
  }
  throw new Error("could not allocate a unique amount");
}

export function createInvoice(subject, now = Date.now()) {
  if (!payTo()) throw new Error("payments are not configured");
  const id = base58(randomBytes(9));
  const reference = base58(randomBytes(32));
  tokenDb().prepare("INSERT INTO invoices (id, reference, subject, amount_usdc, created_at, status) VALUES (?, ?, ?, ?, ?, 'open')")
    .run(id, reference, subject, uniqueAmount(), now);
  return invoiceView(getInvoice(id));
}
export const getInvoice = (id) => tokenDb().prepare("SELECT * FROM invoices WHERE id = ?").get(String(id));

export const SITE_URL = process.env.TOKENCHECK_SITE_URL || "https://vex402.online";
/** The round price a wallet pays through Solana Pay (the reference identifies the invoice). */
export const basePrice = (inv) => Math.floor(inv.amount_usdc * 100 + 1e-6) / 100;

export function solanaPayUrl(inv) {
  const q = new URLSearchParams({
    amount: basePrice(inv).toFixed(2), "spl-token": USDC_SOLANA, reference: inv.reference,
    label: "verify402", message: `verify402 Pro, ${PRO_DAYS} days`,
  });
  return `solana:${payTo()}?${q}`;
}

export function invoiceView(inv) {
  if (!inv) return null;
  return {
    id: inv.id, status: inv.status, priceUsdc: basePrice(inv), amountUsdc: inv.amount_usdc, payTo: payTo(), token: "USDC (Solana)",
    payPage: `${SITE_URL}/token/pro/pay/${inv.id}`, paidAt: inv.paid_at ? new Date(inv.paid_at).toISOString() : null,
    reference: inv.reference, solanaPayUrl: solanaPayUrl(inv), createdAt: new Date(inv.created_at).toISOString(),
    expiresAt: new Date(inv.created_at + INVOICE_TTL_MS * 24).toISOString(), tx: inv.tx ?? null,
  };
}

async function solRpc(method, params) {
  const url = process.env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com";
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
  const j = await r.json();
  if (j.error) throw new Error(j.error.message);
  return j.result;
}

/** USDC the payee received in a transaction (in whole USDC), from token balances. */
export function usdcReceived(tx, payee) {
  const meta = tx?.meta;
  if (!meta || meta.err) return 0;
  const sum = (list) => (list ?? []).filter((b) => b.mint === USDC_SOLANA && b.owner === payee)
    .reduce((n, b) => n + BigInt(b.uiTokenAmount?.amount ?? "0"), 0n);
  const delta = sum(meta.postTokenBalances) - sum(meta.preTokenBalances);
  return Number(delta) / 1e6;
}

function markPaid(inv, signature, now) {
  const r = tokenDb().prepare("UPDATE invoices SET status = 'paid', tx = ?, paid_at = ? WHERE id = ? AND status = 'open'").run(signature, now, inv.id);
  if (r.changes) grantPro(inv.subject, PRO_DAYS, now);
}

/**
 * Look for new USDC arriving at the payee and match it to open invoices:
 * by the invoice's Solana Pay reference, or by its unique amount.
 * Only signatures not seen before are fetched.
 */
export async function scanPayments({ rpc = solRpc, now = Date.now() } = {}) {
  const payee = payTo();
  if (!payee) return 0;
  const d = tokenDb();
  const open = d.prepare("SELECT * FROM invoices WHERE status = 'open' AND created_at > ?").all(now - INVOICE_TTL_MS * 24);
  if (!open.length) return 0;
  let ata = d.prepare("SELECT v FROM meta WHERE k = 'usdc_ata'").get()?.v;
  if (!ata) {
    const accs = await rpc("getTokenAccountsByOwner", [payee, { mint: USDC_SOLANA }, { encoding: "jsonParsed" }]);
    ata = accs?.value?.[0]?.pubkey;
    if (!ata) return 0;
    d.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('usdc_ata', ?)").run(ata);
  }
  const last = d.prepare("SELECT v FROM meta WHERE k = 'last_sig'").get()?.v;
  const sigs = await rpc("getSignaturesForAddress", [ata, { limit: 50, ...(last ? { until: last } : {}) }]);
  let matched = 0;
  for (const s of [...(sigs ?? [])].reverse()) {
    if (s.err || d.prepare("SELECT 1 FROM invoices WHERE tx = ?").get(s.signature)) continue;
    if (s.blockTime && s.blockTime * 1000 < Math.min(...open.map((i) => i.created_at)) - 60_000) continue;
    const tx = await rpc("getTransaction", [s.signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }]);
    const got = usdcReceived(tx, payee);
    if (got <= 0) continue;
    const keys = (tx?.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === "string" ? k : k.pubkey));
    const when = (tx?.blockTime ?? s.blockTime ?? now / 1000) * 1000;
    const inv = open.find((i) => i.status === "open" && keys.includes(i.reference) && got + 1e-9 >= basePrice(i))
      ?? open.find((i) => i.status === "open" && Math.abs(got - i.amount_usdc) < 5e-7 && when >= i.created_at - 60_000);
    if (inv) { markPaid(inv, s.signature, now); inv.status = "paid"; matched++; }
  }
  if (sigs?.length) d.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES ('last_sig', ?)").run(sigs[0].signature);
  return matched;
}

/** Status of one invoice, after a payment scan (rate-limited by the caller). */
export async function settleInvoice(id, opts = {}) {
  const inv = getInvoice(id);
  if (!inv) return null;
  if (inv.status === "open") await scanPayments(opts).catch(() => {});
  const now = opts.now ?? Date.now();
  const after = getInvoice(id);
  if (after.status === "open" && now - after.created_at > INVOICE_TTL_MS * 24) {
    tokenDb().prepare("UPDATE invoices SET status = 'expired' WHERE id = ? AND status = 'open'").run(id);
  }
  return invoiceView(getInvoice(id));
}

export function openInvoices(now = Date.now()) {
  return tokenDb().prepare("SELECT id FROM invoices WHERE status = 'open' AND created_at > ?").all(now - INVOICE_TTL_MS * 24).map((r) => r.id);
}

// ── watches (Telegram alerts, Pro) ──────────────────────────────────────
export function addWatch(chat, chain, address, snapshot, label) {
  const d = tokenDb();
  const n = d.prepare("SELECT COUNT(*) AS n FROM watches WHERE chat = ?").get(chat).n;
  const exists = d.prepare("SELECT 1 FROM watches WHERE chat = ? AND chain = ? AND address = ?").get(chat, chain, address);
  if (!exists && n >= MAX_WATCHES) return { ok: false, error: `you can watch up to ${MAX_WATCHES} tokens` };
  d.prepare("INSERT INTO watches (chat, chain, address, label, snapshot, created_at, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(chat, chain, address) DO UPDATE SET snapshot = excluded.snapshot, label = excluded.label")
    .run(chat, chain, address, label ?? null, JSON.stringify(snapshot), Date.now(), Date.now());
  return { ok: true };
}
export const removeWatch = (chat, address) => tokenDb().prepare("DELETE FROM watches WHERE chat = ? AND (address = ? OR lower(label) = lower(?))").run(chat, address, address).changes;
export const listWatches = (chat) => tokenDb().prepare("SELECT chain, address, label FROM watches WHERE chat = ? ORDER BY created_at").all(chat);
export const dueWatches = (olderThanMs, now = Date.now()) => tokenDb().prepare("SELECT * FROM watches WHERE checked_at IS NULL OR checked_at < ? ORDER BY checked_at LIMIT 50").all(now - olderThanMs);
export function saveWatch(w, snapshot, now = Date.now()) {
  tokenDb().prepare("UPDATE watches SET snapshot = ?, checked_at = ? WHERE chat = ? AND chain = ? AND address = ?").run(JSON.stringify(snapshot), now, w.chat, w.chain, w.address);
}

/** The facts an alert compares between two checks. */
export function snapshotOf(r) {
  return {
    level: r.verdict?.level, liquidityUsd: r.market?.liquidityUsd ?? null, priceUsd: r.market?.priceUsd ?? null,
    devPct: r.dev?.holdingPct ?? null, top10: r.holders?.top10WalletPct ?? null,
    sellTax: r.evm?.sellTaxPct ?? null, honeypot: r.evm?.honeypot ?? false,
    mint: r.permissions?.mintAuthority ?? null, freeze: r.permissions?.freezeAuthority ?? null,
    curveComplete: r.launch?.curve?.complete ?? null, at: r.checkedAt,
  };
}

const LEVEL_RANK = { no_major_flags: 0, caution: 1, risky: 2, high_risk: 3 };
/** Plain-language list of what changed for the worse (or graduated). Empty = no alert. */
export function alertChanges(prev, next) {
  const out = [];
  if (!prev || !next) return out;
  if ((LEVEL_RANK[next.level] ?? 0) > (LEVEL_RANK[prev.level] ?? 0)) out.push(`Verdict got worse: now "${LEVEL_LABEL[next.level]}"`);
  if (prev.liquidityUsd > 1000 && next.liquidityUsd != null && next.liquidityUsd < prev.liquidityUsd * 0.5) out.push(`Liquidity fell ${Math.round((1 - next.liquidityUsd / prev.liquidityUsd) * 100)}% (${money(prev.liquidityUsd)} → ${money(next.liquidityUsd)})`);
  if (prev.devPct >= 1 && next.devPct != null && next.devPct < prev.devPct * 0.5) out.push(`The creator sold: holding went from ${prev.devPct.toFixed(1)}% to ${next.devPct.toFixed(1)}%`);
  if (next.top10 != null && prev.top10 != null && next.top10 - prev.top10 >= 10) out.push(`Top 10 wallets now hold ${next.top10.toFixed(0)}% (was ${prev.top10.toFixed(0)}%)`);
  if (!prev.honeypot && next.honeypot) out.push("Selling now fails in simulation (honeypot)");
  if (next.sellTax != null && (prev.sellTax ?? 0) + 5 <= next.sellTax) out.push(`Sell tax rose to ${next.sellTax}%`);
  if (!prev.mint && next.mint) out.push("Someone can now mint new tokens");
  if (!prev.freeze && next.freeze) out.push("Someone can now freeze holders' tokens");
  if (prev.priceUsd && next.priceUsd && next.priceUsd < prev.priceUsd * 0.5) out.push(`Price fell ${Math.round((1 - next.priceUsd / prev.priceUsd) * 100)}% since the last check`);
  if (prev.curveComplete === false && next.curveComplete === true) out.push("Graduated: left the launch curve for a normal pool");
  return out;
}

// ── formatting shared by web and Telegram ───────────────────────────────
export const LEVEL_LABEL = { high_risk: "High risk", risky: "Risky", caution: "Be careful", no_major_flags: "No major red flags" };
export const LEVEL_ICON = { high_risk: "🔴", risky: "🟠", caution: "🟡", no_major_flags: "🟢" };
const SEV_ICON = { critical: "⛔", high: "⚠️", medium: "•", low: "·", info: "ℹ️", good: "✅" };
export const CHAIN_NAME = { solana: "Solana", base: "Base", bsc: "BNB Chain" };
export function money(n) {
  if (n == null || !Number.isFinite(n)) return "?";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(n < 10 ? 2 : 0)}`;
}
export function price(n) {
  if (n == null || !Number.isFinite(n)) return "?";
  if (n >= 1) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  const digits = Math.max(2, -Math.floor(Math.log10(n)) + 2);
  return `$${n.toFixed(Math.min(digits, 12))}`;
}
export function ago(minutes) {
  if (minutes == null) return "unknown";
  if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h`;
  return `${Math.round(minutes / 1440)} days`;
}

const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));

/** Telegram HTML message for one result. */
export function telegramText(r, { siteUrl = "https://vex402.online", full = true } = {}) {
  if (!r?.ok) return `Could not check that token: ${esc(r?.error ?? "unknown error")}`;
  const t = r.token ?? {};
  const m = r.market ?? {};
  const lines = [];
  lines.push(`${LEVEL_ICON[r.verdict.level]} <b>${esc(LEVEL_LABEL[r.verdict.level])}</b> · <b>${esc(t.symbol ?? "?")}</b> on ${CHAIN_NAME[r.chain]}`);
  lines.push(esc(r.verdict.headline));
  lines.push("");
  const shown = full ? r.findings : r.findings.filter((f) => f.severity !== "good" && f.severity !== "low").slice(0, 3);
  for (const f of shown) lines.push(`${SEV_ICON[f.severity] ?? "•"} ${esc(f.title)}`);
  lines.push("");
  lines.push(`Price ${price(m.priceUsd)} · MC ${money(m.mcapUsd)} · Liq ${money(m.liquidityUsd)}`);
  lines.push(`Age ${ago(t.ageMinutes)}${m.holderCount ? ` · ${Number(m.holderCount).toLocaleString("en-US")} holders` : ""}${m.volume24hUsd ? ` · Vol 24h ${money(m.volume24hUsd)}` : ""}`);
  if (full && r.sell?.some((s) => s.ok)) lines.push(`Sell loss: ${r.sell.filter((s) => s.ok).map((s) => `$${s.usd.toLocaleString("en-US")} → ${s.lossPct.toFixed(1)}%`).join(" · ")}`);
  if (!full) lines.push(`\n🔒 Full report (all findings, sell losses, holders, creator) with Pro.`);
  lines.push(`\n<a href="${siteUrl}/token/${r.chain}/${r.address}">Full report</a> · <a href="${esc(m.dexUrl)}">Chart</a>`);
  lines.push(`<i>Facts, not financial advice.</i>`);
  return lines.join("\n");
}

// ── free token preview for the pay page ────────────────────────────────────
// Before anyone pays, the pay page shows which token they are about to check
// (name, logo, price, liquidity) so a wrong paste is caught for free. Public
// Dexscreener data, 3 s timeout; null when unknown. The page polls it live
// (/token/preview), so the cache is short: token prices move by the second,
// and one upstream call per token per 4 s serves every visitor.
const PREVIEW_TTL_MS = 4_000;
const previewCache = new Map();
export async function tokenPreview(chain, address, { fetchImpl = fetch, now = Date.now() } = {}) {
  const key = `${chain}:${address}`;
  const hit = previewCache.get(key);
  if (hit && now - hit.at < PREVIEW_TTL_MS) return hit.value;
  let value = null;
  try {
    const res = await fetchImpl(`https://api.dexscreener.com/tokens/v1/${chain}/${address}`, { signal: AbortSignal.timeout(3_000) });
    const pairs = res.ok ? await res.json() : [];
    const mine = (Array.isArray(pairs) ? pairs : []).filter((p) => String(p?.baseToken?.address ?? "").toLowerCase() === address.toLowerCase());
    const best = mine.sort((a, b) => (b?.liquidity?.usd ?? 0) - (a?.liquidity?.usd ?? 0))[0];
    if (best) {
      const icon = best.info?.imageUrl;
      value = {
        name: best.baseToken.name ?? null,
        symbol: best.baseToken.symbol ?? null,
        icon: /^https:\/\/(cdn|dd)\.dexscreener\.com\//.test(icon ?? "") ? icon : null,
        priceUsd: Number(best.priceUsd) || null,
        // All of the token's own pools, as the report counts it.
        liquidityUsd: mine.reduce((n, p) => n + (Number(p?.liquidity?.usd) || 0), 0) || null,
        mcapUsd: best.marketCap ?? best.fdv ?? null,
        pair: /^[A-Za-z0-9]{32,66}$/.test(best.pairAddress ?? "") ? best.pairAddress : null,
        change5m: Number.isFinite(best.priceChange?.m5) ? best.priceChange.m5 : null,
        change1h: Number.isFinite(best.priceChange?.h1) ? best.priceChange.h1 : null,
        createdAt: best.pairCreatedAt ? new Date(best.pairCreatedAt).toISOString() : null,
        url: typeof best.url === "string" && best.url.startsWith("https://dexscreener.com/") ? best.url : null,
      };
    }
  } catch {}
  if (value) value.fetchedAt = new Date(now).toISOString();
  previewCache.set(key, { at: now, value });
  if (previewCache.size > 500) previewCache.delete(previewCache.keys().next().value);
  return value;
}

// ── price candles for the pay page chart ───────────────────────────────────
// Our own chart (drawn in the browser by /assets/token-pay.js), fed from
// GeckoTerminal's public OHLCV for the token's deepest pool. Cached 20 s per
// pool and range so many visitors cost one upstream call.
export const CANDLE_RANGES = {
  "1h": { unit: "minute", aggregate: 1, limit: 60 },
  "6h": { unit: "minute", aggregate: 5, limit: 72 },
  "24h": { unit: "minute", aggregate: 15, limit: 96 },
  "7d": { unit: "hour", aggregate: 4, limit: 42 },
};
const GT_NETWORK = { solana: "solana", base: "base", bsc: "bsc" };
const CANDLE_TTL_MS = 20_000;
const candleCache = new Map();
export async function tokenCandles(chain, pool, range = "1h", { fetchImpl = fetch, now = Date.now() } = {}) {
  const r = CANDLE_RANGES[range];
  if (!r || !GT_NETWORK[chain] || !/^[A-Za-z0-9]{32,66}$/.test(pool ?? "")) return null;
  const key = `${chain}:${pool}:${range}`;
  const hit = candleCache.get(key);
  if (hit && now - hit.at < CANDLE_TTL_MS) return hit.value;
  let value = null;
  try {
    const url = `https://api.geckoterminal.com/api/v2/networks/${GT_NETWORK[chain]}/pools/${pool}/ohlcv/${r.unit}?aggregate=${r.aggregate}&limit=${r.limit}&currency=usd&token=base`;
    const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(4_000) });
    const list = res.ok ? (await res.json())?.data?.attributes?.ohlcv_list : null;
    if (Array.isArray(list) && list.length) {
      value = {
        range,
        step: (r.unit === "hour" ? 3600 : 60) * r.aggregate,
        candles: list
          .map(([t, o, h, l, c, v]) => [Number(t), Number(o), Number(h), Number(l), Number(c), Number(v)])
          .filter((k) => k.every(Number.isFinite))
          .sort((a, b) => a[0] - b[0]),
      };
    }
  } catch {}
  candleCache.set(key, { at: now, value });
  if (candleCache.size > 800) candleCache.delete(candleCache.keys().next().value);
  return value;
}
