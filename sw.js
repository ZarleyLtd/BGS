// Installable app service worker (Edison-style). Precaches the app shell,
// network-first for same-origin GET, cache fallback when offline. Other origins
// (bgs-api, golfapp-api, Supabase Storage) are never cached here.
// Bump CACHE whenever SHELL changes or a page gains a JS/CSS file.
var CACHE_PREFIX = 'bgs-shell-';
var CACHE = CACHE_PREFIX + 'v12';
var SHELL = [
  './',
  './index.html',
  './outings.html',
  './scorecard.html',
  './scorecard-sidescroll.html',
  './leaderboard.html',
  './handicap-history.html',
  './gallery.html',
  './feedback.html',
  './group-score.html',
  './manifest.json',
  './assets/css/style.css',
  './assets/css/jp-logo.css',
  './assets/css/brief-message.css',
  './assets/css/confirm-dialog.css',
  './assets/css/account.css',
  './assets/css/gallery.css',
  './assets/css/feedback-report.css',
  './assets/css/feedback.css',
  './assets/css/group-score.css',
  './assets/icons/icon.svg',
  './assets/icons/icon-192.png',
  './assets/icons/icon-512.png',
  './assets/images/botanic.jpg',
  './assets/js/scripts.min.js',
  './assets/js/main.js',
  './assets/js/config/app-config.js',
  './assets/js/config/gallery-config.js',
  './assets/js/config/feedback-config.js',
  './assets/js/utils/pwa.js',
  './assets/js/utils/account-session.js',
  './assets/js/utils/api-client.js',
  './assets/js/utils/bgs-data.js',
  './assets/js/utils/brief-message.js',
  './assets/js/utils/confirm-dialog.js',
  './assets/js/utils/courses-loader.js',
  './assets/js/utils/formatters.js',
  './assets/js/utils/handicap-rules.js',
  './assets/js/utils/image-compress.js',
  './assets/js/utils/image-loader.js',
  './assets/js/utils/leaderboard-shared.js',
  './assets/js/utils/nav-active.js',
  './assets/js/utils/outing-timing.js',
  './assets/js/utils/stableford.js',
  './assets/js/components/editor-notes.js',
  './assets/js/components/feedback-report.js',
  './assets/js/components/gallery-upload.js',
  './assets/js/components/image-lightbox.js',
  './assets/js/components/jp-logo.js',
  './assets/js/components/next-outing.js',
  './assets/js/components/scorecard-photo-upload.js',
  './assets/js/pages/feedback.js',
  './assets/js/pages/gallery.js',
  './assets/js/pages/group-score.js',
  './assets/js/pages/handicap-history.js',
  './assets/js/pages/leaderboard.js',
  './assets/js/pages/scorecard.js',
  './assets/js/pages/scorecard-sidescroll.js'
];

self.addEventListener('install', function (event) {
  event.waitUntil(caches.open(CACHE).then(function (cache) {
    // Straight from the server, not the browser's own stored copies.
    return cache.addAll(SHELL.map(function (path) { return new Request(path, { cache: 'reload' }); }));
  }));
  self.skipWaiting();
});

// Other CursorSites apps share this origin (zarleyltd.github.io), so only
// delete this app's own old caches.
self.addEventListener('activate', function (event) {
  event.waitUntil(caches.keys().then(function (keys) {
    return Promise.all(keys.filter(function (key) {
      return key.indexOf(CACHE_PREFIX) === 0 && key !== CACHE;
    }).map(function (key) {
      return caches.delete(key);
    }));
  }));
  self.clients.claim();
});

self.addEventListener('fetch', function (event) {
  var url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== 'GET') return;
  // no-cache: ask the server whether each file has changed. GitHub Pages lets browsers reuse files for
  // 10 minutes, so a new release would otherwise show up late, or half old and half new.
  event.respondWith(fetch(event.request, { cache: 'no-cache' }).then(function (response) {
    var copy = response.clone();
    caches.open(CACHE).then(function (cache) { cache.put(event.request, copy); });
    return response;
  }).catch(function () {
    return caches.match(event.request);
  }));
});
