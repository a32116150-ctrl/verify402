import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import {
  isPublicIp, resolvePublicUrl, extractChallenge, acceptToPayment,
  summarizeAccept, inspectPaymentChallenge, inspectUrl, InspectError, resourceUrlOf,
  summarizeDiscovery, optionDigest,
} from "../src/inspect.mjs";

const USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";

function challenge(overrides = {}) {
  return {
    x402Version: 2,
    resource: "https://example.com/paid",
    accepts: [{
      scheme: "exact",
      network: "eip155:84532",
      asset: USDC_BASE_SEPOLIA,
      amount: "30000",
      payTo: "0x1111111111111111111111111111111111111111",
      maxTimeoutSeconds: 60,
    }],
    ...overrides,
  };
}

test("isPublicIp rejects loopback, private, link-local, CGNAT and ULA", () => {
  assert.equal(isPublicIp("8.8.8.8"), true);
  assert.equal(isPublicIp("127.0.0.1"), false);
  assert.equal(isPublicIp("10.1.2.3"), false);
  assert.equal(isPublicIp("172.16.0.1"), false);
  assert.equal(isPublicIp("172.31.255.255"), false);
  assert.equal(isPublicIp("172.32.0.1"), true);
  assert.equal(isPublicIp("192.168.1.1"), false);
  assert.equal(isPublicIp("169.254.169.254"), false);
  assert.equal(isPublicIp("100.64.0.1"), false);
  assert.equal(isPublicIp("224.0.0.1"), false);
  assert.equal(isPublicIp("::1"), false);
  assert.equal(isPublicIp("::"), false);
  assert.equal(isPublicIp("fe80::1"), false);
  assert.equal(isPublicIp("fc00::1"), false);
  assert.equal(isPublicIp("::ffff:127.0.0.1"), false);
  assert.equal(isPublicIp("2606:4700:4700::1111"), true);
});

test("resolvePublicUrl refuses localhost, credentials, non-http and private DNS answers", async () => {
  await assert.rejects(() => resolvePublicUrl("http://localhost:3000/x"), (e) => e instanceof InspectError && e.code === "blocked_host");
  await assert.rejects(() => resolvePublicUrl("file:///etc/passwd"), (e) => e.code === "invalid_url");
  await assert.rejects(() => resolvePublicUrl("https://user:pass@example.com/x"), (e) => e.code === "invalid_url");
  await assert.rejects(
    () => resolvePublicUrl("https://evil.example", { resolveHost: async () => [{ address: "127.0.0.1", family: 4 }] }),
    (e) => e.code === "blocked_host",
  );
  const ok = await resolvePublicUrl("https://example.com/x", {
    resolveHost: async () => [{ address: "93.184.216.34", family: 4 }],
  });
  assert.equal(ok.address, "93.184.216.34");
});

test("extractChallenge reads the v2 header, a body challenge, and refuses junk", () => {
  const payload = Buffer.from(JSON.stringify(challenge())).toString("base64");
  assert.equal(extractChallenge({ header: payload }).accepts.length, 1);
  assert.equal(extractChallenge({ body: JSON.stringify(challenge()) }).resource, "https://example.com/paid");
  assert.throws(() => extractChallenge({ body: '{"hello":true}' }), (e) => e.code === "no_challenge");
  assert.throws(() => extractChallenge({ body: "not json" }), (e) => e.code === "invalid_challenge");
});

