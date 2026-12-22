# Temporada Anime (PWA)

PWA estática (sin build, sin dependencias) que muestra:

- **Temporadas**: en la barra fija tienes ◀ ▶ para cambiar de temporada y el botón con el nombre
  de la actual abre el desplegable con todas las temporadas. Solo se listan las que tienen animes
  (se comprueba con una única consulta al abrir la app) y las flechas saltan de una a otra sin
  pasar por las vacías.
- **Later**: los animes anunciados que todavía **no tienen fecha** de estreno.
- **Mi lista**: los animes que marcas como *planificados*, guardados en `localStorage`. Cada uno
  muestra su fecha de estreno y su temporada, y la app te avisa con una **notificación del
  navegador** cuando (a) lo que guardaste sin fecha ya tiene fecha o (b) se estrena hoy.
- **Service worker**: además de la app sin conexión, el SW revisa tu lista en segundo plano
  (Periodic Background Sync en Chrome/Android con la PWA instalada) y lanza la notificación
  aunque la app esté cerrada. Para poder hacerlo, la lista se espeja en IndexedDB (`idb.js`).
- **Te decimos si tu navegador lo permite**: al abrir *Mi lista* se consulta al navegador
  (`periodicSync`, permiso de sincronización en segundo plano y permiso de notificaciones) y se
  muestra el estado: si no hay avisos con la app cerrada, la app te recuerda que la abras de vez
  en cuando y, al entrar, te avisa de lo que **se ha estrenado sin que vieras el aviso** (además
  de lo que ya tiene fecha).
- **Portadas cacheadas**: el SW guarda las imágenes de AniList/MAL (las de todas las temporadas
  que visites) y las refresca **una vez al día**, con un tope de 300 portadas.

## Cuenta: MyAnimeList (oculto de momento)

La sincronización con MAL está implementada pero **sin interfaz**: `worker/` (proxy) + las funciones
`malSync()`, `malConnect()` y `malLogout()` de `app.js`. Cuando quieras activarla, mira
[`worker/README.md`](worker/README.md) y saca el panel del `<div id="acct">` de `index.html`.

Por qué hace falta el proxy: la API de MAL **no tiene CORS** (`api.myanimelist.net` y
`myanimelist.net/v1/oauth2/token` responden `405` al preflight), así que una PWA no puede llamarla
directamente. El Worker hace el login con OAuth2 + PKCE (método `plain`, el único que admite MAL),
guarda el secreto allí y proxea `/v2/*` con la cabecera `X-MAL-CLIENT-ID`.

## ¿Por qué el catálogo sigue en AniList?

Porque funciona sin backend (CORS abierto, sin clave) y así la PWA sirve tal cual desde GitHub
Pages. El catálogo trae `idMal` de cada anime, que es con lo que se enlaza a MAL y con lo que se
sincronizaría tu lista. Con el proxy desplegado, cambiar el catálogo a MAL es sustituir las
consultas de `gql()` por llamadas al proxy.

## Uso

```bash
cd Proyectos/AnimeSeason-PWA
python3 serve.py 8080          # http://localhost:8080  (sin caché: ves siempre lo último)
```

> `serve.py` es un `http.server` con `Cache-Control: no-store`. Con el de Python a secas, el
> navegador cachea los ficheros y te enseña versiones viejas al retocar el código.

Desde el móvil o el navegador, "Instalar aplicación" (Chrome/Edge: icono en la barra de
direcciones). El service worker cachea el shell y los datos se cachean en `localStorage`, así que
la app abre sin conexión.

## Tests

```bash
npm test
```

Sin dependencias: `test/core.test.js` (temporadas, fechas, textos de la tarjeta y comprobaciones
de los ficheros) y `worker/worker.test.mjs` (login PKCE, canje del código y proxy de la API).

## Despliegue

Es estático: vale cualquier hosting (GitHub Pages, Netlify, Cloudflare Pages). En GitHub Pages,
sirve la raíz del repo y usa `/` como *branch* de publicación.

## Archivos

| Archivo | Para qué |
|---|---|
| `index.html` | estructura de la app |
| `style.css` | estilos (tema oscuro) |
| `app.js` | datos, render, lista local y avisos |
| `core.js` | lógica de temporadas y fechas (la usan la app, el SW y los tests) |
| `idb.js` | espejo de la lista en IndexedDB (lo lee el service worker) |
| `sw.js` | service worker: offline, caché de portadas y revisión en segundo plano |
| `serve.py` | servidor local sin caché |
| `test/` | tests de la lógica (`npm test`) |
| `manifest.webmanifest` | datos de instalación |
| `icons/` | iconos PNG + SVG |
| `worker/` | proxy de MyAnimeList (Cloudflare Worker) |

## Límites conocidos

- La API de AniList limita a 30–90 peticiones/minuto; la app cachea los resultados (3 h la
  temporada, 12 h los próximos) para no gastar cuota.
- El token de MAL caduca; cuando pasa, *Desconectar* y volver a conectar. La app no renueva el
  token por sí sola.
- La lista local no se sincroniza entre dispositivos; para eso, la cuenta de MAL.
