importScripts('idb.js');

const CACHE = 'asp-v2';
const IMG_CACHE = 'asp-img-v1';
const MAX_IMAGES = 300; // portada ≈ 100-300 KB; el navegador también recorta solo
const SHELL = [
  './', './index.html', './style.css', './app.js', './idb.js',
  './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/icon.svg'
];

const ANILIST = 'https://graphql.anilist.co';
const esPortada = (url) => url.hostname.endsWith('anilist.co') || url.hostname.endsWith('myanimelist.net');

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE && k !== IMG_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Red-primero para el shell (así una versión nueva llega ya), caché como respaldo sin conexión.
// Las portadas van cache-first: se sirven al instante y se refrescan por detrás.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  if (url.origin !== location.origin) {
    if (!esPortada(url)) return; // el resto (API, etc.) va directo
    e.respondWith(
      caches.open(IMG_CACHE).then(async (cache) => {
        const cached = await cache.match(e.request);
        if (cached) {
          // se refresca una vez al día, no en cada visita
          if (await imgEsVieja(url.href)) {
            fetch(e.request)
              .then((res) => {
                if (res && (res.status === 200 || res.type === 'opaque')) {
                  cache.put(e.request, res.clone()).then(() => recortarImagenes()).catch(() => {});
                  self.mirror.markImg(url.href).then(() => edadImg.set(url.href, Date.now())).catch(() => {});
                }
                return res;
              })
              .catch(() => {});
          }
          return cached;
        }
        const res = await fetch(e.request);
        if (res && (res.status === 200 || res.type === 'opaque')) {
          cache.put(e.request, res.clone()).then(() => recortarImagenes()).catch(() => {});
          self.mirror.markImg(url.href).catch(() => {});
        }
        return res;
      })
    );
    return;
  }

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match('./index.html')))
  );
});

/** No deja que las portadas crezcan sin límite. */
async function recortarImagenes() {
  const cache = await caches.open(IMG_CACHE);
  const keys = await cache.keys();
  if (keys.length <= MAX_IMAGES) return;
  for (const k of keys.slice(0, keys.length - MAX_IMAGES)) await cache.delete(k);
}

/** ¿La portada cacheada es de hace más de un día? */
const edadImg = new Map();
async function imgEsVieja(url) {
  if (edadImg.has(url)) return Date.now() - edadImg.get(url) > 24 * 3600e3;
  const at = await self.mirror.imgAt(url).catch(() => 0);
  edadImg.set(url, at);
  return !at || Date.now() - at > 24 * 3600e3;
}

/* ---------- Revisión en segundo plano ---------- */

const fmtDate = (d) => {
  const mes = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return d.year ? `${d.day || '?'} ${mes[(d.month || 1) - 1]} ${d.year}` : '';
};

/** Comprueba la lista guardada: fechas nuevas y estrenos de hoy. */
async function revisarLista() {
  const list = await self.mirror.getAll();
  const meta = list.find((e) => e.key === '__meta__');
  const rows = list.filter((e) => e.key !== '__meta__');
  if (!rows.length) return;
  // no repetir la comprobación cada vez que se sincroniza
  if (meta && Date.now() - (meta.at || 0) < 3600e3) return;

  const cambios = [];
  const sinFecha = rows.filter((e) => e.anilist && !e.start?.year && !e.notified);
  if (sinFecha.length) {
    const parts = sinFecha.map((e, i) =>
      `m${i}: Media(id: ${e.anilist}) { id startDate { year month day } season seasonYear }`);
    try {
      const res = await fetch(ANILIST, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: `query {${parts.join(' ')}}` })
      });
      const json = await res.json();
      sinFecha.forEach((e, i) => {
        const m = json.data?.['m' + i];
        if (!m?.startDate?.year) return;
        e.start = m.startDate;
        e.season = m.season;
        e.seasonYear = m.seasonYear;
        e.notified = true;
        if (e.noDate) cambios.push(e);
      });
    } catch { /* sin red: se intentará en la próxima */ }
  }

  const hoy = new Date();
  const estrenos = [];
  for (const e of list) {
    if (e.premiered || !e.start?.year || !e.start?.month || !e.start?.day) continue;
    const dia = new Date(e.start.year, e.start.month - 1, e.start.day);
    if (dia > hoy) continue; // todavía no
    e.premiered = true;
    e.hoy = dia.toDateString() === hoy.toDateString();
    estrenos.push(e);
  }

  if (!cambios.length && !estrenos.length) {
    await self.mirror.putAll([...rows, { key: '__meta__', at: Date.now() }]);
    return;
  }
  await self.mirror.putAll([...rows, { key: '__meta__', at: Date.now() }]);

  const lineas = [
    ...cambios.map((e) => `${e.title} — ya tiene fecha: ${fmtDate(e.start)}`),
    ...estrenos.map((e) => (e.hoy ? `¡${e.title} se estrena hoy!` : `${e.title} ya se ha estrenado (el ${fmtDate(e.start)}) y no te avisamos`))
  ];
  const titulo = cambios.length && estrenos.length ? 'Novedades en tu lista'
    : (estrenos.length
      ? (estrenos.every((e) => e.hoy) ? '¡Se estrena hoy!'
        : (estrenos.some((e) => e.hoy) ? 'Novedades en tu lista' : 'Estrenos sin avisar'))
      : 'Ya tienen fecha');
  try {
    await self.registration.showNotification(titulo, {
      body: lineas.join('\n'),
      icon: 'icons/icon-192.png',
      badge: 'icons/icon-192.png',
      tag: 'myalist-fechas'
    });
  } catch { /* sin permiso de notificaciones */ }
}

// Chrome/Android: sincronización periódica (la app puede estar cerrada).
self.addEventListener('periodicsync', (e) => {
  if (e.tag === 'check-dates') e.waitUntil(revisarLista());
});

// One-shot: si guardaste sin conexión, se revisa al volver la red.
self.addEventListener('sync', (e) => {
  if (e.tag === 'check-dates') e.waitUntil(revisarLista());
});

// La app puede pedir la revisión directamente (no depende del permiso de sync).
self.addEventListener('message', (e) => {
  if (e.data?.type === 'check-dates') e.waitUntil(revisarLista());
});

// Al tocar la notificación, abrir la app en la lista.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          c.postMessage({ type: 'open-list' });
          return c.focus();
        }
      }
      return self.clients.openWindow('./');
    })
  );
});
