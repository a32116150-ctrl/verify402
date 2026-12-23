/* verify402 /docs: the side menu follows the reader. */
(function () {
  "use strict";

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
