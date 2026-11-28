#!/usr/bin/env node
// verify402 Telegram bot (@Vex402_bot): paste a token (address or link), get
// a risk check. Free: FREE_DAILY checks a day per chat. Pro (USDC on Solana,
// paid on the hosted checkout page): unlimited full reports and alerts.
//
// Needs TELEGRAM_BOT_TOKEN plus the same env as the site (engine URL/token,
// PAY_TO_SVM, SOLANA_RPC_URL). Long polling; no webhook, no public port.
//
// usage: node scripts/telegram-bot.mjs

import {
  runTokenCheck, takeQuota, refundQuota, tgSubject, proUntil, extractToken, detectChain, recordUser, reportUrl, parseStartPayload,
  createInvoice, scanPayments, getInvoice, invoiceView, tokenDb, addWatch, removeWatch, listWatches, dueWatches,
  saveWatch, snapshotOf, alertChanges, FREE_DAILY, PRO_PRICE_USDC, PRO_DAYS, MAX_WATCHES, CHAIN_NAME,
  LEVEL_ICON, LEVEL_LABEL, payTo, money, price, ago, SITE_URL, botLink, BOT_USERNAME,
} from "../src/tokencheck.mjs";

const TOKEN = process.env.TELEGRAM_BOT_TOKEN;
if (!TOKEN) { console.error("telegram-bot: TELEGRAM_BOT_TOKEN is not set"); process.exit(2); }
const API = `https://api.telegram.org/bot${TOKEN}`;
const WATCH_EVERY_MS = 15 * 60_000;
const PRICE = `$${PRO_PRICE_USDC.toFixed(2)}`;
const SITE_HOST = SITE_URL.replace("https://", "");

