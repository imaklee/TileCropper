// UI state hub: split ratios, panel tab, tool mode, interface language, hovered/selected tile, timings.
// Components only read and write this object and subscribe via subscribeUi; persistence lives in main.js.
export const ui = {
  tab: 'inspector',   // Bottom-right panel tab: inspector | export | stats
  panMode: false,     // Canvas tool: false = select/marquee, true = pan
  lang: 'zh-CN',      // Interface locale code (zh-CN | en), backed by src/locales/*.po
  ph: 0.42,           // Bottom-right panel height ratio (0.25..0.65)
  sample: 'ref',      // Current sample/project name
  evalMs: 0,          // Last evaluation time (ms)
  exportMs: null,     // Last export time (ms); null when nothing has been exported yet
  saveState: 'saved'  // saved | dirty | saving
};

const subs = [];

export function subscribeUi(fn) {
  if (typeof fn === 'function') subs.push(fn);
  return function unsubscribe() {
    const i = subs.indexOf(fn);
    if (i >= 0) subs.splice(i, 1);
  };
}

export function setUi(patch) {
  let changed = false;
  Object.keys(patch).forEach(function (k) {
    if (ui[k] !== patch[k]) { ui[k] = patch[k]; changed = true; }
  });
  if (changed) subs.forEach(function (fn) { try { fn(ui); } catch (e) { /* a failing subscriber must not break the others */ } });
  return changed;
}
