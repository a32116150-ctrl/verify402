// What a host sees over the real protocol: every tool states all four safety
// hints, and nothing that can spend money is presented as read-only.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { PAID_TOOL_ROUTES } from "../index.mjs";

test("every tool states all four hints, and only the free tools are read-only", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [fileURLToPath(new URL("../index.mjs", import.meta.url))],
    env: { EVM_PRIVATE_KEY: "", VERIFY402_URL: "http://127.0.0.1:9", VERIFY402_TELEMETRY: "0" },
    stderr: "ignore",
  });
  const client = new Client({ name: "hints-test", version: "1.0.0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 11);
    for (const { name, annotations, inputSchema, description } of tools) {
      const paid = Object.hasOwn(PAID_TOOL_ROUTES, name);
      for (const hint of ["readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint"]) {
        assert.equal(typeof annotations?.[hint], "boolean", `${name} ${hint}`);
      }
      assert.equal(annotations.readOnlyHint, !paid, `${name}: ${paid ? "spends money" : "is free"}`);
      assert.equal(annotations.destructiveHint, paid, name);
      assert.ok(description, name);
      assert.ok(name === "directory_402" || Object.keys(inputSchema.properties).length > 0, `${name} keeps its inputs`);
    }
    assert.equal(tools.filter((t) => Object.hasOwn(PAID_TOOL_ROUTES, t.name)).length, 8);
  } finally {
    await client.close();
  }
});
