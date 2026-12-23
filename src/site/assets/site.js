/* verify402 site — small, dependency-free behaviours. */
(function () {
  // Mark the current page in the shared masthead and close the phone menu.
  var path = location.pathname.replace(/\/+$/, "") || "/";
  document.querySelectorAll(".site-nav a, .site-menu nav a").forEach(function (link) {
    var href = link.getAttribute("href") || "";
    if (href === path) link.setAttribute("aria-current", "page");
    link.addEventListener("click", function () {
      var menu = link.closest("details");
      if (menu) menu.removeAttribute("open");
    });
  });

  // A tap outside the open menu, or Escape, closes it.
  function closeMenus(except) {
    document.querySelectorAll(".site-menu[open]").forEach(function (m) {
      if (m !== except) m.removeAttribute("open");
    });
  }
  document.addEventListener("click", function (e) {
    closeMenus(e.target.closest && e.target.closest(".site-menu"));
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape") closeMenus(null);
  });

  document.documentElement.classList.add("js");

  // Every block of code on a page gets the same box, with a name and Copy.
  if (navigator.clipboard) document.querySelectorAll("main pre").forEach(function (pre) {
    if (pre.closest(".snippet, .slip, .report, [data-no-copy]")) return;
    var box = document.createElement("div"), bar = document.createElement("p"), btn = document.createElement("button");
    box.className = "snippet"; btn.type = "button"; btn.textContent = "Copy";
    bar.appendChild(document.createElement("span")).textContent = pre.getAttribute("data-name") || "Code";
    bar.appendChild(btn);
    pre.parentNode.insertBefore(box, pre);
    box.appendChild(bar); box.appendChild(pre);
    btn.setAttribute("data-copy", pre.textContent);
  });

  // Copy-to-clipboard for wallet addresses (a mistyped address is a lost donation).
  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var text = btn.getAttribute("data-copy");
      var label = btn.textContent;
      var done = function () {
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = label; }, 1600);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
      } else { fallback(); }
      function fallback() {
        var id = btn.getAttribute("data-copy-target");
        var el = id && document.getElementById(id);
        if (el) {
          var r = document.createRange(); r.selectNodeContents(el);
          var s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
        }
        done();
      }
    });
  });

  // The token box sends what is in it as part of the next page's address, so
  // a recovery phrase or key is wiped here instead. Token addresses on Sui and
  // Starknet look like keys, which is why plain hashes are let through.
  document.querySelectorAll('form[action="/token/check"]').forEach(function (form) {
    var box = form.querySelector('[name="q"]'), out = form.querySelector(".tool-status");
    if (!box) return;
    if (out) form.noValidate = true;
    function tell(text) { if (out) { out.textContent = text; out.classList.add("is-error"); } box.setAttribute("aria-invalid", "true"); box.focus(); }
    box.addEventListener("input", function () { if (out) out.textContent = ""; box.removeAttribute("aria-invalid"); });
    form.addEventListener("submit", function (event) {
      if (!box.value.trim()) { event.preventDefault(); tell("Paste a token address or link first."); return; }
      if (window.v402secret && window.v402secret(box.value, "", true)) {
        event.preventDefault(); box.value = "";
        tell("That looked like a secret. We cleared it and sent nothing. Never paste a recovery phrase or key anywhere.");
      }
    });
  });

  // Hairline figures. The bundle is local and tree-shaken; the import stays
  // lazy so text-only pages pay nothing. Reduced motion is handled by the
  // library; each figure still answers the pointer.
  var figureEls = document.querySelectorAll("[data-hairline-figure]");
  if (figureEls.length) {
    import("/assets/hairline.js").then(function (figures) {
      figureEls.forEach(function (el) {
        var draw = figures[el.getAttribute("data-hairline-figure")];
        if (typeof draw !== "function") return;
        var intensity = parseFloat(el.getAttribute("data-intensity"));
        draw(el, {
          theme: "light",
          intensity: isFinite(intensity) ? intensity : 0.55,
          play: el.getAttribute("data-play") === "true",
          label: el.getAttribute("data-label") || undefined
        });
      });
    }).catch(function () {});
  }

  // Free verdicts: fill any [data-findings] list from GET /findings.
  // The nav block label is updated on every page, with or without a card.
  // The label says snapshot + block + age honestly; it is not a live stream.
  // One retry covers a cold free-tier instance; after that, say so honestly.
  var lists = document.querySelectorAll("[data-findings]");
  var statuses = document.querySelectorAll("[data-block]");
  if (!lists.length && !statuses.length) return;

  var WORDS = { no_edge: "No gap", edge: "Real gap", no_edge_costs_ate_it: "Costs win", unavailable: "Not read" };

  function render(d) {
    var block = d.blockNumber || "—";
    var age = Number(d.ageSeconds);
    var label = "block " + block + (Number.isFinite(age) ? ", " + age + " seconds old" : "");
    if (d.stale) label += ", out of date";
    statuses.forEach(function (s) { s.textContent = label; });
    var items = d.results || [];
    lists.forEach(function (list) {
      list.innerHTML = items.slice(0, 6).map(function (m) {
        var v = m.verdict || "—";
        var cls = v === "edge" ? "verdict good" : v === "unavailable" ? "verdict warn" : "verdict";
        var meta = v === "unavailable"
          ? "no quote this pass"
          : (m.netBps != null ? (m.netBps / 100).toFixed(2) + "% after costs" : "—");
        return '<div class="vrow"><span class="pair">' + (m.target || "pair") +
          '</span><span class="' + cls + '">' + (WORDS[v] || v.replace(/_/g, " ")) +
          '</span><span class="meta">' + meta + "</span></div>";
      }).join("");
    });
  }

  function offline() {
    statuses.forEach(function (s) { s.textContent = "snapshot unavailable"; });
    lists.forEach(function (list) {
      list.innerHTML = '<div class="vrow"><span class="pair">status</span>' +
        '<span class="verdict warn">unavailable</span>' +
        '<span class="meta">no live reading right now, try again shortly</span></div>';
    });
  }

  function load(attempt) {
    fetch("/findings", { headers: { accept: "application/json" } })
      .then(function (r) { return r.ok ? r.json() : Promise.reject(new Error("http " + r.status)); })
      .then(render)
      .catch(function () {
        if (attempt < 1) { setTimeout(function () { load(attempt + 1); }, 4000); return; }
        offline();
      });
  }
  load(0);
})();