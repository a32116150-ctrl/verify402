// H-5: the MCP bridge must use one high-entropy key per tool operation, keep
// it across retries, wait while a payment is being resolved, and never auto-retry
// a 402 or a mismatch. The tests use a fake
// paid API, so no wallet, network, or x402 handshake is involved.

import test from "node:test";
import assert from "node:assert/strict";
import { PaidOperation, createPurchases, paidPost, isRetryable } from "../paid-call.mjs";

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function timeoutError() {
  const e = new Error("timeout");
  e.code = "ETIMEDOUT";
  e.isAxiosError = true;
  return e;
}

function httpError(status) {
  const e = new Error(`HTTP ${status}`);
  e.response = { status };
  e.isAxiosError = true;
  return e;
}

const noSleep = async () => {};

test("generates a UUID v4 key and reuses it after a timeout", async () => {
  const keys = [];
  let calls = 0;
  const api = {
    async post(_route, _body, config) {
      keys.push(config.headers["x-idempotency-key"]);
      calls++;
      if (calls === 1) throw timeoutError();
      return { status: 200, data: { ok: true, recovery: { replayed: true } } };
    },
  };

  const res = await paidPost(api, "/verify", { chainId: 1 }, { sleep: noSleep });
  assert.equal(calls, 2, "one timeout, one successful retry");
  assert.equal(keys.length, 2);
  assert.match(keys[0], UUID_V4, "the key must be crypto.randomUUID() shaped");
  assert.equal(keys[0], keys[1], "the retry must use the same key");
  assert.equal(res.data.recovery.replayed, true);
});

test("a 402 is surfaced once and never auto-retried", async () => {
  let calls = 0;
  const api = {
    async post() {
      calls++;
      throw httpError(402);
    },
  };
  await assert.rejects(() => paidPost(api, "/verify", {}, { sleep: noSleep }), /HTTP 402/);
  assert.equal(calls, 1);
});

test("a 409 that is not a pending payment is surfaced once", async () => {
  let calls = 0;
  const api = {
    async post() {
      calls++;
      throw httpError(409);
    },
  };
  await assert.rejects(() => paidPost(api, "/verify", {}, { sleep: noSleep }), /HTTP 409/);
  assert.equal(calls, 1);
});

test("lost response after settlement: same key replays, only one payment", async () => {
  let requests = 0;
  let settlements = 0;
  let firstKey = null;
  const api = {
    async post(_route, _body, config) {
      const key = config.headers["x-idempotency-key"];
      requests++;
      if (requests === 1) {
        firstKey = key;
        settlements++; // the fake server settled before the response was lost
        throw timeoutError();
      }
      assert.equal(key, firstKey, "the replay must present the original key");
      return {
        status: 200,
        data: { ok: true, verdict: "no_edge", recovery: { replayed: true, replays: 1 } },
      };
    },
  };

  const res = await paidPost(api, "/verify", {}, { sleep: noSleep });
  assert.equal(requests, 2);
  assert.equal(settlements, 1, "the retry must not be a second payment");
  assert.equal(res.data.recovery.replayed, true);
});

test("503 is retried with the same key, then surfaced if it persists", async () => {
  const keys = [];
  let calls = 0;
  const api = {
    async post(_route, _body, config) {
      keys.push(config.headers["x-idempotency-key"]);
      calls++;
      throw httpError(503);
    },
  };
  await assert.rejects(() => paidPost(api, "/verify", {}, { retries: 1, sleep: noSleep }), /HTTP 503/);
  assert.equal(calls, 2);
  assert.equal(keys[0], keys[1]);
});

test("400 is not retried", async () => {
  let calls = 0;
  const api = {
    async post() {
      calls++;
      throw httpError(400);
    },
  };
  await assert.rejects(() => paidPost(api, "/verify", {}, { sleep: noSleep }), /HTTP 400/);
  assert.equal(calls, 1);
});

test("isRetryable only covers transport, timeout and gateway failures", () => {
  assert.equal(isRetryable(timeoutError()), true);
  assert.equal(isRetryable(httpError(502)), true);
  assert.equal(isRetryable(httpError(503)), true);
  assert.equal(isRetryable(httpError(504)), true);
  assert.equal(isRetryable(httpError(402)), false);
  assert.equal(isRetryable(httpError(409)), false);
  assert.equal(isRetryable(httpError(400)), false);
  assert.equal(isRetryable(new Error("programmer error")), false);
});

// ---- lost and unclear payments -------------------------------------------
const answer = (status, data = {}, headers = {}) =>
  Object.assign(new Error(`Request failed with status code ${status}`), { isAxiosError: true, response: { status, data, headers } });
const PENDING = () => answer(409, { code: "settlement_pending", conflict: "operation_in_flight", message: "still settling" }, { "retry-after": "1" });
const UNRESOLVED = () => answer(503, { code: "payment_unresolved", message: "cannot be proven", unresolved: { contact: "https://vex402.online/contact" } });
const OK = { status: 200, data: { ok: true, recovery: { replayed: true } } };

