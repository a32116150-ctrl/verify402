/* verify402 home — the receipt switcher, section reveals, and copy feedback. */
(function () {
  document.documentElement.classList.add("js");

  var receipts = {
    payment: {
      verdict: "PASS",
      cls: "pass",
      id: "pf_7d2a…c91",
      reason: "The price, the coin and the wallet are what you expected.",
      detail: "This does not prove the seller will deliver.",
      rows: [
        ["It wants", "A payment"],
        ["Amount", "0.01 USDC"],
        ["Your limit", "0.25 USDC"]
      ]
    },
    approval: {
      verdict: "BLOCK",
      cls: "block",
      id: "pf_3f8c…a12",
      reason: "It can take all your USDC, for ever.",
      detail: "Approve only the amount this trade needs.",
      rows: [
        ["It wants", "An approval"],
        ["Who gets it", "0x4e…91c"],
        ["Limit", "None"]
      ]
    },
    swap: {
      verdict: "CAUTION",
      cls: "caution",
      id: "pf_9b1e…7d0",
      reason: "This swap accepts any price, even zero.",
      detail: "Set a minimum amount to receive.",
      rows: [
        ["It wants", "A swap"],
        ["You pay", "500 USDC"],
        ["You get at least", "0 WETH"]
      ]
    }
  };

  var tabs = document.querySelectorAll("[data-receipt-tab]");
  var receipt = document.querySelector("[data-receipt]");
  var autoButton = document.querySelector("[data-receipt-autoplay]");
  var reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var activeReceipt = "approval";
  var autoPaused = reduceMotion;
  var autoTimer = null;
  var checkTimer = null;

  function paint(name, announce) {
    var data = receipts[name];
    if (!data || !receipt) return;
    var verdict = receipt.querySelector("[data-receipt-verdict]");
    var reason = receipt.querySelector("[data-receipt-reason]");
    var detail = receipt.querySelector("[data-receipt-detail]");
    var id = receipt.querySelector("[data-receipt-id]");
    var rows = receipt.querySelector("[data-receipt-rows]");
    if (verdict) {
      verdict.textContent = data.verdict;
      verdict.className = "receipt-verdict " + data.cls;
    }
    if (reason) reason.textContent = data.reason;
    if (detail) detail.textContent = data.detail;
    if (id) id.textContent = data.id;
    if (rows) {
      rows.innerHTML = data.rows.map(function (row) {
        return '<div class="receipt-row"><span>' + row[0] + "</span><b>" + row[1] + "</b></div>";
      }).join("");
    }
    receipt.classList.remove("is-checking");
    receipt.classList.remove("is-fresh");
    void receipt.offsetWidth;
    receipt.classList.add("is-fresh");
    receipt.setAttribute("aria-live", announce ? "polite" : "off");
    tabs.forEach(function (tab) {
      tab.setAttribute("aria-pressed", tab.getAttribute("data-receipt-tab") === name ? "true" : "false");
    });
  }

  function setAutoButton() {
    if (!autoButton) return;
    autoButton.hidden = reduceMotion;
    autoButton.textContent = autoPaused ? "Play examples" : "Pause examples";
  }

  function stopAuto() {
    window.clearInterval(autoTimer);
    autoTimer = null;
  }

  function pauseAuto() {
    if (reduceMotion) return;
    autoPaused = true;
    stopAuto();
    setAutoButton();
  }

  function startAuto() {
    if (reduceMotion || autoPaused || !receipt) return;
    stopAuto();
    autoTimer = window.setInterval(function () {
      var names = Object.keys(receipts);
      var index = names.indexOf(activeReceipt);
      select(names[(index + 1) % names.length], { auto: true });
    }, 6500);
    setAutoButton();
  }

  function select(name, options) {
    var data = receipts[name];
    if (!data || !receipt) return;
    var isUser = Boolean(options && options.user);
    if (isUser) pauseAuto();
    activeReceipt = name;
    window.clearTimeout(checkTimer);

    if (reduceMotion) {
      paint(name, isUser);
      return;
    }

    var verdict = receipt.querySelector("[data-receipt-verdict]");
    var reason = receipt.querySelector("[data-receipt-reason]");
    var detail = receipt.querySelector("[data-receipt-detail]");
    receipt.classList.remove("is-fresh");
    receipt.classList.add("is-checking");
    if (verdict) {
      verdict.textContent = "CHECKING";
      verdict.className = "receipt-verdict checking";
    }
    if (reason) reason.textContent = "Reading the request…";
    if (detail) detail.textContent = "Example only. No transaction is signed or sent.";
    receipt.setAttribute("aria-live", "off");
    checkTimer = window.setTimeout(function () {
      paint(name, isUser);
    }, 420);
  }

  tabs.forEach(function (tab, index) {
    tab.addEventListener("click", function () {
      select(tab.getAttribute("data-receipt-tab"), { user: true });
    });
    tab.addEventListener("keydown", function (event) {
      var next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
      if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
      if (event.key === "Home") next = 0;
      if (event.key === "End") next = tabs.length - 1;
      if (next === null) return;
      event.preventDefault();
      var target = tabs[next];
      target.focus();
      select(target.getAttribute("data-receipt-tab"), { user: true });
    });
    tab.addEventListener("focus", pauseAuto);
  });

  if (autoButton) {
    autoButton.addEventListener("click", function () {
      if (autoPaused) {
        autoPaused = false;
        startAuto();
      } else {
        pauseAuto();
      }
    });
  }
  setAutoButton();
  startAuto();
  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      stopAuto();
    } else if (!autoPaused) {
      startAuto();
    }
  });

  // The box in the hero. It refuses secrets here, sends tokens to their own
  // page, and hands anything else to /preflight inside this tab, never in the
  // address, where it could be logged or shared.
  var check = document.getElementById("home-check");
  if (check && window.v402detect) {
    var box = document.getElementById("home-text");
    var note = document.getElementById("home-note");
    var plain = note.textContent;
    var tell = function (text, bad) { note.textContent = text; note.classList.toggle("is-error", Boolean(bad)); };
    var refuse = function () {
      if (window.v402detect(box.value).type !== "secret") return false;
      box.value = "";
      tell("That looked like a recovery phrase or a private key. We erased it here and sent nothing. Never paste one into any website.", true);
      return true;
    };
    var grow = function () { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight + 4, 240) + "px"; };
    box.addEventListener("input", function () { if (!refuse()) tell(plain); grow(); });
    box.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); check.requestSubmit(); }
    });
    check.addEventListener("submit", function (event) {
      event.preventDefault();
      if (refuse()) return;
      var d = window.v402detect(box.value);
      if (d.type === "empty" || d.type === "unknown" || d.type === "blind") {
        tell(d.type === "blind" ? "This asks for a blind signature, which can hide anything. Do not sign it." : d.why || (d.type === "empty" ? "Paste something first: a link, an address, or the data your wallet shows." : "We don’t recognise this. Paste a link, an address, or the data your wallet shows."), true);
        box.focus();
        return;
      }
      if (d.type === "token") { location.href = "/token/check?q=" + encodeURIComponent(d.q); return; }
      try { sessionStorage.setItem("v402-paste", box.value); } catch (e) { /* storage is off: paste again there */ }
      location.href = "/preflight#try";
    });
  }

  var revealEls = document.querySelectorAll("[data-reveal]");
  if (!("IntersectionObserver" in window)) {
    revealEls.forEach(function (el) { el.classList.add("is-in"); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-in");
        io.unobserve(entry.target);
      });
    }, { rootMargin: "0px 0px -10% 0px", threshold: 0.12 });
    revealEls.forEach(function (el, i) {
      var siblings = el.parentElement
        ? Array.prototype.filter.call(el.parentElement.children, function (node) {
            return node.hasAttribute("data-reveal");
          })
        : [];
      var index = siblings.indexOf(el);
      el.style.setProperty("--d", String(index > -1 ? Math.min(index, 5) : i % 4));
      io.observe(el);
    });
    // Never leave a section hidden if the observer misses a layout change.
    window.setTimeout(function () {
      revealEls.forEach(function (el) { el.classList.add("is-in"); });
    }, 2500);
  }

  // Coverage marquees: duplicate each strip once so the loop has no gap. The
  // duplicate is hidden from assistive tech; reduced motion keeps one static,
  // horizontally scrollable strip instead.
  var coverage = document.querySelector("[data-coverage]");
  if (coverage) {
    var marqueeReduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var marquees = Array.prototype.slice.call(coverage.querySelectorAll("[data-marquee]"));

    marquees.forEach(function (marquee) {
      var track = marquee.querySelector(".marquee-track");
      var original = track ? track.querySelector(".marquee-list") : null;
      if (!track || !original) return;

      if (marqueeReduce) return;

      var clone = original.cloneNode(true);
      clone.removeAttribute("id");
      clone.removeAttribute("data-reveal");
      clone.setAttribute("aria-hidden", "true");
      clone.classList.add("marquee-clone");
      Array.prototype.forEach.call(clone.querySelectorAll("[id]"), function (el) {
        el.removeAttribute("id");
      });
      Array.prototype.forEach.call(clone.querySelectorAll("[data-reveal]"), function (el) {
        el.removeAttribute("data-reveal");
      });
      Array.prototype.forEach.call(clone.querySelectorAll("a, button, input, select, textarea, [tabindex]"), function (el) {
        el.setAttribute("tabindex", "-1");
      });
      track.appendChild(clone);
      marquee.removeAttribute("tabindex");
      marquee.classList.add("is-ready");
    });
  }

  // Live npm counters: one same-origin fetch, one server cache. A dash beats a
  // made-up number when the registry is slow.
  var npmWeek = document.querySelector("[data-npm-week]");
  var npmMonth = document.querySelector("[data-npm-month]");
  if (npmWeek || npmMonth) {
    fetch("/npm-stats")
      .then(function (response) {
        if (!response.ok) throw new Error("HTTP " + response.status);
        return response.json();
      })
      .then(function (data) {
        var fmt = function (value) {
          return typeof value === "number" ? value.toLocaleString("en-US") : "—";
        };
        if (npmWeek) npmWeek.textContent = fmt(data.lastWeek);
        if (npmMonth) npmMonth.textContent = fmt(data.lastMonth);
      })
      .catch(function () {});
  }

  // No /stats fetch here: that endpoint is operator-only. Public pages must
  // not display internal usage counters.

  // Deep links (for example /#integrations): the browser jumps before live
  // data, images and the marquees finish laying out, so the target ends up
  // lower than the top of the screen. Re-align it a few times while the page
  // settles, and stop as soon as the visitor scrolls on their own.
  if (location.hash && location.hash.length > 1) {
    var anchorTarget = null;
    try { anchorTarget = document.getElementById(decodeURIComponent(location.hash.slice(1))); } catch (e) { anchorTarget = null; }
    if (anchorTarget) {
      var anchorUserMoved = false;
      var stopAnchor = function () { anchorUserMoved = true; };
      ["wheel", "touchstart", "keydown", "mousedown"].forEach(function (type) {
        window.addEventListener(type, stopAnchor, { once: true, passive: true });
      });
      var realign = function () {
        if (!anchorUserMoved) anchorTarget.scrollIntoView({ block: "start" });
      };
      [150, 600, 1200, 2000, 3000].forEach(function (ms) { window.setTimeout(realign, ms); });
      window.addEventListener("load", realign);
    }
  }

})();
