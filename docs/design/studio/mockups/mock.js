/*
  Mockup helper. Not part of the design system: it only makes the static pages behave.
  1. Applies the theme before first paint (?theme=light|dark, else the saved choice, else dark).
  2. Wires every [data-theme-toggle] button.
  3. Injects the icon sprite so pages can write <svg class="icon"><use href="#i-name"/></svg>.
  4. Tabs: [data-tab-group] buttons control [data-panel-group] panels, synced with the URL hash.
  5. Optional shortcuts: <body data-ctrlk="palette.html" data-esc="workspace.html">.
  6. Swaps: a [data-swap="g"] button toggles aria-expanded and shows the [data-swap-view="list"]
     element of [data-swap-group="g"] instead of its "strip" element.
  7. Scroll-spy: links inside [data-spy] get aria-current as [data-spy-root] scrolls past their targets.
*/
(function () {
  var KEY = "chorus-studio-theme";
  var root = document.documentElement;
  var fromQuery = new URLSearchParams(location.search).get("theme");
  var saved = null;
  try {
    saved = localStorage.getItem(KEY);
  } catch (e) {
    saved = null;
  }
  root.setAttribute("data-theme", fromQuery || saved || "dark");

  var ICONS = {
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    thread:
      '<path d="M4 5.5A1.5 1.5 0 0 1 5.5 4h13A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H10l-4.5 4V16A1.5 1.5 0 0 1 4 14.5z"/>',
    team: '<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 2.5-5 6-5s6 2 6 5"/><circle cx="17" cy="9" r="2.2"/><path d="M17 14c2.5 0 4 1.6 4 4"/>',
    search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.2-4.2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    "chevron-right": '<path d="m9 6 6 6-6 6"/>',
    "chevron-down": '<path d="m6 9 6 6 6-6"/>',
    "chevron-up": '<path d="m6 15 6-6 6 6"/>',
    "chevron-left": '<path d="m15 6-6 6 6 6"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    x: '<path d="m6 6 12 12M18 6 6 18"/>',
    file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    terminal:
      '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M12.5 15H17"/>',
    "arrow-up": '<path d="M12 19V6M6 12l6-6 6 6"/>',
    "arrow-left": '<path d="M19 12H5M11 6l-6 6 6 6"/>',
    "arrow-up-right": '<path d="M7 17 17 7M9 7h8v8"/>',
    stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2"/>',
    paperclip:
      '<path d="m20 11-8.5 8.5a5 5 0 0 1-7-7L13 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L14 7"/>',
    at: '<circle cx="12" cy="12" r="3.5"/><path d="M15.5 12v1.5a2.5 2.5 0 0 0 5 0V12a8.5 8.5 0 1 0-3.4 6.8"/>',
    slash: '<path d="M16 4 8 20"/>',
    shield: '<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/>',
    "shield-check":
      '<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/><path d="m9 12 2 2 4-4"/>',
    sliders:
      '<path d="M4 7h8M18 7h2M4 17h2M12 17h8"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6 7 7M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>',
    moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4 8 8 0 1 0 20 14.5z"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    play: '<path d="M8 5v14l11-7z"/>',
    pause: '<path d="M9 5v14M15 5v14"/>',
    alert: '<path d="M12 4 3 19h18z"/><path d="M12 10v4M12 16.8v.2"/>',
    "alert-circle": '<circle cx="12" cy="12" r="8.5"/><path d="M12 8v5M12 16v.2"/>',
    eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    trash: '<path d="M4 7h16M10 7V4h4v3M6 7l1 13h10l1-13M10 11v6M14 11v6"/>',
    refresh:
      '<path d="M20 11a8 8 0 0 0-14.5-3.5L4 9M4 4v5h5M4 13a8 8 0 0 0 14.5 3.5L20 15M20 20v-5h-5"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    "list-check":
      '<path d="m4 6 1.5 1.5L8 5M4 12l1.5 1.5L8 11M4 18l1.5 1.5L8 17M12 6.5h8M12 12.5h8M12 18.5h8"/>',
    branch:
      '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="9" r="2"/><path d="M6 7v10M18 11c0 3-2 4-5 4H6"/>',
    merge:
      '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="14" r="2"/><path d="M6 7v10M8 5c6 0 10 2 10 7"/>',
    pr: '<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/><path d="M6 7v10M18 17v-6a4 4 0 0 0-4-4h-2m2-3-3 3 3 3"/>',
    diff: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M6.5 9h3M8 7.5v3M14.5 16h3"/>',
    "panel-right": '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
    command:
      '<path d="M9 9V6a3 3 0 1 0-3 3zm0 0h6m-6 0v6m6-6V6a3 3 0 1 1 3 3zm0 0v6m0 0h3a3 3 0 1 1-3 3zm0 0H9m0 0v3a3 3 0 1 1-3-3z"/>',
    bolt: '<path d="M13 3 5 13h6l-1 8 8-10h-6z"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    phone: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
    bell: '<path d="M6 16v-5a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 21h4"/>',
    more: '<circle cx="5.5" cy="12" r="1.2" fill="currentColor"/><circle cx="12" cy="12" r="1.2" fill="currentColor"/><circle cx="18.5" cy="12" r="1.2" fill="currentColor"/>',
    grip: '<circle cx="9" cy="6" r="1.1" fill="currentColor"/><circle cx="15" cy="6" r="1.1" fill="currentColor"/><circle cx="9" cy="12" r="1.1" fill="currentColor"/><circle cx="15" cy="12" r="1.1" fill="currentColor"/><circle cx="9" cy="18" r="1.1" fill="currentColor"/><circle cx="15" cy="18" r="1.1" fill="currentColor"/>',
    split:
      '<circle cx="12" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/><path d="M12 7v4M12 11c-4 0-6 2-6 6M12 11c4 0 6 2 6 6"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8v.2"/>',
    undo: '<path d="m9 6-5 5 5 5"/><path d="M4 11h10a5 5 0 0 1 0 10h-3"/>',
    download: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>',
    menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
    keyboard:
      '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M7 10h.01M11 10h.01M15 10h.01M7 14h10"/>',
    gauge: '<path d="M4 17a8 8 0 1 1 16 0"/><path d="m12 17 4-5"/>',
    circle: '<circle cx="12" cy="12" r="8"/>',
    "circle-check": '<circle cx="12" cy="12" r="8.5"/><path d="m8.5 12.3 2.4 2.4 4.6-4.9"/>',
    "circle-x": '<circle cx="12" cy="12" r="8.5"/><path d="m9.5 9.5 5 5m0-5-5 5"/>',
    "circle-dashed": '<circle cx="12" cy="12" r="8.5" stroke-dasharray="3 3"/>',
    globe:
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3.5 3 14.5 0 18M12 3c-3 3.5-3 14.5 0 18"/>',
    pin: '<path d="M9 4h6l-1 6 3 3H7l3-3z"/><path d="M12 13v7"/>',
    layers: '<path d="m12 4 9 5-9 5-9-5z"/><path d="m3 14 9 5 9-5"/>',
    commit: '<circle cx="12" cy="12" r="3"/><path d="M3 12h6M15 12h6"/>',
    "send-up": '<path d="M12 19V6M6 12l6-6 6 6"/>',
    qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2"/>',
    wifi: '<path d="M3 9a14 14 0 0 1 18 0M6 12.5a9.5 9.5 0 0 1 12 0M9 16a5 5 0 0 1 6 0M12 19.5v.1"/>',
    user: '<circle cx="12" cy="8" r="3.5"/><path d="M5 20c0-4 3-6 7-6s7 2 7 6"/>',
    flag: '<path d="M5 21V4M5 5h12l-2 4 2 4H5"/>',
    "rotate-ccw": '<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8.5M4 4v4.5h4.5"/>',
    image:
      '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="m4 18 5-5 4 4 3-3 4 4"/>',
    "log-in": '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 8l4 4-4 4M14 12H4"/>',
  };

  function sprite() {
    var s =
      '<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true" focusable="false">';
    Object.keys(ICONS).forEach(function (name) {
      s += '<symbol id="i-' + name + '" viewBox="0 0 24 24">' + ICONS[name] + "</symbol>";
    });
    return s + "</svg>";
  }

  function setPressed(btn, theme) {
    btn.setAttribute("aria-pressed", String(theme === "light"));
    btn.setAttribute(
      "aria-label",
      theme === "light" ? "Theme: light. Switch to dark" : "Theme: dark. Switch to light",
    );
    var use = btn.querySelector("use");
    if (use) use.setAttribute("href", theme === "light" ? "#i-sun" : "#i-moon");
    var label = btn.querySelector("[data-theme-label]");
    if (label) label.textContent = theme === "light" ? "Light" : "Dark";
  }

  function initTheme() {
    var buttons = document.querySelectorAll("[data-theme-toggle]");
    buttons.forEach(function (btn) {
      setPressed(btn, root.getAttribute("data-theme"));
      btn.addEventListener("click", function () {
        var next = root.getAttribute("data-theme") === "light" ? "dark" : "light";
        root.setAttribute("data-theme", next);
        try {
          localStorage.setItem(KEY, next);
        } catch (e) {
          /* storage can be unavailable on file:// in some browsers */
        }
        buttons.forEach(function (b) {
          setPressed(b, next);
        });
      });
    });
  }

  function initTabs() {
    var groups = {};
    document.querySelectorAll("[data-tab-group]").forEach(function (btn) {
      var g = btn.getAttribute("data-tab-group");
      (groups[g] = groups[g] || []).push(btn);
    });
    Object.keys(groups).forEach(function (g) {
      var tabs = groups[g];
      var useHash = tabs[0].hasAttribute("data-tab-hash");
      function select(name) {
        tabs.forEach(function (t) {
          t.setAttribute("aria-selected", String(t.getAttribute("data-tab") === name));
        });
        document.querySelectorAll('[data-panel-group="' + g + '"]').forEach(function (p) {
          p.hidden = p.getAttribute("data-panel") !== name;
        });
        document.querySelectorAll("[data-run-state]").forEach(function (el) {
          el.hidden = el.getAttribute("data-run-state") !== name;
        });
        if (useHash) history.replaceState(null, "", "#" + name);
      }
      tabs.forEach(function (t) {
        t.addEventListener("click", function () {
          select(t.getAttribute("data-tab"));
        });
      });
      var fromHash = useHash && location.hash.slice(1);
      var valid = tabs.some(function (t) {
        return t.getAttribute("data-tab") === fromHash;
      });
      var initial = valid
        ? fromHash
        : (
            tabs.filter(function (t) {
              return t.getAttribute("aria-selected") === "true";
            })[0] || tabs[0]
          ).getAttribute("data-tab");
      select(initial);
      window.addEventListener("hashchange", function () {
        var h = location.hash.slice(1);
        if (
          useHash &&
          tabs.some(function (t) {
            return t.getAttribute("data-tab") === h;
          })
        )
          select(h);
      });
    });
  }

  function scrollEnds() {
    document.querySelectorAll("[data-scroll-end]").forEach(function (el) {
      el.style.scrollBehavior = "auto";
      el.scrollTop = el.scrollHeight;
      el.style.scrollBehavior = "";
    });
  }

  function initSwaps() {
    document.querySelectorAll("[data-swap]").forEach(function (btn) {
      var group = btn.getAttribute("data-swap");
      btn.addEventListener("click", function () {
        var open = btn.getAttribute("aria-expanded") !== "true";
        btn.setAttribute("aria-expanded", String(open));
        document.querySelectorAll('[data-swap-group="' + group + '"]').forEach(function (view) {
          view.hidden = (view.getAttribute("data-swap-view") === "list") !== open;
        });
      });
    });
  }

  function initSpy() {
    var nav = document.querySelector("[data-spy]");
    var root = document.querySelector("[data-spy-root]");
    if (!nav || !root) return;
    var pairs = Array.prototype.slice
      .call(nav.querySelectorAll("a[href^='#']"))
      .map(function (a) {
        return { link: a, target: document.getElementById(a.getAttribute("href").slice(1)) };
      })
      .filter(function (p) {
        return p.target;
      });
    function update() {
      var line = root.getBoundingClientRect().top + root.clientHeight * 0.3;
      var current = pairs[0];
      pairs.forEach(function (p) {
        if (p.target.getBoundingClientRect().top <= line) current = p;
      });
      pairs.forEach(function (p) {
        if (p === current) p.link.setAttribute("aria-current", "true");
        else p.link.removeAttribute("aria-current");
      });
    }
    root.addEventListener("scroll", update, { passive: true });
    update();
  }

  function initScreens() {
    var screens = document.querySelectorAll("[data-screen-btn]");
    if (!screens.length) return;
    function apply() {
      var name = location.hash === "#gate" ? "gate" : "thread";
      document.body.setAttribute("data-screen", name);
      screens.forEach(function (b) {
        b.setAttribute("aria-selected", String(b.getAttribute("data-screen-btn") === name));
      });
      scrollEnds();
    }
    screens.forEach(function (b) {
      b.addEventListener("click", function () {
        location.hash = b.getAttribute("data-screen-btn") === "gate" ? "gate" : "thread";
      });
    });
    window.addEventListener("hashchange", apply);
    apply();
  }

  function initKeys() {
    var ctrlk = document.body.getAttribute("data-ctrlk");
    var esc = document.body.getAttribute("data-esc");
    document.addEventListener("keydown", function (e) {
      if (ctrlk && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        location.href = ctrlk;
      } else if (esc && e.key === "Escape") {
        location.href = esc;
      }
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    var holder = document.createElement("div");
    holder.innerHTML = sprite();
    document.body.insertBefore(holder.firstChild, document.body.firstChild);
    initTheme();
    initTabs();
    initKeys();
    initSwaps();
    initSpy();
    initScreens();
    scrollEnds();
    window.addEventListener("hashchange", scrollEnds);
    document.addEventListener("click", function () {
      setTimeout(scrollEnds, 0);
    });
  });
})();
