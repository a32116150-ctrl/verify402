// Website rewards: every 5th report free, a free report per paying referral,
// and free reports claimed with a signed message. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { privateKeyToAccount } from "viem/accounts";

process.env.TOKENCHECK_DB = join(mkdtempSync(join(tmpdir(), "rw-")), "t.sqlite");
const rw = await import("../src/rewards.mjs");

const alice = privateKeyToAccount("0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d");
const bob = "0x00000000000000000000000000000000000000b0";
const carol = "0x00000000000000000000000000000000000000c0";
const TOKEN = { chain: "base", address: "0x532f27101965dd16442e59d40670faf5ebb142e4" };

test("referral codes: 8 characters, stable per wallet, not the address, and reversible on our side only", () => {
  const code = rw.refCode(alice.address);
  assert.match(code, /^[a-z0-9]{8}$/);
  assert.equal(rw.refCode(alice.address.toLowerCase()), code);
  assert.ok(!alice.address.toLowerCase().includes(code));
  assert.equal(rw.walletOfCode(code), alice.address.toLowerCase());
  assert.equal(rw.walletOfCode("nope"), null);
  assert.equal(rw.refCode("not a wallet"), null);
});

test("every 5th report is free: 4 paid earn 1 credit", () => {
  for (let i = 0; i < 3; i++) rw.recordPaid({ wallet: bob, ...TOKEN });
  let r = rw.rewardsFor(bob);
  assert.equal(r.paid, 3);
  assert.equal(r.credits, 0);
  assert.equal(r.untilFree, 1);
  rw.recordPaid({ wallet: bob, ...TOKEN });
  r = rw.rewardsFor(bob);
  assert.equal(r.credits, 1);
  assert.equal(r.paidTowardNext, 0);
  assert.equal(r.untilFree, 4);
});

test("referrals: the referrer gets a free report per paid sale; self-referral and unknown codes earn nothing", () => {
  const code = rw.refCode(alice.address);
  assert.equal(rw.recordPaid({ wallet: carol, ...TOKEN, ref: code }).referred, true);
  assert.equal(rw.recordPaid({ wallet: alice.address, ...TOKEN, ref: code }).referred, false, "own link");
  assert.equal(rw.recordPaid({ wallet: carol, ...TOKEN, ref: "zzzzzzzz" }).referred, false, "unknown code");
  const r = rw.rewardsFor(alice.address);
  assert.equal(r.friends, 1);
  assert.equal(r.paid, 1);
  assert.equal(r.credits, 1);
});

test("claiming a free report: real signature, one use per message, credit spent only when the report is ready", async () => {
  const c = rw.newClaim({ wallet: alice.address, ...TOKEN });
  assert.match(c.message, /This is not a payment and costs nothing\./);
  assert.match(c.message, new RegExp(TOKEN.address));
  const signature = await alice.signMessage({ message: c.message });

  const forged = await rw.reserveClaim({ wallet: bob, ...TOKEN, exp: c.exp, signature });
  assert.equal(forged.error, "bad_signature", "someone else's signature cannot spend bob's credit");

  const first = await rw.reserveClaim({ wallet: alice.address, ...TOKEN, exp: c.exp, signature });
  assert.equal(first.ok, true);
  assert.equal(rw.rewardsFor(alice.address).credits, 0, "held while the check runs");
  const again = await rw.reserveClaim({ wallet: alice.address, ...TOKEN, exp: c.exp, signature });
  assert.equal(again.ok, false);

  rw.releaseClaim(first.nonce);
  assert.equal(rw.rewardsFor(alice.address).credits, 1, "a failed check gives the credit back");

  const second = await rw.reserveClaim({ wallet: alice.address, ...TOKEN, exp: c.exp, signature });
  assert.equal(second.ok, true);
  rw.commitFree({ wallet: alice.address, ...TOKEN, nonce: second.nonce });
  const r = rw.rewardsFor(alice.address);
  assert.equal(r.credits, 0);
  assert.equal(r.freeUsed, 1);
  assert.equal(r.paid, 1, "a free report does not count as a paid one");

  const none = await rw.reserveClaim({ wallet: alice.address, ...TOKEN, exp: c.exp, signature: await alice.signMessage({ message: rw.newClaim({ wallet: alice.address, ...TOKEN, now: Date.now() + 1000 }).message }) });
  assert.equal(none.ok, false);
});

