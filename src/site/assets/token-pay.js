// /token/pay: one full token report, paid with the visitor's own browser wallet.
//
// The visitor signs ONE USDC transfer authorization (EIP-3009, the x402
// "exact" scheme) for the exact price, to our payout wallet, on Base. No token
// approval, no gas: the x402 facilitator submits it, and only after the report
// is ready (a failed check answers >= 400, so nothing is settled).
// No libraries: the wallet's own eth_signTypedData_v4 does the signing. The
// wallet itself is chosen and connected by /assets/wallet.js (masthead).

// The report page reuses the live numbers and the chart: it carries #tk-live instead.
const box = document.getElementById("tk-pay-box") || document.getElementById("tk-live");
const btn = document.getElementById("tk-pay");
const out = document.getElementById("tk-status");
const steps = document.getElementById("pay-steps");
const price = btn?.dataset.price || "";
const networkName = box?.dataset.network || "Base";
let label = btn ? btn.textContent : "";

const say = (text, state = "") => { out.textContent = text; out.dataset.state = state; };
const step = (n) => steps?.querySelectorAll("li").forEach((li) => {
  const k = Number(li.dataset.step);
  li.classList.toggle("on", k === n);
  li.classList.toggle("done", k < n);
});
const b64encode = (s) => btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(""));
const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const usdc = (raw) => (Number(BigInt(raw)) / 1e6).toFixed(2);
const hex = (bytes) => "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

// Already connected from the menu: the button only needs to say "Pay".
// The wallet for the payment option picked (each option has its own wallet).
const railWallet = (d) => (rail === "svm" ? d?.solana : d?.evm) ?? null;
window.addEventListener("v402:wallet", (e) => {
  if (!btn) return;
  const mine = railWallet(e.detail);
  if (!mine) showRewards(null); // disconnected: nothing of the old wallet stays on screen
  if (rail === "other") return;
  // A free report waiting keeps its own label (set by showRewards).
  if (rewards?.credits > 0 && mine) return step(2);
  label = `Unlock the full report · ${price}`;
  if (!btn.disabled) btn.textContent = label;
  step(mine ? 2 : 1);
});

// ── live market numbers ────────────────────────────────────────────────────
// Token prices move by the second: refresh every 5 s while the page is
// visible, flash a number green or red when it moves, and say how fresh it is.
// Same formats as the server (src/tokencheck.mjs money/price).
const money = (n) => {
  if (n == null || !Number.isFinite(n)) return "?";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (n >= 1e3) return `$${(n / 1e3).toFixed(1)}k`;
  return `$${n.toFixed(n < 10 ? 2 : 0)}`;
};
const priceText = (n) => {
  if (n == null || !Number.isFinite(n)) return "?";
  if (n >= 1) return `$${n.toLocaleString("en-US", { maximumFractionDigits: 4 })}`;
  const digits = Math.max(2, -Math.floor(Math.log10(n)) + 2);
  return `$${n.toFixed(Math.min(digits, 12))}`;
};
const change = (n, span) => {
  if (n == null || !Number.isFinite(n)) return null;
  const s = document.createElement("span");
  const a = Math.abs(n), flat = a < 0.005;
  s.className = flat ? "chg" : n > 0 ? "chg up" : "chg down";
  s.textContent = `${flat ? "" : n > 0 ? "+" : "−"}${flat ? "0.00" : a < 1 ? a.toFixed(2) : a.toFixed(1)}% ${span}`;
  return s;
};
const facts = document.getElementById("live-facts");
const liveLine = document.getElementById("live-line");
if (facts && box) {
  const field = (k) => facts.querySelector(`[data-live="${k}"]`);
  const status = liveLine?.querySelector('[data-live="status"]');
  let last = { price: null, liquidity: null, mcap: null };
  let freshAt = Date.now();
  let failures = 0;
  const set = (k, value, text) => {
    const el = field(k);
    if (!el || text === el.textContent) return;
    el.textContent = text;
    if (last[k] != null && value != null && value !== last[k]) {
      el.classList.remove("up", "down");
      void el.offsetWidth; // restart the flash
      el.classList.add(value > last[k] ? "up" : "down");
      setTimeout(() => el.classList.remove("up", "down"), 1600);
    }
    last[k] = value;
  };
  const refresh = async () => {
    if (document.hidden) return;
    try {
      const r = await fetch(`/token/preview/${box.dataset.chain}/${box.dataset.address}`, { cache: "no-store" });
      const p = r.ok ? (await r.json()).preview : null;
      if (!p) throw new Error("no data");
      if (last.price == null) last = { price: p.priceUsd, liquidity: p.liquidityUsd, mcap: p.mcapUsd };
      set("price", p.priceUsd, priceText(p.priceUsd));
      set("liquidity", p.liquidityUsd, money(p.liquidityUsd));
      set("mcap", p.mcapUsd, money(p.mcapUsd));
      for (const [k, span] of [["change5m", "5m"], ["change1h", "1h"]]) {
        const slot = field(k);
        if (slot) slot.replaceChildren(...[change(p[k], span)].filter(Boolean));
      }
      window.dispatchEvent(new CustomEvent("v402:price", { detail: p }));
      freshAt = Date.now();
      failures = 0;
      liveLine?.classList.remove("stale");
    } catch {
      failures += 1;
      if (failures >= 2) liveLine?.classList.add("stale");
    }
  };
  const tick = () => {
    if (!status) return;
    const s = Math.round((Date.now() - freshAt) / 1000);
    status.textContent = liveLine.classList.contains("stale")
      ? `Price paused, last updated ${s}s ago. Retrying…`
      : `Live price · updated ${s < 2 ? "just now" : `${s}s ago`}`;
  };
  setInterval(refresh, 5000);
  setInterval(tick, 1000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) refresh(); });
  // the page itself may have been served from a cache a moment ago
  last = { price: null, liquidity: null, mcap: null };
  refresh();
}

