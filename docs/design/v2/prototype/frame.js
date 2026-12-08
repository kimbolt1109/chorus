// Shared rail for the prototype pages. Prototype convenience only; the app builds this in React.
const svg = (body, cls = "icon") =>
  `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const ICON = {
  team: '<circle cx="9" cy="8" r="3"/><path d="M3 20c0-3 3-5 6-5s6 2 6 5"/><path d="M16 5a3 3 0 0 1 0 6M21 20c0-2-1-4-3-4.6"/>',
  council: '<path d="M4 6h16v10H9l-5 4z"/>',
  flow: '<path d="M7 5v14l11-7z"/>',
  usage: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  settings:
    '<path d="M4 6h8M18 6h2M4 12h2M12 12h8M4 18h10M20 18h0"/><circle cx="15" cy="6" r="2.2"/><circle cx="9" cy="12" r="2.2"/><circle cx="17" cy="18" r="2.2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
};
const mark = (cls = "") =>
  `<svg class="mark ${cls}" viewBox="0 0 24 24" aria-hidden="true"><rect x="3.5" y="9" width="4.5" height="11" rx="2.25" fill="currentColor"/><rect x="9.75" y="4" width="4.5" height="16" rx="2.25" fill="currentColor"/><rect x="16" y="11.5" width="4.5" height="8.5" rx="2.25" fill="currentColor"/></svg>`;
const page = document.body.dataset.page;
const cur = (name) => (page === name ? ' aria-current="page"' : "");
document.getElementById("rail").innerHTML = `
  <div class="brand">${mark()}<span class="brand__name">Chorus</span></div>
  <nav class="rail__scroll" aria-label="Threads, councils and team runs">
    <button class="row"${cur("today")}><span class="voice voice--group">${svg('<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"/>')}</span><span class="row__title">Today</span><span class="count" aria-label="2 need you">2</span></button>
    <div class="rail__label"><span>chorus</span><button class="icon-btn" aria-label="New in chorus" style="width:28px;height:28px">${svg(ICON.plus, "icon icon--sm")}</button></div>
    <button class="row"${cur("thread")}><span class="voice voice--claude">Cl</span><span class="row__title">Fix rounding in ledger export</span>${mark("mark--sm mark--speak")}</button>
    <button class="row"><span class="voice voice--group">${svg(ICON.team)}</span><span class="row__title">Resume and backpressure</span><span class="row__meta">3 of 7</span></button>
    <button class="row"><span class="voice voice--antigravity">Ag</span><span class="row__title">Tune the harbor map layout</span>${mark("mark--sm mark--speak")}</button>
    <button class="row"><span class="voice voice--codex">Cx</span><span class="row__title">Replay harness for Codex fixtures</span><span class="dot" aria-label="Needs you"></span></button>
    <div class="rail__label"><span>ledgerline</span></div>
    <button class="row row--unread"><span class="voice voice--codex">Cx</span><span class="row__title">Verify the reconciled exports</span><span class="row__meta">12m</span></button>
    <button class="row"><span class="voice voice--group">${svg(ICON.council)}</span><span class="row__title">Move the event store to WAL?</span><span class="row__meta">1h</span></button>
    <button class="row"><span class="voice voice--opencode">Oc</span><span class="row__title">Draft the visitor guide</span><span class="row__meta">1d</span></button>
  </nav>
  <div class="limits" aria-label="Subscription limits">
    <div class="limit"><span>Claude · 5-hour</span><span class="limit__pct">62%</span><div class="limit__track"><div class="limit__fill" style="width:62%"></div></div></div>
    <div class="limit"><span>Codex · week</span><span class="limit__pct">31%</span><div class="limit__track"><div class="limit__fill" style="width:31%"></div></div></div>
    <div class="limit limit--near"><span>Antigravity · Gemini pool</span><span class="limit__pct">84%</span><div class="limit__track"><div class="limit__fill" style="width:84%"></div></div></div>
  </div>
  <div class="rail__foot">
    <button class="icon-btn" aria-label="Workflows">${svg(ICON.flow)}</button>
    <button class="icon-btn" aria-label="Timers">${svg(ICON.clock)}</button>
    <button class="icon-btn" aria-label="Usage">${svg(ICON.usage)}</button>
    <span class="spacer"></span>
    <button class="icon-btn" aria-label="Settings">${svg(ICON.settings)}</button>
  </div>`;
const theme = new URLSearchParams(location.search).get("theme");
if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
