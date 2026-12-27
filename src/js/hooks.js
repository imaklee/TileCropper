// Runtime hook injection: wired by main.js at boot to avoid circular imports between
// node-dom, graph-view, menu, preview and panel.
export const hooks = {
  markDirty: function () {},
  commit: function () {},
  openMenu: function () {},
  closeMenu: function () {},
  saveView: function () {},
  exportNode: function () {},
  selectionChanged: function () {},
  tileChanged: function () {},
  tileSelected: function () {}
};
