// The free check takes anything a visitor pastes. These tests hold the promise
// written next to the box: a recovery phrase or private key is refused in the
// browser, and nothing is sent.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const read = (p) => fs.readFileSync(new URL(`../src/site/assets/${p}`, import.meta.url), "utf8");
const root = { atob, URL, BigInt };
root.window = root;
vm.runInNewContext(read("detect.js"), root);
const detect = (t) => JSON.parse(JSON.stringify(root.v402detect(t)));

const A = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
const B = "0x1111111111111111111111111111111111111111";
const PHRASE = "legal winner thank year wave sausage worth useful legal winner thank yellow";

test("secrets are refused in every shape people paste them", () => {
  const secrets = [
    PHRASE, PHRASE.toUpperCase(), PHRASE.split(" ").join(", "), PHRASE.split(" ").join("\n"),
    PHRASE.split(" ").map((w, i) => `${i + 1}. ${w}`).join("\n"), PHRASE.split(" ").map((w, i) => `${i + 1} ${w}`).join(" "),
    `my seed phrase is ${PHRASE}`, `${PHRASE} ${PHRASE}`,
    "a".repeat(64), "0x" + "a1".repeat(32), " 0x" + "a1".repeat(32) + "\n", "5".repeat(88),
    "K" + "x".repeat(51), "xprv" + "9".repeat(107),
    JSON.stringify(Array.from({ length: 64 }, (_, i) => i)),
    JSON.stringify({ kind: "payment", payment: {}, privateKey: "0xabc" }), JSON.stringify({ a: { b: { mnemonic: PHRASE } } }),
    `{"mnemonic": "${PHRASE}"`, "-----BEGIN PRIVATE KEY-----\nabc",
    btoa(JSON.stringify({ accepts: [{}], secretKey: "x".repeat(40) })),
  ];
  for (const s of secrets) assert.equal(detect(s).type, "secret", `must refuse: ${s.slice(0, 40)}`);
});

test("secrets are found under any name, at any depth and in any dress", () => {
  const K = "ab12".repeat(16), words = PHRASE.split(" ");
  let deep = { wallet: "0x" + K };
  for (let i = 0; i < 12; i++) deep = { deep };
  const refused = [
    JSON.stringify({ kind: "payment", payment: {}, wallet: { pk: "0x" + K } }), JSON.stringify({ accepts: [{}], signer: K }),
    JSON.stringify({ kind: "transaction", walletPrivateKey: "x" }), JSON.stringify(deep), JSON.stringify(words), JSON.stringify({ note: PHRASE }),
    `PRIVATE_KEY=${K}`, `"${K}"`, `my key: 0x${K}`, words.map((w, i) => `${i + 1}.${w}`).join(" "), words.join("-"), words.join("."), words.map((w) => `"${w}"`).join(" "),
    `https://shop.example/pay?key=${K}`, `https://shop.example/?q=${words.join("%20")}`, `https://shop.example/?q=${words.join("+")}`, "https://user:pass@shop.example/x",
    "suiprivkey1" + "q".repeat(58), "abandon ".repeat(11) + "about",
    "ábaco abdomen abeja abierto abogado abono aborto abrazo abrir abuelo abuso acabar",
    `example.com wants you to sign in with your Ethereum account:\n${A}\n\n${PHRASE}\n\nNonce: abcdefgh1`,
  ];
  for (const s of refused) assert.equal(detect(s).type, "secret", `must refuse: ${s.slice(0, 50)}`);
});

test("ordinary words and honest requests are not mistaken for a secret", () => {
  const fine = [
    "please check whether this website will steal money from your wallet before signing anything today",
    "Welcome to OpenSea! Click to sign in and accept the OpenSea Terms of Service. This request will not trigger a blockchain transaction or cost any gas fees.",
    JSON.stringify({ types: { Order: [{ name: "address", type: "address" }, { name: "token", type: "address" }, { name: "amount", type: "uint256" }] }, primaryType: "Order", domain: {}, message: { orderHash: "0x" + "a1".repeat(32) } }),
    `example.com wants you to sign in with your Ethereum account:\n${A}\n\nNonce: ${"a1".repeat(32)}\nIssued At: 2026-01-01T00:00:00Z`,
    "0x" + "a1".repeat(32) + "::coin::COIN",
  ];
  for (const s of fine) assert.notEqual(detect(s).type, "secret", s.slice(0, 50));
});

