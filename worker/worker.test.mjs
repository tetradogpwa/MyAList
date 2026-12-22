/* Tests del proxy de MyAnimeList (sin dependencias):
   node worker/worker.test.mjs */
import assert from 'node:assert/strict';
import worker from './worker.js';

const env = { MAL_CLIENT_ID: 'abc123', APP_ORIGIN: 'http://localhost:8080' };
const app = 'http://localhost:8080/';
const realFetch = globalThis.fetch;
const pruebas = [];
const test = (nombre, fn) => pruebas.push([nombre, fn]);

function fakeToken(respuesta = { access_token: 'TOKEN123', expires_in: 3600, refresh_token: 'R1' }) {
  globalThis.fetch = async (url, init) => {
    tokenCalls.push({ url: String(url), body: init?.body });
    return new Response(JSON.stringify(respuesta), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
}
let tokenCalls = [];

test('/auth redirige a MAL con PKCE plain y cookie', async () => {
  tokenCalls = [];
  const r = await worker.fetch(new Request('https://w.test/auth?redirect=' + encodeURIComponent(app)), env);
  assert.equal(r.status, 302);
  const loc = new URL(r.headers.get('Location'));
  assert.equal(loc.origin + loc.pathname, 'https://myanimelist.net/v1/oauth2/authorize');
  assert.equal(loc.searchParams.get('response_type'), 'code');
  assert.equal(loc.searchParams.get('client_id'), 'abc123');
  assert.equal(loc.searchParams.get('code_challenge_method'), 'plain');
  const cookie = r.headers.get('Set-Cookie');
  assert.ok(/HttpOnly/.test(cookie) && /SameSite=Lax/.test(cookie));
  const [verifier, state] = decodeURIComponent(cookie.match(/mal_pkce=([^;]+)/)[1]).split('|');
  assert.equal(loc.searchParams.get('code_challenge'), verifier, 'PKCE plain: challenge == verifier');
  assert.ok(verifier.length >= 43 && verifier.length <= 128, 'el verifier debe medir 43-128');
  assert.equal(loc.searchParams.get('state'), state);
});

test('/callback canjea el código y vuelve a la app con el token', async () => {
  tokenCalls = [];
  fakeToken();
  const r1 = await worker.fetch(new Request('https://w.test/auth?redirect=' + encodeURIComponent(app)), env);
  const cookie = r1.headers.get('Set-Cookie').split(';')[0];
  const state = new URL(r1.headers.get('Location')).searchParams.get('state');
  const r2 = await worker.fetch(
    new Request(`https://w.test/callback?code=CODE123&state=${state}`, { headers: { Cookie: cookie } }), env);
  const back = new URL(r2.headers.get('Location'));
  assert.equal(back.origin + back.pathname, app);
  assert.match(back.hash, /mal_token=TOKEN123/);
  const body = String(tokenCalls[0].body);
  assert.match(body, /code=CODE123/);
  assert.match(body, /grant_type=authorization_code/);
  assert.match(body, /code_verifier=/);
});

test('/callback rechaza un state que no coincide', async () => {
  fakeToken();
  const r1 = await worker.fetch(new Request('https://w.test/auth?redirect=' + encodeURIComponent(app)), env);
  const cookie = r1.headers.get('Set-Cookie').split(';')[0];
  const r2 = await worker.fetch(
    new Request('https://w.test/callback?code=CODE123&state=otro', { headers: { Cookie: cookie } }), env);
  assert.match(new URL(r2.headers.get('Location')).hash, /mal_error=state_mismatch/);
});

test('el round-trip aguanta 200 veces (el verifier puede llevar puntos)', async () => {
  fakeToken();
  for (let i = 0; i < 200; i++) {
    const a = await worker.fetch(new Request('https://w.test/auth?redirect=' + encodeURIComponent(app)), env);
    const cookie = a.headers.get('Set-Cookie').split(';')[0];
    const state = new URL(a.headers.get('Location')).searchParams.get('state');
    const b = await worker.fetch(
      new Request(`https://w.test/callback?code=C&state=${state}`, { headers: { Cookie: cookie } }), env);
    assert.match(new URL(b.headers.get('Location')).hash, /mal_token=TOKEN123/);
  }
});

test('el proxy añade X-MAL-CLIENT-ID y reenvía Authorization', async () => {
  let pedido = null;
  globalThis.fetch = async (url, init) => {
    pedido = { url: String(url), headers: init.headers };
    return new Response('{"id":1}', { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  const r = await worker.fetch(new Request('https://w.test/v2/users/@me/animelist?limit=10', {
    headers: { Authorization: 'Bearer TOKEN123', Cookie: 'mal_pkce=x', Origin: 'http://localhost:8080' }
  }), env);
  assert.equal(pedido.url, 'https://api.myanimelist.net/v2/users/@me/animelist?limit=10');
  assert.equal(pedido.headers.get('X-MAL-CLIENT-ID'), 'abc123');
  assert.equal(pedido.headers.get('Authorization'), 'Bearer TOKEN123');
  assert.equal(pedido.headers.get('Cookie'), null, 'no hay que reenviar cookies');
  assert.equal(pedido.headers.get('Origin'), null);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8080');
});

test('el preflight responde con los CORS correctos', async () => {
  const r = await worker.fetch(new Request('https://w.test/v2/anime/1/my_list_status', { method: 'OPTIONS' }), env);
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('Access-Control-Allow-Origin'), 'http://localhost:8080');
  assert.match(r.headers.get('Access-Control-Allow-Headers'), /Authorization/);
  assert.match(r.headers.get('Access-Control-Allow-Methods'), /PUT/);
});

globalThis.fetch = realFetch;

let ok = 0;
for (const [nombre, fn] of pruebas) {
  try {
    await fn();
    ok++;
    console.log('  ✓ ' + nombre);
  } catch (e) {
    console.error('  ✗ ' + nombre + '\n      ' + e.message);
  }
}
console.log(`\n${ok}/${pruebas.length} pruebas correctas`);
process.exit(ok === pruebas.length ? 0 : 1);
