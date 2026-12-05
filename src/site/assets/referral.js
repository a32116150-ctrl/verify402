// /referral: connect a wallet, show its referral link and reward numbers.
const box = document.getElementById("rf-me");
const $ = (k) => box?.querySelector(`[data-rf="${k}"]`);

async function load(address) {
  if (!address) return;
  try {
    const r = await fetch(`/token/rewards/${address}`, { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (!j?.ok) return;
    const link = `${location.origin}/r/${j.code}`;
    localStorage.setItem("v402.myref", j.code);
    $("link").textContent = link.replace(/^https?:\/\//, "");
    $("code").textContent = j.code;
    $("credits").textContent = j.credits;
    $("friends").textContent = j.friends;
    $("paid").textContent = j.paid;
    $("until").textContent = j.untilFree === 1 ? "1 report" : `${j.untilFree} reports`;
    $("wallet").textContent = address;
    $("x").href = `https://x.com/intent/post?text=${encodeURIComponent("Check any token before you trade it: free verdict and safety score on verify402")}&url=${encodeURIComponent(link)}`;
    $("copy").onclick = async (e) => {
      try { await navigator.clipboard.writeText(link); } catch { prompt("Copy your link", link); return; }
      const b = e.currentTarget, was = b.textContent;
      b.textContent = "Link copied";
      setTimeout(() => { b.textContent = was; }, 1500);
    };
    $("out").hidden = true;
    $("in").hidden = false;
  } catch {}
}

if (box) {
  $("connect")?.addEventListener("click", async () => {
    const w = await (window.v402Wallet?.connect() ?? Promise.resolve(null)).catch(() => null);
    if (w?.address) load(w.address);
  });
  // Already connected on an earlier page, or connected from the masthead button.
  window.addEventListener("v402:wallet", (e) => { if (e.detail?.address) load(e.detail.address); });
  const saved = localStorage.getItem("v402.wallet");
  if (saved) load(saved);
}
