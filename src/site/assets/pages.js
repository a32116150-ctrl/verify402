/* verify402 blog and guide pages: topic buttons, section menu, small demos.
   Demos run in the page only. They never call the service. */
(function () {
  "use strict";

  // Blog index: show one topic at a time. With all posts showing, the first
  // tile is left out because the same post already leads the page.
  var topics = document.querySelector(".topics");
  if (topics) {
    var tiles = document.querySelectorAll("[data-posts] .post-tile");
    var buttons = topics.querySelectorAll("button");
    var show = function (topic) {
      buttons.forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-topic") === topic)); });
      tiles.forEach(function (t) { t.hidden = topic ? t.getAttribute("data-topic") !== topic : t === tiles[0]; });
    };
    topics.hidden = false;
    buttons.forEach(function (b) {
      b.addEventListener("click", function () {
        var topic = b.getAttribute("data-topic");
        history.replaceState(null, "", topic ? "#" + topic : location.pathname);
        show(topic);
      });
    });
    // A post's topic link lands here as /blog#safety.
    var fromHash = function () {
      var want = location.hash.slice(1).replace(/[^a-z]/g, "");
      if (want && topics.querySelector('button[data-topic="' + want + '"]')) show(want);
    };
    window.addEventListener("hashchange", fromHash);
    show("");
    fromHash();
  }

  // Marks the section being read in a post's side menu.
  var links = document.querySelectorAll(".post-nav a");
  if (links.length) {
    var heads = Array.prototype.map.call(links, function (a) { return document.getElementById(a.getAttribute("href").slice(1)); });
    var queued = false;
    var mark = function () {
      queued = false;
      var now = -1;
      heads.forEach(function (h, i) { if (h && h.getBoundingClientRect().top < 160) now = i; });
      links.forEach(function (a, i) {
        if (i === now) a.setAttribute("aria-current", "true"); else a.removeAttribute("aria-current");
      });
    };
    window.addEventListener("scroll", function () { if (!queued) { queued = true; requestAnimationFrame(mark); } }, { passive: true });
    mark();
  }

  // Picker: buttons on one side, one panel on the other. Every panel is in the
  // page, so it all reads top to bottom without this script.
  document.querySelectorAll("[data-picker]").forEach(function (box) {
    var tabs = Array.prototype.slice.call(box.querySelectorAll('[role="tab"]'));
    var panels = tabs.map(function (t) { return document.getElementById(t.getAttribute("aria-controls")); });
    var pick = function (i, focus) {
      tabs.forEach(function (t, n) {
        t.setAttribute("aria-selected", String(n === i));
        t.tabIndex = n === i ? 0 : -1;
        panels[n].hidden = n !== i;
      });
      if (focus) tabs[i].focus();
    };
    box.classList.add("is-on");
    tabs.forEach(function (t, i) {
      t.addEventListener("click", function () {
        pick(i);
        if (box.hasAttribute("data-hash")) history.replaceState(null, "", "#" + panels[i].id);
      });
      t.addEventListener("keydown", function (e) {
        var step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key];
        if (!step) return;
        e.preventDefault();
        pick((i + step + tabs.length) % tabs.length, true);
      });
    });
    var fromHash = function () {
      var i = panels.findIndex(function (p) { return p.id === location.hash.slice(1); });
      if (i < 0) return false;
      pick(i);
      box.scrollIntoView({ block: "start" });
      return true;
    };
    if (box.hasAttribute("data-hash")) window.addEventListener("hashchange", fromHash);
    if (!box.hasAttribute("data-hash") || !fromHash()) pick(0);
  });

  function setWord(node, word, tone) {
    node.textContent = word;
    node.className = "slip-word " + tone;
  }

  // Receipt demo: hash the request with the browser's own SHA-256, then change
  // the request and compare.
  var bind = document.querySelector("[data-bind]");
  if (bind && window.crypto && crypto.subtle) {
    var fields = ["amount", "payTo", "resource"];
    var read = function () {
      return JSON.stringify(fields.map(function (n) { return [n, bind.elements[n].value.trim()]; }));
    };
    var hash = function (text) {
      return crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)).then(function (buf) {
        return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, "0"); }).join("");
      });
    };
    var out = function (n) { return document.querySelector('[data-out="' + n + '"]'); };
    var brief = function (h) { return h.slice(0, 10) + "…" + h.slice(-6); };
    var run = 0;
    hash(read()).then(function (first) {
      out("receipt").textContent = brief(first);
      var compare = function () {
        var mine = ++run;
        hash(read()).then(function (now) {
          if (mine !== run) return;
          var same = now === first;
          out("now").textContent = brief(now);
          setWord(out("word"), same ? "Matches" : "Refused", same ? "good" : "bad");
          out("say").textContent = same
            ? "This is the request the receipt was made for."
            : "The request changed after the check, so this receipt no longer covers it.";
        });
      };
      bind.addEventListener("input", compare);
      bind.addEventListener("reset", function () { setTimeout(compare, 0); });
      compare();
    });
    bind.addEventListener("submit", function (e) { e.preventDefault(); });
  }

  // Spread calculator: the visitor's own numbers, the service's three answers.
  var calc = document.querySelector("[data-spread]");
  if (calc) {
    var put = function (n, text) { calc.parentNode.parentNode.querySelector('[data-out="' + n + '"]').textContent = text; };
    var word = document.querySelector('[data-out="word"]');
    var money = function (v) { return (v < 0 ? "-$" : "$") + Math.abs(v).toFixed(2); };
    var work = function () {
      var num = function (n) { return Number(calc.elements[n].value); };
      var size = num("size"), gross = size * num("spread") / 100, loan = size * num("loan") / 100, gas = num("gas");
      if (![size, gross, loan, gas].every(isFinite)) return;
      var net = gross - loan - gas;
      put("gross", money(gross)); put("loan", money(-loan)); put("gas", money(-gas)); put("net", money(net));
      if (gross <= 0) { setWord(word, "No edge", "bad"); put("say", "There is no spread to begin with."); }
      else if (net <= 0) { setWord(word, "Costs ate it", "warn"); put("say", "The spread is there, but the costs are bigger."); }
      else { setWord(word, "Edge", "good"); put("say", "Something is left after these costs, with these numbers."); }
    };
    calc.addEventListener("input", work);
    calc.addEventListener("submit", function (e) { e.preventDefault(); });
    work();
  }
})();