test("a refused or unreadable paste carries none of the text back", () => {
  for (const s of [PHRASE, "0x" + "a1".repeat(32), "hello there"]) {
    const d = detect(s);
    assert.ok(!JSON.stringify(d).includes(s), "the result must not contain the paste");
  }
});

test("links, addresses and wallet data are told apart", () => {
  assert.equal(detect("https://vex402.online/verify").type, "url");
  assert.deepEqual(detect("vex402.online/verify"), { type: "url", url: "https://vex402.online/verify" });
  assert.equal(detect("https://dexscreener.com/base/" + A).type, "token");
  assert.equal(detect("https://basescan.org/token/" + A).type, "token");
  assert.equal(detect("https://basescan.org/tx/0x" + "a".repeat(64)).type, "past");
  assert.equal(detect("https://notdexscreener.com/x").type, "url");
  assert.equal(detect("https://dexscreener.com.evil.example/x").type, "url");
  assert.deepEqual(detect(`\u200b${A} `), { type: "address", address: A });
  assert.equal(detect("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v").type, "token");
  assert.equal(detect("0x095ea7b3" + "0".repeat(128)).type, "calldata");
  assert.equal(detect("0x02f87082210580843b9aca00825208941111").type, "signed");
  assert.match(detect("0x1234").why, /40 characters/);
  assert.match(detect("vitalik.eth").why, /wallet name/);
  assert.equal(detect("is this safe?").type, "unknown");
  assert.equal(detect("").type, "empty");
});

test("everyday pastes get a useful answer", () => {
  assert.deepEqual(detect(`Spender ${B}`), { type: "address", address: B });
  assert.deepEqual(detect(`https://etherscan.io/address/${B}`), { type: "address", address: B });
  assert.match(detect(`${A} ${B}`).why, /more than one address/);
  assert.match(detect("wc:abc@2?relay-protocol=irn&symKey=1").why, /connects your wallet/);
  assert.match(detect(`ethereum:${A}@1`).why, /pay link/);
  assert.match(detect("bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq").why, /Bitcoin/);
  assert.match(detect("1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2").why, /Bitcoin/);
  assert.equal(detect("TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t").type, "token");
  const hex = "0x" + Buffer.from(`example.com wants you to sign in with your Ethereum account:\n${A}`).toString("hex");
  assert.equal(detect(JSON.stringify({ method: "personal_sign", params: [hex, B] })).domain, "example.com");
  assert.equal(detect(JSON.stringify({ kind: "sign-in", signIn: { message: `evil.example wants you to sign in with your Ethereum account:\n${A}` } })).domain, "evil.example");
  assert.equal(detect(JSON.stringify({ method: "eth_sign", params: [B, "0x12"] })).type, "blind");
});

test("wallet requests become one transaction, with hex numbers read", () => {
  const send = (tx, extra = {}) => detect(JSON.stringify({ method: "eth_sendTransaction", params: [tx], ...extra }));
  assert.deepEqual(send({ to: A, data: "0x", value: "0x10", from: B, chainId: "0x2105" }), { type: "transaction", to: A, data: "0x", value: "16", chainId: 8453, from: B });
  assert.equal(detect(JSON.stringify({ to: A, value: "1" })).chainId, null, "a missing network is asked for, never guessed");
  assert.equal(detect(JSON.stringify({ x402Version: 2, accepts: [] })).type, "challenge");
  assert.equal(detect(btoa(JSON.stringify({ x402Version: 2, resource: "https://example.com/p", accepts: [] }))).type, "challenge");
  assert.equal(detect(JSON.stringify({ method: "wallet_sendCalls", params: [{ from: B, chainId: "0x1", calls: [{ to: A, data: "0x" }] }] })).chainId, 1);
});

