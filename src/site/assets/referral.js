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

// Solana wallets (Phantom, Solflare, Backpack) announce themselves through Wallet Standard.
const solWallets = [];
const addSol = (...ws) => { for (const w of ws) if (w?.features?.["standard:connect"] && w.chains?.some((c) => c.startsWith("solana:")) && !solWallets.includes(w)) solWallets.push(w); return () => {}; };
window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail({ register: addSol }); } catch {} });
try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register: addSol } })); } catch {}

if (box) {
  $("connect-sol")?.addEventListener("click", async () => {
    const last = localStorage.getItem("v402.solwallet.name");
    const w = solWallets.find((x) => x.name === last) ?? solWallets[0];
    if (!w) { $("sol-msg").textContent = "No Solana wallet found in this browser. Install Phantom or Solflare."; return; }
    try {
      const { accounts } = await w.features["standard:connect"].connect();
      const a = accounts?.[0]?.address;
      if (!a) return;
      localStorage.setItem("v402.solwallet", a);
      localStorage.setItem("v402.solwallet.name", w.name);
      window.v402Wallet?.setSolana(a, w); // the masthead shows it, and Disconnect ends it
      load(a);
    } catch { $("sol-msg").textContent = "The wallet did not connect. Nothing was shared."; }
  });
  $("connect")?.addEventListener("click", async () => {
    const w = await (window.v402Wallet?.connect() ?? Promise.resolve(null)).catch(() => null);
    if (w?.address) load(w.address);
  });
  // Already connected on an earlier page, or connected from the masthead button.
  window.addEventListener("v402:wallet", (e) => {
    if (e.detail?.address) return load(e.detail.address);
    // Disconnected: hide the old wallet's link and numbers.
    $("in").hidden = true;
    $("out").hidden = false;
  });
  const saved = localStorage.getItem("v402.wallet") || localStorage.getItem("v402.solwallet");
  if (saved) load(saved);
}
