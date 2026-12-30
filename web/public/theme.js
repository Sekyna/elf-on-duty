// Runs before the page is drawn, so a dark page never flashes white. The security rules don't allow inline scripts, so it is its own file.
(function () {
  var device = matchMedia("(prefers-color-scheme: dark)");
  function choice() { try { var c = localStorage.getItem("elf-theme"); return c === "dark" || c === "device" ? c : "light"; } catch (e) { return "light"; } }
  function draw() {
    var c = choice(), dark = c === "dark" || (c === "device" && device.matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    var bar = document.querySelector("meta[name=theme-color]"); if (bar) bar.content = dark ? "#121c18" : "#f7f1e3";
    dispatchEvent(new Event("elf:theme"));
  }
  device.addEventListener("change", draw);
  addEventListener("storage", draw);
  addEventListener("elf:theme-set", draw);
  draw();
})();
