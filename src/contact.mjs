// The contact form's server side: a visitor presses Send and the message
// arrives in the owner's inbox.
//
// Order matters. The message is saved first, then emailed, then the saved copy
// is deleted. If the mail server is down the copy stays and is tried again, so
// a visitor who was told "we have it" is never lost. A copy that could not be
// delivered is deleted after 30 days.
//
// Mail goes to one fixed address only. The visitor's address is used as
// Reply-To and nothing is ever sent to it, so the form cannot be used to mail
// strangers. Message text and addresses never reach the log.

import tls from "node:tls";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const CONTACT_TOPICS = Object.freeze({
  question: "A question",
  paid: "I paid and got no answer",
  wrong: "A wrong answer",
  review: "Payment review",
});
const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_BODY = 4000;
// One address may write 5 times a day, and everybody together 100 times.
const PER_SENDER_DAILY = 5;
const TOTAL_DAILY = 100;
const EMAIL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$/;

export class ContactError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// Only these three values leave this function. Everything else is ignored.
export function readContact(input) {
  const topic = String(input?.topic ?? "");
  if (!Object.hasOwn(CONTACT_TOPICS, topic)) throw new ContactError(400, "invalid_topic", "pick what the message is about");
  const email = typeof input.email === "string" ? input.email.trim() : "";
  if (email.length > 254 || !EMAIL.test(email)) throw new ContactError(400, "invalid_email", "write the email address you want the answer sent to");
  const body = (typeof input.body === "string" ? input.body : "")
    .replace(/\r\n?/g, "\n")
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, "")
    .trim();
  if (!body) throw new ContactError(400, "empty_message", "write a few words first");
  if (body.length > MAX_BODY) throw new ContactError(400, "message_too_long", `keep the message under ${MAX_BODY} characters`);
  return { topic, email, body };
}

export function contactSettings(env = process.env) {
  const user = String(env.CONTACT_SMTP_USER || "").trim();
  // Google shows an app password in four groups; the spaces are not part of it.
  const pass = String(env.CONTACT_SMTP_PASS || "").replace(/\s+/g, "");
  const to = String(env.CONTACT_TO || user).trim();
  return EMAIL.test(user) && pass && EMAIL.test(to) ? { user, pass, to } : null;
}