// ── our own price chart ────────────────────────────────────────────────────
// Candles from /token/candles (refetched every minute and on range change);
// between fetches the live 5-second price moves the last candle, so the chart
// is as fresh as the numbers. Plain SVG, drawn here, in the site's colours.
const chartBox = document.getElementById("pay-chart");
if (chartBox && box) {
  const UP = "#4fd17a", DOWN = "#ff7a6b";
  const el = (k) => chartBox.querySelector(`[data-chart="${k}"]`);
  const plot = el("plot"), hoverOut = el("hover"), statusOut = el("status"), priceOut = el("price"), changeOut = el("change");
  const LABEL = { "1h": "1-minute candles", "6h": "5-minute candles", "24h": "15-minute candles", "7d": "4-hour candles" };
  const SPAN = { "1h": "1H", "6h": "6H", "24h": "24H", "7d": "7D" };
  let range = chartBox.querySelector('[data-range][aria-pressed="true"]')?.dataset.range || "1h", data = null, hoverAt = null, lastPrice = null;

  const clock = (t) => {
    const d = new Date(t * 1000);
    return range === "7d"
      ? d.toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + " " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
  };
  const showChange = () => {
    const k = data?.candles;
    if (!k?.length) return;
    const pct = ((k[k.length - 1][4] - k[0][1]) / k[0][1]) * 100;
    changeOut.textContent = `${pct > 0 ? "+" : ""}${pct.toFixed(1)}% ${SPAN[range]}`;
    changeOut.className = `pc-chg ${pct > 0 ? "up" : pct < 0 ? "down" : ""}`;
  };

  const draw = () => {
    const k = data?.candles;
    if (!k?.length) return;
    const W = plot.clientWidth, H = plot.clientHeight;
    const L = 8, R = 88, T = 12, B = 24, w = W - L - R, h = H - T - B;
    // Scale to the candle bodies, letting wicks extend the range by at most
    // half the body range: one bad print (a $1.25 wick on a stablecoin) must
    // not flatten the real price line. Longer wicks are clipped at the edge.
    const bLo = Math.min(...k.map((c) => Math.min(c[1], c[4]))), bHi = Math.max(...k.map((c) => Math.max(c[1], c[4])));
    const span = bHi - bLo || bHi * 0.002;
    let lo = Math.max(Math.min(...k.map((c) => c[3])), bLo - span * 0.5), hi = Math.min(Math.max(...k.map((c) => c[2])), bHi + span * 0.5);
    if (hi === lo) { hi *= 1.01; lo *= 0.99; }
    const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
    const y = (v) => T + (1 - Math.max(0, Math.min(1, (v - lo) / (hi - lo)))) * h;
    const slot = w / k.length, body = Math.max(1, Math.min(14, slot * 0.66));
    const x = (i) => L + slot * i + slot / 2;
    let s = "";
    for (let g = 0; g <= 4; g++) {
      const v = lo + ((hi - lo) * g) / 4, yy = y(v).toFixed(1);
      s += `<line x1="${L}" x2="${L + w}" y1="${yy}" y2="${yy}" stroke="rgba(239,239,236,.08)"/>`;
      s += `<text x="${L + w + 8}" y="${(+yy + 4).toFixed(1)}" fill="rgba(239,239,236,.5)" font-size="11">${priceText(v)}</text>`;
    }
    const every = Math.max(1, Math.round(k.length / 5));
    for (let i = 0; i < k.length; i += every) {
      s += `<text x="${x(i).toFixed(1)}" y="${H - 6}" fill="rgba(239,239,236,.5)" font-size="11" text-anchor="middle">${clock(k[i][0])}</text>`;
    }
    k.forEach(([, o, hgh, low, c], i) => {
      const col = c >= o ? UP : DOWN, cx = x(i).toFixed(1);
      s += `<line x1="${cx}" x2="${cx}" y1="${y(hgh).toFixed(1)}" y2="${y(low).toFixed(1)}" stroke="${col}" stroke-width="1"/>`;
      const top = y(Math.max(o, c)), ht = Math.max(1, Math.abs(y(o) - y(c)));
      s += `<rect x="${(x(i) - body / 2).toFixed(1)}" y="${top.toFixed(1)}" width="${body.toFixed(1)}" height="${ht.toFixed(1)}" fill="${col}"/>`;
    });
    const last = k[k.length - 1], ly = y(last[4]).toFixed(1), lc = last[4] >= last[1] ? UP : DOWN;
    s += `<line x1="${L}" x2="${L + w}" y1="${ly}" y2="${ly}" stroke="${lc}" stroke-dasharray="3 4" opacity=".7"/>`;
    s += `<rect x="${L + w + 2}" y="${(+ly - 10).toFixed(1)}" width="${R - 12}" height="20" fill="${lc}"/>`;
    s += `<text x="${L + w + 8}" y="${(+ly + 4).toFixed(1)}" fill="#11110f" font-size="11" font-weight="700">${priceText(last[4])}</text>`;
    if (hoverAt != null && k[hoverAt]) {
      const hx = x(hoverAt).toFixed(1);
      s += `<line x1="${hx}" x2="${hx}" y1="${T}" y2="${T + h}" stroke="rgba(239,239,236,.35)" stroke-dasharray="2 3"/>`;
    }
    plot.innerHTML = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" font-family="Inter, system-ui, sans-serif">${s}</svg>`;
    plot.dataset.slot = String(slot);
    plot.dataset.left = String(L);
  };

  const readout = () => {
    const c = data?.candles?.[hoverAt];
    hoverOut.textContent = c ? `${clock(c[0])}  O ${priceText(c[1])}  H ${priceText(c[2])}  L ${priceText(c[3])}  C ${priceText(c[4])}  Vol ${money(c[5])}` : "";
  };
  plot.addEventListener("mousemove", (e) => {
    if (!data?.candles?.length) return;
    const r = plot.getBoundingClientRect();
    const i = Math.floor((e.clientX - r.left - Number(plot.dataset.left)) / Number(plot.dataset.slot));
    const next = Math.min(data.candles.length - 1, Math.max(0, i));
    if (next !== hoverAt) { hoverAt = next; draw(); readout(); }
  });
  plot.addEventListener("mouseleave", () => { hoverAt = null; draw(); readout(); });

  const load = async () => {
    try {
      const r = await fetch(`/token/candles/${box.dataset.chain}/${chartBox.dataset.pool}?range=${range}`, { cache: "no-store" });
      const chart = r.ok ? (await r.json()).chart : null;
      if (!chart?.candles?.length) throw new Error("none");
      data = chart;
      if (lastPrice != null) live(lastPrice);
      statusOut.textContent = `Live · ${LABEL[range]}`;
      draw(); showChange();
    } catch {
      if (!data) plot.innerHTML = '<p class="pc-wait">No price history for this token yet.</p>';
    }
  };
  // The 5-second live price moves the last candle, or opens a new one.
  const live = (p) => {
    lastPrice = p;
    const k = data?.candles;
    if (!k?.length || !(p > 0)) return;
    const t = Math.floor(Date.now() / 1000 / data.step) * data.step;
    const last = k[k.length - 1];
    if (t > last[0]) { k.push([t, last[4], Math.max(last[4], p), Math.min(last[4], p), p, 0]); k.shift(); }
    else { last[4] = p; last[2] = Math.max(last[2], p); last[3] = Math.min(last[3], p); }
    draw(); showChange();
  };
  window.addEventListener("v402:price", (e) => {
    const p = e.detail?.priceUsd;
    if (!(p > 0)) return;
    if (lastPrice != null && p !== lastPrice) {
      if (priceOut) { priceOut.classList.remove("up", "down"); void priceOut.offsetWidth;
      priceOut.classList.add(p > lastPrice ? "up" : "down"); }
      setTimeout(() => priceOut?.classList.remove("up", "down"), 1600);
    }
    if (priceOut) priceOut.textContent = priceText(p);
    live(p);
  });
  chartBox.querySelectorAll("[data-range]").forEach((b) => b.addEventListener("click", () => {
    range = b.dataset.range;
    chartBox.querySelectorAll("[data-range]").forEach((o) => o.setAttribute("aria-pressed", String(o === b)));
    hoverAt = null; data = null;
    plot.innerHTML = '<p class="pc-wait">Loading the chart…</p>';
    load();
  }));
  new ResizeObserver(() => draw()).observe(plot);
  setInterval(() => { if (!document.hidden) load(); }, 60_000);
  load();
}

