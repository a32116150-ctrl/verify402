// A contract nobody could read must not be shown as "no owner controls found".
import test from "node:test";
import assert from "node:assert/strict";
import { reportSummary } from "../src/tokencheck-page.mjs";

const line = (evm) => reportSummary({ chain: "base", token: {}, market: {}, findings: [], verdict: { level: "caution" }, evm }).lines
  .find((l) => /owner controls/i.test(l.text));

test("contract not read: owner controls are 'not checked'", () => {
  assert.equal(line({ contractRead: false }).state, "unknown");
});
test("contract read, or an older engine that does not say: unchanged", () => {
  assert.equal(line({ contractRead: true }).state, "ok");
  assert.equal(line({}).state, "ok");
});
