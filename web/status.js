// The status line, top left: how old the forecast is and whether NOAA answered at the last check (fetch.py writes
// /lono-status.json), and a line for the map when it can't be drawn.
// Green, amber or red down its left edge. A click shrinks it to a tab with the forecast's age and a warning sign
// when something's wrong; a click on the tab opens it again. Remembered on this device.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
import { settings } from "./settings.js";

const CSS = `
#lono-status { position: absolute; top: 8px; left: 8px; max-width: min(34em, calc(100% - 200px)); z-index: 3;
  padding: 6px 24px 6px 10px; color: #eee; background: rgba(0, 0, 0, 0.65); border-left: 4px solid #888;
  border-radius: 6px; cursor: pointer; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; }
#lono-status.ok { border-left-color: #57ab5a; }
#lono-status.warn { border-left-color: #d4a72c; }
#lono-status.bad { border-left-color: #e5534b; }
#lono-status .shrink { position: absolute; top: 6px; right: 9px; color: #aaa; }
#lono-status .tab { display: none; white-space: nowrap; }
#lono-status.shrunk { padding-right: 10px; }
#lono-status.shrunk > div, #lono-status.shrunk .shrink { display: none; }
#lono-status.shrunk .tab { display: inline; }
#lono-status.warn .sign { color: #d4a72c; }
#lono-status.bad .sign { color: #e5534b; }
#lono-status .extra { color: #bbb; }
`;

function age(ms) {
  const h = Math.round(ms / 3600000);
  if (h < 1) return "under an hour";
  if (h < 48) return h + (h === 1 ? " hour" : " hours");
  return Math.round(h / 24) + " days";
}
function shortAge(ms) {
  const h = Math.round(ms / 3600000);
  if (h < 1) return "<1 h";
  if (h < 48) return h + " h";
  return Math.round(h / 24) + " days";
}
const when = (iso) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export class StatusLine {
  // extras: functions giving more lines (the map's); an empty one shows nothing.
  constructor(container, extras = []) {
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    this.extras = extras;
    this.el = document.createElement("div");
    this.el.id = "lono-status";
    this.el.setAttribute("role", "status");
    this.el.tabIndex = 0;
    this.el.innerHTML = `<div class="forecast">Lono Earth: checking the forecast…</div><div class="extra"></div>
      <span class="shrink">▴</span><span class="tab"><span class="sign"></span><span class="short">Checking…</span> ▾</span>`;
    container.appendChild(this.el);
    this.forecast = this.el.querySelector(".forecast");
    this.extra = this.el.querySelector(".extra");
    const toggle = () => {
      const shrunk = !this.el.classList.contains("shrunk");
      settings.set("status", shrunk ? "shrunk" : "open");
      this.setShrunk(shrunk);
    };
    this.el.addEventListener("click", toggle);
    this.el.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); toggle(); }
    });
    this.setShrunk(settings.get("status") === "shrunk");
    this.refresh();
    setInterval(() => this.refresh(), 5 * 60 * 1000);
    setInterval(() => this.showExtras(), 1000);
  }

  setShrunk(shrunk) {
    this.el.classList.toggle("shrunk", shrunk);
    this.el.title = shrunk ? "Click to open the status line" : "Click to shrink it to a tab";
  }

  showExtras() {
    const lines = this.extras.map((f) => f()).filter(Boolean);
    const text = lines.join("\n");
    if (this.extra.textContent !== text) {
      this.extra.textContent = text;
      this.extra.style.whiteSpace = "pre-line";
    }
  }

  // level: "ok" (green), "warn" (amber) or "bad" (red); short: the tab's text.
  show(text, level, short) {
    this.forecast.textContent = text;
    this.el.querySelector(".short").textContent = short;
    this.el.querySelector(".sign").textContent = level === "ok" ? "" : "⚠︎ ";
    this.el.classList.remove("ok", "warn", "bad");
    this.el.classList.add(level);
  }

  async refresh() {
    let r;
    try {
      r = await fetch("/lono-status.json?t=" + Date.now());
    } catch (e) {
      return this.show("Lono Earth: can't reach the server.", "bad", "Can't reach the server");
    }
    if (r.status !== 200) return this.show("Lono Earth: no forecast yet. The server is getting its first one.", "warn", "No forecast yet");
    let s;
    try { s = await r.json(); } catch (e) { return; }
    const now = Date.now();
    if (!s.run) {
      const d = s.downloading;
      return this.show(d ? "Downloading the first forecast: " + d.steps_done + " of " + d.steps_total + " steps…"
                         : "No forecast yet. The server is getting its first one.", "warn", "No forecast yet");
    }
    const runAge = now - Date.parse(s.run);
    let text = "Forecast from NOAA (GFS model), run " + when(s.run) + ", " + age(runAge) + " old.";
    let short = shortAge(runAge) + " old";
    let level = runAge < 12 * 3600000 ? "ok" : "warn";
    if (s.forecast_ran_out) {
      text = "This forecast ended " + when(s.last_valid) + ". The globe shows its last step.";
      short = "Forecast ended";
      level = "bad";
    } else if (runAge > 48 * 3600000) {
      text += " Each day further out is less reliable.";
    }
    if (s.last_check && s.last_check_ok === false) {
      text += " No connection at the last check (" + age(now - Date.parse(s.last_check)) + " ago).";
      short += ", no NOAA";
      if (level === "ok") level = "warn";
    }
    if (s.downloading) text += " Downloading a newer run: " + s.downloading.steps_done + " of " + s.downloading.steps_total + ".";
    this.show(text, level, short);
  }
}
