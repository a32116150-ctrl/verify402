/* verify402 /audit: the payment replay and the six-question self check. */
(function () {
  "use strict";

  // ── replay ──
  var replay = document.querySelector(".replay");
  if (replay) {
    var tabs = replay.querySelectorAll(".replay-tabs button");
    var panels = replay.querySelectorAll("[data-panel]");
    var again = replay.querySelector("[data-again]");
    var still = window.matchMedia("(prefers-reduced-motion: reduce)");
    var timers = [];

    var show = function (name, play) {
      timers.forEach(clearTimeout);
      timers = [];
      tabs.forEach(function (t) { t.setAttribute("aria-pressed", String(t.getAttribute("data-show") === name)); });
      panels.forEach(function (p) { p.hidden = p.getAttribute("data-panel") !== name; });
      replay.classList.remove("is-running");
      if (!play || still.matches) return;
      var steps = replay.querySelectorAll('.replay-steps[data-panel="' + name + '"] li');
      steps.forEach(function (s) { s.classList.remove("on"); });
      replay.classList.add("is-running");
      steps.forEach(function (s, i) {
        timers.push(setTimeout(function () { s.classList.add("on"); }, 250 + i * 750));
      });
      timers.push(setTimeout(function () { replay.classList.remove("is-running"); }, 250 + steps.length * 750));
    };

    tabs.forEach(function (t) {
      t.addEventListener("click", function () { show(t.getAttribute("data-show"), true); });
    });
    again.addEventListener("click", function () {
      show(replay.querySelector('.replay-tabs [aria-pressed="true"]').getAttribute("data-show"), true);
    });
    show("broken", true);
  }

  // ── self check ──
  var quiz = document.querySelector(".quiz");
  var out = document.getElementById("quiz-says");
  if (quiz && out) {
    quiz.addEventListener("change", function () {
      var total = quiz.querySelectorAll("fieldset").length;
      var done = quiz.querySelectorAll("input:checked").length;
      var unsure = quiz.querySelectorAll('input[value="no"]:checked').length;
      if (done < total) {
        out.textContent = done + " of " + total + " answered" + (unsure ? ", " + unsure + " not sure so far." : ".");
      } else if (unsure === 0) {
        out.textContent = "You are sure of all six. If you have tests that prove it, you don't need this review.";
      } else {
        out.textContent = unsure + " of 6 not sure. " + (unsure === 1 ? "That is the place" : "Those are the places") + " a buyer could lose money.";
      }
    });
  }
})();
