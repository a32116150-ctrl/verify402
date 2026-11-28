#!/usr/bin/env node
// Admin view of the token-check business: who paid, who has Pro and until
// when, and who used their free checks today. Reads the same SQLite file as
// the site and the bot (TOKENCHECK_DB).
//
// usage (on the VPS, from /opt/verify402):
//   node scripts/tokencheck-admin.mjs                 summary
//   node scripts/tokencheck-admin.mjs payments [n]    latest payment requests (paid and open)
//   node scripts/tokencheck-admin.mjs pro             everyone with Pro, soonest expiry first
//   node scripts/tokencheck-admin.mjs users [n]       every Telegram user: checks ever, joined, last seen, plan
//   node scripts/tokencheck-admin.mjs usage [day]     free checks used per user (default today, UTC)
//   node scripts/tokencheck-admin.mjs who <id>        everything about one Telegram chat id or @username, payment request or tx
//   node scripts/tokencheck-admin.mjs grant <id> <days>   give Pro by hand (refund, support case)
//   node scripts/tokencheck-admin.mjs revoke <id>     end Pro now

import { tokenDb, grantPro, PRO_DAYS } from "../src/tokencheck.mjs";

const db = tokenDb();
const [cmd = "summary", arg, arg2] = process.argv.slice(2);
const now = Date.now();
const t = (ms) => (ms ? new Date(ms).toISOString().slice(0, 16).replace("T", " ") : "-");
const daysLeft = (ms) => Math.ceil((ms - now) / 86_400_000);
const uname = (chat) => db.prepare("SELECT username FROM users WHERE chat = ?").get(String(chat))?.username;
const who = (subject) => {
  if (!subject.startsWith("tg:")) return subject;
  const u = uname(subject.slice(3));
  return `${u ? `@${u}` : "Telegram"} (${subject.slice(3)})`;
};
const subjectOf = (id) => {
  if (/^-?\d+$/.test(id)) return `tg:${id}`;
  const chat = db.prepare("SELECT chat FROM users WHERE lower(username) = lower(?)").get(id.replace(/^@/, ""))?.chat;
  return chat ? `tg:${chat}` : id;
};
function table(rows) {
  if (!rows.length) { console.log("  (none)"); return; }
  const keys = Object.keys(rows[0]);
  const w = keys.map((k) => Math.max(k.length, ...rows.map((r) => String(r[k] ?? "").length)));
  console.log("  " + keys.map((k, i) => k.padEnd(w[i])).join("  "));
  for (const r of rows) console.log("  " + keys.map((k, i) => String(r[k] ?? "").padEnd(w[i])).join("  "));
}

