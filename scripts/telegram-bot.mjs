#!/usr/bin/env node
// verify402 Telegram bot: paste a token (address or link), get the check.
// Free: FREE_DAILY checks a day per chat. Pro (USDC on Solana): unlimited,
// full reports, and alerts on watched tokens.
//
// Needs TELEGRAM_BOT_TOKEN plus the same env as the site (engine URL/token,
// PAY_TO_SVM, SOLANA_RPC_URL). Long polling; no webhook, no public port.
//
// usage: node scripts/telegram-bot.mjs

import {
  runTokenCheck, takeQuota, tgSubject, keySubject, proUntil, isProKey, extractToken, detectChain,
  createInvoice, scanPayments, refundQuota, tokenDb, telegramText, addWatch, removeWatch, listWatches, dueWatches,
  saveWatch, snapshotOf, alertChanges, FREE_DAILY, PRO_PRICE_USDC, PRO_DAYS, MAX_WATCHES, CHAIN_NAME,
  LEVEL_ICON, LEVEL_LABEL, payTo,
} from "../src/tokencheck.mjs";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) { console.error("telegram-bot: TELEGRAM_BOT_TOKEN is not set"); process.exit(2); }
const API = `https://api.telegram.org/bot${TOKEN}`;
const SITE = "https://vex402.online";
const WATCH_EVERY_MS = 15 * 60_000;

