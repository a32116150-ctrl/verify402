"use strict";
const el = id => document.getElementById(id);
let example, interval, start, wallStart;

function clearQuote() {
  clearInterval(interval);
  example = null;
  el("comparison").hidden = el("route").hidden = true;
  el("amount").removeAttribute("title");
  el("block").removeAttribute("href");
  el("life").value = 0;
  el("block").textContent = el("amount").textContent = el("minimum").textContent = "—";
}

function tick() {
  if (!example) return false;
  const elapsed = Math.max(Date.now() - wallStart, performance.now() - start);
  const seconds = Math.ceil((example.remainingMs - elapsed) / 1000);
  if (seconds <= 0) {
    clearQuote();
    el("timer").textContent = "Quote expired";
    el("notice").textContent = "This quote expired. Get a fresh quote to check another swap.";
    el("refresh").hidden = false;
    return false;
  }
  el("life").value = seconds;
  el("timer").textContent = "Expires in " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
  return true;
}

function show(which) {
  if (!tick()) return;
  const { verdict, recipient } = example[which];
  const stop = verdict === "STOP";
  for (const id of ["original", "changed"]) el(id).setAttribute("aria-pressed", String(which === id));
  el("result").classList.toggle("stop", stop);
  el("verdict").textContent = verdict;
  el("expected").textContent = example.recipient;
  el("actual").textContent = recipient;
  el("actual-label").textContent = which === "changed" ? "Recipient in simulated copy" : "Recipient in unsigned swap";
  el("reason").textContent = stop
    ? "The amounts still match, but the WETH would go to a different address."
    : "The swap matches the quote. The WETH goes to the expected address.";
}

function weth(raw, places = 18) {
  const digits = raw.padStart(19, "0");
  return digits.slice(0, -18) + "." + digits.slice(-18).slice(0, places);
}

function addressLink(anchor, address) {
  anchor.textContent = address;
  anchor.href = "https://basescan.org/address/" + address;
}

function renderRoute() {
  const { paths, router, amount, minimum } = example;
  addressLink(el("router"), router);
  el("exact").textContent = weth(amount) + " WETH";
  el("floor").textContent = weth(minimum) + " WETH";
  el("paths").replaceChildren();
  el("pathCount").textContent = paths.length === 1 ? "1 path" : paths.length + " paths";
  if (!paths.length) el("paths").textContent = "No pool information returned.";
  paths.forEach((path, i) => {
    if (paths.length > 1) el("paths").append("Path " + (i + 1));
    const list = document.createElement("ol");
    for (const hop of path) {
      const row = document.createElement("li");
      row.textContent = [hop.dex, [hop.tokenIn, hop.tokenOut].filter(Boolean).join(" → ")].filter(Boolean).join(" · ");
      for (const id of new Set([hop.pool, hop.poolId])) {
        if (!id) continue;
        const code = document.createElement("code");
        if (id.length === 42) {
          const link = document.createElement("a");
          addressLink(link, id);
          code.append(link);
        } else code.textContent = "Pool ID " + id;
        row.append(code);
      }
      list.append(row);
    }
    el("paths").append(list);
  });
}

async function load() {
  clearQuote();
  el("refresh").hidden = true;
  el("notice").textContent = "Waiting for the unsigned swap from LCX…";
  el("timer").textContent = "Requesting quote…";
  start = performance.now();
  wallStart = Date.now();
  try {
    const response = await fetch("/lcx/example", { cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw Error();
    example = await response.json();
    el("block").textContent = example.blockNumber.toLocaleString("en-US") + " ↗";
    el("block").href = "https://basescan.org/block/" + example.blockNumber;
    el("amount").textContent = weth(example.amount, 8);
    el("amount").title = weth(example.amount);
    el("minimum").textContent = weth(example.minimum);
    renderRoute();
    el("notice").textContent = "";
    if (!tick()) return;
    el("comparison").hidden = el("route").hidden = false;
    show("original");
    interval = setInterval(tick, 250);
  } catch {
    clearQuote();
    el("timer").textContent = "Quote unavailable";
    el("notice").textContent = "We couldn’t verify a fresh swap. Try again in 30 seconds.";
    el("refresh").hidden = false;
  }
}

el("refresh").onclick = load;
el("original").onclick = () => show("original");
el("changed").onclick = () => show("changed");
document.addEventListener("visibilitychange", tick);
window.addEventListener("pageshow", tick);
function openExample() {
  if (location.hash === "#developers") el("developers").open = true;
}
window.addEventListener("hashchange", openExample);
openExample();
el("copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(el("snippet").textContent);
    el("copy").textContent = "Copied";
  } catch {
    window.getSelection().selectAllChildren(el("snippet"));
    el("copy").textContent = "Code selected · copy manually";
  }
};
load();
