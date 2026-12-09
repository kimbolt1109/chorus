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
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  pencil: '<path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="3"/><path d="M5 15V7a3 3 0 0 1 3-3h8"/>',
  trash:
    '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7"/><path d="M20 5v6h-6"/>',
  terminal: '<path d="m5 8 4 4-4 4M12 16h7"/>',
  window: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 10h18"/>',
  alert: '<path d="M12 4 2.8 19.5h18.4z"/><path d="M12 10v4.5M12 17.5h0"/>',
  chevron: '<path d="m9 6 6 6-6 6"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
  import: '<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
};
const SPRITES = {
  uriel: {
    from: "#2358A6",
    to: "#6093E8",
    dot: "#F8FAFF",
    eye: "#FDE68A",
    grid: ["..###..", ".#...#.", "#.*o*.#", "##*#*##", ".#*#*#.", "..#*#..", "...#..."],
  },
  claude: {
    dot: "#191919",
    eye: "#FFF7F3",
    grid: [".#...#.", ".#####.", "##o#o##", "#######", ".#####.", ".#.#.#.", "......."],
  },
  codex: {
    dot: "#141B2D",
    eye: "#F8FAFF",
    grid: [".#...#.", "#######", "#o###o#", ".##*##.", ".#####.", "..###..", "..#.#.."],
  },
  antigravity: {
    dot: "#141B2D",
    eye: "#FFFFFF",
    grid: ["...*...", "..###..", ".#o#o#.", "*#####*", ".#...#.", ".#.#.#.", "......."],
  },
  opencode: {
    dot: "#102820",
    eye: "#F5FFFC",
    grid: ["#.....#", "##...##", "#######", "#o###o#", ".#####.", "..#*#..", "...#..."],
  },
  qwen: {
    dot: "#2B1F08",
    eye: "#FFFBF0",
    grid: ["#..#..#", ".#####.", "#o###o#", "#######", ".#####.", "..#.#..", "......."],
  },
  custom: {
    dot: "#1B2438",
    eye: "#F8FAFF",
    grid: [".......", ".#####.", ".#o#o#.", ".#####.", ".#.#.#.", ".......", "......."],
  },
};
const dotSvg = (id, cls = "voice__svg", withDisc = false) => {
  const s = SPRITES[id];
  const dots = [];
  for (let y = 0; y < 7; y++) {
    for (let x = 0; x < 7; x++) {
      const ch = s.grid[y][x];
      if (ch === ".") continue;
      const cx = (5.4 + x * 2.2).toFixed(2);
      const cy = (5.4 + y * 2.2).toFixed(2);
      const fill = ch === "#" ? s.dot : s.eye;
      const r = ch === "o" ? "0.92" : "0.86";
      dots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"/>`);
    }
  }
  const disc = withDisc
    ? `<defs><linearGradient id="uriel-m" x1="0%" y1="0%" x2="100%" y2="100%"><stop offset="0%" stop-color="${s.from}"/><stop offset="100%" stop-color="${s.to}"/></linearGradient></defs><circle cx="12" cy="12" r="12" fill="url(#uriel-m)"/>`
    : "";
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${disc}${dots.join("")}</svg>`;
};
const mark = (cls = "") => dotSvg("uriel", `mark ${cls}`.trim(), true);
const page = document.body.dataset.page;
const cur = (name) => (page === name ? ' aria-current="page"' : "");
document.getElementById("rail").innerHTML = `
  <div class="brand">${mark()}<span class="brand__name">Uriel</span></div>
  <nav class="rail__scroll" aria-label="Threads, councils and team runs">
    <button class="row"${cur("today")}><span class="voice voice--group">${svg('<path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6h-6v6H5a1 1 0 0 1-1-1z"/>')}</span><span class="row__title">Today</span><span class="count" aria-label="2 need you">2</span></button>
    <div class="rail__label"><span>uriel</span><button class="icon-btn" aria-label="New in uriel" style="width:28px;height:28px">${svg(ICON.plus, "icon icon--sm")}</button></div>
    <button class="row"${cur("thread")}><span class="voice voice--claude">${dotSvg("claude")}</span><span class="row__title">Fix rounding in ledger export</span>${mark("mark--sm mark--speak")}</button>
    <button class="row"><span class="voice voice--group">${svg(ICON.team)}</span><span class="row__title">Resume and backpressure</span><span class="row__meta">3 of 7</span></button>
    <button class="row"><span class="voice voice--antigravity">${dotSvg("antigravity")}</span><span class="row__title">Tune the harbor map layout</span>${mark("mark--sm mark--speak")}</button>
    <button class="row"><span class="voice voice--codex">${dotSvg("codex")}</span><span class="row__title">Replay harness for Codex fixtures</span><span class="dot" aria-label="Needs you"></span></button>
    <div class="rail__label"><span>ledgerline</span></div>
    <button class="row row--unread"><span class="voice voice--codex">${dotSvg("codex")}</span><span class="row__title">Verify the reconciled exports</span><span class="row__meta">12m</span></button>
    <button class="row"${cur("council")}><span class="voice voice--group">${svg(ICON.council)}</span><span class="row__title">Move the event store to WAL?</span><span class="row__meta">1h</span></button>
    <button class="row"><span class="voice voice--opencode">${dotSvg("opencode")}</span><span class="row__title">Draft the visitor guide</span><span class="row__meta">1d</span></button>
  </nav>
  <div class="limits" aria-label="Subscription limits">
    <div class="limit"><span>Claude · 5-hour</span><span class="limit__pct">62%</span><div class="limit__track"><div class="limit__fill" style="width:62%"></div></div></div>
    <div class="limit"><span>Codex · week</span><span class="limit__pct">31%</span><div class="limit__track"><div class="limit__fill" style="width:31%"></div></div></div>
    <div class="limit limit--near"><span>Antigravity · Gemini pool</span><span class="limit__pct">84%</span><div class="limit__track"><div class="limit__fill" style="width:84%"></div></div></div>
  </div>
  <div class="rail__foot">
    <button class="icon-btn" aria-label="Workflows">${svg(ICON.flow)}</button>
    <button class="icon-btn"${cur("timers")} aria-label="Timers">${svg(ICON.clock)}</button>
    <button class="icon-btn"${cur("usage")} aria-label="Usage">${svg(ICON.usage)}</button>
    <span class="spacer"></span>
    <button class="icon-btn"${cur("settings")} aria-label="Settings">${svg(ICON.settings)}</button>
  </div>`;
// Placeholders keep page markup short: a voice disc, an icon or the Uriel mark is drawn here.
document.querySelectorAll("[data-voice]").forEach((el) => {
  el.innerHTML = dotSvg(el.dataset.voice);
});
document.querySelectorAll("[data-icon]").forEach((el) => {
  const size = el.dataset.size === "sm" ? " icon--sm" : "";
  el.outerHTML = svg(ICON[el.dataset.icon], `icon${size}`);
});
document.querySelectorAll("[data-mark]").forEach((el) => {
  el.outerHTML = mark(el.dataset.mark);
});
const theme = new URLSearchParams(location.search).get("theme");
if (theme === "dark" || theme === "light") document.documentElement.dataset.theme = theme;