const BASE_CHAINS = {
  8453: { chainName: "Base", rpcUrls: ["https://mainnet.base.org"], blockExplorerUrls: ["https://basescan.org"] },
  84532: { chainName: "Base Sepolia", rpcUrls: ["https://sepolia.base.org"], blockExplorerUrls: ["https://sepolia.basescan.org"] },
};

class Plain extends Error {}
async function useChain(eth, chainId) {
  const want = "0x" + chainId.toString(16);
  if ((await eth.request({ method: "eth_chainId" })) === want) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
  } catch (e) {
    if (e?.code === 4001) throw e;
    if (e?.code === 4902 && BASE_CHAINS[chainId]) {
      try {
        await eth.request({
          method: "wallet_addEthereumChain",
          params: [{ chainId: want, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, ...BASE_CHAINS[chainId] }],
        });
        return;
      } catch (e2) { if (e2?.code === 4001) throw e2; }
    }
    throw new Plain(chainId === 8453
      ? "Your wallet could not switch to the Base network. Open your wallet, select Base, then press Pay again. You were not charged."
      : `Your wallet does not support ${networkName}. This is a test copy of the site: use MetaMask for test payments. On the real site the payment uses Base, which Phantom, MetaMask, Coinbase Wallet and Rabby all support. You were not charged.`);
  }
  if ((await eth.request({ method: "eth_chainId" })) !== want) throw new Plain(`Please select the ${networkName} network in your wallet, then press Pay again. You were not charged.`);
}

async function finish(res) {
  let j = null;
  try { j = await res.json(); } catch {}
  if (res.ok && j?.url) {
    step(3);
    if (j.rewards?.code) localStorage.setItem("v402.myref", j.rewards.code);
    say(j.rewards?.credits > 0 ? "Paid. You also earned a free report for next time. Opening your report…" : "Paid. Opening your report…", "good");
    window.location.assign(j.url);
    return true;
  }
  if (res.status === 402) {
    let why = "";
    try { why = JSON.parse(b64decode(res.headers.get("payment-required") || "")).error || ""; } catch {}
    const plain = /insufficient_balance/.test(why)
      ? `this wallet does not have enough USDC on ${networkName}`
      : /expired|valid_before|valid_after/.test(why)
        ? "the signature expired"
        : /signature/.test(why)
          ? "the wallet's signature was not accepted"
          : "it was refused";
    say(`The payment did not go through: ${plain}. You were not charged.`, "bad");
  } else if (res.status === 400) {
    say(`We could not check this token: ${j?.message || "the address looks wrong"}. You were not charged.`, "bad");
  } else if (res.status === 429) {
    say("Too many checks at once. Wait a minute and try again. You were not charged.", "bad");
  } else {
    say("The token checker is busy right now. You were not charged. Please try again in a minute.", "bad");
  }
  return false;
}

