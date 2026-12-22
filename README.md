# Temporada Anime (PWA)

PWA estática (sin build, sin dependencias) que muestra:

- **Temporadas**: en la barra fija tienes ◀ ▶ para cambiar de temporada y el botón con el nombre
  de la actual abre el desplegable con todas las temporadas. Solo se listan las que tienen animes
  (se comprueba con una única consulta a AniList al abrir la app) y las flechas saltan de una a
  otra sin pasar por las vacías.
- **Later**: los animes anunciados que todavía **no tienen fecha** de estreno.
- **Mi lista**: los animes que marcas como *planificados*, guardados en `localStorage`.

Opcionalmente puedes **conectar tu cuenta de AniList** para sincronizar esa lista con tu perfil
(importar y subir estados *Planificado / Viendo / Completado*).

## ¿Por qué AniList y no la API de MyAnimeList?

La API oficial de MyAnimeList (`api.myanimelist.net/v2`) **sí** se puede usar, pero hoy no es
práctica para una PWA sólo de cliente:

| | MAL API v2 | Jikan | AniList |
|---|---|---|---|
| Clave | `X-MAL-CLIENT-ID` (registro de app) | ninguna | ninguna |
| CORS | **no** (el preflight responde `405`) | sí | sí (`*`) |
| Login | OAuth2, exige *client secret* → hace falta backend | no | OAuth2 implicit, token en el navegador |

Medido hoy: `OPTIONS /v2/anime/1` → `405`, `GET /v2/anime/1` → `403`; `api.jikan.moe` no responde
desde esta red. Sin CORS, una PWA estática no puede llamar a MAL: habría que montar un proxy
(Cloudflare Worker, etc.) que añada la cabecera. AniList expone los mismos datos de catálogo
(incluye `idMal`, con el que se enlaza a la ficha de MAL en cada tarjeta) y sí admite CORS, así que
la app funciona con **cero backend**.

Si en el futuro quieres datos exclusivos de MAL (o读写 de la lista de MAL), el camino es:
proxy con `X-MAL-CLIENT-ID` + flujo OAuth2 de MAL en ese proxy. La app está preparada para
cambiar de fuente: todo el acceso a datos está en `app.js` (`gql()`).

## Uso

```bash
cd Proyectos/AnimeSeason-PWA
python3 -m http.server 8080     # http://localhost:8080
```

Desde el móvil o el navegador, "Instalar aplicación" (Chrome/Edge: icono en la barra de
direcciones). El service worker cachea el shell y los datos se cachean en `localStorage`, así que
la app abre sin conexión.

### Conectar AniList

1. Crea una app en <https://anilist.co/settings/developer> con la URL de redirección
   `http://localhost:8080/` (o la de tu despliegue).
2. Copia el **Client ID** en el panel "Cuenta" de la app y pulsa *Conectar con AniList*.
3. *Sincronizar* sube tus estados locales y trae la lista de tu perfil.

El Client ID y el token se guardan en el navegador; el token vale un año.

## Despliegue

Es estático: vale cualquier hosting (GitHub Pages, Netlify, Cloudflare Pages). En GitHub Pages,
sirve la raíz del repo y usa `/` como *branch* de publicación.

## Archivos

| Archivo | Para qué |
|---|---|
| `index.html` | estructura de la app |
| `style.css` | estilos (tema oscuro) |
| `app.js` | datos, render, lista local y OAuth de AniList |
| `sw.js` | service worker (offline) |
| `manifest.webmanifest` | datos de instalación |
| `icons/` | iconos PNG + SVG |

## Límites conocidos

- La API de AniList limita a 30–90 peticiones/minuto; la app cachea los resultados (3 h la
  temporada, 12 h los próximos) para no gastar cuota.
- Al sincronizar se suben estados y se importan entradas; **no se borran** entradas de tu perfil
  de AniList desde la app (borrar es local).
- La lista local no se sincroniza entre dispositivos; para eso, la cuenta de AniList.
