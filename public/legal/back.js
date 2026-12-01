// Back to the app from a legal page. In the iPhone app these pages open in the
// app's only web view, so this control is the way back. With history from this
// site it goes back to where the athlete was; otherwise it opens the app's home.
// External script: the site's Content Security Policy blocks inline scripts.
(function () {
  var legal = /^\/legal\//;

  function sameOrigin(address) {
    try { return new URL(address, location.href).origin === location.origin; } catch (error) { return false; }
  }

  // Moving between legal pages replaces this page in history, so one step
  // back always leaves the legal pages.
  var links = document.querySelectorAll("a[href]");
  for (var i = 0; i < links.length; i++) {
    links[i].addEventListener("click", function (event) {
      var target = new URL(this.getAttribute("href"), location.href);
      if (this.id === "back-to-app" || target.origin !== location.origin || !legal.test(target.pathname)) return;
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      location.replace(target.href);
    });
  }

  var back = document.getElementById("back-to-app");
  if (!back) return;
  back.addEventListener("click", function (event) {
    var referrer = document.referrer;
    var fromHere = referrer ? sameOrigin(referrer) : history.length > 1;
    if (!fromHere) return; // The link itself opens "/".
    event.preventDefault();
    history.back();
  });
})();