// ── rewards: every 5th report free, a free report per friend who buys ──────
const rewardBox = document.getElementById("tk-reward");
let rewards = null;
let shownFor = null; // the wallet whose rewards are on screen
async function getRewards(address) {
  try {
    const r = await fetch(`/token/rewards/${address}`, { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (j?.ok) { localStorage.setItem("v402.myref", j.code); return j; }
  } catch {}
  return null;
}
function showRewards(r) {
  rewards = r;
  if (!rewardBox) return;
  if (!r) { rewardBox.hidden = true; rewardBox.replaceChildren(); rewardBox.classList.remove("has"); return; }
  rewardBox.hidden = false;
  rewardBox.replaceChildren();
  const p = (html) => { const el = document.createElement("p"); el.innerHTML = html; rewardBox.append(el); };
  if (r.credits > 0) {
    rewardBox.classList.add("has");
    p(`<b>You have ${r.credits} free report${r.credits === 1 ? "" : "s"}.</b> This one is free: press the button and sign a message. No payment.`);
    if (btn) { btn.textContent = "Use a free report"; label = btn.textContent; }
  } else {
    rewardBox.classList.remove("has");
    if (btn && !btn.disabled) { label = `Unlock the full report · ${price}`; btn.textContent = label; }
    const dots = document.createElement("div");
    dots.className = "dots";
    for (let i = 0; i < r.perFree; i++) { const d = document.createElement("i"); if (i < r.paidTowardNext) d.className = "on"; dots.append(d); }
    const f = document.createElement("i"); f.className = "free"; dots.append(f);
    p(`<b>${r.untilFree === 1 ? "Your next report after this one is free." : `${r.untilFree} more and your next report is free.`}</b>`);
    rewardBox.append(dots);
  }
  p(`<a href="/referral">Invite friends: a free report each time one buys</a>`);
}
if (rewardBox && box) {
  // The rewards shown follow the network picked (each wallet has its own count).
  const pick = (box.dataset.rail === "svm" || localStorage.getItem("v402.rail") === "svm") && box.dataset.svmTo ? "v402.solwallet" : "v402.wallet";
  const saved = localStorage.getItem(pick);
  if (saved) { shownFor = saved; getRewards(saved).then((r) => { if (shownFor === saved) showRewards(r); }); }
  window.addEventListener("v402:wallet", (e) => {
    const mine = railWallet(e.detail);
    if (mine && mine !== shownFor) { shownFor = mine; getRewards(mine).then((r) => { if (shownFor === mine) showRewards(r); }); }
    if (!mine) shownFor = null;
  });
}

// "Have a referral code?": for a friend who opened the link on another device.
const refBox = document.getElementById("tk-ref");
if (refBox) {
  const input = refBox.querySelector("input");
  const msg = refBox.querySelector("[data-ref-msg]");
  const tell = (text, tone = "") => { msg.textContent = text; msg.className = `tp-ref-msg ${tone}`; };
  const have = localStorage.getItem("v402.ref");
  if (have) { input.value = have; tell(`Code ${have} applied. Your friend gets a free report when you buy.`, "good"); }
  refBox.querySelector("[data-ref-form]").addEventListener("submit", async (e) => {
    e.preventDefault();
    // Accept the code alone or a whole link (vex402.online/r/<code> or ?ref=<code>).
    const raw = input.value.trim().toLowerCase();
    const code = (raw.match(/(?:\/r\/|[?&]ref=)([a-z0-9]{8})/) || raw.match(/^([a-z0-9]{8})$/) || [])[1];
    if (!code) return tell("A referral code is 8 letters and numbers, like eftp538d.", "bad");
    if (code === localStorage.getItem("v402.myref")) return tell("That is your own code. It works when friends use it.", "bad");
    tell("Checking the code…");
    const ok = await fetch(`/token/referral/${code}`, { cache: "no-store" }).then((r) => r.json()).then((j) => j.valid).catch(() => null);
    if (ok === null) return tell("Could not check the code right now. Try again in a moment.", "bad");
    if (!ok) return tell("We could not find that code. Check it with your friend.", "bad");
    localStorage.setItem("v402.ref", code);
    input.value = code;
    tell(`Code ${code} applied. Your friend gets a free report when you buy.`, "good");
  });
}

async function useFree(eth, from) {
  say("You have a free report. Your wallet will ask you to sign a short message: it is not a payment and costs nothing.");
  const c = await fetch(`/token/rewards/${from}/claim/${box.dataset.chain}/${box.dataset.address}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  if (!c?.ok) throw new Plain("The free report could not be prepared. Nothing was used or charged.");
  const signature = await eth.request({ method: "personal_sign", params: [hex(new TextEncoder().encode(c.message)), from] });
  step(3);
  say("Signed. Checking the token, this takes about 10 seconds…");
  const res = await fetch("/token/report/free", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chain: box.dataset.chain, address: box.dataset.address, wallet: from, exp: c.exp, signature }),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok && j.url) {
    say("Free report ready. Opening it…", "good");
    window.location.assign(j.url);
    return;
  }
  say(`${j.message || "The free report could not be used."} Nothing was charged.`, "bad");
}

// ── Solana: pay with Phantom, Solflare, Backpack (Wallet Standard) ─────────
// The server prepares the USDC transfer (official x402 code, version 0
// transaction, network fee paid by the facilitator); the wallet signs it here.
const solWallets = [];
const addSol = (...ws) => { for (const w of ws) if (w?.features?.["solana:signTransaction"] && w.features["standard:connect"] && !solWallets.includes(w)) solWallets.push(w); return () => {}; };
window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail({ register: addSol }); } catch {} });
try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register: addSol } })); } catch {}

let rail = box?.dataset.rail || "evm";
try { const saved = localStorage.getItem("v402.rail"); if (["svm", "evm", "other"].includes(saved)) rail = box?.dataset.svmTo ? saved : "evm"; } catch {}
function showRail() {
  if (!box?.dataset.svmTo) return;
  box.dataset.rail = rail;
  for (const b of box.querySelectorAll("[data-pick-rail]")) b.setAttribute("aria-pressed", String(b.dataset.pickRail === rail));
  const otherBox = document.getElementById("tk-other");
  if (otherBox) otherBox.hidden = rail !== "other";
  const coinEl = box.querySelector("[data-rail-coin]"), stepEl = box.querySelector("[data-rail-step]");
  if (coinEl) coinEl.textContent = rail === "other" ? "In a dollar stablecoin" : "USDC";
  if (stepEl) stepEl.dataset.sign ??= stepEl.textContent;
  if (stepEl) stepEl.textContent = rail === "other" ? `Send the exact amount shown` : stepEl.dataset.sign;
  if (rail === "other") { otherSetup(); for (const el of box.querySelectorAll("[data-rail-name]")) el.textContent = "the chain you pick"; otherLabel(); return; }
  if (btn && !btn.disabled && !(rewards?.credits > 0)) { label = `Unlock the full report · ${price}`; btn.textContent = label; }
  for (const el of box.querySelectorAll("[data-rail-name]")) el.textContent = rail === "svm" ? box.dataset.svmName : networkName;
  const to = box.querySelector("[data-rail-to]");
  if (to) {
    const addr = rail === "svm" ? box.dataset.svmTo : box.dataset.evmTo;
    to.textContent = `${addr.slice(0, 6)}…${addr.slice(-4)}`;
    to.href = rail === "svm" ? box.dataset.svmLink : box.dataset.evmLink;
  }
}
// ── Other coin or chain: send an exact amount, the site finds it on chain ──
const other = document.getElementById("tk-other");
const ov = (k) => other?.querySelector(`[data-other="${k}"]`);
let payOpts = null, quote = null, polling = null;
const quoteKey = () => `v402.quote.${box?.dataset.chain}:${box?.dataset.address}`;
function otherLabel() {
  if (!btn) return;
  label = quote ? "I have sent it · check now" : "Get payment details";
  if (!btn.disabled) btn.textContent = label;
}
async function otherSetup() {
  if (!other || payOpts) return;
  payOpts = await fetch("/pay/options").then((r) => r.json()).then((j) => j.chains).catch(() => []);
  const chainSel = ov("chain"), coinSel = ov("coin");
  chainSel.replaceChildren(...payOpts.map((c) => new Option(c.name, c.chain)));
  const fillCoins = () => {
    const c = payOpts.find((x) => x.chain === chainSel.value);
    coinSel.replaceChildren(...(c?.coins ?? []).map((k) => new Option(`${k.symbol} · ${k.name}`, k.symbol)));
  };
  chainSel.value = localStorage.getItem("v402.other.chain") || "ethereum";
  if (!chainSel.value) chainSel.selectedIndex = 0;
  fillCoins();
  const coin0 = localStorage.getItem("v402.other.coin");
  if (coin0 && [...coinSel.options].some((o) => o.value === coin0)) coinSel.value = coin0;
  const reset = () => { quote = null; localStorage.removeItem(quoteKey()); ov("pay").hidden = true; clearInterval(polling); otherLabel(); };
  chainSel.addEventListener("change", () => { localStorage.setItem("v402.other.chain", chainSel.value); fillCoins(); reset(); });
  coinSel.addEventListener("change", () => { localStorage.setItem("v402.other.coin", coinSel.value); reset(); });
  other.querySelectorAll("[data-other-copy]").forEach((b) => b.addEventListener("click", async () => {
    const v = b.dataset.otherCopy === "amount" ? quote?.amount : quote?.payTo;
    try { await navigator.clipboard.writeText(v); b.textContent = "Copied"; setTimeout(() => { b.textContent = "Copy"; }, 1400); } catch { prompt("Copy", v); }
  }));
  ov("send").addEventListener("click", () => sendOther().catch((e) => otherSay(e instanceof Plain ? e.message : e?.code === 4001 ? "You cancelled in your wallet. Nothing was sent." : `The wallet said: ${e?.message || e}`, "bad")));
  ov("txform").addEventListener("submit", async (e) => {
    e.preventDefault();
    const tx = other.querySelector("#tk-other-tx").value.trim();
    if (tx && quote) await checkOther(tx);
  });
  // A payment request made earlier for this token (page reloaded): carry on with it.
  const saved = localStorage.getItem(quoteKey());
  if (saved) {
    const v = await fetch(`/pay/quote/${saved}`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    if (v && ["open", "paid"].includes(v.status)) { chainSel.value = v.chain; fillCoins(); coinSel.value = v.coin; showQuote(v); }
    else localStorage.removeItem(quoteKey());
  }
}
const otherSay = (text, tone = "") => { const w = ov("wait"); if (w) { w.textContent = text; w.className = `tp-other-wait ${tone}`; } };
function showQuote(v) {
  quote = v;
  localStorage.setItem(quoteKey(), v.id);
  ov("pay").hidden = false;
  ov("amount").textContent = `${v.amount} ${v.coin}`;
  ov("to").textContent = v.payTo;
  ov("note").textContent = `On ${v.chainName} only. The network fee is paid by you, in ${v.networkFee.replace(/^paid by the sender, in /, "")}. Send within 30 minutes.`;
  ov("send").hidden = !(v.chainId && window.v402Wallet);
  drawPayQr(v);
  otherSay("Waiting for your payment…");
  otherLabel();
  clearInterval(polling);
  polling = setInterval(() => checkOther(), 6000);
}
// Scan to pay. Solana: a Solana Pay link (Phantom, Solflare and Backpack fill in
// the coin and the exact amount). EVM: an EIP-681 token-transfer link (MetaMask,
// Trust Wallet, Coinbase Wallet...). Some wallets ignore the amount in the link:
// the note asks the buyer to check it.
function payUri(v) {
  if (!v.chainId) {
    return `solana:${v.payTo}?amount=${v.amount}&spl-token=${v.coinAddress}&label=verify402&message=${encodeURIComponent("verify402 token report")}`;
  }
  return `ethereum:${v.coinAddress}@${v.chainId}/transfer?address=${v.payTo}&uint256=${v.amountRaw}`;
}
function drawPayQr(v) {
  const boxEl = ov("qrbox");
  if (!boxEl || typeof window.qrcode !== "function") return;
  try {
    const uri = payUri(v);
    const q = window.qrcode(0, "M");
    q.addData(uri);
    q.make();
    ov("qr").innerHTML = q.createSvgTag({ scalable: true, margin: 0 });
    ov("qrlink").href = uri;
    ov("qrnote").textContent = v.chainId
      ? `Before you confirm, check your wallet shows ${v.amount} ${v.coin} on ${v.chainName}. If it shows no amount, type it exactly.`
      : `Your wallet fills in ${v.amount} ${v.coin}. Check it before you confirm.`;
    boxEl.hidden = false;
  } catch { boxEl.hidden = true; }
}

async function checkOther(tx = null) {
  if (!quote) return;
  const v = await (tx
    ? fetch(`/pay/quote/${quote.id}/tx`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tx }) })
    : fetch(`/pay/quote/${quote.id}`, { cache: "no-store" })).then((r) => r.json()).catch(() => null);
  if (!v) return;
  if (v.status === "paid") { clearInterval(polling); otherSay("Payment received. Opening your report…", "good"); return redeemOther(); }
  if (v.status === "used") { clearInterval(polling); localStorage.removeItem(quoteKey()); otherSay("This payment was already used for a report.", "bad"); return; }
  if (v.status === "expired") { clearInterval(polling); localStorage.removeItem(quoteKey()); quote = null; ov("pay").hidden = true; otherLabel(); say("That payment request expired. Press the button for a new one. If you sent money, keep the transaction ID and contact us.", "bad"); return; }
  otherSay(v.message || `Waiting for your payment… (checked ${new Date().toLocaleTimeString()})`, v.message && !/Seen/.test(v.message) ? "bad" : "");
}
async function redeemOther() {
  step(3);
  say("Payment received. Checking the token, this takes about 10 seconds…");
  const ref = localStorage.getItem("v402.ref");
  const res = await fetch("/token/report", {
    method: "POST",
    headers: { "content-type": "application/json", "X-Payment-Quote": quote.id },
    body: JSON.stringify({ chain: box.dataset.chain, address: box.dataset.address, ...(ref ? { ref } : {}) }),
  });
  if (res.ok) localStorage.removeItem(quoteKey());
  else if (res.status === 503 || res.status === 400) { say("Your payment is safe: the report could not be made right now. Press the button again in a minute to retry with the same payment.", "bad"); return; }
  await finish(res);
}
async function payOther() {
  if (quote) return checkOther();
  say("Getting your payment details…");
  const r = await fetch("/pay/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ product: "POST /token/report", chain: ov("chain").value, coin: ov("coin").value }) });
  const v = await r.json().catch(() => ({}));
  if (!r.ok) { say(v.message || "Payment details could not be made right now.", "bad"); return; }
  say("");
  step(2);
  showQuote(v);
}
async function sendOther() {
  const opt = payOpts.find((c) => c.chain === quote.chain);
  const w = await window.v402Wallet?.connect();
  if (!w) throw new Plain("No wallet connected. Nothing was sent.");
  const eth = w.provider, want = "0x" + opt.chainId.toString(16);
  if ((await eth.request({ method: "eth_chainId" })) !== want) {
    try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] }); }
    catch (e) {
      if (e?.code === 4001) throw e;
      await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: want, ...opt.addChain }] });
    }
  }
  const data = "0xa9059cbb" + quote.payTo.slice(2).toLowerCase().padStart(64, "0") + BigInt(quote.amountRaw).toString(16).padStart(64, "0");
  otherSay(`Check your wallet: it shows ${quote.amount} ${quote.coin} to verify402 on ${quote.chainName}.`);
  const hash = await eth.request({ method: "eth_sendTransaction", params: [{ from: w.address, to: quote.coinAddress, data }] });
  otherSay("Sent. Waiting for the network to confirm it…");
  await checkOther(hash);
}

box?.querySelectorAll("[data-pick-rail]").forEach((b) => b.addEventListener("click", () => {
  rail = b.dataset.pickRail;
  try { localStorage.setItem("v402.rail", rail); } catch {}
  // Rewards and the step follow the wallet of the option picked; another option's wallet never shows here.
  const mine = rail === "other" ? null : railWallet({ evm: localStorage.getItem("v402.wallet"), solana: localStorage.getItem("v402.solwallet") });
  shownFor = mine;
  showRewards(null); // never a moment with the other wallet's rewards or "free report" label
  if (mine) getRewards(mine).then((r) => { if (shownFor === mine) showRewards(r); });
  showRail();
  if (rail !== "other") step(mine ? 2 : 1);
}));
showRail();

const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));

function chooseSolWallet() {
  if (!solWallets.length) {
    throw new Plain("No Solana wallet found in this browser. Install Phantom or Solflare, or choose Base above. You were not charged.");
  }
  const last = localStorage.getItem("v402.solwallet.name");
  if (solWallets.length === 1) return Promise.resolve(solWallets[0]);
  const known = solWallets.find((w) => w.name === last);
  if (known) return Promise.resolve(known);
  return new Promise((resolve) => {
    say("Choose your Solana wallet:");
    const list = document.createElement("div");
    list.className = "tp-sol-pick";
    for (const w of solWallets) {
      const b = document.createElement("button");
      b.type = "button";
      if (w.icon) { const i = document.createElement("img"); i.src = w.icon; i.alt = ""; b.append(i); }
      b.append(w.name);
      b.addEventListener("click", () => { list.remove(); localStorage.setItem("v402.solwallet.name", w.name); resolve(w); });
      list.append(b);
    }
    out.after(list);
  });
}

async function connectSol() {
  const w = await chooseSolWallet();
  const { accounts } = await w.features["standard:connect"].connect();
  const account = accounts?.find((a) => !a.chains || a.chains.some((c) => c.startsWith("solana:"))) ?? accounts?.[0];
  if (!account) throw new Plain("The wallet did not share an account. Nothing was paid.");
  localStorage.setItem("v402.solwallet", account.address);
  window.v402Wallet?.setSolana(account.address, w); // the masthead shows it, and Disconnect ends it
  return { wallet: w, account, address: account.address };
}

async function useFreeSol(sol) {
  say("You have a free report. Your wallet will ask you to sign a short message: it is not a payment and costs nothing.");
  const c = await fetch(`/token/rewards/${sol.address}/claim/${box.dataset.chain}/${box.dataset.address}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  if (!c?.ok) throw new Plain("The free report could not be prepared. Nothing was used or charged.");
  const signer = sol.wallet.features["solana:signMessage"];
  if (!signer) throw new Plain("This wallet cannot sign messages. Choose Base above to use your free report with another wallet.");
  const [signed] = await signer.signMessage({ account: sol.account, message: new TextEncoder().encode(c.message) });
  step(3);
  say("Signed. Checking the token, this takes about 10 seconds…");
  const res = await fetch("/token/report/free", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chain: box.dataset.chain, address: box.dataset.address, wallet: sol.address, exp: c.exp, signature: toB64(signed.signature) }),
  });
  const j = await res.json().catch(() => ({}));
  if (res.ok && j.url) { say("Free report ready. Opening it…", "good"); window.location.assign(j.url); return; }
  say(`${j.message || "The free report could not be used."} Nothing was charged.`, "bad");
}

