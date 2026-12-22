# Proxy de MyAnimeList (Cloudflare Worker)

`api.myanimelist.net` **no tiene CORS**: el preflight responde `405` y no devuelve
`Access-Control-Allow-Origin`. Tampoco el endpoint de token (`myanimelist.net/v1/oauth2/token`).
Por eso una PWA no puede llamar a MAL directamente: hace falta este proxy.

Hace dos cosas:
1. **Login** con OAuth2 + PKCE (método `plain`, el único que admite MAL). El secreto, si lo hay,
   se queda en el Worker: la PWA nunca lo ve.
2. **Proxy de `/v2/*`** hacia `api.myanimelist.net/v2/*` añadiendo la cabecera `X-MAL-CLIENT-ID`.

## Puesta en marcha

1. Registra la app en <https://myanimelist.net/apiconfig>:
   - Tipo de app: **Other** (pública, sin secreto) → usa PKCE y no necesitas `MAL_CLIENT_SECRET`.
   - Redirect URL: `https://<tu-worker>.workers.dev/callback`.
   - Anota el **Client ID**.
2. Despliega el Worker:

   ```bash
   cd worker
   npm i -g wrangler
   wrangler login
   wrangler secret put MAL_CLIENT_ID     # pega el Client ID
   wrangler secret put MAL_CLIENT_SECRET # solo si tu app es privada
   wrangler deploy
   ```

   Opcional: `wrangler.toml` → `[vars] APP_ORIGIN = "https://tetradogpwa.github.io"` para
   limitar los orígenes permitidos.
3. En la PWA, abre **Cuenta** y pega la URL del Worker (`https://<tu-worker>.workers.dev`).
   Se guarda en el navegador; también puedes fijarla en `app.js` (`MAL_PROXY`) para no pedirla.

## Notas

- `MAL_CLIENT_ID` es público (no es un secreto), pero el proxy lo añade por ti para que la PWA
  no dependa de él.
- El token que devuelve el login llega en el fragmento de la URL (`#mal_token=...`) y la PWA lo
  guarda en `localStorage`. Mal token dura poco; cuando caduca, "Desconectar" y volver a conectar.
- El Worker no guarda nada: es stateless, solo reenvía.
