// The Layers panel, top right under the buttons: one row for each layer, with an on/off switch.
// Copyright 2026 Lono Collective. Licensed under Apache-2.0.
// - A layer brings its own row: layer.row = { name, color, note }, where note is a short text or a function giving
//   one (live counts). A layer with layer.section (an element) shows it under its row while it's on, for a list or
//   a legend. A later layer gets a row the same way.
// - A switch sets layer.show; a layer that is off draws nothing and asks the server for nothing.
// - This device remembers each switch (settings.js) and whether the panel is folded. The header's arrow and the
//   stack button left of the house button fold and open it.
import { settings, keepSwitch } from "./settings.js";

const CSS = `
#layers-panel { position: absolute; top: 44px; right: 8px; width: 300px; max-height: calc(100% - 130px); z-index: 3;
  display: flex; flex-direction: column; box-sizing: border-box; padding: 8px 10px 9px; border-radius: 6px;
  background: rgba(8, 8, 8, 0.78); color: #d8d8d8; font: 13px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif;
  user-select: none; }
#layers-panel .head { display: flex; align-items: center; justify-content: space-between; padding: 0; border: 0;
  background: transparent; color: #fff; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; cursor: pointer; }
#layers-panel .head .arrow { color: #aaa; font-size: 13px; }
#layers-panel.folded .rows { display: none; }
#layers-panel .rows { display: flex; flex-direction: column; min-height: 0; margin-top: 4px; }
#layers-panel .layer { flex: none; display: flex; flex-direction: column; border-top: 1px solid rgba(255, 255, 255, 0.08); }
#layers-panel .layer.with-section { flex: 0 1 auto; min-height: 0; }
#layers-panel .row { flex: none; display: flex; align-items: center; gap: 8px; padding: 5px 0; cursor: pointer; }
#layers-panel .dot { flex: none; width: 8px; height: 8px; border-radius: 50%; }
#layers-panel .off .dot { opacity: 0.3; }
#layers-panel .name { flex: none; width: 64px; color: #fff; }
#layers-panel .off .name { color: #aaa; }
#layers-panel .note { flex: 1; min-width: 0; overflow: hidden; color: #999; font-size: 12px; white-space: nowrap; text-overflow: ellipsis; }
#layers-panel .switch { flex: none; position: relative; width: 34px; height: 18px; padding: 0; border: 0; border-radius: 9px;
  background: #555; cursor: pointer; }
#layers-panel .switch::after { content: ""; position: absolute; top: 3px; left: 3px; width: 12px; height: 12px;
  border-radius: 50%; background: #fff; transition: left 0.15s; }
#layers-panel .switch[aria-checked="true"] { background: #57ab5a; }
#layers-panel .switch[aria-checked="true"]::after { left: 19px; }
#layers-panel .section { display: flex; flex-direction: column; min-height: 0; margin: 0 0 4px 16px; }
#layers-panel .off .section { display: none; }
`;

const el = (tag, props = {}, ...children) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...children.filter((c) => c != null && c !== ""));
  return e;
};

export class LayersPanel {
  // layers: in the order of their rows; null ones (not on this box) are left out.
  constructor(globe, layers = []) {
    this.globe = globe;
    this.rows = [];
    const style = document.createElement("style");
    style.textContent = CSS;
    document.head.appendChild(style);
    this.arrow = el("span", { className: "arrow" });
    this.head = el("button", { type: "button", className: "head", title: "Fold or open the layers" },
      el("span", { textContent: "Layers" }), this.arrow);
    this.head.addEventListener("click", () => this.fold());
    this.list = el("div", { className: "rows" });
    this.el = el("div", { id: "layers-panel" }, this.head, this.list);
    globe.viewer.container.appendChild(this.el);
    this.button = globe.addButton("layers", "Layers", () => this.fold(), { first: true });
    this.setFolded(settings.get("layersFolded") === true);
    for (const layer of layers) if (layer) this.add(layer);
    setInterval(() => this.render(), 1000);  // live counts, and a switch set from elsewhere (tests)
  }

  add(layer) {
    const r = layer.row || { name: layer.id };
    const sw = el("button", { type: "button", className: "switch", title: `Show ${r.name.toLowerCase()} or not` });
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-label", r.name);
    const note = el("span", { className: "note" });
    const row = el("div", { className: "row" }, el("i", { className: "dot", style: `background:${r.color || "#888"}` }),
      el("span", { className: "name", textContent: r.name }), note, sw);
    const item = el("div", { className: "layer" }, row);
    if (layer.section) {
      item.classList.add("with-section");
      item.append(el("div", { className: "section" }, layer.section));
    }
    row.addEventListener("click", () => this.set(layer, !layer.show));
    this.list.append(item);
    this.rows.push({ layer, item, sw, note });
    this.render();
  }

  set(layer, on) {
    layer.show = on;
    keepSwitch(layer.id, on);
    this.render();
  }

  fold() {
    const folded = !this.el.classList.contains("folded");
    settings.set("layersFolded", folded);
    this.setFolded(folded);
  }

  setFolded(folded) {
    this.el.classList.toggle("folded", folded);
    this.arrow.textContent = folded ? "▾" : "▴";
    this.button.setAttribute("aria-expanded", String(!folded));
  }

  render() {
    for (const { layer, item, sw } of this.rows) {
      item.classList.toggle("off", !layer.show);
      sw.setAttribute("aria-checked", String(Boolean(layer.show)));
    }
    this.renderNotes();
  }

  renderNotes() {
    for (const { layer, note } of this.rows) {
      const r = layer.row || {};
      const text = (typeof r.note === "function" ? r.note() : r.note) || "";
      if (note.textContent !== text) {
        note.textContent = text;
        note.title = text;
      }
    }
  }
}