async function paySol(post, required) {
  const req = (required.accepts || []).find((a) => a.scheme === "exact" && String(a.network).startsWith("solana:"));
  if (!req) { say("Solana payment is not available right now. Choose Base above. You were not charged.", "bad"); return; }
  say("Choose and connect your Solana wallet…");
  const sol = await connectSol();
  const r0 = await getRewards(sol.address);
  showRewards(r0);
  step(2);
  if (r0?.credits > 0) return useFreeSol(sol);

  say("Preparing the payment…");
  const prep = await fetch("/token/solana/prepare", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ payer: sol.address, requirement: req }),
  }).then((r) => r.json()).catch(() => null);
  if (prep?.error === "insufficient_balance") {
    say(`This wallet has ${usdc(prep.balance)} USDC on Solana. You need ${usdc(req.amount)} USDC to pay. You were not charged.`, "bad");
    return;
  }
  if (!prep?.ok) { say(`${prep?.message || "The payment could not be prepared."} You were not charged.`, "bad"); return; }

  say(`Check your wallet: it shows a ${usdc(req.amount)} USDC transfer to verify402, with the network fee paid for you. Confirm it to continue.`);
  const chain = box.dataset.svmChain || "solana:mainnet";
  const [signed] = await sol.wallet.features["solana:signTransaction"].signTransaction({ account: sol.account, transaction: fromB64(prep.transaction), chain });

  say("Payment signed. Checking the token, this takes about 10 seconds…");
  const payment = {
    x402Version: required.x402Version ?? 2,
    resource: required.resource,
    accepted: req,
    payload: { transaction: toB64(signed.signedTransaction) },
    ...(required.extensions ? { extensions: required.extensions } : {}),
  };
  await finish(await post({ "PAYMENT-SIGNATURE": b64encode(JSON.stringify(payment)) }));
}

