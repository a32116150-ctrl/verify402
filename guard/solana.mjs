// Reads a signed Solana payment, with no dependency, and says whether it does
// exactly what was approved: these amounts, to these wallets, and nothing else.
// Anything it does not recognise is a refusal.
import { createHash } from "node:crypto";

const ABC = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
export function base58Bytes(text) {
  let n = 0n;
  for (const c of String(text)) { const i = ABC.indexOf(c); if (i < 0) return null; n = n * 58n + BigInt(i); }
  if (n >> 256n) return null;
  const out = Buffer.from(n.toString(16).padStart(64, "0"), "hex");
  // One spelling per address: leading "1"s are leading zero bytes.
  const zeros = out.findIndex((b) => b !== 0), ones = /^1*/.exec(text)[0].length;
  return (zeros === -1 ? 32 : zeros) === ones ? out : null;
}
const key = base58Bytes;
const TOKEN = key("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA = key("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const HARMLESS = [key("ComputeBudget111111111111111111111111111111"), key("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"), key("Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo")];

// The owner's USDC account. Every bump is tried instead of testing the curve:
// the token program can only ever have created the canonical one.
function isAccountOf(address, owner, mint) {
  for (let bump = 255; bump >= 0; bump--) {
    if (createHash("sha256").update(owner).update(TOKEN).update(mint).update(Buffer.from([bump])).update(ATA).update("ProgramDerivedAddress").digest().equals(address)) return true;
  }
  return false;
}

function reader(b) {
  let i = 0;
  const take = (n) => { if (i + n > b.length) throw new Error("the transaction is cut short"); i += n; return b.subarray(i - n, i); };
  const u8 = () => take(1)[0];
  const short = () => { let n = 0; for (let s = 0; s < 21; s += 7) { const x = u8(); n |= (x & 127) << s; if (x < 128) return n; } throw new Error("bad length"); };
  return { take, u8, short, left: () => b.length - i };
}

/** Accounts and instructions of a legacy, version 0 or version 1 transaction. */
export function readTransaction(base64) {
  const bytes = Buffer.from(String(base64), "base64");
  const r = reader(bytes);
  const ix = [];
  let keys, signers;
  if (bytes[0] === 0x81) { // version 1 (SIMD-0385): the signatures come last
    r.u8(); signers = r.u8(); r.take(2);
    const mask = r.take(4).readUInt32LE(); r.take(32);
    const count = r.u8(), addresses = r.u8();
    if (mask > 31) throw new Error("unknown transaction settings");
    keys = Array.from({ length: addresses }, () => r.take(32));
    r.take(4 * mask.toString(2).replaceAll("0", "").length);
    const heads = Array.from({ length: count }, () => ({ p: r.u8(), a: r.u8(), d: r.take(2).readUInt16LE() }));
    for (const h of heads) ix.push({ program: h.p, accounts: [...r.take(h.a)], data: r.take(h.d) });
    r.take(64 * signers);
  } else {
    r.take(64 * r.short());
    const first = r.u8();
    if (first >= 128) { if (first !== 128) throw new Error("unknown transaction version"); signers = r.u8(); } else signers = first;
    r.take(2);
    keys = Array.from({ length: r.short() }, () => r.take(32));
    r.take(32);
    for (let n = r.short(); n > 0; n--) ix.push({ program: r.u8(), accounts: [...r.take(r.short())], data: r.take(r.short()) });
    if (first === 128 && r.short() !== 0) throw new Error("it hides accounts in a lookup table");
  }
  if (r.left()) throw new Error("there are extra bytes at the end");
  const at = (n) => { if (!keys[n]) throw new Error("it names an account that is not there"); return keys[n]; };
  return { signers: keys.slice(0, signers), instructions: ix.map((x) => ({ program: at(x.program), accounts: x.accounts.map(at), data: x.data })) };
}

/** Returns null when the transaction pays exactly `legs`, else what is wrong. */
export function solanaMismatch(base64, mint, legs) {
  try {
    const { signers, instructions } = readTransaction(base64);
    const token = key(mint), open = legs.map((l) => ({ owner: key(l.payTo), amount: l.amount }));
    const owners = open.map((l) => l.owner);
    let payer = null;
    for (const { program, accounts, data } of instructions) {
      if (HARMLESS.some((p) => p.equals(program))) { if (accounts.length) return "an unexpected instruction"; continue; }
      if (program.equals(ATA)) { // may only open a receiver's USDC account, paid by the fee payer
        if (data.length !== 1 || data[0] !== 1 || !accounts[0]?.equals(signers[0]) || !accounts[3]?.equals(token) || !owners.some((o) => o.equals(accounts[2]) && isAccountOf(accounts[1], o, token))) return "an unexpected account creation";
        continue;
      }
      if (!program.equals(TOKEN)) return "an instruction to an unknown program";
      if (data.length !== 10 || data[0] !== 12 || data[9] !== 6 || accounts.length !== 4) return "a token instruction that is not a plain transfer";
      if (!accounts[1].equals(token)) return "the token";
      if (payer && !payer.equals(accounts[3])) return "the paying wallet";
      payer = accounts[3];
      const amount = data.readBigUInt64LE(1);
      const i = open.findIndex((l) => l.amount === amount && isAccountOf(accounts[2], l.owner, token));
      if (i < 0) return "the receiver or the amount";
      open.splice(i, 1);
    }
    return open.length ? "a missing transfer" : null;
  } catch (e) { return `a transaction that cannot be read (${e.message})`; }
}
