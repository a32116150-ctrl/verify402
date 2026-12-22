// A node that says "come back in ten minutes" must not hold a check that long.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { CHAINS } from "../src/config.mjs";

const node = async (reply) => { let calls = 0; const s = http.createServer(async (q, r) => { calls++; let t = ""; for await (const c of q) t += c; reply(r, JSON.parse(t)); }).listen(0, "127.0.0.1"); await new Promise((r) => s.once("listening", r)); s.unref(); return { url: `http://127.0.0.1:${s.address().port}`, calls: () => calls }; };
const good = (r, q) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: "0x7b" })); };
const busy = (wait, status = 429) => (r) => { r.writeHead(status, { "retry-after": wait }); r.end("{}"); };
delete process.env.TEST_OFFLINE;
const { clientFor } = await import("../src/measure.mjs");
const ids = Object.keys(CHAINS).map(Number); let next = 0;
async function ask(...nodes) { const id = ids[next++]; const c = CHAINS[id]; delete process.env[c.rpcEnv]; c.rpcDefault = nodes[0].url; c.rpcFallbacks = nodes.slice(1).map((n) => n.url); const t = Date.now(); const out = await clientFor(id).getBlockNumber().then(String, () => "error"); return { out, ms: Date.now() - t }; }

test("a throttled node is passed over at once for one that answers", async () => {
  const [a, b] = [await node(busy("600")), await node(good)]; const r = await ask(a, b);
  assert.equal(r.out, "123"); assert.ok(r.ms < 2_000, `${r.ms} ms`);
});

test("when every node is throttled the check fails within seconds, whatever wait they ask for", async () => {
  for (const wait of ["600", new Date(Date.now() + 3_600_000).toUTCString()]) { const r = await ask(await node(busy(wait)), await node(busy(wait, 503))); assert.equal(r.out, "error"); assert.ok(r.ms < 6_000, `${r.ms} ms`); }
});

test("one configured node: same limit, and a short wait is still respected", async () => {
  const r = await ask(await node(busy("600"))); assert.equal(r.out, "error"); assert.ok(r.ms < 6_000, `${r.ms} ms`);
  let first = true; const n = await node((res, q) => { if (first) { first = false; busy("1")(res); } else good(res, q); }); const ok = await ask(n); assert.equal(ok.out, "123"); assert.ok(ok.ms >= 900, `${ok.ms} ms`);
});