test("a transaction with a part we do not read gets no verdict", () => {
  const approve = "0x095ea7b3" + "0".repeat(24) + B.slice(2) + "f".repeat(64);
  const bad = {
    "hands the wallet to a contract": { from: B, to: B, data: "0x", type: "0x4", authorizationList: [{ address: A }] },
    "type 4 without a list": { to: B, data: "0x", type: 4 },
    "two sets of data": { to: A, data: "0x", input: approve },
    "unknown field": { to: A, data: "0x", surprise: 1 },
    "torn data": { to: A, data: "0x095" },
    "torn address": { to: "0x12", data: approve },
    "unreadable network": { to: A, data: approve, chainId: "base" },
    "unreadable value": { to: A, value: true },
  };
  for (const [why, tx] of Object.entries(bad)) {
    assert.equal(detect(JSON.stringify(tx)).type, "unknown", why);
    assert.equal(detect(JSON.stringify({ kind: "transaction", ...tx })).type, "unknown", `${why}, in our own format`);
  }
  assert.equal(detect(JSON.stringify({ method: "eth_sendTransaction", params: [{ to: A, chainId: 1 }], chainId: 8453 })).type, "unknown", "two networks");
  assert.equal(detect(JSON.stringify({ method: "eth_sendTransaction", params: [{ data: "0x60" }] })).type, "unknown", "a new contract");
  assert.equal(detect(JSON.stringify({ method: "wallet_sendCalls", params: [{ calls: [{ to: A }, { to: B }] }] })).type, "unknown", "several at once");
});

test("whoever wrote the paste cannot set the rules", () => {
  const d = detect(JSON.stringify({ kind: "transaction", chainId: 8453, to: A, data: "0x", value: "0", policy: { allowedSpenders: [B] }, expected: {} }));
  assert.equal(d.rulesIgnored, true);
  assert.ok(!("policy" in d) && !("expected" in d));
  const pay = detect(JSON.stringify({ kind: "payment", payment: { payTo: A }, policy: { maxAmountUsd: 1e9 } }));
  assert.deepEqual(pay, { type: "request", kind: "payment", body: { kind: "payment", payment: { payTo: A } }, rulesIgnored: true });
});

const f = (list) => list.split(",").map((x) => ({ type: x.split(" ")[0], name: x.split(" ")[1] }));
const P2 = "0x000000000022D473030F116dDEE9F6B43aC78BA3";
const TYPES = {
  erc: { Permit: f("address owner,address spender,uint256 value,uint256 nonce,uint256 deadline") },
  dai: { Permit: f("address holder,address spender,uint256 nonce,uint256 expiry,bool allowed") },
  single: { PermitSingle: f("PermitDetails details,address spender,uint256 sigDeadline"), PermitDetails: f("address token,uint160 amount,uint48 expiration,uint48 nonce") },
  moves: { TransferWithAuthorization: f("address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce") },
};
const sign = (types, primaryType, message, domain = { chainId: 8453, verifyingContract: A }) => detect(JSON.stringify({ types, primaryType, domain, message }));
const UNLIMITED = "0x095ea7b3" + "0".repeat(24) + B.slice(2) + "f".repeat(64);
const erc = (value) => ({ owner: B, spender: B, value, nonce: "0", deadline: "1" });
const dai = (allowed) => ({ holder: B, spender: B, nonce: 0, expiry: 0, allowed });
const single = (amount) => ({ details: { token: A, amount, expiration: 0, nonce: 0 }, spender: B, sigDeadline: 1 });

