// readAuthorization: paid, cancelled, expired or still possible, from the token
// contract and its own events. Offline: the chain is a small fake.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { readAuthorization, AUTHORIZATION_USED, AUTHORIZATION_CANCELED } from "../src/evm-payment.mjs";

const PAYER = "0xAAaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const NONCE = "0x" + "bb".repeat(32);
const TX = "0x" + "77".repeat(32);
const HEAD = 1_000_000;
const NOW = 2_000_000_000;
// Base today: five blocks a second. Older blocks took 2 s each.
const FAST = 400_000;
const timeOf = (n) => Math.floor(HEAD - n <= FAST ? NOW - (HEAD - n) * 0.2 : NOW - FAST * 0.2 - (HEAD - n - FAST) * 2);

function chain({ spent = true, event = null, at = HEAD - 400, limit = Infinity, logsDown = false } = {}) {
  const asked = [];
  return {
    asked,
    blocksRead: 0,
    async getBlock({ blockNumber } = {}) { this.blocksRead += 1; const n = Number(blockNumber ?? HEAD); return { number: BigInt(n), timestamp: BigInt(timeOf(n)) }; },
    readContract: async () => spent,
    request: async ({ params: [f] }) => {
      const [from, to] = [Number(f.fromBlock), Number(f.toBlock)];
      if (logsDown || to - from + 1 > limit) throw new Error("refused");
      asked.push([from, to]);
      return event && at >= from && at <= to
        ? [{ topics: [event, f.topics[1], f.topics[2]], transactionHash: TX, blockNumber: `0x${at.toString(16)}` }] : [];
    },
  };
}
const payment = (extra = {}) => ({ token: "0x" + "cc".repeat(20), payer: PAYER, nonce: NONCE, validBefore: timeOf(HEAD - 50), ...extra });

test("used is paid, with its transaction; cancelled is not paid", async () => {
  const paid = await readAuthorization(chain({ event: AUTHORIZATION_USED }), payment());
  assert.equal(paid.status, "paid"); assert.equal(paid.transaction, TX); assert.equal(paid.blockNumber, HEAD);
  assert.equal((await readAuthorization(chain({ event: AUTHORIZATION_CANCELED }), payment())).status, "cancelled");
  const fresh = chain({ event: AUTHORIZATION_CANCELED, at: HEAD - 20 });
  const held = await readAuthorization(fresh, payment());
  assert.equal(held.status, "pending", "cancelled 4 seconds ago: a reorganisation could undo it");
  assert.equal(held.cancellation, TX, "and it names the cancellation");
});

test("unused: possible until the block time reaches validBefore, then never", async () => {
  assert.equal((await readAuthorization(chain({ spent: false }), payment({ validBefore: NOW + 1 }))).status, "pending");
  assert.equal((await readAuthorization(chain({ spent: false }), payment({ validBefore: NOW }))).status, "expired");
  assert.equal((await readAuthorization(chain({ spent: false }), payment({ validBefore: null }))).status, "pending");
});

test("a node that serves only 200 blocks at a time still finds it", async () => {
  const c = chain({ event: AUTHORIZATION_USED, limit: 200 });
  assert.equal((await readAuthorization(c, payment())).status, "paid");
  assert.ok(c.asked.every(([from, to]) => to - from < 200));
  assert.ok(c.asked.every(([from], i) => i === 0 || from === c.asked[i - 1][1] + 1), "no gap between ranges");
});

test("the main node refuses event searches: the second one is asked", async () => {
  const second = chain({ event: AUTHORIZATION_CANCELED });
  const r = await readAuthorization(chain({ logsDown: true }), payment(), { logReaders: [second] });
  assert.equal(r.status, "cancelled");
});

test("spent, but no event can be read or found: an error, never a guess", async () => {
  await assert.rejects(readAuthorization(chain({ logsDown: true }), payment()), /could not be read/);
  await assert.rejects(readAuthorization(chain({ event: null }), payment()), /no event says/);
});

test("a payment from days ago is found from its own deadline", async () => {
  for (const at of [HEAD - 200_000, HEAD - FAST, HEAD - 900_000]) {
    const c = chain({ event: AUTHORIZATION_USED, at });
    const r = await readAuthorization(c, payment({ validBefore: timeOf(at) + 60 }));
    assert.equal(r.status, "paid");
    assert.ok(c.blocksRead < 20, `read ${c.blocksRead} blocks to find the start`);
  }
});

test("a recovery database from before the already-paid notice opens, keeps its rows and takes new ones", async () => {
  const dir = mkdtempSync(join(tmpdir(), "verify402-old-db-"));
  const path = join(dir, "recovery.sqlite");
  const old = new DatabaseSync(path);
  old.exec("CREATE TABLE recovery_tombstone (key TEXT PRIMARY KEY, response_hash TEXT NOT NULL, settled_at INTEGER NOT NULL, expired_at INTEGER NOT NULL)");
  old.exec("INSERT INTO recovery_tombstone VALUES ('old', 'h', 1, 2)");
  old.close();
  const store = await import("../src/recovery-store.mjs");
  try {
    assert.equal(store.initRecoveryStore(path).ok, true);
    assert.equal(store.tombstoneSet("new", { responseHash: "n", settledAt: 3, expiredAt: 4, reason: "replays_used", settlement: { transaction: TX } }), true);
    const { tombstones } = store.loadRecoveryFromDb();
    assert.deepEqual(tombstones.get("old"), { responseHash: "h", settledAt: 1, expiredAt: 2 });
    assert.equal(tombstones.get("new").settlement.transaction, TX);
    store.closeRecoveryStore();
    // Going back to the previous server version: its own statements still work.
    const back = new DatabaseSync(path);
    back.prepare("INSERT INTO recovery_tombstone (key, response_hash, settled_at, expired_at) VALUES (?, ?, ?, ?)").run("back", "b", 5, 6);
    assert.equal(back.prepare("SELECT key, response_hash, settled_at, expired_at FROM recovery_tombstone").all().length, 3);
    back.close();
  } finally {
    store.closeRecoveryStore();
    rmSync(dir, { recursive: true, force: true });
  }
});
