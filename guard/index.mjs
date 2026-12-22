// verify402 guard: decides on your own machine whether an x402 payment may be
// signed. No account, no key, no dependency, and no call to anyone unless you
// ask for the live check.
//
//   const guard = createGuard({ maxPerPaymentUsd: 0.1, maxPerDayUsd: 2 });
//   guard.attach(client);            // an @x402 client
//   const pay = guard.wrap(fetchWithPayment);
//
// It refuses when unsure. It cannot tell whether a seller will deliver, and it
// cannot stop code that signs without going through it.

import { AsyncLocalStorage } from "node:async_hooks";
import { closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { base58Bytes, solanaMismatch } from "./solana.mjs";

// Canonical USDC, six decimals everywhere. A test keeps this equal to the gate.
export const USDC = Object.freeze({
  "eip155:1": "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48",
  "eip155:10": "0x0b2c639c533813f4aa9d7837caf62653d097ff85",
  "eip155:137": "0x3c499c542cef5e3811e1192ce70d8cc03d5c3359",
  "eip155:8453": "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
  "eip155:42161": "0xaf88d065e77c8cc2239327c5edb3a432268e5831",
  "eip155:43114": "0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e",
  "eip155:84532": "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
  "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
});
const LEGACY = { base: "eip155:8453", "base-sepolia": "eip155:84532", ethereum: "eip155:1", polygon: "eip155:137", arbitrum: "eip155:42161", optimism: "eip155:10", avalanche: "eip155:43114", solana: "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" };
const DAY = 86_400_000;
const BURN = /^0x0{40}$|^0x0{36}dead$/;
const EVM = /^0x[0-9a-fA-F]{40}$/;
const SVM = { test: (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) && base58Bytes(a) != null };
const DECISION = Symbol("verify402-guard decision");
const SOLANA_LANDING_MS = 10 * 60_000; // a Solana payment dies with its blockhash, normally within two minutes

export class GuardError extends Error {
  constructor(decision) {
    super(decision.reasons.map((r) => `${r.code}: ${r.message}`).join("; "));
    this.name = "GuardError";
    this.decision = decision;
  }
}

const networkOf = (n) => (Object.hasOwn(LEGACY, String(n)) ? LEGACY[String(n)] : String(n));
const usdcOf = (network) => (Object.hasOwn(USDC, network) ? USDC[network] : null);
const same = (network, a, b) => (network.startsWith("eip155:") ? String(a).toLowerCase() === String(b).toLowerCase() : String(a) === String(b));
const hostOf = (u) => { try { return new URL(String(u)).host.toLowerCase().replace(/\.(?=:|$)/, "") || null; } catch { return null; } };
const priceKeyOf = (t) => `${t.host}|${t.network}|${String(t.resource).split(/[?#]/)[0].slice(0, 300)}`;
const usdText = (micro) => `$${(Number(micro) / 1e6).toFixed(6).replace(/0{1,4}$/, "")}`;
function micro(usd, name) {
  if (typeof usd !== "number" || !Number.isFinite(usd) || usd < 0) throw new TypeError(`${name} must be a number of dollars, zero or more`);
  return BigInt(Math.round(usd * 1e6));
}

// ── memory: sellers, spending and purchases ─────────────────────────────
const empty = () => ({ v: 1, sellers: {}, prices: {}, spent: [], purchases: {} });
function memoryStore() {
  const state = empty();
  return { update: (fn) => fn(state) };
}
// One JSON file, replaced whole, with a lock so two processes cannot both spend
// the last of a budget. A file that cannot be read is an error, never "empty".
function fileStore(path) {
  mkdirSync(dirname(path), { recursive: true });
  const lock = `${path}.lock`;
  const mine = `${process.pid}-${Math.random().toString(36).slice(2)}`;
  const holding = () => { try { return readFileSync(lock, "utf8") === mine; } catch { return false; } };
  const hold = () => {
    for (let i = 0; i < 200; i++) {
      try { const f = openSync(lock, "wx"); try { writeFileSync(f, mine); } finally { closeSync(f); } return; } catch (e) {
        if (e.code !== "EEXIST") throw e;
        try { if (Date.now() - statSync(lock).mtimeMs > 10_000) { rmSync(lock, { force: true }); continue; } } catch { continue; }
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
      }
    }
    throw new Error("the guard's memory file is locked by another process");
  };
  return {
    update(fn) {
      hold();
      try {
        let state;
        try { state = JSON.parse(readFileSync(path, "utf8")); } catch (e) {
          if (e.code !== "ENOENT") throw new Error(`the guard's memory file cannot be read (${path}); fix or remove it yourself`);
          state = empty();
        }
        if (state?.v !== 1 || !state.sellers || !state.purchases || !state.prices || !Array.isArray(state.spent)) throw new Error(`the guard's memory file has an unknown format (${path})`);
        const out = fn(state);
        writeFileSync(`${path}.tmp`, JSON.stringify(state), { mode: 0o600 });
        if (!holding()) throw new Error("the guard's memory file was taken over by another process; nothing was signed"); // this process slept too long
        renameSync(`${path}.tmp`, path);
        return out;
      } finally { if (holding()) rmSync(lock, { force: true }); }
    },
  };
}

/**
 * @param {object} [options]
 * @param {number} [options.maxPerPaymentUsd=1]  Most one payment may cost.
 * @param {number} [options.maxPerDayUsd=5]      Most that may be signed for in any 24 hours.
 * @param {string[]} [options.networks]          Allowed networks (default: every network with known USDC).
 * @param {Object<string,string|string[]>} [options.sellers]  Known seller wallets by host.
 * @param {boolean} [options.onlyKnownSellers=false]  Refuse hosts not in `sellers` or paid before.
 * @param {string[]} [options.rotatingSellers]   Hosts that use a new wallet per payment.
 * @param {string[]} [options.accept]            Caution codes you accept in advance.
 * @param {string} [options.file]                Remember across restarts in this file.
 * @param {(payment: object) => Promise<object>} [options.live]  Extra check; see liveGate().
 */
export function createGuard(options = {}) {
  const known = ["maxPerPaymentUsd", "maxPerDayUsd", "networks", "sellers", "onlyKnownSellers", "rotatingSellers", "accept", "file", "live", "now"];
  for (const k of Object.keys(options)) if (!known.includes(k)) throw new TypeError(`unknown guard option: ${k}`); // a typo must not remove a limit
  const { sellers = {}, onlyKnownSellers = false, live = null, now = Date.now } = options;
  const perPayment = micro(options.maxPerPaymentUsd ?? 1, "maxPerPaymentUsd");
  const perDay = micro(options.maxPerDayUsd ?? 5, "maxPerDayUsd");
  const networks = options.networks?.map(networkOf) ?? null;
  const accept = new Set(options.accept ?? []);
  const rotating = new Set((options.rotatingSellers ?? []).map((h) => h.toLowerCase()));
  const fixed = Object.assign(Object.create(null), Object.fromEntries(Object.entries(sellers).map(([h, w]) => [h.toLowerCase(), [w].flat()])));
  const store = options.file ? fileStore(options.file) : memoryStore();
  const request = new AsyncLocalStorage();
  let serial = 0;

  // Rules that need no memory. Returns the terms to be signed, plus reasons.
  function read(paymentRequired, requirements, url) {
    const reasons = [];
    const block = (code, message) => reasons.push({ code, severity: "block", message });
    const caution = (code, message) => reasons.push({ code, severity: "caution", message });
    const r = { ...requirements };
    const odd = (v) => v != null && !["string", "number"].includes(typeof v);
    let named = paymentRequired?.resource?.url ?? paymentRequired?.resource ?? r.resource ?? null;
    const malformed = ["scheme", "network", "asset", "amount", "maxAmountRequired", "payTo"].filter((k) => odd(r[k]));
    for (const k of malformed) r[k] = null;
    if (odd(named)) { malformed.push("resource"); named = null; }
    if (malformed.length) block("malformed_payment", `${malformed.join(", ")} must be text`);
    const network = networkOf(r.network);
    const evm = network.startsWith("eip155:");
    const resource = named;
    const host = hostOf(url ?? resource);
    const payTo = String(r.payTo ?? "");
    const raw = String(r.amount ?? r.maxAmountRequired ?? "");
    const extra = r.extra && typeof r.extra === "object" && !Array.isArray(r.extra) ? r.extra : {};

    if (r.scheme !== "exact") block("scheme_not_supported", `scheme "${r.scheme}" does not fix the amount; only "exact" is allowed`);
    const usdc = usdcOf(network);
    if (!usdc) block("network_not_supported", `network "${r.network}" has no known USDC here`);
    else if (networks && !networks.includes(network)) block("network_not_allowed", `network "${r.network}" is outside your allowed networks`);
    else if (!same(network, r.asset, usdc)) block("asset_not_usdc", `the seller asks for token ${r.asset}, which is not USDC on this network`);
    if (!(evm ? EVM : SVM).test(payTo)) block("invalid_payee", "the seller's wallet address is not valid");
    else if (evm && BURN.test(payTo.toLowerCase())) block("burn_address", "the money would go to an address nobody owns");
    else if (usdc && same(network, payTo, usdc)) block("payee_is_token", "the money would go to the token contract and be lost");
    const amount = /^\d{1,30}$/.test(raw) ? BigInt(raw) : null;
    if (amount == null || amount === 0n) block("invalid_amount", "the amount is not a positive whole number");
    else if (amount > perPayment) block("over_payment_limit", `${usdText(amount)} is above your limit of ${usdText(perPayment)} per payment`);

    // On Solana the seller can have the amount divided among several wallets.
    let legs = [{ payTo, amount }];
    if (!evm && extra.splits != null && !(Array.isArray(extra.splits) && !extra.splits.length)) {
      const parts = Array.isArray(extra.splits) ? extra.splits.map((x) => ({ payTo: typeof x?.payTo === "string" ? x.payTo : "", amount: typeof x?.amount === "string" && /^[1-9]\d{0,29}$/.test(x.amount) ? BigInt(x.amount) : null })) : [];
      const sum = parts.reduce((n, x) => n + (x.amount ?? 0n), 0n);
      if (!parts.length || parts.length > 32 || amount == null || sum >= amount || parts.some((x) => x.amount == null || !SVM.test(x.payTo)) || new Set([payTo, ...parts.map((x) => x.payTo)]).size !== parts.length + 1) block("invalid_splits", "the seller divides the payment in a way that does not add up");
      else legs = [{ payTo, amount: amount - sum }, ...parts];
    }

    if (!host) block("unknown_seller", "the request does not say which site is being paid");
    else {
      const claimed = hostOf(resource);
      if (url && resource && claimed !== host) block("resource_mismatch", `you asked ${host}, but the payment is for ${claimed ?? "something else"}`);
      if (/^http:/i.test(String(url ?? resource)) && !/^(localhost|127\.0\.0\.1|\[::1\])(:|$)/.test(host)) caution("not_https", "the site is not using https, so the request could have been changed on the way");
    }
    const timeout = r.maxTimeoutSeconds;
    if (timeout != null && (!Number.isInteger(timeout) || timeout <= 0)) block("invalid_timeout", "maxTimeoutSeconds is not a positive whole number");
    else if (timeout > 900) caution("long_timeout", `the seller could take the money up to ${Math.round(timeout / 60)} minutes from now`);
    if (evm && extra.assetTransferMethod != null && extra.assetTransferMethod !== "eip3009") caution("transfer_method", "the seller asks for a different kind of signature than the usual one-time USDC transfer");
    if (extra.paymentFlow != null && extra.paymentFlow !== "authorization") caution("payment_flow", "the money can be committed before the seller has done the work");
    return { terms: { host, network, payTo, amount, resource: resource == null ? null : String(resource), asset: String(r.asset), legs, timeout: Number.isInteger(timeout) ? timeout : 900 }, reasons };
  }

  // Rules that need memory. Runs inside the store's lock; with `reserve` it also
  // books the money, so two payments cannot both pass on the same allowance.
  function remember(terms, reasons, purchaseId, reserve) {
    return store.update((s) => {
      const t = now();
      const out = [...reasons];
      const add = (code, severity, message) => out.push({ code, severity, message });
      s.spent = s.spent.filter((x) => t - x.at < DAY);
      const key = `${terms.host}|${terms.network}`;
      const wallets = fixed[terms.host] ?? s.sellers[key] ?? null;
      if (terms.host && !rotating.has(terms.host)) {
        const stranger = wallets && terms.legs.find((l) => !wallets.some((w) => same(terms.network, w, l.payTo)));
        if (stranger) add("seller_wallet_changed", "block", `${terms.host} is known at ${wallets.at(-1)} and now also or instead sends money to ${stranger.payTo}. Confirm with the seller, then call acceptSeller()`);
        else if (!wallets && onlyKnownSellers) add("seller_not_known", "block", `${terms.host} is not one of your known sellers`);
      }
      if (terms.legs.length > 1 && !wallets) add("split_payment", "caution", `the money is divided among ${terms.legs.length} wallets: ${terms.legs.map((l) => `${usdText(l.amount)} to ${l.payTo}`).join(", ")}`);
      if (terms.amount != null) {
        const used = s.spent.reduce((n, x) => n + BigInt(x.amount), 0n);
        if (used + terms.amount > perDay) add("over_day_limit", "block", `${usdText(used)} is already signed for in the last 24 hours; ${usdText(terms.amount)} more would pass your limit of ${usdText(perDay)}`);
        const before = s.prices[priceKeyOf(terms)];
        if (before && terms.amount > BigInt(before) * 3n) add("price_jump", "caution", `the price is now ${usdText(terms.amount)}; last time it was ${usdText(before)}`);
      }
      const purchase = purchaseId == null ? null : s.purchases[`p:${purchaseId}`];
      if (purchase?.state === "paid") add("already_paid", "block", `purchase "${purchaseId}" is already paid; ask the seller for the result instead of paying again`);
      else if (purchase) add("purchase_open", "block", `purchase "${purchaseId}" already has a signed payment whose outcome is not known; paying again could charge you twice`);
      const blocked = out.some((x) => x.severity === "block") || out.some((x) => x.severity === "caution" && !accept.has(x.code));
      if (blocked || !reserve) return { reasons: out, blocked, id: null };
      const id = `${t}-${process.pid}-${++serial}`;
      s.spent.push({ id, at: t, amount: String(terms.amount) });
      // Learn the wallet now, not after signing: two first payments at the same
      // moment must not go to two different wallets.
      const learned = !wallets && !rotating.has(terms.host);
      if (learned) s.sellers[key] = terms.legs.map((l) => l.payTo).reverse();
      if (purchaseId != null) s.purchases[`p:${purchaseId}`] = { state: "signing", id, at: t };
      return { reasons: out, blocked, id, learned };
    });
  }

  const verdict = (d, url) => ({
    allowed: !d.blocked,
    verdict: d.reasons.some((r) => r.severity === "block") ? "BLOCK" : d.reasons.length ? "CAUTION" : "PASS",
    reasons: d.reasons,
    notChecked: ["whether the seller will deliver", "whether the wallet belongs to the seller, on a first payment", ...(url ? [] : ["whether you really asked this site (use guard.wrap)"]), ...(live ? [] : ["anything on the blockchain (no live check set)"])],
  });

  async function decide(paymentRequired, requirements, { url, purchaseId } = {}, reserve = false) {
    const { terms, reasons } = read(paymentRequired, requirements, url);
    if (live && !reasons.some((r) => r.severity === "block")) {
      try {
        const more = await live({ paymentRequired, requirements, maxAmountUsd: Number(perPayment) / 1e6 });
        if (!Array.isArray(more?.reasons) || !["PASS", "CAUTION", "BLOCK"].includes(more.verdict)) throw new Error("the answer could not be read");
        for (const x of more.reasons) reasons.push({ code: String(x.code), severity: x.severity === "block" ? "block" : "caution", message: String(x.message) });
        if (more.verdict !== "PASS" && !more.reasons.some((x) => more.verdict === "CAUTION" || x.severity === "block")) reasons.push({ code: "live_check", severity: "block", message: `the live check said ${more.verdict}` });
      } catch (e) { reasons.push({ code: "live_check_unavailable", severity: "caution", message: `the live check gave no answer: ${e.message}` }); }
    }
    const d = remember(terms, reasons, purchaseId, reserve);
    return { ...verdict(d, url), terms, id: d.id, learned: d.learned === true, purchaseId: purchaseId ?? null };
  }

  const release = (d) => store.update((s) => {
    s.spent = s.spent.filter((x) => x.id !== d.id);
    if (d.learned) delete s.sellers[`${d.terms.host}|${d.terms.network}`]; // nothing was signed, so nothing was learned
    if (d.purchaseId != null && s.purchases[`p:${d.purchaseId}`]?.id === d.id) delete s.purchases[`p:${d.purchaseId}`];
  });

  // What was really signed must be what was approved. Runs after signing and
  // before the payload leaves the SDK, so a mismatch is never sent.
  function confirmSigned(d, paymentPayload) {
    const a = paymentPayload?.payload?.authorization;
    const { terms } = d;
    const wrong = [];
    const accepted = paymentPayload?.accepted;
    if (accepted && (!same(terms.network, accepted.payTo, terms.payTo) || String(accepted.amount ?? accepted.maxAmountRequired) !== String(terms.amount) || networkOf(accepted.network) !== terms.network || !same(terms.network, accepted.asset, terms.asset))) wrong.push("the accepted terms");
    let until = null;
    const p2 = paymentPayload?.payload?.permit2Authorization;
    if (!terms.network.startsWith("eip155:")) {
      const bad = solanaMismatch(paymentPayload?.payload?.transaction, terms.asset, terms.legs);
      if (bad) wrong.push(bad);
      until = now() + SOLANA_LANDING_MS;
    } else if (a) {
      until = Number(a.validBefore) * 1000;
      if (!same(terms.network, a.to, terms.payTo)) wrong.push("the receiver");
      if (String(a.value) !== String(terms.amount)) wrong.push("the amount");
    } else if (p2) { // only reached when you accepted "transfer_method"
      until = Number(p2.deadline) * 1000;
      if (!same(terms.network, p2.permitted?.token, terms.asset)) wrong.push("the token");
      if (!same(terms.network, p2.witness?.to, terms.payTo)) wrong.push("the receiver");
      if (String(p2.permitted?.amount) !== String(terms.amount)) wrong.push("the amount");
    } else wrong.push("a signature the guard cannot read");
    if (until !== null && !(until <= Date.now() + Math.max(terms.timeout * 1000, SOLANA_LANDING_MS) + 60_000)) wrong.push("the time limit");
    if (wrong.length) throw new GuardError({ ...d, allowed: false, verdict: "BLOCK", reasons: [{ code: "signed_terms_differ", severity: "block", message: `${wrong.join(" and ")} in the signature are not what was approved; it was not sent` }] });
    store.update((s) => {
      const priceKey = priceKeyOf(terms);
      delete s.prices[priceKey]; // re-added last, so the oldest go first
      s.prices[priceKey] = String(terms.amount);
      const all = Object.keys(s.prices);
      for (const k of all.slice(0, Math.max(0, all.length - 2_000))) delete s.prices[k];
      const p = d.purchaseId == null ? null : s.purchases[`p:${d.purchaseId}`];
      if (p) { p.state = "signed"; p.canLandUntil = Number.isFinite(until) ? until : null; }
    });
  }

  const guard = {
    /** Ask without signing or booking anything. */
    check: (paymentRequired, requirements, context) => decide(paymentRequired, requirements ?? paymentRequired?.accepts?.[0], context),

    /** Put the guard in front of an @x402 client's signature. */
    attach(client) {
      // The SDK copies the first hook's context into the later ones, so the
      // decision travels with its own payment, even if a challenge is reused.
      client.onBeforePaymentCreation(async (context) => {
        const { paymentRequired, selectedRequirements } = context;
        try {
          const d = await decide(paymentRequired, selectedRequirements, request.getStore() ?? {}, true);
          if (!d.allowed) return { abort: true, reason: new GuardError(d).message };
          context[DECISION] = d;
        } catch (e) { return { abort: true, reason: `guard error: ${e.message}` }; }
      });
      client.onAfterPaymentCreation(async ({ paymentPayload, [DECISION]: d }) => {
        if (!d) throw new Error("this payment was signed without passing the guard; it was not sent");
        d.signed = true;
        confirmSigned(d, paymentPayload);
      });
      client.onPaymentCreationFailure(async ({ [DECISION]: d }) => {
        // Nothing was signed: give the allowance back. Once signed, it stays booked.
        if (d && !d.signed) release(d);
      });
      return client;
    },

    /**
     * Wrap a paying fetch, so the guard knows which site you really asked and,
     * with { purchaseId }, refuses to pay twice for one purchase.
     */
    wrap(payingFetch) {
      return async (input, init, { purchaseId } = {}) => {
        const url = typeof input === "string" ? input : input?.url ?? String(input);
        const res = await request.run({ url, purchaseId }, () => payingFetch(input, init));
        if (purchaseId != null) {
          try {
            const header = res.headers.get("payment-response") ?? res.headers.get("x-payment-response");
            if (header && JSON.parse(Buffer.from(header, "base64").toString("utf8"))?.success === true) guard.markPaid(purchaseId);
          } catch { /* unknown outcome: the purchase stays open */ }
        }
        return res;
      };
    },

    markPaid: (purchaseId) => store.update((s) => { s.purchases[`p:${purchaseId}`] = { ...s.purchases[`p:${purchaseId}`], state: "paid" }; }),

    /** Only after you have confirmed on the chain that the money did not move. */
    markNotPaid: (purchaseId) => store.update((s) => {
      const p = s.purchases[`p:${purchaseId}`];
      if (!p) return;
      if (p.state === "paid") throw new Error(`purchase "${purchaseId}" is recorded as paid`);
      if (p.state === "signed" && (p.canLandUntil == null || now() <= p.canLandUntil)) throw new Error(p.canLandUntil == null ? "this payment has no known end time, so it could still go through" : `this payment could still go through until ${new Date(p.canLandUntil).toISOString()}`);
      delete s.purchases[`p:${purchaseId}`];
      s.spent = s.spent.filter((x) => x.id !== p.id);
    }),

    /** Trust a seller's new wallet, after confirming it with them. */
    acceptSeller: (host, network, payTo) => store.update((s) => { (s.sellers[`${host.toLowerCase()}|${networkOf(network)}`] ??= []).push(payTo); }),

    spentToday: () => store.update((s) => Number(s.spent.filter((x) => now() - x.at < DAY).reduce((n, x) => n + BigInt(x.amount), 0n)) / 1e6),
  };
  return guard;
}

/**
 * Optional live check through verify402's gate. It sends the payment terms
 * (seller, amount, network, resource address) to that server. The gate's
 * "is this the right site" caution is dropped: the guard checks that itself.
 */
export function liveGate({ baseUrl = "https://vex402.online", policy = {}, timeoutMs = 8_000, fetchImpl = globalThis.fetch } = {}) {
  return async ({ paymentRequired, requirements: r, maxAmountUsd }) => {
    const res = await fetchImpl(new URL("/preflight", baseUrl), {
      method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ kind: "payment", policy: { ...(maxAmountUsd ? { maxAmountUsd } : {}), ...policy }, payment: { scheme: r.scheme, network: r.network, asset: r.asset, amount: String(r.amount ?? r.maxAmountRequired), payTo: r.payTo, resource: paymentRequired?.resource?.url ?? paymentRequired?.resource ?? r.resource, maxTimeoutSeconds: r.maxTimeoutSeconds, ...(r.extra ? { extra: r.extra } : {}) } }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const reasons = (Array.isArray(j.reasons) ? j.reasons : []).filter((x) => x.code !== "resource_identity_unverified");
    return { verdict: j.verdict === "CAUTION" && !reasons.length ? "PASS" : j.verdict, reasons };
  };
}