test("extractChallenge refuses a header and body that disagree, and accepts a matching pair", () => {
  const same = challenge();
  const header = Buffer.from(JSON.stringify(same)).toString("base64");
  // Matching bytes, only key order differs: not a mismatch.
  const reordered = {
    ...same,
    accepts: [{ maxTimeoutSeconds: 60, payTo: same.accepts[0].payTo, amount: "30000", asset: same.accepts[0].asset, network: "eip155:84532", scheme: "exact" }],
  };
  assert.equal(extractChallenge({ header, body: JSON.stringify(reordered) }).accepts[0].payTo, same.accepts[0].payTo);

  // Same shape, one field swapped: the case a swapped-payee attack produces.
  const swapped = { ...same, accepts: [{ ...same.accepts[0], payTo: "0x2222222222222222222222222222222222222222" }] };
  assert.throws(
    () => extractChallenge({ header, body: JSON.stringify(swapped) }),
    (e) => e instanceof InspectError && e.code === "challenge_mismatch",
  );

  // Prose or a stub next to a valid header is normal for HTML 402s: keep the header.
  assert.equal(extractChallenge({ header, body: "Payment required" }).accepts.length, 1);
  assert.equal(extractChallenge({ header, body: '{"error":"Payment required"}' }).accepts.length, 1);

  // Same accepts; the body just omits the wrapper resource (echoes the header
  // terms next to its own error prose). That is not a contradiction — and it
  // is what mainstream 402 sellers send.
  const bodyNoResource = JSON.stringify({
    x402Version: 2,
    accepts: same.accepts,
    error: "Payment Required",
  });
  assert.equal(extractChallenge({ header, body: bodyNoResource }).accepts[0].payTo, same.accepts[0].payTo);

  // Same terms in the v1 dialect the header echoes as v2 is not a contradiction
  // either — real sellers announce the demand in both dialects (a v1 body
  // beside a v2 header, sharing amount/asset/payTo/chain spelling differences).
  const v1Mirror = {
    x402Version: 1,
    error: "Payment Required",
    accepts: [{
      scheme: "exact",
      network: "base-sepolia",
      maxAmountRequired: "30000",
      resource: "https://example.com/paid",
      payTo: same.accepts[0].payTo,
      maxTimeoutSeconds: 60,
      asset: same.accepts[0].asset,
    }],
  };
  assert.equal(extractChallenge({ header, body: JSON.stringify(v1Mirror) }).accepts[0].payTo, same.accepts[0].payTo);

  // A v1 mirror with its payee swapped is still a contradiction.
  const v1Swapped = JSON.parse(JSON.stringify(v1Mirror));
  v1Swapped.accepts[0].payTo = "0x2222222222222222222222222222222222222222";
  assert.throws(
    () => extractChallenge({ header, body: JSON.stringify(v1Swapped) }),
    (e) => e instanceof InspectError && e.code === "challenge_mismatch",
  );

  // Same accepts; the wrapper resource differs from the claim side. Still not
  // a contradiction: accepts are the contract.
  const bodyOtherResource = JSON.stringify({ x402Version: 2, resource: "https://other.example/x", accepts: same.accepts });
  assert.equal(extractChallenge({ header, body: bodyOtherResource }).accepts[0].network, "eip155:84532");
});

test("acceptToPayment maps the accept fields and keeps the resource", () => {
  const payment = acceptToPayment(challenge().accepts[0], "https://example.com/paid");
  assert.equal(payment.network, "eip155:84532");
  assert.equal(payment.amount, "30000");
  assert.equal(payment.resource, "https://example.com/paid");
});

test("summarizeAccept prices canonical USDC and leaves unknown tokens unpriced", () => {
  const clean = summarizeAccept(challenge().accepts[0], "https://example.com/paid");
  assert.equal(clean.priceUsd, 0.03);
  const odd = summarizeAccept({ ...challenge().accepts[0], asset: "0xdead000000000000000000000000000000000000" }, null);
  assert.equal(odd.priceUsd, null);
});

test("inspectPaymentChallenge passes a clean challenge bound to the inspected URL", async () => {
  const result = await inspectPaymentChallenge({ challenge: challenge(), targetUrl: "https://example.com/paid" });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.sign_allowed, true);
  assert.equal(result.challenge.accepts[0].priceUsd, 0.03);
  assert.ok(result.receipt?.signature, "an inspection must carry a receipt");
});

test("without a target URL the resource cannot be bound, so the verdict is CAUTION", async () => {
  const result = await inspectPaymentChallenge({ challenge: challenge() });
  assert.equal(result.verdict, "CAUTION");
  assert.ok(result.reasons.some((r) => r.code === "resource_identity_unverified"));
});

test("a challenge naming a different host raises resource_host_mismatch", async () => {
  const result = await inspectPaymentChallenge({ challenge: challenge(), targetUrl: "https://other.example/paid" });
  assert.equal(result.verdict, "CAUTION");
  assert.ok(result.reasons.some((r) => r.code === "resource_host_mismatch"));
});

test("two payees on the same network raise multiple_payees", async () => {
  const two = challenge();
  two.accepts.push({ ...two.accepts[0], payTo: "0x2222222222222222222222222222222222222222" });
  const result = await inspectPaymentChallenge({ challenge: two, targetUrl: "https://example.com/paid" });
  assert.ok(result.reasons.some((r) => r.code === "multiple_payees"));
});

test("a multi-rail challenge pays one address per rail and is not flagged", async () => {
  const multi = challenge();
  multi.accepts.push({
    ...multi.accepts[0],
    network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
    payTo: "BdcsYodhwWUhLTuL5FJ3m8D4u4wVy8KMw7vAvPVucAbJ",
  });
  const result = await inspectPaymentChallenge({ challenge: multi, targetUrl: "https://example.com/paid" });
  assert.equal(result.reasons.some((r) => r.code === "multiple_payees"), false);
  assert.equal(result.options.length, 2);
});

