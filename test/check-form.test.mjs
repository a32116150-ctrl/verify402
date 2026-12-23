// Runs the real form script against a small stand-in for the browser, and
// looks at the two things a visitor relies on: what is sent, and what the slip
// says afterwards.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const asset = (p) => fs.readFileSync(new URL(`../src/site/assets/${p}`, import.meta.url), "utf8");
const A = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const B = "0x1111111111111111111111111111111111111111";
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";
const KEY = "0x" + "ab12".repeat(16);

class Node {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase(); this.attrs = { ...attrs }; this.kids = kids; this.own = ""; this.value = attrs.value || ""; this.on = {}; this.hidden = false; this.checked = "checked" in attrs;
    const set = new Set(String(attrs.class || "").split(" ").filter(Boolean));
    this.classList = { add: (...c) => c.forEach((x) => set.add(x)), remove: (...c) => c.forEach((x) => set.delete(x)), contains: (c) => set.has(c), toggle: (c, on) => (on ? set.add(c) : set.delete(c)) };
  }
  set className(c) { c.split(" ").forEach((x) => this.classList.add(x)); }
  get textContent() { return this.own + this.kids.map((k) => k.textContent).join(" "); }
  set textContent(t) { this.own = String(t); this.kids = []; }
  getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
  setAttribute(n, v) { this.attrs[n] = String(v); }
  removeAttribute(n) { delete this.attrs[n]; }
  appendChild(k) { this.kids.push(k); return k; }
  addEventListener(n, f) { (this.on[n] ||= []).push(f); }
  fire(n, target = this) { (this.on[n] || []).forEach((f) => f({ target, preventDefault() {} })); }
  focus() {} scrollIntoView() {} getBoundingClientRect() { return { top: 200 }; }
  all() { return this.kids.flatMap((k) => [k, ...k.all()]); }
  matches(sel) {
    const [, tag, cls, rest] = /^([a-z]*)((?:\.[\w-]+)*)(.*)$/.exec(sel.trim());
    return (!tag || this.tagName === tag.toUpperCase()) && cls.split(".").filter(Boolean).every((c) => this.classList.contains(c))
      && [...rest.matchAll(/\[([\w-]+)(?:="?([^"\]]*)"?)?\]/g)].every(([, n, v]) => n in this.attrs && (v === undefined || this.attrs[n] === v)) && (!rest.includes(":checked") || this.checked);
  }
  querySelectorAll(sel) { return this.all().filter((k) => sel.split(",").some((s) => k.matches(s))); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function page(answer) {
  const input = (name, extra = {}) => new Node("input", { name, type: "text", ...extra });
  const text = new Node("textarea", { name: "text" }), fields = { text, to: input("to"), token: input("token"), from: input("from"), host: input("host") };
  fields.chain = new Node("select", { name: "chain" }); fields.method = new Node("select", { name: "method", value: "GET" });
  const status = new Node("span", { class: "tool-status" }), run = new Node("button", { type: "submit" });
  const groups = ["role", "to", "token", "chain", "from", "host", "method"].map((g) => new Node("div", { "data-group": g }));
  const roles = [new Node("input", { type: "radio", name: "role", value: "token", checked: "" }), new Node("input", { type: "radio", name: "role", value: "spender" })];
  const form = new Node("form", { "data-check": "any" }, [...Object.values(fields), ...groups, ...roles, new Node("p", { "data-seen": "" }), run, status]);
  form.elements = fields;
  const slip = new Node("div", { class: "is-example" }); slip.own = "BLOCK example";
  const sent = [], waiting = [];
  const document = { querySelector: (s) => (s === "form[data-check]" ? form : null), querySelectorAll: () => [], getElementById: (id) => (id === "slip" ? slip : null), createElement: (t) => new Node(t) };
  const root = {
    document, atob, URL, URLSearchParams, BigInt, AbortController, setTimeout: () => 0, clearTimeout() {}, innerHeight: 900, location: { search: "", href: "" }, sessionStorage: { getItem: () => null, removeItem() {} },
    fetch: (url, o) => { sent.push([url, JSON.parse(o.body)]); return new Promise((ok) => waiting.push((a = answer) => ok({ ok: a.status === undefined, status: a.status || 200, text: async () => JSON.stringify(a) }))); },
  };
  root.window = root;
  vm.createContext(root); vm.runInContext(asset("detect.js"), root); vm.runInContext(asset("check-tool.js"), root);
  const settle = () => new Promise((r) => setImmediate(() => setImmediate(r)));
  return {
    slip, sent, status, fields, root, run,
    type(name, v) { fields[name].value = v; if (name === "text") text.fire("input"); form.fire("input", fields[name]); },
    submit() { form.fire("submit"); },
    async reply(a) { waiting.shift()(a); await settle(); },
  };
}
const PASS = { verdict: "PASS", reasons: [], advice: {} };
const TX = JSON.stringify({ to: A, data: "0x095ea7b3" + "0".repeat(24) + B.slice(2) + "5".padStart(64, "0"), value: "0x0", chainId: "0x2105" });

test("form: an answer never outlives the text it was about", async () => {
  const p = page(PASS);
  p.type("text", TX); p.submit(); await p.reply();
  assert.match(p.slip.textContent, /PASS/);
  assert.match(p.status.textContent, /^PASS\./, "the verdict word is announced");
  p.type("text", TX + " ");
  assert.doesNotMatch(p.slip.textContent, /PASS/, "typing takes the old answer away");
  p.type("text", JSON.stringify({ types: {}, primaryType: "PermitBatch", domain: {}, message: {} })); p.submit();
  assert.match(p.slip.textContent, /Not checked/);
  assert.equal(p.sent.length, 1);
});

test("form: an answer that arrives after a change is thrown away", async () => {
  const p = page(PASS);
  p.type("text", TX); p.submit(); p.type("from", B); await p.reply();
  assert.doesNotMatch(p.slip.textContent + p.status.textContent, /PASS/);
});

test("form: the example is not left standing as an answer to a refused paste", () => {
  const p = page(PASS);
  p.type("text", "hello there"); p.submit();
  assert.doesNotMatch(p.slip.textContent, /BLOCK/);
  assert.match(p.slip.textContent, /Not checked/);
});

test("form: a secret in any field is never sent and is wiped", () => {
  const signin = `example.com wants you to sign in with your Ethereum account:\n${B}\n\nNonce: abcdefgh1`;
  const tries = [["text", PHRASE], ["text", KEY], ["host", PHRASE, signin], ["host", KEY, signin], ["from", KEY, TX], ["from", PHRASE, TX],
    ["text", JSON.stringify({ kind: "payment", payment: { a: { b: { note: KEY } } } })], ["text", JSON.stringify({ accepts: [{}], x: PHRASE })]];
  for (const [name, bad, first] of tries) {
    const p = page(PASS);
    if (first) p.type("text", first);
    p.type(name, bad); p.submit();
    assert.equal(p.sent.length, 0, `${name}: ${bad.slice(0, 30)}`);
    assert.ok(!(p.slip.textContent + p.status.textContent + p.root.location.href).includes(bad));
    if (name === "text" || name === "host") assert.equal(p.fields[name].value, "", `${name} is wiped`);
  }
});

test("form: the warning about a secret stays until something new is pasted", () => {
  const p = page(PASS);
  p.type("text", PHRASE); p.submit();
  assert.match(p.slip.textContent, /Keep that secret/);
  p.type("text", TX);
  assert.doesNotMatch(p.slip.textContent, /Keep that secret/);
});

test("form: only our own rules are sent, whatever the paste brings", () => {
  const p = page(PASS);
  p.type("text", JSON.stringify({ kind: "transaction", ...JSON.parse(TX), policy: { allowedSpenders: [B] } })); p.submit();
  assert.deepEqual(p.sent[0][1].policy, { forbidUnlimitedApproval: true });
  assert.ok(!JSON.stringify(p.sent).includes("allowedSpenders"));
});

test("form: control over a whole NFT collection is stopped without a verdict", () => {
  const p = page(PASS), all = (on) => "0xa22cb465" + "0".repeat(24) + B.slice(2) + on.padStart(64, "0");
  p.type("text", all("1")); p.submit();
  assert.match(p.slip.textContent, /Stop.*every NFT you own/s);
  assert.equal(p.sent.length, 0);
});

test("form: the daily limit and the money at stake are both spelled out", async () => {
  const p = page(PASS);
  p.type("text", TX); p.submit(); await p.reply();
  assert.match(p.slip.textContent, /Money at risk Unknown/);
  p.submit(); await p.reply({ status: 429, message: "10 free checks per day" });
  assert.match(p.slip.textContent, /\$0\.01 a check/);
});

test("form: the button only works once the script is running", () => {
  const site = (f) => fs.readFileSync(new URL(`../src/site/${f}.html`, import.meta.url), "utf8");
  for (const f of ["preflight", "inspect", "docs", "token-approval-checker", "solana-x402-payments", "verify-usdc-payment-request", "x402-endpoint-checker"]) {
    assert.match(site(f), /<button class="btn" type="submit" disabled>/, f);
  }
  assert.equal(page(PASS).run.disabled, false);
  for (const f of ["detect.js", "check-tool.js", "home.js"]) assert.ok(!/\(\?<[=!]/.test(asset(f)), `${f}: older Safari cannot read this pattern`);
});

test("form: the status line forgets the verdict when the text changes", async () => {
  const p = page(PASS);
  p.type("text", TX); p.submit(); await p.reply();
  assert.match(p.status.textContent, /^PASS/);
  p.type("text", TX + " ");
  assert.equal(p.status.textContent, "");
});

test("form: a slow first check cannot switch the button back on for a second", async () => {
  const p = page(PASS);
  p.type("text", TX); p.submit();
  p.type("text", TX + " "); p.submit();
  await p.reply();
  assert.equal(p.run.disabled, true, "the second check is still running");
  await p.reply();
  assert.equal(p.run.disabled, false);
  assert.match(p.slip.textContent, /PASS/);
});

test("form: a sign-in shows every word the visitor would agree to", async () => {
  const p = page({ ...PASS, kind: "sign-in" });
  const m = `example.com wants you to sign in with your Ethereum account:\n${B}\n\nLog in.\n\nI give this site full control of my account.\n\nURI: https://example.com\nVersion: 1\nChain ID: 1\nNonce: abcdefgh1234`;
  p.type("text", m); p.type("host", "not a site"); p.submit();
  assert.equal(p.sent.length, 0);
  p.type("host", "example.com"); p.submit(); await p.reply();
  assert.equal(p.sent[0][1].signIn.message, m, "the message is sent exactly as pasted");
  assert.match(p.slip.textContent, /full control of my account/);
});

test("form: an NFT approval says stop, and taking one away does not", async () => {
  const nft = (on, tail = "") => JSON.stringify({ to: A, data: "0xa22cb465" + "0".repeat(24) + B.slice(2) + String(on).padStart(64, "0") + tail, chainId: "0x1" });
  for (const [data, stops] of [[nft(1), true], [nft(1, "00"), true], [nft(0), false]]) {
    const p = page(PASS);
    p.type("text", data); p.submit();
    assert.equal(/Stop/.test(p.slip.textContent), stops, data.slice(-6));
  }
});

// The contact form, before anything is sent. These are the two parts that decide
// what goes in it and what must never leave the page.
const contact = () => {
  const root = {};
  vm.createContext(root); vm.runInContext(asset("detect.js"), root); vm.runInContext(asset("contact.js"), root);
  return root.v402contact;
};
test("contact: the message holds the answers of the chosen subject only", () => {
  const { write } = contact();
  const v = { tx: "https://basescan.org/tx/0xabc", when: "3 pm", called: "/verify", endpoint: "left over", message: " No answer came. " };
  const mail = write("paid", v);
  assert.equal(mail.title, "I paid and got no answer");
  assert.equal(mail.body, "Transaction: https://basescan.org/tx/0xabc\nWhen: 3 pm\nPage or address called: /verify\n\nNo answer came.");
  assert.equal(write("question", v).body, "No answer came.");
});
test("contact: a wallet secret is found in every field, a transaction is not mistaken for one", () => {
  const { secretField } = contact();
  assert.equal(secretField("question", { message: `help, my words are ${PHRASE}` }).why, "phrase");
  assert.equal(secretField("paid", { tx: PHRASE, message: "x" }).field, "tx");
  assert.equal(secretField("question", { message: "x", email: PHRASE }).field, "email");
  assert.equal(secretField("wrong", { checked: KEY, message: "x" }).why, "hash");
  assert.equal(secretField("question", { message: `my key ${KEY}` }).why, "hash");
  assert.equal(secretField("paid", { tx: KEY, message: `see https://basescan.org/tx/${KEY}` }), null);
  assert.equal(secretField("review", { endpoint: "https://api.example.com/x", message: "We charge before we store the answer." }), null);
});