// ── Telegram plumbing ───────────────────────────────────────────────────
async function tg(method, body) {
  const r = await fetch(`${API}/${method}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(body), signal: AbortSignal.timeout(method === "getUpdates" ? 70_000 : 20_000),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok && method !== "getUpdates") console.error(`telegram ${method}: ${j.description ?? r.status}`);
  return j;
}
const kb = (rows) => ({ reply_markup: { inline_keyboard: rows.filter((r) => r.length) } });
const send = (chat, text, extra = {}) => tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true }, ...extra });
const esc = (s) => String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
const shortAddr = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "");
const day = (ms) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

const state = {
  get: (k) => tokenDb().prepare("SELECT v FROM tg_state WHERE k = ?").get(k)?.v ?? null,
  set: (k, v) => tokenDb().prepare("INSERT OR REPLACE INTO tg_state (k, v) VALUES (?, ?)").run(k, String(v)),
};
const subjectsFor = (chat) => [tgSubject(chat)];
const proFor = (chat) => proUntil(tgSubject(chat));

const BTN = {
  pro: { text: "⭐ Upgrade to Pro", callback_data: "pro" },
  help: { text: "How it works", callback_data: "help" },
  site: { text: "Website", url: `${SITE_URL}/token` },
  addGroup: { text: "➕ Add to a group", url: `https://t.me/${BOT_USERNAME}?startgroup=true` },
  plan: { text: "My plan", callback_data: "plan" },
};

// ── messages ────────────────────────────────────────────────────────────
const WELCOME = `<b>verify402 · Token Check</b>
Independent risk checks for memecoins on Solana, Base and BNB Chain.

<b>How to use</b>
Send a contract address, or a link from Dexscreener, pump.fun, four.meme, Birdeye or BscScan.

<b>Every check covers</b>
• Exit: can you sell, and what it costs you
• Control: what the creator can still change
• Holders: who owns the supply, launch snipers
• Creator: their track record of launches

<b>Free:</b> ${FREE_DAILY} checks a day
<b>Pro:</b> unlimited full reports and alerts, ${PRICE} for ${PRO_DAYS} days

<i>Facts and risk signals, not financial advice.</i>`;

const HELP = `<b>How it works</b>

<b>1. Send a token</b>
Paste the contract address or a link. Solana is detected automatically. For BNB Chain, links from BscScan, PancakeSwap or four.meme are detected; for a bare 0x address, write <code>bsc 0x…</code>.

<b>2. Read the verdict</b>
🔴 High risk · 🟠 Risky · 🟡 Be careful · 🟢 No major red flags
Each verdict lists the reasons in plain language.

<b>3. Watch it (Pro)</b>
/watch &lt;address&gt; and the bot checks it every 15 minutes. You get a message if the creator sells, liquidity is pulled, the tax changes or the verdict gets worse.

<b>4. Use it in your group</b>
Add me to a Telegram group. I stay silent unless someone pastes a token, then I reply with the check. Each member has their own ${FREE_DAILY} free checks a day.

<b>Commands</b>
/pro · upgrade
/plan · your plan
/watch · /list · /unwatch · alerts`;

const PRO_OFFER = `<b>verify402 Pro</b>
${PRO_DAYS}-day pass · <b>${PRICE} USDC</b>
One-time payment. No subscription, nothing renews by itself.

✓ Unlimited checks
✓ Full reports: sell losses, top holders, creator record, launch buyers
✓ Alerts on up to ${MAX_WATCHES} tokens
✓ Tied to this Telegram account: nothing to log in to

<b>How payment works</b>
You pay on our checkout page at ${SITE_HOST}, from any Solana wallet (Phantom, Solflare, Backpack) or an exchange. Pro switches on automatically once the payment is confirmed on-chain, usually within a minute, and this bot confirms it here.

🔒 We never ask for your seed phrase, never ask you to connect or sign anything except the payment itself, and never message you first.`;

function resultCard(r, { pro, left, group = false }) {
  if (!r?.ok) return { text: `<b>Could not check this token</b>\n${esc(r?.error ?? "Unknown error")}.\n\nCheck the address and the chain, then try again. This did not use one of your free checks.`, extra: {} };
  const t = r.token ?? {};
  const m = r.market ?? {};
  const L = [];
  L.push(`<b>${esc(t.symbol ? `$${t.symbol}` : "Token")}</b>${t.name ? ` · ${esc(t.name)}` : ""}`);
  L.push(`${CHAIN_NAME[r.chain]} · <code>${esc(r.address)}</code>`);
  L.push("");
  L.push(`${LEVEL_ICON[r.verdict.level]} <b>${esc(LEVEL_LABEL[r.verdict.level])}</b>`);
  L.push(`<i>${esc(r.verdict.headline)}</i>`);
  L.push("");
  L.push("<b>Market</b>");
  L.push(`Price ${price(m.priceUsd)} · MC ${money(m.mcapUsd)}`);
  L.push(`Liquidity ${money(m.liquidityUsd)} · Vol 24h ${money(m.volume24hUsd)}`);
  L.push(`${m.holderCount ? `Holders ${Number(m.holderCount).toLocaleString("en-US")} · ` : ""}Age ${ago(t.ageMinutes)}`);
  L.push("");
  const icon = { critical: "⛔", high: "⚠️", medium: "🔸", low: "▫️", info: "ℹ️", good: "✅" };
  const warnings = r.findings.filter((f) => ["critical", "high", "medium"].includes(f.severity));
  const shown = pro ? r.findings.filter((f) => f.severity !== "info" || f.code === "curve") : [...warnings, ...r.findings.filter((f) => f.severity === "good")].slice(0, 3);
  L.push(`<b>${pro ? "Findings" : "Top findings"}</b>`);
  for (const f of shown) L.push(`${icon[f.severity] ?? "•"} ${esc(f.title)}`);
  if (pro) {
    const sells = (r.sell ?? []).filter((s) => s.ok);
    if (sells.length) { L.push(""); L.push("<b>Exit test</b> (real sell quotes now)"); L.push(sells.map((s) => `$${s.usd.toLocaleString("en-US")} → −${s.lossPct.toFixed(1)}%`).join(" · ")); }
    if (r.dev) { L.push(""); L.push("<b>Creator</b>"); L.push(`<code>${esc(shortAddr(r.dev.address))}</code>${r.dev.holdingPct != null ? ` · holds ${r.dev.holdingPct.toFixed(2)}%` : ""}${r.dev.tokensLaunched != null ? ` · ${r.dev.tokensLaunched} tokens launched` : ""}`); }
    const e = r.launch?.early;
    if (e?.status === "ok") L.push(`Launch: ${e.wallets} wallet${e.wallets === 1 ? "" : "s"} bought ${e.pctOfSupply?.toFixed(1)}% in the first 2 blocks`);
  } else {
    const more = r.findings.length - shown.length;
    L.push("");
    L.push(`🔒 <i>${more > 0 ? `${more} more findings, ` : ""}exit test, holders and creator record are in Pro.</i>`);
  }
  L.push("");
  L.push(pro ? `<i>Pro · checked ${r.checkedAt.slice(11, 16)} UTC · not financial advice</i>` : `<i>Free plan · ${left} check${left === 1 ? "" : "s"} left today · not financial advice</i>`);
  const rows = [
    [{ text: pro ? "Full report" : "Open report", url: reportUrl(r.chain, r.address, { pro }) }, ...(m.dexUrl ? [{ text: "Chart", url: m.dexUrl }] : [])],
    group
      ? [{ text: pro ? "🔔 Watch (private)" : "⭐ Pro", url: pro ? botLink(r.chain, r.address) : botLink("pro") }, { text: "↻ Re-check", callback_data: `c:${r.chain}:${r.address}` }]
      : [pro ? { text: "🔔 Watch this token", callback_data: `w:${r.chain}:${r.address}` } : BTN.pro, { text: "↻ Re-check", callback_data: `c:${r.chain}:${r.address}` }],
  ];
  return { text: L.join("\n"), extra: kb(rows) };
}

// ── actions ─────────────────────────────────────────────────────────────
const lastAsk = new Map();

// In groups the free quota and Pro belong to the person who asked (user), not the group.
async function doCheck(chat, chain, address, { guessed = false, user = chat, group = false, replyTo = null } = {}) {
  const now = Date.now();
  if (now - (lastAsk.get(chat) ?? 0) < (group ? 4000 : 2500)) return;
  lastAsk.set(chat, now);
  const reply = replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {};
  const pro = proFor(user);
  const q = takeQuota(subjectsFor(user));
  if (!q.allowed) {
    if (group) return send(chat, `You have used today's ${FREE_DAILY} free checks (reset 00:00 UTC). Pro is unlimited.`, { ...reply, ...kb([[{ text: `⭐ Pro · ${PRICE}`, url: botLink("pro") }]]) });
    return send(chat, `<b>Daily limit reached</b>\nYou have used today's ${FREE_DAILY} free checks. They reset at 00:00 UTC.\n\nPro gives you unlimited full reports and alerts for ${PRICE} (${PRO_DAYS} days).`, kb([[BTN.pro]]));
  }
  await tg("sendChatAction", { chat_id: chat, action: "typing" });
  const r = await runTokenCheck({ chain, address });
  if (!r?.ok && !q.pro) refundQuota(subjectsFor(user));
  if (r?.ok) recordUser(user, { checked: true, pro: Boolean(pro) });
  if (!r?.ok && group) return; // never clutter a group with errors
  const card = resultCard(r, { pro: Boolean(pro), left: q.left, group });
  if (guessed && chain === "base" && r?.ok) card.text += `\n\n<i>Checked on Base. Is it a BNB Chain token? Send: bsc ${esc(address)}</i>`;
  return send(chat, card.text, { ...card.extra, ...reply });
}

const GROUP_INTRO = `<b>verify402 · Token Check</b> is here.
Paste a token address or a Dexscreener / pump.fun / four.meme link and I reply with a risk check: can you sell, what the creator can change, who holds it.
Everyone gets ${FREE_DAILY} free checks a day. I stay quiet otherwise.`;
const privately = (chat, text, payload = "", reply = {}) => send(chat, text, { ...reply, ...kb([[{ text: "Open in private", url: botLink(payload || undefined) }]]) });

async function doPro(chat) {
  if (!payTo()) return send(chat, "Payments are temporarily unavailable. Please try again later.");
  const pro = proFor(chat);
  let inv = null;
  const prevId = state.get(`openinv:${chat}`);
  const prev = prevId ? getInvoice(prevId) : null;
  if (prev && prev.status === "open" && Date.now() - prev.created_at < 20 * 3600_000) inv = invoiceView(prev);
  if (!inv) { inv = createInvoice(tgSubject(chat)); state.set(`openinv:${chat}`, inv.id); }
  const top = pro ? `✅ <i>Pro is active until ${day(pro)}. Paying again adds ${PRO_DAYS} days.</i>\n\n` : "";
  return send(chat, `${top}${PRO_OFFER}`, kb([
    [{ text: `Continue to secure checkout · ${PRICE}`, url: inv.payPage }],
    [{ text: "Paying from an exchange?", callback_data: `x:${inv.id}` }],
    [{ text: "I've paid · check status", callback_data: `s:${inv.id}` }],
  ]));
}

async function doExchange(chat, id) {
  const inv = invoiceView(getInvoice(id));
  if (!inv || inv.status !== "open") return send(chat, "This payment request is no longer open. Use /pro to start a new one.");
  return send(chat, `<b>Paying from an exchange</b>

Withdraw <b>USDC</b> on the <b>Solana</b> network.

Address
<code>${inv.payTo}</code>

Exact amount
<code>${inv.amountUsdc.toFixed(6)}</code>

The last digits are unique to your request: that is how we match an exchange payment, which cannot carry a reference. Send it in one withdrawal. If your exchange rounds the amount, use the checkout page with a wallet instead.

Recipient check: <code>${shortAddr(inv.payTo)}</code> is verify402's wallet, published at ${SITE_HOST}/donate.`, kb([
    [{ text: "Copy address", copy_text: { text: inv.payTo } }, { text: "Copy amount", copy_text: { text: inv.amountUsdc.toFixed(6) } }],
    [{ text: "I've paid · check status", callback_data: `s:${inv.id}` }],
  ]));
}

async function doStatus(chat, id) {
  try { await scanPayments(); } catch {}
  const inv = getInvoice(id);
  if (!inv || inv.subject !== tgSubject(chat)) return send(chat, "Payment request not found. Use /pro to start a new one.");
  if (inv.status === "paid") { state.set(`notified:${inv.id}`, ""); return notifyOne(inv); }
  if (inv.status === "expired") return send(chat, "This payment request has expired. Use /pro to start a new one.");
  return send(chat, `<b>Not received yet</b>\nNo matching payment is on-chain yet. Solana payments usually confirm within a minute; this bot will message you as soon as it arrives.\n\nRequest <code>${inv.id}</code>`,
    kb([[{ text: "Open checkout", url: invoiceView(inv).payPage }], [{ text: "Check again", callback_data: `s:${inv.id}` }]]));
}

async function doWatch(chat, chain, address) {
  if (!proFor(chat)) return send(chat, `<b>Alerts are part of Pro</b>\nWatch up to ${MAX_WATCHES} tokens and get a message when the creator sells, liquidity is pulled, the tax changes or the verdict gets worse.`, kb([[BTN.pro]]));
  const r = await runTokenCheck({ chain, address });
  if (!r?.ok) return send(chat, `Could not check that token: ${esc(r?.error ?? "unknown error")}`);
  const add = addWatch(chat, r.chain, r.address, snapshotOf(r), r.token?.symbol ?? null);
  if (!add.ok) return send(chat, esc(add.error));
  return send(chat, `🔔 <b>Watching $${esc(r.token?.symbol ?? "token")}</b> on ${CHAIN_NAME[r.chain]}\nChecked every 15 minutes. You will get a message if the creator sells, liquidity drops, the tax changes or the verdict gets worse.\n\nNow: ${LEVEL_ICON[r.verdict.level]} ${LEVEL_LABEL[r.verdict.level]}`,
    kb([[{ text: "My watch list", callback_data: "list" }, { text: "Stop watching", callback_data: `u:${r.address}` }]]));
}

async function doPlan(chat) {
  const pro = proFor(chat);
  const n = listWatches(chat).length;
  if (pro) return send(chat, `<b>Your plan: Pro</b>\nActive until <b>${day(pro)}</b>\nWatching ${n} of ${MAX_WATCHES} tokens`, kb([[{ text: `Extend by ${PRO_DAYS} days`, callback_data: "pro" }]]));
  return send(chat, `<b>Your plan: Free</b>\n${FREE_DAILY} checks a day, verdict and top findings.\n\nPro: unlimited full reports and alerts, ${PRICE} for ${PRO_DAYS} days.`, kb([[BTN.pro]]));
}

async function doList(chat) {
  const w = listWatches(chat);
  if (!w.length) return send(chat, "<b>Watch list</b>\nEmpty. Send /watch followed by an address (Pro).");
  return send(chat, `<b>Watch list</b> (${w.length}/${MAX_WATCHES})\n${w.map((x) => `• ${x.label ? `<b>$${esc(x.label)}</b> · ` : ""}${CHAIN_NAME[x.chain]} · <code>${esc(shortAddr(x.address))}</code>`).join("\n")}`,
    kb(w.slice(0, 10).map((x) => [{ text: `Stop ${x.label ? `$${x.label}` : shortAddr(x.address)}`, callback_data: `u:${x.address}` }])));
}

// ── routing ─────────────────────────────────────────────────────────────
async function handle(msg) {
  const chat = String(msg.chat?.id ?? "");
  const user = String(msg.from?.id ?? chat);
  const text = String(msg.text ?? msg.caption ?? "").trim();
  if (!chat || !text || msg.from?.is_bot) return;
  const group = msg.chat?.type === "group" || msg.chat?.type === "supergroup";
  const [cmdRaw, ...args] = text.split(/\s+/);
  const [cmdName, cmdBot] = cmdRaw.startsWith("/") ? cmdRaw.slice(1).split("@") : [null, null];
  if (cmdBot && cmdBot.toLowerCase() !== BOT_USERNAME.toLowerCase()) return; // a command for another bot
  const cmd = cmdName ? cmdName.toLowerCase() : null;
  recordUser(user, { username: msg.from?.username ?? null });

  if (group) {
    const reply = { reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } };
    if (cmd === "start" || cmd === "help") return send(chat, GROUP_INTRO, kb([[{ text: "Open in private", url: botLink() }]]));
    if (["pro", "plan", "status", "list", "unwatch", "watch"].includes(cmd)) return privately(chat, "Plans, payments and alerts are handled in a private chat with me.", cmd === "pro" ? "pro" : "", reply);
    const found = extractToken(cmd === "check" ? args.join(" ") : text);
    if (!found) return; // silent in groups unless there is a token
    const chain = detectChain(found.address, found.guessed ? "" : found.chain) ?? found.chain;
    return doCheck(chat, chain, found.address, { guessed: found.guessed, user, group: true, replyTo: msg.message_id });
  }
  if (cmd === "start") {
    const p = parseStartPayload(args[0]);
    recordUser(user, { source: p?.source ?? (p?.address ? "site" : p?.pro ? "site_pro" : "direct") });
    if (p?.pro) return doPro(chat);
    if (p?.address) return doCheck(chat, p.chain, p.address);
    return send(chat, WELCOME, kb([[BTN.pro, BTN.help], [BTN.addGroup, BTN.site]]));
  }
  if (cmd === "help") return send(chat, HELP, kb([[BTN.pro, BTN.site]]));
  if (cmd === "plan" || cmd === "status") return doPlan(chat);
  if (cmd === "pro") return doPro(chat);
  if (cmd === "list") return doList(chat);
  if (cmd === "unwatch") {
    const n = args[0] ? removeWatch(chat, args[0].replace(/^\$/, "")) : 0;
    return send(chat, n ? "Removed from your watch list." : "Not on your watch list. /list shows what you watch.");
  }

  const found = extractToken(cmd === "watch" || cmd === "check" ? args.join(" ") : text);
  if (!found) {
    if (cmd) return send(chat, "Unknown command. /help lists what this bot can do.");
    return send(chat, "Send a contract address or a token link to check it.", kb([[BTN.help]]));
  }
  const chain = detectChain(found.address, found.guessed ? "" : found.chain) ?? found.chain;
  if (cmd === "watch") return doWatch(chat, chain, found.address);
  return doCheck(chat, chain, found.address, { guessed: found.guessed });
}