export function buildMail({ from, to, message, id, at }) {
  const text = `${message.body}\n\n--\nSent with the form on vex402.online/contact\nAnswer goes to: ${message.email}\n`;
  return [
    `From: verify402 contact form <${from}>`,
    `To: <${to}>`,
    `Reply-To: <${message.email}>`,
    `Subject: verify402: ${CONTACT_TOPICS[message.topic]}`,
    `Date: ${new Date(at).toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${id}@vex402.online>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64",
    "",
    // base64 lines never start with a dot, so nothing in a message can end it.
    ...(Buffer.from(text, "utf8").toString("base64").match(/.{1,76}/g) || []),
  ].join("\r\n");
}

const gmail = () => tls.connect({ host: "smtp.gmail.com", port: 465, servername: "smtp.gmail.com", minVersion: "TLSv1.2" });

// The few lines of SMTP this needs. Errors name the step and the server's
// number only, never what was sent.
export async function sendMail({ user, pass, to, mail, connect = gmail, timeoutMs = 15_000 }) {
  const socket = connect();
  let text = "";
  let wake = () => {};
  let dead = null;
  const die = (why) => { dead ||= new Error(why); wake(); };
  socket.setEncoding("utf8");
  socket.on("data", (part) => { text += part; if (text.length > 65_536) die("mail server sent too much"); wake(); });
  socket.on("error", (e) => die(`mail connection failed (${e.code || "error"})`));
  socket.on("close", () => die("mail server closed the connection"));
  const timer = setTimeout(() => die("mail server took too long"), timeoutMs);
  const reply = async (step, want) => {
    for (;;) {
      const done = /^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/.exec(text);
      if (done) {
        text = text.slice(done[0].length);
        if (done[1] !== want) throw new Error(`mail ${step} refused (${done[1]})`);
        return;
      }
      if (dead) throw dead;
      await new Promise((ok) => { wake = ok; });
    }
  };
  const say = async (line, step, want) => { socket.write(`${line}\r\n`); await reply(step, want); };
  try {
    await reply("greeting", "220");
    await say("EHLO vex402.online", "hello", "250");
    await say(`AUTH PLAIN ${Buffer.from(`\0${user}\0${pass}`).toString("base64")}`, "sign-in", "235");
    await say(`MAIL FROM:<${user}>`, "sender", "250");
    await say(`RCPT TO:<${to}>`, "recipient", "250");
    await say("DATA", "message", "354");
    await say(`${mail}\r\n.`, "delivery", "250");
    socket.write("QUIT\r\n");
  } finally {
    clearTimeout(timer);
    socket.end();
    setTimeout(() => socket.destroy(), 1000).unref();
  }
}

export function openContactDesk({ path = ":memory:", settings = contactSettings(), send = sendMail, now = Date.now } = {}) {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000; PRAGMA secure_delete = ON;");
  db.exec("CREATE TABLE IF NOT EXISTS waiting (id TEXT PRIMARY KEY, at INTEGER NOT NULL, topic TEXT NOT NULL, email TEXT NOT NULL, body TEXT NOT NULL)");
  const busy = new Set();
  // Counts live in memory: no address of a visitor is written down.
  let day = 0;
  let total = 0;
  let perSender = new Map();

  async function deliver(row) {
    if (busy.has(row.id)) return false;
    busy.add(row.id);
    try {
      await send({ ...settings, mail: buildMail({ from: settings.user, to: settings.to, message: row, id: row.id, at: row.at }) });
      db.prepare("DELETE FROM waiting WHERE id = ?").run(row.id);
      return true;
    } finally {
      busy.delete(row.id);
    }
  }

  return {
    enabled: Boolean(settings),
    waiting: () => db.prepare("SELECT count(*) AS n FROM waiting").get().n,
    // Returns { delivered }. false means saved here and tried again soon.
    async receive(input, sender, onProblem = () => {}) {
      if (!settings) throw new ContactError(503, "contact_unavailable", "the form cannot send right now; please use the email address on the page");
      // A field people cannot see. Only a program fills it in.
      if (input?.website) return { delivered: true };
      const message = readContact(input);
      const t = now();
      if (Math.floor(t / DAY_MS) !== day) { day = Math.floor(t / DAY_MS); total = 0; perSender = new Map(); }
      const mine = perSender.get(sender) || 0;
      if (mine >= PER_SENDER_DAILY || total >= TOTAL_DAILY) {
        throw new ContactError(429, "contact_daily_limit", "too many messages today; please use the email address on the page");
      }
      perSender.set(sender, mine + 1);
      total += 1;
      const row = { id: randomUUID(), at: t, ...message };
      db.prepare("INSERT INTO waiting (id, at, topic, email, body) VALUES (?, ?, ?, ?, ?)").run(row.id, row.at, row.topic, row.email, row.body);
      try {
        return { delivered: await deliver(row) };
      } catch (e) {
        onProblem(e);
        return { delivered: false };
      }
    },
    // Try what is still waiting. In random order, so one message the mail server
    // refuses for good cannot hold up the others; three failures end the round.
    async retry(onProblem = () => {}) {
      db.prepare("DELETE FROM waiting WHERE at < ?").run(now() - KEEP_MS);
      if (!settings) return 0;
      let sent = 0;
      let failed = 0;
      for (const row of db.prepare("SELECT * FROM waiting ORDER BY random() LIMIT 20").all()) {
        try {
          if (await deliver(row)) sent += 1;
        } catch (e) {
          onProblem(e);
          if (++failed === 3) break;
        }
      }
      return sent;
    },
    close: () => db.close(),
  };
}