async function pay() {
  if (rail === "other") return payOther();
  const ref = localStorage.getItem("v402.ref");
  const body = JSON.stringify({ chain: box.dataset.chain, address: box.dataset.address, ...(ref ? { ref } : {}) });

  // A free report waiting in this wallet? Use it instead of paying.
  if (rail === "evm" && (rewards?.credits > 0 || localStorage.getItem("v402.wallet"))) {
    const w0 = await (window.v402Wallet?.connect() ?? Promise.resolve(null));
    if (w0) {
      const r0 = await getRewards(w0.address);
      showRewards(r0);
      if (r0?.credits > 0) { step(2); return useFree(w0.provider, w0.address); }
    }
  }
  const post = (headers = {}) => fetch("/token/report", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

  say("Getting the price…");
  const first = await post();
  if (first.status !== 402) { await finish(first); return; }
  const required = JSON.parse(b64decode(first.headers.get("payment-required")));
  if (rail === "svm") return paySol(post, required);
  const req = (required.accepts || []).find((a) => a.scheme === "exact" && String(a.network).startsWith("eip155:"));
  if (!req) { say("This payment option is not available right now. You were not charged.", "bad"); return; }
  const chainId = Number(req.network.split(":")[1]);

  say("Choose and connect your wallet…");
  const w = await (window.v402Wallet?.connect() ?? Promise.resolve(null));
  if (!w) { say("No wallet connected. Nothing was paid.", "bad"); return; }
  const { provider: eth, address: from } = w;
  step(2);
  await useChain(eth, chainId);

  const balance = BigInt(await eth.request({
    method: "eth_call",
    params: [{ to: req.asset, data: "0x70a08231" + from.slice(2).toLowerCase().padStart(64, "0") }, "latest"],
  }));
  if (balance < BigInt(req.amount)) {
    say(`This wallet has ${usdc(balance)} USDC on ${networkName}. You need ${usdc(req.amount)} USDC there to pay. You were not charged.`, "bad");
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from,
    to: req.payTo,
    value: String(req.amount),
    validAfter: "0",
    validBefore: String(now + (req.maxTimeoutSeconds || 300)),
    nonce: hex(crypto.getRandomValues(new Uint8Array(32))),
  };
  const typed = {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" }, { name: "version", type: "string" },
        { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
      ],
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    domain: { name: req.extra?.name, version: req.extra?.version, chainId, verifyingContract: req.asset },
    message: authorization,
  };

  say(`Check your wallet: it shows a ${usdc(req.amount)} USDC transfer to verify402. Confirm it to continue.`);
  const signature = await eth.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typed)] });

  say("Payment signed. Checking the token, this takes about 10 seconds…");
  const payment = {
    x402Version: required.x402Version ?? 2,
    resource: required.resource,
    accepted: req,
    payload: { authorization, signature },
    ...(required.extensions ? { extensions: required.extensions } : {}),
  };
  await finish(await post({ "PAYMENT-SIGNATURE": b64encode(JSON.stringify(payment)) }));
}