async function handleCallback(cq) {
  const chat = String(cq.message?.chat?.id ?? "");
  const user = String(cq.from?.id ?? chat);
  const data = String(cq.data ?? "");
  await tg("answerCallbackQuery", { callback_query_id: cq.id });
  if (!chat) return;
  const [kind, a, b] = data.split(":");
  if (cq.message?.chat?.type === "group" || cq.message?.chat?.type === "supergroup") {
    if (kind === "c") return doCheck(chat, a, b, { user, group: true });
    return; // everything else is private-only
  }
  if (kind === "pro") return doPro(chat);
  if (kind === "help") return send(chat, HELP, kb([[BTN.pro, BTN.site]]));
  if (kind === "plan") return doPlan(chat);
  if (kind === "list") return doList(chat);
  if (kind === "x") return doExchange(chat, a);
  if (kind === "s") return doStatus(chat, a);
  if (kind === "w") return doWatch(chat, a, b);
  if (kind === "c") return doCheck(chat, a, b);
  if (kind === "u") { const n = removeWatch(chat, a); return send(chat, n ? "Removed from your watch list." : "Already removed."); }
}

// ── background: payments and alerts ────────────────────────────────────
async function notifyOne(inv) {
  if (state.get(`notified:${inv.id}`)) return;
  state.set(`notified:${inv.id}`, "1");
  const chat = inv.subject.slice(3);
  return send(chat, `✅ <b>Payment confirmed</b>
verify402 Pro is active until <b>${day(proUntil(inv.subject))}</b>.

<b>Receipt</b>
Plan: Pro, ${PRO_DAYS} days
Request: <code>${inv.id}</code>
Transaction: <a href="https://solscan.io/tx/${inv.tx}">${shortAddr(inv.tx)}</a>

Send any token for a full report, or /watch an address for alerts.`, kb([[BTN.help, BTN.plan]]));
}