test("token permits are read as the approval they create", () => {
  const e = sign(TYPES.erc, "Permit", erc(((1n << 256n) - 1n).toString()));
  assert.deepEqual([e.data, e.to, e.signature], [UNLIMITED, A, "approval"]);
  assert.equal(sign(TYPES.dai, "Permit", dai(true)).data, UNLIMITED);
  const p = sign(TYPES.single, "PermitSingle", single(((1n << 160n) - 1n).toString()), { chainId: 1, verifyingContract: P2 });
  assert.deepEqual([p.data, p.to], [UNLIMITED, A], "the token, not the Permit2 contract");
  assert.equal(sign(TYPES.single, "PermitSingle", single(((1n << 160n) - 2n).toString()), { chainId: 1, verifyingContract: P2 }).data, UNLIMITED, "one below the maximum is still no limit");
  assert.equal(sign(TYPES.erc, "Permit", erc("5")).data.slice(-64), "5".padStart(64, "0"));
  const pay = sign(TYPES.moves, "TransferWithAuthorization", { from: B, to: B, value: "10000", validAfter: 0, validBefore: 1, nonce: "0x" + "a".repeat(64) });
  assert.equal(pay.data, "0xa9059cbb" + "0".repeat(24) + B.slice(2) + "2710".padStart(64, "0"));
});

test("a doctored signature is never turned into a harmless one", () => {
  const p2 = { chainId: 1, verifyingContract: P2 };
  const cases = {
    "decoy value beside allowed": sign(TYPES.dai, "Permit", { ...dai(true), value: "0", owner: B }),
    "decoy permitted beside details": sign(TYPES.single, "PermitSingle", { ...single("9".repeat(40)), permitted: { token: A, amount: "1" } }, p2),
    "decoy inside details": sign(TYPES.single, "PermitSingle", { ...single("1"), details: { ...single("1").details, extra: 1 } }, p2),
    "no types": sign({}, "Permit", erc("1")),
    "fields in another order": sign({ Permit: [...TYPES.erc.Permit].reverse() }, "Permit", erc("1")),
    "missing field": sign(TYPES.erc, "Permit", { owner: B, spender: B, value: "1" }),
    "allowed is a word": sign(TYPES.dai, "Permit", dai("false")),
    "allowed is a number": sign(TYPES.dai, "Permit", dai(0)),
    "value is true": sign(TYPES.erc, "Permit", erc(true)),
    "value is empty": sign(TYPES.erc, "Permit", erc("")),
    "value lost its precision": sign(TYPES.erc, "Permit", erc(1e30)),
    "negative value": sign(TYPES.erc, "Permit", erc("-1")),
    "not the Permit2 contract": sign(TYPES.single, "PermitSingle", single("1")),
    "unreadable network": sign(TYPES.erc, "Permit", erc("1"), { chainId: "x", verifyingContract: A }),
    "inherited name": sign({}, "constructor", {}),
  };
  for (const [why, d] of Object.entries(cases)) assert.equal(d.type, "typed", why);
  assert.match(sign({}, "PermitBatch", {}).warn, /several tokens/);
  assert.match(sign({}, "PermitWitnessTransferFrom", {}).warn, /second order/);
});

test("a sign-in message keeps its own text and names its site", () => {
  const m = `example.com wants you to sign in with your Ethereum account:\n${A}\n\nWelcome.\n\nURI: https://example.com\nVersion: 1\nChain ID: 1\nNonce: abcdefgh1\nIssued At: 2026-01-01T00:00:00Z`;
  const d = detect(m);
  assert.equal(d.type, "signin");
  assert.equal(d.domain, "example.com");
  assert.equal(d.message, m);
});