test("the v2 resource object is read as a URL", async () => {
  const v2 = challenge({ resource: { url: "https://example.com/paid", mimeType: "application/json" } });
  assert.equal(resourceUrlOf(v2), "https://example.com/paid");
  const result = await inspectPaymentChallenge({ challenge: v2, targetUrl: "https://example.com/paid" });
  assert.equal(result.verdict, "PASS");
  assert.equal(result.challenge.resource, "https://example.com/paid");
});

test("a challenge with no options is refused", async () => {
  await assert.rejects(
    () => inspectPaymentChallenge({ challenge: { accepts: [] } }),
    (e) => e.code === "no_accepts",
  );
});

test("inspectUrl fetches once, reads the header, and flags a non-402 answer", async () => {
  const header = Buffer.from(JSON.stringify(challenge())).toString("base64");
  const ok = await inspectUrl("https://example.com/paid", {
    fetchImpl: async () => ({ status: 402, headers: { "payment-required": header }, body: "" }),
  });
  assert.equal(ok.status, 402);
  assert.equal(ok.verdict, "PASS");

  const odd = await inspectUrl("https://example.com/page", {
    fetchImpl: async () => ({ status: 200, headers: { "payment-required": header }, body: "" }),
  });
  assert.equal(odd.verdict, "CAUTION");
  assert.ok(odd.reasons.some((r) => r.code === "not_402"));
});

test("discovery: declared metadata is passed through, not dropped", () => {
  const withMeta = {
    x402Version: 2,
    resource: "https://example.com/paid",
    accepts: [{ scheme: "exact", network: "eip155:84532", asset: USDC_BASE_SEPOLIA, amount: "30000", payTo: "0x1111111111111111111111111111111111111111", maxTimeoutSeconds: 60 }],
    extensions: {
      bazaar: {
        info: {
          input: { type: "http", method: "POST", bodyType: "json", body: { q: "x" } },
          output: { type: "json", example: { ok: true } },
        },
        schema: { type: "object" },
      },
    },
  };
  const r = inspectPaymentChallenge({ challenge: withMeta, targetUrl: "https://example.com/paid" });
  return Promise.resolve(r).then((res) => {
    assert.ok(res.challenge.extensions, "extensions must survive into the reported challenge");
    assert.equal(res.discovery.declared, true);
    assert.equal(res.discovery.bazaar.method, "POST");
    assert.equal(res.discovery.bazaar.hasInputSchema, true);
    assert.equal(res.discovery.bazaar.hasOutputExample, true);
    assert.ok(!res.reasons.some((x) => x.code === "discovery_incomplete"));
  });
});

test("discovery: metadata too thin to construct a call is a caution, named", () => {
  const thin = {
    x402Version: 2,
    resource: "https://example.com/paid",
    accepts: [{ scheme: "exact", network: "eip155:84532", asset: USDC_BASE_SEPOLIA, amount: "30000", payTo: "0x1111111111111111111111111111111111111111", maxTimeoutSeconds: 60 }],
    extensions: { bazaar: { info: { input: { type: "http", method: "GET" } } } },
  };
  return Promise.resolve(inspectPaymentChallenge({ challenge: thin, targetUrl: "https://example.com/paid" })).then((res) => {
    assert.equal(res.discovery.declared, true);
    assert.equal(res.discovery.bazaar.hasOutputExample, false);
    const reason = res.reasons.find((x) => x.code === "discovery_incomplete");
    assert.ok(reason, "an endpoint that is findable but not callable must be flagged");
    assert.equal(reason.severity, "caution");
  });
});

test("discovery: no extensions means no claim either way", () => {
  const none = {
    x402Version: 2,
    resource: "https://example.com/paid",
    accepts: [{ scheme: "exact", network: "eip155:84532", asset: USDC_BASE_SEPOLIA, amount: "30000", payTo: "0x1111111111111111111111111111111111111111", maxTimeoutSeconds: 60 }],
  };
  return Promise.resolve(inspectPaymentChallenge({ challenge: none, targetUrl: "https://example.com/paid" })).then((res) => {
    assert.equal(res.discovery.declared, false);
    assert.equal(res.challenge.extensions, null);
    assert.ok(!res.reasons.some((x) => x.code === "discovery_incomplete"), "absence of metadata is not a defect");
  });
});