async function notifyPaid() {
  try { await scanPayments(); } catch (e) { console.error("payment scan:", e.message); }
  const paid = tokenDb().prepare("SELECT * FROM invoices WHERE status = 'paid' AND subject LIKE 'tg:%' AND paid_at > ?").all(Date.now() - 86_400_000);
  for (const inv of paid) await notifyOne(inv);
}

// Pro never renews by itself: remind Telegram users 3 days before it ends, and when it ends.
async function remindExpiring() {
  const now = Date.now();
  const rows = tokenDb().prepare("SELECT subject, expires_at FROM pro WHERE subject LIKE 'tg:%' AND expires_at > ? AND expires_at < ?").all(now - 86_400_000, now + 3 * 86_400_000);
  for (const p of rows) {
    const ended = p.expires_at <= now;
    const k = `remind:${p.subject}:${p.expires_at}:${ended ? "end" : "soon"}`;
    if (state.get(k)) continue;
    state.set(k, "1");
    const chat = p.subject.slice(3);
    await send(chat, ended
      ? `<b>Your Pro pass has ended</b>\nYou are back on the free plan (${FREE_DAILY} checks a day). Alerts on your watched tokens are paused until you renew.`
      : `<b>Your Pro pass ends on ${day(p.expires_at)}</b>\nIt does not renew by itself. Renew now to keep unlimited reports and your alerts; the new ${PRO_DAYS} days are added on top of what you have left.`,
      kb([[{ text: `Renew · ${PRICE}`, callback_data: "pro" }]]));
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
      await send(w.chat, `🚨 <b>Alert · $${esc(r.token?.symbol ?? "token")}</b> on ${CHAIN_NAME[r.chain]}\n\n${changes.map((c) => `• ${esc(c)}`).join("\n")}\n\nVerdict now: ${LEVEL_ICON[r.verdict.level]} <b>${LEVEL_LABEL[r.verdict.level]}</b>`,
        kb([[{ text: "Full report", url: reportUrl(r.chain, r.address, { pro: true }) }, ...(r.market?.dexUrl ? [{ text: "Chart", url: r.market.dexUrl }] : [])], [{ text: "Stop watching", callback_data: `u:${r.address}` }]]));
    }
  }
}

