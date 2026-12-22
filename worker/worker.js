/**
 * Proxy de MyAnimeList para la PWA "Mi lista".
 *
 * Hace dos cosas:
 *  1) OAuth2 con PKCE (método `plain`, el único que admite MAL) → el navegador recibe
 *     el token y la app puede leer/escribir tu lista.
 *  2) Proxy de /v2/* hacia api.myanimelist.net añadiendo X-MAL-CLIENT-ID.
 *
 * Sin esto, api.myanimelist.net y myanimelist.net/v1/oauth2/token responden 405 al
 * preflight y no hay CORS: una PWA no puede llamarlos directamente.
 *
 * Config (wrangler secret / vars):
 *   MAL_CLIENT_ID     obligatorio  (de la app registrada en myanimelist.net/apiconfig)
 *   MAL_CLIENT_SECRET opcional    (si la app es privada; con PKCE público no hace falta)
 *   APP_ORIGIN        opcional    (origen de la PWA; por defecto '*')
 */

const MAL_API = 'https://api.myanimelist.net/v2';
const MAL_OAUTH = 'https://myanimelist.net/v1/oauth2';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = {
      'Access-Control-Allow-Origin': env.APP_ORIGIN || '*',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Allow-Methods': 'GET, PUT, POST, DELETE, OPTIONS',
      'Access-Control-Max-Age': '86400'
    };
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (url.pathname === '/auth') return startAuth(url, env, cors);
    if (url.pathname === '/callback') return finishAuth(request, url, env, cors);
    if (url.pathname.startsWith('/v2/')) return proxy(request, url, env, cors);
    return new Response('MyAList proxy para la PWA de animes.\n', { headers: cors });
  }
};

const rand = (n) => {
  const abc = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-._~';
  const bytes = crypto.getRandomValues(new Uint8Array(n));
  return [...bytes].map((b) => abc[b % abc.length]).join('');
};

// Separa las partes de la cookie. '|' no está en el alfabeto de rand() ni en el
// redirect (va con encodeURIComponent), así que el split es seguro.
const SEP = '|';

/** Paso 1: mandar al usuario a la pantalla de login de MAL. */
function startAuth(url, env, cors) {
  const verifier = rand(64); // 43-128 caracteres, método plain
  const state = rand(24);
  const back = url.searchParams.get('redirect') || '';
  const redirectUri = env.MAL_REDIRECT_URI || new URL('/callback', url.origin).href;

  const auth = new URL(MAL_OAUTH + '/authorize');
  auth.searchParams.set('response_type', 'code');
  auth.searchParams.set('client_id', env.MAL_CLIENT_ID || '');
  auth.searchParams.set('code_challenge', verifier);
  auth.searchParams.set('code_challenge_method', 'plain');
  auth.searchParams.set('state', state);
  auth.searchParams.set('redirect_uri', redirectUri);

  const headers = new Headers(cors);
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  headers.append('Set-Cookie',
    `mal_pkce=${verifier}${SEP}${state}${SEP}${encodeURIComponent(back)}; Path=/; Max-Age=600; SameSite=Lax${secure}; HttpOnly`);
  headers.append('Location', auth.href);
  return new Response(null, { status: 302, headers });
}

/** Paso 2: canjear el código por un token y devolverlo a la PWA. */
async function finishAuth(request, url, env, cors) {
  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  const cookie = (request.headers.get('Cookie') || '').match(/mal_pkce=([^;]+)/);
  const [verifier, savedState, backRaw] = cookie ? decodeURIComponent(cookie[1]).split(SEP) : [];
  const back = backRaw || '';
  const redirectUri = env.MAL_REDIRECT_URI || new URL('/callback', url.origin).href;

  const fail = (why) => new Response(null, {
    status: 302,
    headers: { ...cors, Location: back ? `${back}#mal_error=${encodeURIComponent(why)}` : '/callback?error=' + encodeURIComponent(why) }
  });
  if (!code) return fail('no_code');
  if (!verifier || savedState !== state) return fail('state_mismatch');

  const body = new URLSearchParams({
    client_id: env.MAL_CLIENT_ID || '',
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri
  });
  if (env.MAL_CLIENT_SECRET) body.set('client_secret', env.MAL_CLIENT_SECRET);

  const res = await fetch(MAL_OAUTH + '/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) return fail(json.error || 'token_error');

  const hash = new URLSearchParams({
    mal_token: json.access_token,
    mal_expires: String(json.expires_in || 0),
    mal_refresh: json.refresh_token || ''
  });
  return new Response(null, {
    status: 302,
    headers: { ...cors, Location: `${back || redirectUri}#${hash}` }
  });
}

/** Proxy de la API: añade X-MAL-CLIENT-ID y reenvía el Authorization de la PWA. */
async function proxy(request, url, env, cors) {
  const target = MAL_API + url.pathname.replace(/^\/v2/, '') + url.search;
  const headers = new Headers(request.headers);
  headers.set('X-MAL-CLIENT-ID', env.MAL_CLIENT_ID || '');
  headers.delete('Host');
  headers.delete('Origin');
  headers.delete('Cookie');
  headers.delete('Referer');

  const res = await fetch(target, {
    method: request.method,
    headers,
    body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body
  });
  const out = new Headers(cors);
  const ct = res.headers.get('Content-Type');
  if (ct) out.set('Content-Type', ct);
  return new Response(res.body, { status: res.status, headers: out });
}
