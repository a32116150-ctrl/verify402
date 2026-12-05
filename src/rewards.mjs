// Website token-report rewards. Both rewards are free full reports, never money:
//   - every 5th report is free (one free report for every 4 paid), per wallet;
//   - a free report for each report someone buys through your referral link.
// A wallet is identified by the address it pays with. A free report is claimed
// by signing a plain message with that wallet (no payment, no fee); the signed
// message names the token and expires in 10 minutes, and each one works once.

import { createHmac, randomBytes, createPublicKey, verify as edVerify } from "node:crypto";
import { verifyMessage } from "viem";
import { tokenDb } from "./tokencheck.mjs";

export const PAID_PER_FREE = 4;
const CLAIM_TTL_S = 600;
const WALLET = /^0x[0-9a-f]{40}$/;
const SOL_WALLET = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const CODE = /^[a-z0-9]{8}$/;

let ready = false;
function db() {
  const d = tokenDb();
  if (!ready) {
    d.exec(`
      CREATE TABLE IF NOT EXISTS reward_sales (
        id INTEGER PRIMARY KEY AUTOINCREMENT, wallet TEXT NOT NULL, kind TEXT NOT NULL,
        chain TEXT, address TEXT, ref_wallet TEXT, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS reward_sales_wallet ON reward_sales (wallet);
      CREATE INDEX IF NOT EXISTS reward_sales_ref ON reward_sales (ref_wallet);
      CREATE TABLE IF NOT EXISTS reward_codes (code TEXT PRIMARY KEY, wallet TEXT UNIQUE NOT NULL);
      CREATE TABLE IF NOT EXISTS reward_claims (nonce TEXT PRIMARY KEY, wallet TEXT NOT NULL, at INTEGER NOT NULL, done INTEGER NOT NULL DEFAULT 0);
    `);
    ready = true;
  }
  return d;
}

function secret() {
  const d = db();
  const row = d.prepare("SELECT v FROM meta WHERE k = 'rewards_secret'").get();
  if (row) return row.v;
  d.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('rewards_secret', ?)").run(randomBytes(32).toString("hex"));
  return d.prepare("SELECT v FROM meta WHERE k = 'rewards_secret'").get().v;
}

// EVM addresses are compared in lower case; Solana addresses are case-sensitive.
export const normWallet = (w) => {
  const raw = String(w ?? "").trim();
  const v = raw.toLowerCase();
  if (WALLET.test(v)) return v;
  return SOL_WALLET.test(raw) && b58decode(raw)?.length === 32 ? raw : null;
};
export const isSolanaWallet = (w) => SOL_WALLET.test(String(w ?? "")) && !String(w).startsWith("0x");

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function b58decode(str) {
  let n = 0n;
  for (const c of str) { const i = B58.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  const bytes = [];
  while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const c of str) { if (c !== "1") break; bytes.unshift(0); }
  return Uint8Array.from(bytes);
}

/** Verify a Solana wallet's signMessage signature (ed25519) over the exact text. */
function verifySolana({ address, message, signature }) {
  const pub = b58decode(address);
  const sig = Buffer.from(String(signature ?? ""), "base64");
  if (pub?.length !== 32 || sig.length !== 64) return false;
  const key = createPublicKey({ key: { kty: "OKP", crv: "Ed25519", x: Buffer.from(pub).toString("base64url") }, format: "jwk" });
  return edVerify(null, Buffer.from(message, "utf8"), key, sig);
}

/** The wallet's referral code: 8 letters and digits, the same every time, and not the address itself. */
export function refCode(wallet) {
  const w = normWallet(wallet);
  if (!w) return null;
  const d = db();
  const have = d.prepare("SELECT code FROM reward_codes WHERE wallet = ?").get(w);
  if (have) return have.code;
  const alphabet = "abcdefghjkmnpqrstuvwxyz23456789";
  for (let i = 0; i < 5; i++) {
    const h = createHmac("sha256", secret()).update(`${w}|${i}`).digest();
    const code = Array.from(h.subarray(0, 8), (b) => alphabet[b % alphabet.length]).join("");
    try {
      d.prepare("INSERT INTO reward_codes (code, wallet) VALUES (?, ?)").run(code, w);
      return code;
    } catch {}
  }
  return null;
}

export function walletOfCode(code) {
  const c = String(code ?? "").toLowerCase();
  if (!CODE.test(c)) return null;
  return db().prepare("SELECT wallet FROM reward_codes WHERE code = ?").get(c)?.wallet ?? null;
}

export const validCode = (code) => CODE.test(String(code ?? "").toLowerCase());

