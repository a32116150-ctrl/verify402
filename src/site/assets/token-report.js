// Token report: share card (drawn here, 1200×630, in the brand style) and the
// share buttons: copy link, post on X, download the image, native share sheet.
const box = document.getElementById("rp-share");
const canvas = document.getElementById("rp-card");

const COLORS = { TRUST: "#4fd17a", CAUTION: "#ffc44d", AVOID: "#ff7a6b" };
const INK = "#10110d", PAPER = "#efefec", MUTED = "rgba(239,239,236,.6)", LIME = "#c9f24d";
const MARK = { ok: ["✓", "#4fd17a"], warn: ["!", "#ffc44d"], bad: ["✗", "#ff7a6b"], unknown: ["?", "rgba(239,239,236,.5)"] };

function fit(ctx, text, max) {
  if (ctx.measureText(text).width <= max) return text;
  let t = text;
  while (t.length > 4 && ctx.measureText(`${t}…`).width > max) t = t.slice(0, -1);
  return `${t.trimEnd()}…`;
}

function wrap(ctx, text, max, lines) {
  const words = text.split(" ");
  const out = [];
  let cur = "";
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > max && cur) { out.push(cur); cur = w; } else cur = next;
  }
  if (cur) out.push(cur);
  if (out.length > lines) { out.length = lines; out[lines - 1] = fit(ctx, `${out[lines - 1]}…`, max); }
  return out;
}

async function draw() {
  if (!canvas) return;
  try { await document.fonts.ready; } catch {}
  const d = canvas.dataset;
  const ctx = canvas.getContext("2d");
  const W = 1200, H = 630, P = 64;
  const vc = COLORS[d.word] ?? COLORS.AVOID;
  ctx.fillStyle = INK; ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = vc; ctx.fillRect(0, 0, 10, H);
  const display = (w, s) => `${w} ${s}px Archivo, "Archivo", Inter, system-ui, sans-serif`;
  const sans = (w, s) => `${w} ${s}px Inter, system-ui, sans-serif`;

  // logo, top-left
  ctx.textBaseline = "alphabetic";
  ctx.font = display(800, 34);
  ctx.fillStyle = PAPER; ctx.fillText("verify", P, P + 26);
  let x = P + ctx.measureText("verify").width;
  ctx.fillStyle = LIME; ctx.fillText("[", x, P + 26); x += ctx.measureText("[").width;
  ctx.fillStyle = PAPER; ctx.fillText("402", x, P + 26); x += ctx.measureText("402").width;
  ctx.fillStyle = LIME; ctx.fillText("]", x, P + 26);
  ctx.font = sans(600, 22); ctx.fillStyle = MUTED; ctx.textAlign = "right";
  ctx.fillText(`Token report · ${d.chain}`, W - P, P + 24);
  ctx.textAlign = "left";

  // token
  ctx.font = display(800, 64); ctx.fillStyle = PAPER;
  ctx.fillText(fit(ctx, d.sym, 760), P, 200);
  if (d.name) { ctx.font = sans(500, 26); ctx.fillStyle = MUTED; ctx.fillText(fit(ctx, d.name, 760), P, 240); }

  // verdict word
  ctx.font = display(800, 120); ctx.fillStyle = vc;
  ctx.beginPath(); ctx.arc(P + 22, 330, 20, 0, Math.PI * 2); ctx.fill();
  ctx.fillText(d.word, P + 62, 372);

  // score ring, right
  const cx = W - P - 110, cy = 300, R = 96, score = Math.max(0, Math.min(100, Number(d.score) || 0));
  ctx.lineWidth = 18; ctx.strokeStyle = "rgba(239,239,236,.1)";
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = vc; ctx.beginPath(); ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + (Math.PI * 2 * score) / 100); ctx.stroke();
  ctx.textAlign = "center"; ctx.fillStyle = PAPER; ctx.font = display(800, 72); ctx.fillText(String(score), cx, cy + 22);
  ctx.font = sans(700, 18); ctx.fillStyle = MUTED; ctx.fillText("SAFETY / 100", cx, cy + R + 48);
  ctx.textAlign = "left";

  // reasons
  let lines = [];
  try { lines = JSON.parse(d.lines || "[]"); } catch {}
  ctx.font = sans(500, 25);
  let y = 440;
  for (const [state, text] of lines.slice(0, 3)) {
    const [m, c] = MARK[state] ?? MARK.unknown;
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(P + 14, y - 9, 14, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = INK; ctx.font = sans(800, 18); ctx.textAlign = "center"; ctx.fillText(m, P + 14, y - 2);
    ctx.textAlign = "left"; ctx.fillStyle = PAPER; ctx.font = sans(500, 25);
    ctx.fillText(fit(ctx, text, W - P * 2 - 44), P + 44, y);
    y += 46;
  }
  ctx.font = sans(500, 18); ctx.fillStyle = MUTED;
  ctx.fillText("Facts from the chain, not financial advice · vex402.online/token", P, H - 34);
}

function flash(btn, text) {
  const was = btn.textContent;
  btn.textContent = text;
  setTimeout(() => { btn.textContent = was; }, 1600);
}

if (box) {
  // Shared links carry the sharer's referral code, so their friends' purchases reward them.
  const mine = localStorage.getItem("v402.myref");
  let url = box.dataset.url || location.href;
  if (mine && /^[a-z0-9]{8}$/.test(mine) && !/[?&]ref=/.test(url)) url += `${url.includes("?") ? "&" : "?"}ref=${mine}`;
  const xLink = box.querySelector('[data-share="x"]');
  if (xLink) xLink.href = `https://x.com/intent/post?text=${encodeURIComponent(box.dataset.text || document.title)}&url=${encodeURIComponent(url)}`;
  const text = box.dataset.text || document.title;
  draw();
  box.querySelector('[data-share="copy"]')?.addEventListener("click", async (e) => {
    try { await navigator.clipboard.writeText(url); flash(e.currentTarget, "Link copied"); } catch { prompt("Copy this link", url); }
  });
  box.querySelector('[data-share="image"]')?.addEventListener("click", () => {
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `verify402-${(canvas.dataset.sym || "token").replace(/[^\w-]+/g, "")}-report.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, "image/png");
  });
  const native = box.querySelector('[data-share="native"]');
  if (native && navigator.share) {
    native.hidden = false;
    native.addEventListener("click", async () => {
      const data = { title: document.title, text, url };
      try {
        const blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
        const file = blob && new File([blob], "verify402-report.png", { type: "image/png" });
        if (file && navigator.canShare?.({ files: [file] })) data.files = [file];
        await navigator.share(data);
      } catch {}
    });
  }
}