if (cmd === "summary") {
  const paid = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount_usdc),0) s FROM invoices WHERE status = 'paid'").get();
  const paid30 = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount_usdc),0) s FROM invoices WHERE status = 'paid' AND paid_at > ?").get(now - 30 * 86_400_000);
  const active = db.prepare("SELECT COUNT(*) n FROM pro WHERE expires_at > ?").get(now).n;
  const soon = db.prepare("SELECT COUNT(*) n FROM pro WHERE expires_at > ? AND expires_at < ?").get(now, now + 3 * 86_400_000).n;
  const open = db.prepare("SELECT COUNT(*) n FROM invoices WHERE status = 'open'").get().n;
  const day = new Date().toISOString().slice(0, 10);
  const u = db.prepare("SELECT COUNT(*) people, COALESCE(SUM(n),0) checks, SUM(n >= 5) maxed FROM usage WHERE day = ?").get(day);
  const watches = db.prepare("SELECT COUNT(*) n FROM watches").get().n;
  const users = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(checks_total),0) c, SUM(last_seen > ?) a7 FROM users").get(now - 7 * 86_400_000);
  console.log(`Token check · ${t(now)} UTC
  Payments      ${paid.n} paid in total, ${paid.s.toFixed(2)} USDC · last 30 days: ${paid30.n} (${paid30.s.toFixed(2)} USDC)
  Pro now       ${active} active · ${soon} expire within 3 days
  Open requests ${open} waiting for payment
  Users         ${users.n} Telegram users · ${users.a7 ?? 0} active in the last 7 days · ${users.c} checks ever
  Came from     ${db.prepare("SELECT COALESCE(source, 'unknown') s, COUNT(*) n FROM users GROUP BY 1 ORDER BY 2 DESC").all().map((r) => `${r.s} ${r.n}`).join(" · ") || "-"}
  Free today    ${u.people} free users made ${u.checks} checks · ${u.maxed ?? 0} used all 5
  Alerts        ${watches} tokens watched`);
} else if (cmd === "payments") {
  table(db.prepare("SELECT * FROM invoices ORDER BY created_at DESC LIMIT ?").all(Number(arg) || 30).map((i) => ({
    request: i.id, for: who(i.subject), usdc: i.amount_usdc.toFixed(6), status: i.status, created: t(i.created_at), paid: t(i.paid_at), tx: i.tx ? `${i.tx.slice(0, 10)}…` : "-",
  })));
} else if (cmd === "pro") {
  table(db.prepare("SELECT * FROM pro ORDER BY expires_at").all().map((p) => ({
    who: who(p.subject), id: p.subject.startsWith("key:") ? p.subject.slice(4) : p.subject.replace(/^tg:/, ""), since: t(p.created_at), until: t(p.expires_at),
    status: p.expires_at > now ? `active, ${daysLeft(p.expires_at)} d left` : "expired",
  })));
} else if (cmd === "users") {
  table(db.prepare("SELECT * FROM users ORDER BY last_seen DESC LIMIT ?").all(Number(arg) || 50).map((u) => {
    const p = db.prepare("SELECT expires_at FROM pro WHERE subject = ?").get(`tg:${u.chat}`);
    const paid = db.prepare("SELECT COUNT(*) n, COALESCE(SUM(amount_usdc),0) s FROM invoices WHERE subject = ? AND status = 'paid'").get(`tg:${u.chat}`);
    const today = db.prepare("SELECT n FROM usage WHERE subject = ? AND day = ?").get(`tg:${u.chat}`, new Date().toISOString().slice(0, 10))?.n ?? 0;
    return {
      user: u.username ? `@${u.username}` : "-", chat: u.chat, from: u.source ?? "-", checks: u.checks_total, today: p && p.expires_at > now ? `${today} (Pro)` : `${today}/5`,
      plan: p && p.expires_at > now ? `Pro until ${t(p.expires_at).slice(0, 10)}` : p ? "Pro expired" : "Free",
      paid: paid.n ? `${paid.n}× ${paid.s.toFixed(2)}` : "-", joined: t(u.first_seen).slice(0, 10), last: t(u.last_seen),
    };
  }));
} else if (cmd === "usage") {
  const day = arg || new Date().toISOString().slice(0, 10);
  console.log(`Free checks on ${day} (limit 5 per Telegram account; resets 00:00 UTC).`);
  table(db.prepare("SELECT subject, n FROM usage WHERE day = ? ORDER BY n DESC").all(day).map((r) => ({ who: who(r.subject), used: `${r.n}/5`, done: r.n >= 5 ? "yes" : "" })));
} else if (cmd === "who" && arg) {
  const tx = db.prepare("SELECT * FROM invoices WHERE id = ? OR tx = ?").get(arg, arg);
  const s = tx ? tx.subject : subjectOf(arg);
  const p = db.prepare("SELECT * FROM pro WHERE subject = ?").get(s);
  console.log(`${who(s)}`);
  console.log(`  Pro: ${p ? (p.expires_at > now ? `active until ${t(p.expires_at)} (${daysLeft(p.expires_at)} days left)` : `expired ${t(p.expires_at)}`) : "never"}`);
  const u = s.startsWith("tg:") ? db.prepare("SELECT * FROM users WHERE chat = ?").get(s.slice(3)) : null;
  if (u) console.log(`  Checks ever: ${u.checks_total} (${u.checks_pro} as Pro) · joined ${t(u.first_seen)} · last seen ${t(u.last_seen)}`);
  const used = db.prepare("SELECT n FROM usage WHERE subject = ? AND day = ?").get(s, new Date().toISOString().slice(0, 10))?.n ?? 0;
  console.log(`  Free checks used today: ${used}/5`);
  console.log("  Payments:");
  table(db.prepare("SELECT * FROM invoices WHERE subject = ? ORDER BY created_at DESC").all(s).map((i) => ({ request: i.id, usdc: i.amount_usdc.toFixed(6), status: i.status, created: t(i.created_at), paid: t(i.paid_at), tx: i.tx ?? "-" })));
  if (s.startsWith("tg:")) { console.log("  Watching:"); table(db.prepare("SELECT chain, address, label FROM watches WHERE chat = ?").all(s.slice(3))); }
} else if (cmd === "grant" && arg) {
  const until = grantPro(subjectOf(arg), Number(arg2) || PRO_DAYS);
  console.log(`${who(subjectOf(arg))}: Pro until ${t(until)} UTC`);
} else if (cmd === "revoke" && arg) {
  const r = db.prepare("UPDATE pro SET expires_at = ? WHERE subject = ?").run(now, subjectOf(arg));
  console.log(r.changes ? `${who(subjectOf(arg))}: Pro ended now` : "no Pro found for that id");
} else {
  console.log("commands: summary | users [n] | payments [n] | pro | usage [YYYY-MM-DD] | who <chat id|@username|request|tx> | grant <id> <days> | revoke <id>");
}