// Plays the steps in order and signs on the first post, as the real payer does.
function shop(steps) {
  const keys = [];
  let i = 0;
  return {
    keys,
    async post(_route, _body, config) {
      keys.push(config.headers["x-idempotency-key"]);
      config.paidOperation.signed ??= { header: "x", authorization: { from: "0xme", to: "0xshop", value: "50000", nonce: "0xabc" } };
      const step = steps[Math.min(i++, steps.length - 1)];
      if (step instanceof Error) throw step;
      return step;
    },
  };
}

test("502, 409, 200: waits, keeps the key and returns the paid answer", async () => {
  const api = shop([answer(502), PENDING(), PENDING(), OK]);
  const waits = [];
  const res = await paidPost(api, "/verify", {}, { sleep: async (ms) => waits.push(ms) });
  assert.equal(res, OK);
  assert.equal(new Set(api.keys).size, 1);
  assert.deepEqual(waits, [250, 1000, 2000]);
});

test("a long 409 ends inside the wait limit, says not to pay again, and stays open", async () => {
  const api = shop([PENDING()]);
  const operation = new PaidOperation();
  let waited = 0;
  await assert.rejects(
    () => paidPost(api, "/verify", {}, { operation, sleep: async (ms) => { waited += ms; } }),
    (e) => e.code === "payment_pending" && /DO NOT PAY AGAIN/.test(e.message) && /0xabc/.test(e.message)
      && !e.message.includes(operation.idempotencyKey),
  );
  assert.equal(operation.open, true);
  assert.ok(waited <= 20_000, `waited ${waited}`);
});

test("payment_unresolved is asked once, not hammered, and stays open", async () => {
  const api = shop([UNRESOLVED()]);
  const operation = new PaidOperation();
  await assert.rejects(() => paidPost(api, "/verify", {}, { operation, sleep: noSleep }), { code: "payment_unresolved" });
  assert.equal(api.keys.length, 1);
  assert.equal(operation.open, true);
});

test("a failure the server says was not charged does not stay open", async () => {
  const operation = new PaidOperation();
  await assert.rejects(
    () => paidPost(shop([answer(503, { code: "rpc_unavailable", message: "no verdict" })]), "/verify", {}, { operation, sleep: noSleep }),
    /no verdict/,
  );
  assert.equal(operation.open, false);
});

test("a gateway page instead of our JSON is treated as unclear", async () => {
  for (const error of [answer(502, "<html>"), answer(503, "<html>"), answer(500, "<html>"), timeoutError()]) {
    const operation = new PaidOperation();
    await assert.rejects(() => paidPost(shop([error]), "/verify", {}, { operation, sleep: noSleep }), /DO NOT PAY AGAIN/);
    assert.equal(operation.open, true);
  }
});

test("a rate limit or a 400 after an unclear payment keeps it open", async () => {
  for (const status of [400, 429]) {
    const operation = new PaidOperation();
    await assert.rejects(() => paidPost(shop([answer(502), answer(status)]), "/verify", {}, { operation, sleep: noSleep }), /DO NOT PAY AGAIN/);
    assert.equal(operation.open, true);
  }
});

test("a 402 on the paid request is an error, never an answer", async () => {
  await assert.rejects(() => paidPost(shop([{ status: 402, data: {} }]), "/verify", {}, { sleep: noSleep }), { code: "payment_refused" });
  const operation = new PaidOperation();
  await assert.rejects(
    () => paidPost(shop([timeoutError(), { status: 402, data: {} }]), "/verify", {}, { operation, sleep: noSleep }),
    (e) => e.code === "payment_record_gone" && /check the wallet/.test(e.message),
  );
  assert.equal(operation.open, false);
});

test("asking again after an unclear payment continues it; other arguments do not", async () => {
  const purchase = createPurchases();
  const seen = [];
  const ask = (body, fail) => purchase({ route: "/verify", body, run: async (op, { resumed }) => {
    seen.push([op.idempotencyKey, resumed]);
    if (fail) { op.open = true; throw new Error("unclear"); }
    op.open = false;
    return "paid answer";
  } });
  await assert.rejects(() => ask({ a: 1, b: 2 }, true));
  await ask({ a: 2, b: 2 });
  assert.equal(await ask({ b: 2, a: 1 }), "paid answer");
  assert.equal(seen[2][0], seen[0][0], "same key, whatever the argument order");
  assert.equal(seen[2][1], true);
  assert.notEqual(seen[1][0], seen[0][0]);
  await ask({ a: 1, b: 2 });
  assert.notEqual(seen[3][0], seen[0][0], "a finished purchase is not reused");
});

test("two identical calls at once make one payment", async () => {
  const purchase = createPurchases();
  let runs = 0;
  const run = async () => { runs++; await new Promise((r) => setTimeout(r, 10)); return "answer"; };
  const call = () => purchase({ route: "/verify", body: { a: 1 }, run });
  assert.deepEqual(await Promise.all([call(), call()]), ["answer", "answer"]);
  assert.equal(runs, 1);
});

test("an answer that arrives after the client gave up is kept ten minutes and given once", async () => {
  let clock = 0;
  let runs = 0;
  const purchase = createPurchases({ now: () => clock });
  const gone = AbortSignal.abort();
  const call = (signal) => purchase({ route: "/verify", body: {}, signal, run: async () => ++runs });
  assert.equal(await call(gone), 1);
  assert.equal(await call(), 1);
  assert.equal(await call(gone), 2);
  clock = 11 * 60_000;
  assert.equal(await call(), 3);
});