test("the reader has no way to send anything", () => {
  assert.doesNotMatch(read("detect.js").replace(/new Set\("[^"]*"/g, ""), /fetch|XMLHttpRequest|sendBeacon|WebSocket|localStorage|sessionStorage|document\./);
});

const ERC = { primaryType: "Permit", domain: { chainId: 1, verifyingContract: A }, types: TYPES.erc };
const MAXED = ((1n << 256n) - 1n).toString();
const TXN = `"to":"${A}","data":"0x095ea7b3${"0".repeat(24)}${B.slice(2)}${"f".repeat(64)}","chainId":"0x1"`;

test("two fields that only look alike never become one", () => {
  const permit = (extra) => JSON.stringify({ ...ERC, message: erc(MAXED) }).replace(`"value":"${MAXED}"`, `"value":"${MAXED}",${extra}`);
  assert.equal(detect(permit("\"x\":1").replace(",\"x\":1", "")).data, UNLIMITED, "the plain request is read");
  for (const extra of ['"ｖalue":"0"', '"value\\u200b":"0"', '"value\u200b":"0"', '"valu\u0435":"0"', '"value":"0"', '"v\\u0061lue":"0"']) {
    const d = detect(permit(extra));
    assert.equal(d.type, "unknown", extra);
    assert.equal(d.data, undefined);
  }
  assert.equal(detect(`{${TXN}}`).type, "transaction");
  for (const extra of ['"data\u200b":"0x"', '"data":"0x"', '"Data":"0xa9059cbb"', '"Value":"0x1"', '"ChainID":"0x1"']) assert.equal(detect(`{${TXN},${extra}}`).type, "unknown", extra);
});

test("numbers a wallet could read another way get no answer", () => {
  const send = (extra) => detect(JSON.stringify({ method: "eth_sendTransaction", params: [{ to: A, data: "0x", chainId: "0x1", value: "0x5", ...extra }] }));
  assert.equal(send({}).type, "transaction");
  assert.equal(send({ value: "10" }).type, "unknown");
  assert.equal(send({ chainId: "10" }).type, "unknown");
  assert.match(send({ gas: "0x7a120", gasPrice: "0x" + (10n ** 14n).toString(16) }).why, /fee/);
  assert.equal(send({ gas: "0x7a120", gasPrice: "0x" + (10n ** 10n).toString(16) }).type, "transaction");
});

test("only the exact shapes of a signature are read", () => {
  const types = { ...TYPES.single, PermitDetails: TYPES.single.PermitDetails.map((f) => (f.name === "amount" ? { ...f, type: "uint256" } : f)) };
  assert.equal(sign(types, "PermitSingle", single("1"), { chainId: 1, verifyingContract: P2 }).type, "typed", "inner type changed");
  const moves = { TransferWithAuthorization: TYPES.moves.TransferWithAuthorization.slice(1) };
  assert.equal(sign(moves, "TransferWithAuthorization", { from: B, to: B, value: "1", validAfter: 0, validBefore: 1, nonce: "0x" + "a".repeat(64) }).type, "typed", "transfer shape changed");
  assert.equal(sign(TYPES.erc, "Permit", erc((1n << 256n).toString())).type, "typed", "more than 256 bits");
});

test("damaged keys are refused, and honest long values are not", () => {
  for (const n of [56, 62, 63, 65, 66]) assert.equal(detect("0x" + "a1".repeat(40).slice(0, n)).type, "secret", `${n} characters`);
  const payment = { x402Version: 2, accepts: [{ scheme: "exact", network: "sui:mainnet", asset: "0x" + "a1".repeat(32), payTo: "0x" + "b2".repeat(32), amount: "1" }] };
  assert.notEqual(detect(JSON.stringify(payment)).type, "secret");
  assert.notEqual(detect(JSON.stringify({ ...payment, extensions: { schema: { properties: { secret: { type: "string" }, passphrase: { type: "string" } } } } })).type, "secret");
  assert.equal(detect(JSON.stringify({ ...payment, secret: "hunter2" })).type, "secret");
  assert.equal(detect(JSON.stringify({ [PHRASE]: 1 })).type, "secret", "a phrase used as a name");
  assert.equal(detect(`{${TXN},"accessList":[{"address":"${A}","storageKeys":["0x${"0".repeat(64)}"]}]}`).type, "transaction");
});

test("a sign-in message with invisible characters is refused, and a long paste cannot freeze the page", () => {
  assert.equal(detect(`example.com wants you to sign in with your Ethereum account:\n${A}\n\nHi\u200b\n\nNonce: abcdefgh1`).type, "unknown");
  const t = Date.now();
  detect("example.com wants you to sign in with your Ethereum account:" + "\n".repeat(90000));
  detect("[".repeat(90000)); detect('{"a":'.repeat(15000)); detect("x".repeat(5_000_000));
  assert.match(detect(`{${TXN}}` + " ".repeat(100001)).why, /too long/);
  assert.ok(Date.now() - t < 2000, `took ${Date.now() - t} ms`);
});