test("claims expire and must name the token that was signed", async () => {
  const old = rw.newClaim({ wallet: alice.address, ...TOKEN, now: Date.now() - 20 * 60_000 });
  const sig = await alice.signMessage({ message: old.message });
  assert.equal((await rw.reserveClaim({ wallet: alice.address, ...TOKEN, exp: old.exp, signature: sig })).error, "expired");
  const c = rw.newClaim({ wallet: alice.address, ...TOKEN });
  const s2 = await alice.signMessage({ message: c.message });
  assert.equal((await rw.reserveClaim({ wallet: alice.address, chain: "base", address: "0x0000000000000000000000000000000000000001", exp: c.exp, signature: s2 })).error, "bad_signature");
});

test("the payer is read from the x402 payment header", () => {
  const header = Buffer.from(JSON.stringify({ payload: { authorization: { from: alice.address } } })).toString("base64");
  assert.equal(rw.payerOf({ headers: { "payment-signature": header } }), alice.address.toLowerCase());
  assert.equal(rw.payerOf({ headers: {} }), null);
  assert.equal(rw.payerOf({ headers: { "payment-signature": "garbage" } }), null);
});

test("referral page: both rewards, how to use a free report, plain rules, no cash promise", async () => {
  const { renderReferralPage } = await import("../src/referral-page.mjs");
  const html = renderReferralPage();
  assert.match(html, /Share verify402\. Get free reports\./);
  assert.match(html, /Every 5th/);
  assert.match(html, /They are not money: they cannot be cashed out/);
  assert.match(html, /it is not a payment, costs nothing and needs no gas/);
  assert.match(html, /src="\/assets\/referral\.js"/);
  assert.doesNotMatch(html, /telegram|t\.me\//i);
});

test("checkout has a 'Have a referral code?' box, and the rules mention it", async () => {
  const { renderReferralPage } = await import("../src/referral-page.mjs");
  assert.match(renderReferralPage(), /Have a referral code\?/);
  const src = (await import("node:fs")).readFileSync(new URL("../src/tokencheck-page.mjs", import.meta.url), "utf8");
  assert.match(src, /<summary>Have a referral code\?<\/summary>/);
  assert.match(src, /Your price stays the same\./);
});

test("Solana wallets: codes, case-sensitive addresses, ed25519 claims and the payer from a Solana payment", async () => {
  const { generateKeyPairSync, sign } = await import("node:crypto");
  const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  const b58 = (bytes) => { let n = BigInt("0x" + Buffer.from(bytes).toString("hex")); let s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } for (const b of bytes) { if (b) break; s = "1" + s; } return s; };
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const sol = b58(Buffer.from(publicKey.export({ format: "jwk" }).x, "base64url"));
  assert.equal(rw.normWallet(sol), sol, "kept as is, not lower-cased");
  assert.equal(rw.normWallet(sol.toLowerCase()) === sol, false);
  assert.match(rw.refCode(sol), /^[a-z0-9]{8}$/);

  for (let i = 0; i < 4; i++) rw.recordPaid({ wallet: sol, ...TOKEN });
  assert.equal(rw.rewardsFor(sol).credits, 1);
  const c = rw.newClaim({ wallet: sol, ...TOKEN });
  const good = sign(null, Buffer.from(c.message), privateKey).toString("base64");
  const other = generateKeyPairSync("ed25519").privateKey;
  const forged = sign(null, Buffer.from(c.message), other).toString("base64");
  assert.equal((await rw.reserveClaim({ wallet: sol, ...TOKEN, exp: c.exp, signature: forged })).error, "bad_signature");
  const ok = await rw.reserveClaim({ wallet: sol, ...TOKEN, exp: c.exp, signature: good });
  assert.equal(ok.ok, true);
  rw.commitFree({ wallet: sol, ...TOKEN, nonce: ok.nonce });
  assert.equal(rw.rewardsFor(sol).credits, 0);

  const header = Buffer.from(JSON.stringify({ payload: { transaction: "AAAA" } })).toString("base64");
  assert.equal(rw.payerOf({ headers: { "payment-signature": header } }, { solanaPayer: () => sol }), sol);
  assert.equal(rw.payerOf({ headers: { "payment-signature": header } }), null, "no decoder, no guess");
});
