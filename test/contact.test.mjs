// The contact form end to end: the real form script, the real desk and the
// real mail code, against a small mail server on this machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { openContactDesk, readContact, contactSettings, buildMail, sendMail, ContactError } from "../src/contact.mjs";

const settings = { user: "desk@example.com", pass: "abcd", to: "owner@example.com" };
const good = { topic: "paid", email: "ann@example.org", body: "No answer came.\n.\nQUIT\nMerci, ça marche ✓" };

// Answers like a mail server. `break` maps a command to another reply.
async function mailbox(breaks = {}) {
  const got = [], lines = [];
  const server = net.createServer((s) => {
    let buf = "", inData = false, mail = "";
    const say = (word, normal) => (breaks[word] === "hang" ? null : breaks[word] === "drop" ? s.destroy() : s.write(breaks[word] || normal));
    s.on("error", () => {});
    say("greet", "220 hi\r\n");
    s.on("data", (d) => {
      buf += d;
      for (let i; (i = buf.indexOf("\r\n")) >= 0;) {
        const line = buf.slice(0, i); buf = buf.slice(i + 2);
        if (inData) {
          if (line !== ".") { mail += `${line}\r\n`; continue; }
          inData = false; got.push(mail); mail = ""; say("END", "250 ok\r\n"); continue;
        }
        lines.push(line);
        const word = line.split(" ")[0];
        if (word === "EHLO") say(word, "250-hello\r\n250-SIZE 100\r\n250 AUTH PLAIN\r\n");
        else if (word === "AUTH") say(word, "235 ok\r\n");
        else if (word === "DATA") { inData = !breaks.DATA; say(word, "354 go\r\n"); }
        else if (word === "QUIT") s.end("221 bye\r\n");
        else say(word, "250 ok\r\n");
      }
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  return { got, lines, connect: () => net.connect(server.address().port, "127.0.0.1"), close: () => server.close() };
}
const via = (box, timeoutMs = 400) => (o) => sendMail({ ...o, connect: box.connect, timeoutMs });
const textOf = (mail) => Buffer.from(mail.split("\r\n\r\n")[1], "base64").toString("utf8");

test("contact: a message arrives whole, to the owner only, and no copy stays", async () => {
  const box = await mailbox();
  const desk = openContactDesk({ settings, send: via(box) });
  assert.deepEqual(await desk.receive(good, "a"), { delivered: true });
  assert.equal(box.got.length, 1);
  assert.ok(textOf(box.got[0]).startsWith(good.body), "a line with one dot does not end the message");
  assert.match(box.got[0], /^Reply-To: <ann@example\.org>\r$/m);
  assert.match(box.got[0], /^Subject: verify402: I paid and got no answer\r$/m);
  assert.deepEqual(box.lines.filter((l) => l.startsWith("RCPT")), ["RCPT TO:<owner@example.com>"]);
  assert.equal(desk.waiting(), 0);
  desk.close(); box.close();
});

test("contact: nothing a visitor writes can add a header or a recipient", () => {
  for (const email of ["a@b.co\r\nBcc: x@y.co", "a@b.co, x@y.co", "a@b.co>", "<a@b.co", "a b@c.co", "a@b", "", null, ["a@b.co"], `${"a".repeat(65)}@b.co`]) {
    assert.throws(() => readContact({ ...good, email }), ContactError, String(email));
  }
  for (const topic of ["", "toString", "__proto__", "security", "paid\r\nBcc: x@y.co"]) assert.throws(() => readContact({ ...good, topic }), ContactError, topic);
  const read = readContact({ ...good, to: "x@y.co", subject: "x", body: "hi\u202e\u0000 there\r\nBcc: x@y.co" });
  assert.deepEqual(Object.keys(read), ["topic", "email", "body"]);
  assert.equal(read.body, "hi there\nBcc: x@y.co");
  const head = buildMail({ from: settings.user, to: settings.to, message: read, id: "1", at: 0 }).split("\r\n\r\n")[0];
  assert.doesNotMatch(head, /Bcc/);
  assert.throws(() => readContact({ ...good, body: "x".repeat(4001) }), /under 4000/);
  assert.throws(() => readContact({ ...good, body: " \n " }), ContactError);
  assert.throws(() => readContact(undefined), ContactError);
});

test("contact: when the mail server fails at any step the message is kept, then delivered", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v402-contact-"));
  const file = path.join(dir, "contact.sqlite");
  for (const breaks of [{ greet: "421 busy\r\n" }, { AUTH: "535-no\r\n535 bad password\r\n" }, { RCPT: "550 no\r\n" }, { DATA: "451 later\r\n" }, { END: "552 no\r\n" }, { EHLO: "hang" }, { MAIL: "drop" }]) {
    const bad = await mailbox(breaks), ok = await mailbox();
    const first = openContactDesk({ path: file, settings, send: via(bad) });
    let why = "";
    assert.deepEqual(await first.receive(good, "a", (e) => { why = e.message; }), { delivered: false }, JSON.stringify(breaks));
    assert.match(why, /^mail /);
    assert.ok(!/ann@|No answer|abcd/.test(why), "the reason names no visitor, text or password");
    assert.equal(first.waiting(), 1);
    first.close();
    // A restart later.
    const second = openContactDesk({ path: file, settings, send: via(ok) });
    assert.equal(await second.retry(), 1);
    assert.equal(second.waiting(), 0);
    assert.ok(textOf(ok.got[0]).startsWith(good.body));
    second.close(); bad.close(); ok.close();
  }
  fs.rmSync(dir, { recursive: true });
});

test("contact: one refused message does not hold up the others, and old ones are deleted", async () => {
  let t = Date.parse("2026-12-23T10:00:00Z"), down = true;
  const out = [];
  const desk = openContactDesk({ settings, now: () => t, send: async (o) => { const text = textOf(o.mail); if (down || text.startsWith("poison")) throw new Error("mail delivery refused (552)"); out.push(text); } });
  for (const [i, body] of ["poison", "one", "two"].entries()) await desk.receive({ ...good, body }, `s${i}`);
  assert.equal(desk.waiting(), 3);
  down = false;
  assert.equal(await desk.retry(), 2);
  assert.equal(desk.waiting(), 1);
  t += 31 * 24 * 60 * 60 * 1000;
  await desk.retry();
  assert.equal(desk.waiting(), 0);
  desk.close();
});

test("contact: floods stop, bots are ignored, and an unset mailbox says so", async () => {
  let n = 0, t = Date.parse("2026-12-23T10:00:00Z");
  const desk = openContactDesk({ settings, now: () => t, send: async () => { n += 1; } });
  await desk.receive({ ...good, website: "http://spam" }, "bot");
  assert.equal(n, 0);
  for (let i = 0; i < 5; i++) await desk.receive(good, "a");
  await assert.rejects(desk.receive(good, "a"), { status: 429 });
  for (let i = 0; i < 95; i++) await desk.receive(good, `x${i}`);
  await assert.rejects(desk.receive(good, "new"), { status: 429 });
  assert.equal(n, 100);
  t += 24 * 60 * 60 * 1000;
  await desk.receive(good, "a");
  desk.close();
  const off = openContactDesk({ settings: contactSettings({}) });
  assert.equal(off.enabled, false);
  await assert.rejects(off.receive(good, "a"), { status: 503 });
  off.close();
  assert.equal(contactSettings({ CONTACT_SMTP_USER: "desk@example.com", CONTACT_SMTP_PASS: "abcd efgh" }).pass, "abcdefgh");
});