// ── profile and main loop ───────────────────────────────────────────────
async function setupProfile() {
  await tg("setMyCommands", { commands: [
    { command: "start", description: "Welcome and how to check a token" },
    { command: "pro", description: `Upgrade to Pro (${PRICE} / ${PRO_DAYS} days)` },
    { command: "plan", description: "Your plan and Pro expiry" },
    { command: "watch", description: "Get alerts on a token (Pro)" },
    { command: "list", description: "Your watch list" },
    { command: "help", description: "How it works" },
  ] });
  await tg("setMyShortDescription", { short_description: "Memecoin risk checks for Solana, Base and BNB Chain. Paste a token, get a plain-language verdict. By verify402." });
  await tg("setMyDescription", { description: `Check a memecoin before you trade it.

Paste a contract address or a Dexscreener / pump.fun / four.meme link and get one plain verdict with the reasons:
• Can you sell, and what it costs
• What the creator can still change
• Who holds the supply
• The creator's track record

Solana, Base and BNB Chain. ${FREE_DAILY} free checks a day.

By verify402 · ${SITE_HOST}
Facts and risk signals, not financial advice.` });
}

let stopping = false;
process.on("SIGTERM", () => { stopping = true; });
process.on("SIGINT", () => { stopping = true; });

setInterval(() => { notifyPaid().catch(() => {}); }, 20_000);
setInterval(() => { runAlerts().catch((e) => console.error("alerts:", e.message)); }, 60_000);
setInterval(() => { remindExpiring().catch((e) => console.error("reminders:", e.message)); }, 30 * 60_000);

await setupProfile().catch((e) => console.error("profile:", e.message));
console.log("telegram-bot: running");
let offset = Number(state.get("offset") ?? 0);
while (!stopping) {
  const j = await tg("getUpdates", { offset, timeout: 50, allowed_updates: ["message", "callback_query", "my_chat_member"] }).catch(() => null);
  if (!j?.ok) { await new Promise((r) => setTimeout(r, 3000)); continue; }
  for (const u of j.result) {
    offset = u.update_id + 1;
    state.set("offset", offset);
    if (u.message) handle(u.message).catch((e) => console.error("handle:", e.message));
    if (u.callback_query) handleCallback(u.callback_query).catch((e) => console.error("callback:", e.message));
    const mc = u.my_chat_member;
    if (mc && ["group", "supergroup"].includes(mc.chat?.type) && ["member", "administrator"].includes(mc.new_chat_member?.status) && ["left", "kicked"].includes(mc.old_chat_member?.status)) {
      send(String(mc.chat.id), GROUP_INTRO).catch(() => {});
    }
  }
}
process.exit(0);