/** Everything the checkout card and the referral page show for one wallet. */
export function rewardsFor(wallet, { now = Date.now() } = {}) {
  const w = normWallet(wallet);
  if (!w) return null;
  const d = db();
  const count = (sql, ...a) => d.prepare(sql).get(...a).n;
  const paid = count("SELECT COUNT(*) AS n FROM reward_sales WHERE wallet = ? AND kind = 'paid'", w);
  const freeUsed = count("SELECT COUNT(*) AS n FROM reward_sales WHERE wallet = ? AND kind = 'free'", w);
  const friends = count("SELECT COUNT(*) AS n FROM reward_sales WHERE ref_wallet = ? AND kind = 'paid'", w);
  // A claim being processed right now holds its credit, so two at once cannot both use the last one.
  const pending = count("SELECT COUNT(*) AS n FROM reward_claims WHERE wallet = ? AND done = 0 AND at > ?", w, now - 5 * 60_000);
  const earned = Math.floor(paid / PAID_PER_FREE) + friends;
  return {
    code: refCode(w),
    paid,
    friends,
    freeEarned: earned,
    freeUsed,
    credits: Math.max(0, earned - freeUsed - pending),
    paidTowardNext: paid % PAID_PER_FREE,
    untilFree: PAID_PER_FREE - (paid % PAID_PER_FREE),
  };
}

/** A paid report: counts toward the wallet's next free report and credits the referrer (never yourself). */
export function recordPaid({ wallet, chain, address, ref = null, now = Date.now() }) {
  const w = normWallet(wallet);
  if (!w) return null;
  let refWallet = walletOfCode(ref);
  if (refWallet === w) refWallet = null;
  db().prepare("INSERT INTO reward_sales (wallet, kind, chain, address, ref_wallet, at) VALUES (?, 'paid', ?, ?, ?, ?)")
    .run(w, chain ?? null, address ?? null, refWallet, now);
  return { referred: Boolean(refWallet) };
}

/** The exact text the wallet signs to use one free report on one token. */
export function claimMessage({ wallet, chain, address, exp }) {
  const w = normWallet(wallet);
  const nonce = createHmac("sha256", secret()).update(`${w}|${chain}|${address}|${exp}`).digest("hex").slice(0, 16);
  return {
    nonce,
    message: [
      "verify402: use one free token report",
      `Token: ${address} (${chain})`,
      `Wallet: ${w}`,
      "This is not a payment and costs nothing.",
      `Expires: ${new Date(exp * 1000).toISOString()}`,
      `Nonce: ${nonce}`,
    ].join("\n"),
  };
}

export function newClaim({ wallet, chain, address, now = Date.now() }) {
  const exp = Math.floor(now / 1000) + CLAIM_TTL_S;
  return { exp, ...claimMessage({ wallet, chain, address, exp }) };
}

/**
 * Check a signed claim and reserve it. Returns { ok, nonce } or { ok: false, error }.
 * Call commitFree() once the report is ready, or releaseClaim() if it failed.
 */
export async function reserveClaim({ wallet, chain, address, exp, signature, now = Date.now(), verify = (a) => (isSolanaWallet(a.address) ? verifySolana(a) : verifyMessage(a)) }) {
  const w = normWallet(wallet);
  if (!w) return { ok: false, error: "bad_wallet" };
  const e = Number(exp);
  if (!Number.isFinite(e) || e < now / 1000 || e > now / 1000 + CLAIM_TTL_S + 5) return { ok: false, error: "expired" };
  const { nonce, message } = claimMessage({ wallet: w, chain, address, exp: e });
  let good = false;
  try { good = await verify({ address: w, message, signature }); } catch {}
  if (!good) return { ok: false, error: "bad_signature" };
  // No await between this check and the insert: the two happen together.
  if ((rewardsFor(w, { now })?.credits ?? 0) < 1) return { ok: false, error: "no_credits" };
  try {
    db().prepare("INSERT INTO reward_claims (nonce, wallet, at) VALUES (?, ?, ?)").run(nonce, w, now);
  } catch {
    return { ok: false, error: "used" };
  }
  return { ok: true, nonce };
}

export function commitFree({ wallet, chain, address, nonce, now = Date.now() }) {
  db().prepare("UPDATE reward_claims SET done = 1 WHERE nonce = ?").run(nonce);
  db().prepare("INSERT INTO reward_sales (wallet, kind, chain, address, ref_wallet, at) VALUES (?, 'free', ?, ?, NULL, ?)")
    .run(normWallet(wallet), chain, address, now);
}

export function releaseClaim(nonce) {
  db().prepare("DELETE FROM reward_claims WHERE nonce = ?").run(nonce);
}

/**
 * The payer of an x402 "exact" payment, read from the request's payment header:
 * the EVM authorization's `from`, or the Solana transaction's signing wallet.
 * `solanaPayer` turns a base64 transaction into its payer (passed in to keep
 * this module free of the transaction decoder).
 */
export function payerOf(req, { solanaPayer = null } = {}) {
  const raw = req.headers?.["payment-signature"] || req.headers?.["x-payment"];
  if (!raw) return null;
  try {
    const p = JSON.parse(Buffer.from(String(raw), "base64").toString("utf8"));
    if (p?.payload?.authorization?.from) return normWallet(p.payload.authorization.from);
    if (p?.payload?.transaction && solanaPayer) return normWallet(solanaPayer(p.payload.transaction));
    return null;
  } catch {
    return null;
  }
}