test("discovery: summarizer tolerates junk instead of throwing", () => {
  for (const junk of [undefined, null, "x", [], { bazaar: null }, { bazaar: "nope" }, { bazaar: 7 }]) {
    const d = summarizeDiscovery(junk);
    assert.equal(d.declared, false, `absent or malformed metadata must not count as declared: ${JSON.stringify(junk)}`);
  }
  // Declared but unusable is reported as declared-and-thin, not as absent: the
  // endpoint really does publish a bazaar block, and an agent really cannot use it.
  const thin = summarizeDiscovery({ bazaar: { info: 7 } });
  assert.equal(thin.declared, true);
  assert.equal(thin.bazaar.hasInputSchema, false);
  assert.equal(thin.bazaar.hasOutputExample, false);
});

test("a 402 with no challenge in header or body is tagged body_no_challenge", async () => {
  // This is the countable finding: the endpoint demands payment but gives an
  // agent nothing to pay against. It stays a 422 invalid_challenge for the
  // caller, and carries the tag the /usage counter reads.
  await assert.rejects(
    () => inspectUrl("https://example.com/paid", {
      fetchImpl: async () => ({ status: 402, headers: {}, body: "<html>pay me</html>" }),
    }),
    (e) => {
      assert.ok(e instanceof InspectError);
      assert.equal(e.code, "invalid_challenge");
      assert.equal(e.outcome, "body_no_challenge");
      return true;
    },
  );

  // A 200 with a broken body is not the same finding and must not be counted.
  await assert.rejects(
    () => inspectUrl("https://example.com/free", {
      fetchImpl: async () => ({ status: 200, headers: {}, body: "not json" }),
    }),
    (e) => {
      assert.equal(e.code, "invalid_challenge");
      assert.equal(e.outcome, undefined);
      return true;
    },
  );
});

test("a payment option that must not be paid is never hidden behind a good first one", async () => {
  const good = challenge().accepts[0];
  const bad = { ...good, payTo: "0x0000000000000000000000000000000000000000", asset: "nonsense" };
  const alone = await inspectPaymentChallenge({ challenge: challenge({ accepts: [bad] }) });
  assert.equal(alone.verdict, "BLOCK", "the second option is really bad");
  const both = await inspectPaymentChallenge({ challenge: challenge({ accepts: [good, bad] }) });
  assert.notEqual(both.verdict, "PASS");
  assert.ok(both.reasons.some((r) => r.code === "other_option_blocked" && /option 2 of 2/.test(r.message)));
  const many = await inspectPaymentChallenge({ challenge: challenge({ accepts: Array(5).fill(good) }) });
  assert.ok(many.reasons.some((r) => r.code === "options_not_checked"));
});

test("a bad or unchecked payment option is named by its content, not its place in the list", async () => {
  const good = challenge().accepts[0];
  const bad = { ...good, payTo: "0x0000000000000000000000000000000000000000", asset: "nonsense" };
  const named = async (accepts, code) => (await inspectPaymentChallenge({ challenge: challenge({ accepts }) })).reasons.find((r) => r.code === code);
  // Recomputed here from the published rule, without the service's own helper.
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const digest = (v) => `sha256:${createHash("sha256").update(JSON.stringify(sorted(v))).digest("hex")}`;

  const second = await named([good, bad], "other_option_blocked");
  const third = await named([good, { ...good, amount: "7" }, bad], "other_option_blocked");
  assert.equal(second.option, digest(bad));
  assert.equal(third.option, second.option, "moving it does not rename it");
  const shuffled = Object.fromEntries(Object.entries(bad).reverse());
  assert.equal(optionDigest(shuffled), second.option, "key order does not matter");
  assert.notEqual(optionDigest({ ...bad, amount: "1" }), second.option, "any change does");

  const extra = [5, 6].map((n) => ({ ...good, amount: String(n) }));
  const rest = await named([good, good, good, good, ...extra], "options_not_checked");
  assert.deepEqual([...rest.options], extra.map(digest));
  const whole = await inspectPaymentChallenge({ challenge: challenge({ accepts: [good, bad] }) });
  assert.deepEqual(whole.options.map((o) => o.digest), [digest(good), digest(bad)]);

  let deep = {}; for (let i = 0; i < 50000; i++) deep = { a: deep };
  assert.equal(optionDigest(deep), null, "a hostile entry gets no name and does not crash");
});