btn?.addEventListener("click", async () => {
  btn.disabled = true;
  btn.textContent = "Working…";
  try {
    await pay();
  } catch (e) {
    if (e instanceof Plain) say(e.message, "bad");
    else if (e?.code === 4001 || /reject|cancel|denied|declined/i.test(String(e?.message ?? ""))) say("You cancelled in your wallet. Nothing was paid.", "bad");
    else say(`Something went wrong in the wallet: ${e?.message || e}. You were not charged.`, "bad");
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});

// "Copy address" in the token bar.
document.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(b.dataset.copy);
    const was = b.textContent;
    b.textContent = "Copied";
    setTimeout(() => { b.textContent = was; }, 1400);
  } catch {}
}));

// ── free check: verdict, score and a mark per topic; the reasons are paid ──
const fv = document.getElementById("free-verdict");
if (fv) {
  const body = fv.querySelector('[data-fv="body"]');
  const VC = { TRUST: "#4fd17a", CAUTION: "#ffc44d", AVOID: "#ff7a6b" };
  const MARK = { ok: "✓", warn: "!", bad: "✗", unknown: "?" };
  const node = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const show = (v) => {
    const main = node("div", "fv-main");
    main.style.setProperty("--vc", VC[v.word] ?? VC.AVOID);
    const word = node("p", "fv-word"); word.append(node("i"), document.createTextNode(v.word));
    const score = node("div", "fv-score"); score.append(node("b", "", v.score ?? "?"), node("span", "", "Safety / 100"));
    main.append(word, score, node("p", "fv-sentence", v.sentence));
    const topics = node("ul", "fv-topics");
    for (const t of v.topics) {
      const li = node("li", `m-${t.state}`);
      li.append(node("span", "", MARK[t.state] ?? "?"), document.createTextNode(t.topic));
      topics.append(li);
    }
    const why = node("p", "fv-why");
    const lead = node("span");
    lead.append("Why? ", node("b", "", `${v.warnings} warning${v.warnings === 1 ? "" : "s"} and ${v.goodSigns} good sign${v.goodSigns === 1 ? "" : "s"}`), " with the reasons are in the full report.");
    const sym = fv.dataset.sym || "This token";
    const text = `${sym}: ${v.word} · safety ${v.score ?? "?"}/100. Checked free on verify402`;
    const x = node("a", "", "Post this verdict on X");
    const mine = localStorage.getItem("v402.myref");
    const page = location.origin + location.pathname + (mine && /^[a-z0-9]{8}$/.test(mine) ? `?ref=${mine}` : "");
    x.href = `https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(page)}`;
    x.target = "_blank"; x.rel = "noopener";
    why.append(lead, x);
    body.replaceChildren(main, topics, why);
  };
  const fail = (msg) => body.replaceChildren(node("p", "fv-err", msg));
  fetch(`/token/verdict/${fv.dataset.chain}/${fv.dataset.address}`, { cache: "no-store" })
    .then(async (r) => {
      const j = await r.json().catch(() => ({}));
      if (r.ok && j.ok) return show(j);
      fail(j.message || (r.status === 429 ? "Too many free checks from this connection. Try again in a minute." : "The free check could not run right now. The full report still works, and you only pay if it is ready."));
    })
    .catch(() => fail("The free check could not run right now. The full report still works, and you only pay if it is ready."));
}