async function tg(method, body) {
  const r = await fetch(`${API}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(method === "getUpdates" ? 70_000 : 20_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok && method !== "getUpdates") console.error(`telegram ${method}: ${j.description ?? r.status}`);
  return j;
}
const send = (chat, text, extra = {}) => tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });

const state = {
  get: (k) => tokenDb().prepare("SELECT v FROM tg_state WHERE k = ?").get(k)?.v ?? null,
  set: (k, v) => tokenDb().prepare("INSERT OR REPLACE INTO tg_state (k, v) VALUES (?, ?)").run(k, String(v)),
};
const linkedKey = (chat) => state.get(`key:${chat}`);
const subjectsFor = (chat) => [tgSubject(chat), ...(linkedKey(chat) ? [keySubject(linkedKey(chat))] : [])];
const proFor = (chat) => subjectsFor(chat).map((s) => proUntil(s)).filter(Boolean).sort((a, b) => b - a)[0] ?? null;

const HELP = `<b>verify402 token check</b>
Paste a token address or a link (Dexscreener, pump.fun, four.meme, BscScan…). You get one plain answer and the reasons: can you sell it, who holds it, what the creator did before, what the contract allows.

Works on <b>Solana</b>, <b>Base</b> and <b>BNB Chain</b>. For a 0x address on BNB, add "bsc" (example: <code>bsc 0x…</code>).

Free: ${FREE_DAILY} checks a day, verdict + top warnings.
Pro: $${PRO_PRICE_USDC} / ${PRO_DAYS} days in USDC on Solana: unlimited full reports + alerts.

/pro – get Pro
/key v402_… – use a Pro key bought on the website
/watch &lt;address&gt; – alert me when this token changes (Pro)
/list – my watched tokens
/unwatch &lt;address or symbol&gt;
/status – my plan

Facts, not financial advice.`;

const lastAsk = new Map();
async function handle(msg) {
  const chat = String(msg.chat?.id ?? "");
  const text = String(msg.text ?? "").trim();
  if (!chat || !text) return;
  const [cmdRaw, ...args] = text.split(/\s+/);
  const cmd = cmdRaw.startsWith("/") ? cmdRaw.slice(1).split("@")[0].toLowerCase() : null;

  if (cmd === "start" || cmd === "help") return send(chat, HELP);

  if (cmd === "status") {
    const pro = proFor(chat);
    const watches = listWatches(chat).length;
    return send(chat, pro
      ? `Plan: <b>Pro</b> until ${new Date(pro).toISOString().slice(0, 10)}.\nWatching ${watches} of ${MAX_WATCHES} tokens.`
      : `Plan: <b>Free</b> (${FREE_DAILY} checks a day).\n/pro for unlimited full reports and alerts.`);
  }

  if (cmd === "pro") {
    if (!payTo()) return send(chat, "Payments are not set up yet. Please try again later.");
    const inv = createInvoice(tgSubject(chat));
    state.set(`inv:${inv.id}`, chat);
    return send(chat, `<b>verify402 Pro</b>: unlimited full reports and alerts for ${PRO_DAYS} days.

Send <b>exactly ${inv.amountUsdc.toFixed(6)} USDC</b> on <b>Solana</b> to:
<code>${inv.payTo}</code>

The amount is unique to you: that is how we match your payment, so send that exact number. Pro switches on by itself within a minute and I will message you. Request valid for 24 hours.

Wallet link: ${inv.solanaPayUrl.replace(/&/g, "&amp;")}`);
  }

  if (cmd === "key") {
    const key = args[0];
    if (!isProKey(key)) return send(chat, "That key is not active. Keys look like <code>v402_…</code>. Get one with /pro or on the website.");
    state.set(`key:${chat}`, key);
    return send(chat, `Pro key linked. Pro until ${new Date(proUntil(keySubject(key))).toISOString().slice(0, 10)}.`);
  }

  if (cmd === "list") {
    const w = listWatches(chat);
    if (!w.length) return send(chat, "You are not watching any token. Use /watch &lt;address&gt; (Pro).");
    return send(chat, `<b>Watching</b>\n${w.map((x) => `• ${x.label ? `<b>${x.label}</b> ` : ""}${CHAIN_NAME[x.chain]} <code>${x.address}</code>`).join("\n")}`);
  }

  if (cmd === "unwatch") {
    const n = args[0] ? removeWatch(chat, args[0].replace(/^\$/, "")) : 0;
    return send(chat, n ? "Stopped watching." : "Not found in your list. /list shows what you watch.");
  }

  // A check (plain message with an address) or /watch
  const found = extractToken(cmd === "watch" || cmd === "check" ? args.join(" ") : text);
  if (!found) {
    if (cmd) return send(chat, "I did not understand that. /help shows what I can do.");
    return send(chat, "Paste a token address or a link and I will check it. /help for more.");
  }
  const now = Date.now();
  if (now - (lastAsk.get(chat) ?? 0) < 3000) return;
  lastAsk.set(chat, now);
  const chain = detectChain(found.address, found.guessed ? "" : found.chain) ?? found.chain;

  if (cmd === "watch") {
    if (!proFor(chat)) return send(chat, `Alerts are a Pro feature. /pro to get it ($${PRO_PRICE_USDC} for ${PRO_DAYS} days).`);
    const r = await runTokenCheck({ chain, address: found.address });
    if (!r?.ok) return send(chat, `Could not check that token: ${r?.error ?? "unknown error"}`);
    const add = addWatch(chat, r.chain, r.address, snapshotOf(r), r.token?.symbol ?? null);
    if (!add.ok) return send(chat, add.error);
    return send(chat, `Watching <b>${r.token?.symbol ?? "token"}</b> on ${CHAIN_NAME[r.chain]}. I check it every 15 minutes and message you if the creator sells, liquidity drops, the tax changes, or the verdict gets worse.\n\nNow: ${LEVEL_ICON[r.verdict.level]} ${LEVEL_LABEL[r.verdict.level]}`);
  }

  const pro = proFor(chat);
  const q = takeQuota(subjectsFor(chat));
  if (!q.allowed) return send(chat, `You used today's ${FREE_DAILY} free checks (reset at midnight UTC).\n/pro for unlimited checks: $${PRO_PRICE_USDC} for ${PRO_DAYS} days in USDC.`);
  await tg("sendChatAction", { chat_id: chat, action: "typing" });
  const r = await runTokenCheck({ chain, address: found.address });
  if (!r?.ok && !q.pro) refundQuota(subjectsFor(chat));
  let out = telegramText(r, { siteUrl: SITE, full: Boolean(pro) });
  if (found.guessed && chain === "base" && r?.ok) out += `\n\n<i>Checked on Base. For BNB Chain send: bsc ${found.address}</i>`;
  if (!pro && q.left <= 2) out += `\n\n${q.left} free check${q.left === 1 ? "" : "s"} left today.`;
  return send(chat, out);
}

// ── background: payments and alerts ────────────────────────────────────
async function notifyPaid() {
  try { await scanPayments(); } catch (e) { console.error("payment scan:", e.message); }
  const paid = tokenDb().prepare("SELECT id, subject FROM invoices WHERE status = 'paid' AND subject LIKE 'tg:%' AND paid_at > ?").all(Date.now() - 86_400_000);
  for (const inv of paid) {
    if (state.get(`notified:${inv.id}`)) continue;
    state.set(`notified:${inv.id}`, "1");
    const chat = inv.subject.slice(3);
    await send(chat, `✅ Payment received. <b>Pro is on</b> until ${new Date(proUntil(inv.subject)).toISOString().slice(0, 10)}.\nUnlimited full reports, and /watch for alerts.`);
  }
}

async function runAlerts() {
  for (const w of dueWatches(WATCH_EVERY_MS).slice(0, 20)) {
    if (!proFor(w.chat)) { saveWatch(w, JSON.parse(w.snapshot ?? "null")); continue; }
    const r = await runTokenCheck({ chain: w.chain, address: w.address });
    if (!r?.ok) continue;
    const next = snapshotOf(r);
    const changes = alertChanges(JSON.parse(w.snapshot ?? "null"), next);
    saveWatch(w, next);
    if (changes.length) {
      await send(w.chat, `🚨 <b>${r.token?.symbol ?? "Token"}</b> (${CHAIN_NAME[r.chain]}) changed:\n${changes.map((c) => `• ${c}`).join("\n")}\n\nNow: ${LEVEL_ICON[r.verdict.level]} ${LEVEL_LABEL[r.verdict.level]}\n<a href="${SITE}/token/${r.chain}/${r.address}">Full report</a>`);
    }
  }
}

let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

setInterval(() => { notifyPaid().catch(() => {}); }, 20_000);
setInterval(() => { runAlerts().catch((e) => console.error("alerts:", e.message)); }, 60_000);

await tg("setMyCommands", { commands: [
  { command: "help", description: "How it works" },
  { command: "pro", description: "Get Pro (unlimited + alerts)" },
  { command: "watch", description: "Alert me when a token changes" },
  { command: "list", description: "My watched tokens" },
  { command: "status", description: "My plan" },
] });
console.log("telegram-bot: running");
let offset = Number(state.get("offset") ?? 0);
while (!stopping) {
  const j = await tg("getUpdates", { offset, timeout: 50, allowed_updates: ["message"] }).catch(() => null);
  if (!j?.ok) { await new Promise((r) => setTimeout(r, 3000)); continue; }
  for (const u of j.result) {
    offset = u.update_id + 1;
    state.set("offset", offset);
    if (u.message) handle(u.message).catch((e) => console.error("handle:", e.message));
  }
}
process.exit(0);
