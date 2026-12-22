/* verify402 /docs: copy buttons on code, and the side menu follows the reader. */
(function () {
  "use strict";

  document.querySelectorAll(".docs pre").forEach(function (pre) {
    var box = document.createElement("div");
    box.className = "code-box";
    pre.parentNode.insertBefore(box, pre);
    box.appendChild(pre);
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "code-copy";
    btn.textContent = "Copy";
    btn.addEventListener("click", function () {
      if (!navigator.clipboard) return;
      navigator.clipboard.writeText(pre.textContent).then(function () {
        btn.textContent = "Copied";
        setTimeout(function () { btn.textContent = "Copy"; }, 1500);
      });
    });
    if (navigator.clipboard) box.appendChild(btn);
  });

  var links = Array.prototype.slice.call(document.querySelectorAll(".docs-nav a"));
  if (!links.length || !("IntersectionObserver" in window)) return;
  var seen = new IntersectionObserver(function (entries) {
    entries.forEach(function (entry) {
      if (!entry.isIntersecting) return;
      links.forEach(function (a) {
        if (a.getAttribute("href") === "#" + entry.target.id) a.setAttribute("aria-current", "true");
        else a.removeAttribute("aria-current");
      });
    });
  }, { rootMargin: "-20% 0px -70% 0px" });
  links.forEach(function (a) {
    var target = document.getElementById(a.getAttribute("href").slice(1));
    if (target) seen.observe(target);
  });
})();
