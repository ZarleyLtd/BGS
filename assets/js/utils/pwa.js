/**
 * Installable app (Edison-style PWA): registers the root sw.js.
 * Load in <head> on every production page, after the manifest link.
 * The path is resolved from this script (<root>/assets/js/utils/pwa.js), so it works from any folder.
 */
(function () {
  var script = document.currentScript;
  if (!script || !script.src) return;
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  var root = new URL('../../../', script.src);
  navigator.serviceWorker.register(new URL('sw.js', root).href).catch(function () {});
})();
