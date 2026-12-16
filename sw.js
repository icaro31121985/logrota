// LogRota — funcionamento offline do aplicativo
// A tela abre mesmo sem internet; montar a rota e buscar endereços precisam de conexão.
var VERSAO = 'logrota-v22';
var APP = ['./', './index.html', './manifest.webmanifest', './icon-192.png', './icon-512.png', './apple-touch-icon.png', './favicon-32.png'];
var BIBLIOTECAS = [
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/2.16.105/pdf.worker.min.js',
  'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js',
  'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'
];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(VERSAO).then(function (c) {
    return c.addAll(APP).then(function () {
      return Promise.all(BIBLIOTECAS.map(function (u) { return c.add(u).catch(function () {}); }));
    });
  }).then(function () { return self.skipWaiting(); }));
});

self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (nomes) {
    return Promise.all(nomes.filter(function (n) { return n !== VERSAO && n !== 'logrota-ibge'; }).map(function (n) { return caches.delete(n); }));
  }).then(function () { return self.clients.claim(); }));
});

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') return;                              // API (POST) vai direto para a internet
  var url = new URL(req.url);
  if (url.hostname.indexOf('google') >= 0) return;               // Google/Apps Script: sempre internet
  if (url.pathname.indexOf('/dados/') >= 0) return;              // banco do IBGE: o app guarda à parte (logrota-ibge)
  if (req.mode === 'navigate' || url.pathname.slice(-10) === 'index.html') {
    // Tela do app: tenta a versão nova primeiro; sem internet, usa a guardada
    e.respondWith(fetch(req.url, { cache: 'no-cache' }).then(function (r) {
      var copia = r.clone(); caches.open(VERSAO).then(function (c) { c.put('./index.html', copia); });
      return r;
    }).catch(function () { return caches.match('./index.html'); }));
    return;
  }
  // Ícones e bibliotecas: usa o guardado; se não tiver, busca e guarda
  e.respondWith(caches.match(req).then(function (achado) {
    return achado || fetch(req).then(function (r) {
      if (r.ok && (url.origin === self.location.origin || BIBLIOTECAS.indexOf(req.url) >= 0)) {
        var copia = r.clone(); caches.open(VERSAO).then(function (c) { c.put(req, copia); });
      }
      return r;
    });
  }));
});
