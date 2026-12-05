// Tiny behaviour layer for the static mockups: theme, tabs, switches, radio groups, steppers.
// No dependencies, no network. Loaded synchronously in <head> so the theme is set before first paint.
(function () {
  var STORAGE_KEY = "chorus-paper-theme";
  var root = document.documentElement;

  function readTheme() {
    var fromQuery = new URLSearchParams(location.search).get("theme");
    if (fromQuery === "light" || fromQuery === "dark") return fromQuery;
    try {
      var stored = localStorage.getItem(STORAGE_KEY);
      if (stored === "light" || stored === "dark") return stored;
    } catch (_) {
      /* storage can be blocked on file:// in some browsers */
    }
    return "light";
  }

  function applyTheme(theme, persist) {
    root.setAttribute("data-theme", theme);
    var next = theme === "dark" ? "light" : "dark";
    document.querySelectorAll("[data-theme-toggle]").forEach(function (button) {
      button.setAttribute("aria-label", "Switch to " + next + " theme");
      button.setAttribute("title", "Switch to " + next + " theme");
    });
    document.querySelectorAll("[data-theme-choice]").forEach(function (radio) {
      radio.setAttribute("aria-checked", String(radio.getAttribute("data-theme-choice") === theme));
    });
    if (!persist) return;
    try {
      localStorage.setItem(STORAGE_KEY, theme);
    } catch (_) {
      /* ignore */
    }
  }

  applyTheme(readTheme(), false);

  function selectTab(tablist, tab) {
    tablist.querySelectorAll('[role="tab"]').forEach(function (other) {
      var selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
      var panelId = other.getAttribute("aria-controls");
      var panel = panelId ? document.getElementById(panelId) : null;
      if (panel) panel.hidden = !selected;
    });
    if (tablist.hasAttribute("data-hash")) {
      history.replaceState(null, "", "#" + tab.getAttribute("data-key"));
    }
    stickToBottom();
  }

  function stickToBottom() {
    document.querySelectorAll("[data-stick-bottom]").forEach(function (element) {
      element.scrollTop = element.scrollHeight;
    });
  }

  function setupTabs() {
    document.querySelectorAll('[role="tablist"]').forEach(function (tablist) {
      var tabs = Array.prototype.slice.call(tablist.querySelectorAll('[role="tab"]'));
      tabs.forEach(function (tab, index) {
        tab.addEventListener("click", function () {
          selectTab(tablist, tab);
        });
        tab.addEventListener("keydown", function (event) {
          var delta = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
          if (!delta) return;
          var target = tabs[(index + delta + tabs.length) % tabs.length];
          target.focus();
          selectTab(tablist, target);
        });
      });
      var wanted = tablist.hasAttribute("data-hash") ? location.hash.slice(1) : "";
      var initial = tabs.filter(function (tab) {
        return tab.getAttribute("data-key") === wanted;
      })[0];
      selectTab(
        tablist,
        initial ||
          tabs.filter(function (tab) {
            return tab.getAttribute("aria-selected") === "true";
          })[0] ||
          tabs[0],
      );
    });
  }

  function setupScrollSpy() {
    var scroller = document.querySelector(".settings-scroll");
    if (!scroller || !("IntersectionObserver" in window)) return;
    var links = document.querySelectorAll('.sidebar a.nav-item[href^="#"]');
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (!entry.isIntersecting) return;
          links.forEach(function (link) {
            if (link.getAttribute("href") === "#" + entry.target.id) {
              link.setAttribute("aria-current", "page");
            } else {
              link.removeAttribute("aria-current");
            }
          });
        });
      },
      { root: scroller, rootMargin: "-10% 0px -80% 0px" },
    );
    scroller.querySelectorAll(".settings-section").forEach(function (section) {
      observer.observe(section);
    });
  }

  document.addEventListener("DOMContentLoaded", function () {
    applyTheme(root.getAttribute("data-theme") || "light", false);
    setupTabs();
    stickToBottom();
    setupScrollSpy();

    document.addEventListener("click", function (event) {
      var target = event.target instanceof Element ? event.target : null;
      if (!target) return;

      var toggle = target.closest("[data-theme-toggle]");
      if (toggle) {
        applyTheme(root.getAttribute("data-theme") === "dark" ? "light" : "dark", true);
        return;
      }

      var choice = target.closest("[data-theme-choice]");
      if (choice) {
        var wanted = choice.getAttribute("data-theme-choice");
        if (wanted === "system") {
          wanted = window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
        }
        applyTheme(wanted, true);
        return;
      }

      var sw = target.closest('[role="switch"]');
      if (sw && !sw.disabled) {
        sw.setAttribute("aria-checked", String(sw.getAttribute("aria-checked") !== "true"));
        return;
      }

      var radio = target.closest('.segmented > [role="radio"]');
      if (radio) {
        radio.parentElement.querySelectorAll('[role="radio"]').forEach(function (other) {
          other.setAttribute("aria-checked", String(other === radio));
        });
        return;
      }

      var step = target.closest("[data-step]");
      if (step) {
        var output = step.parentElement.querySelector("output");
        if (!output) return;
        var next = Number(output.textContent) + Number(step.getAttribute("data-step"));
        output.textContent = String(Math.min(8, Math.max(1, next)));
      }
    });
  });
})();