test("the digest follows RFC 8785, says so beside every digest, and counts what was skipped", async () => {
  const sha = (text) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
  // The RFC's own published example, sections 3.2.2 and 3.2.3.
  const sample = JSON.parse(String.raw`{"numbers":[333333333.33333329,1E30,4.50,2e-3,0.000000000000000000000000001],"string":"\u20ac$\u000F\u000aA'\u0042\u0022\u005c\\\"\/","literals":[null,true,false]}`);
  assert.equal(optionDigest(sample), sha(String.raw`{"literals":[null,true,false],"numbers":[333333333.3333333,1e+30,4.5,0.002,1e-27],"string":"€$\u000f\nA'B\"\\\\\"/"}`));
  assert.equal(optionDigest(JSON.parse(String.raw`{"\ufb33":1,"\ud83d\ude00":2,"\r":3}`)), sha('{"\\r":3,"\u{1F600}":2,"\uFB33":1}'), "keys sort by UTF-16 unit");
  for (const text of [String.raw`{"a":"\ud800"}`, String.raw`{"a":[{"\udc00":1}]}`, '{"a":1e400}']) assert.equal(optionDigest(JSON.parse(text)), null, text);

  const good = challenge().accepts[0];
  const bad = { ...good, payTo: "0x0000000000000000000000000000000000000000", asset: "nonsense" };
  const extra = Array.from({ length: 40 }, (_, i) => ({ ...good, amount: String(i + 5) }));
  const result = await inspectPaymentChallenge({ challenge: challenge({ accepts: [good, bad, good, good, ...extra] }) });
  const blocked = result.reasons.find((r) => r.code === "other_option_blocked");
  const skipped = result.reasons.find((r) => r.code === "options_not_checked");
  for (const row of [...result.options, blocked, skipped]) assert.deepEqual([row.digest_alg, row.canonical], ["sha256", "rfc8785"]);
  assert.deepEqual([skipped.options.length, skipped.options_not_checked_total], [32, 40]);
});

test("an option that cannot be named says so, and every named option says which list it came from", async () => {
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  const digest = (v) => `sha256:${createHash("sha256").update(JSON.stringify(sorted(v))).digest("hex")}`;
  const good = challenge().accepts[0];
  const bad = { ...good, payTo: "0x0000000000000000000000000000000000000000", asset: "nonsense" };
  const nameless = { ...bad, note: "\ud800" }; // RFC 8785 cannot represent this
  const inspect = (accepts) => inspectPaymentChallenge({ challenge: challenge({ accepts }) });
  const find = (result, code) => result.reasons.find((r) => r.code === code);

  const named = await inspect([good, bad]);
  const set = digest([good, bad]);
  assert.deepEqual([named.challenge.accepts_digest, named.challenge.accepts_digest_status], [set, "named"]);
  assert.deepEqual([named.challenge.digest_alg, named.challenge.canonical], ["sha256", "rfc8785"]);
  const blocked = find(named, "other_option_blocked");
  assert.deepEqual([blocked.option, blocked.option_status, blocked.accepts_digest], [digest(bad), "named", set]);
  assert.deepEqual(named.options.map((o) => o.digest_status), ["named", "named"]);
  assert.notEqual((await inspect([bad, good])).challenge.accepts_digest, set, "a list in another order is another list");
  assert.equal((await inspect([bad, good])).options[0].digest, digest(bad), "while each option keeps its name");

  const result = await inspect([good, nameless]);
  const unnamed = find(result, "other_option_blocked");
  assert.deepEqual([unnamed.option, unnamed.option_status], [null, "unnameable"]);
  assert.match(unnamed.message, /option 2 of 2 must not be paid/);
  assert.match(unnamed.message, /cannot be named by a digest/);
  assert.equal(result.verdict, "CAUTION", "the warning itself is unchanged");
  assert.deepEqual([unnamed.accepts_digest, unnamed.accepts_digest_status], [null, "unnameable"]);
  assert.equal(result.options[1].digest_status, "unnameable");

  // Nameless entries are counted over every skipped option, not only the listed ones.
  const long = await inspect([good, good, good, good, ...Array(35).fill(good), nameless, nameless]);
  const skipped = find(long, "options_not_checked");
  assert.deepEqual([skipped.options.length, skipped.options_not_checked_total, skipped.options_unnameable_total], [32, 37, 2]);
  const clean = find(await inspect(Array(5).fill(good)), "options_not_checked");
  assert.deepEqual([clean.options_unnameable_total, clean.accepts_digest], [0, digest(Array(5).fill(good))]);

  // The list is named as served, so an entry that is not an option still counts.
  assert.equal((await inspect([good, null, bad])).challenge.accepts_digest, digest([good, null, bad]));
});
