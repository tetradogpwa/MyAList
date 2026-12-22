const API = 'https://graphql.anilist.co';
const MAL_PROXY = ''; // URL del proxy de MAL; si se fija aquí, la app no la pide al usuario

const S = {
  list: 'asp.list.v1',
  token: 'asp.malToken.v1',
  proxy: 'asp.malProxy.v1',
  cache: 'asp.cache.v1.',
  lastCheck: 'asp.lastCheck.v1'
};

const FRAG = `fragment MF on Media {
  id idMal
  title { romaji english native }
  coverImage { extraLarge medium color }
  format episodes duration status
  startDate { year month day }
  averageScore popularity genres
  studios(isMain: true) { nodes { name } }
  nextAiringEpisode { episode airingAt }
}`;

const Q_SEASON = `query($season: MediaSeason, $year: Int, $page: Int) {
  Page(page: $page, perPage: 24) {
    pageInfo { total currentPage hasNextPage }
    media(type: ANIME, season: $season, seasonYear: $year, isAdult: false, sort: POPULARITY_DESC) { ...MF }
  }
}`;

// startDate_lesser en el servidor = "sin fecha": AniList trata la fecha nula como anterior a 1970.
const Q_LATER = `query($page: Int) {
  Page(page: $page, perPage: 24) {
    pageInfo { total currentPage hasNextPage }
    media(type: ANIME, status: NOT_YET_RELEASED, isAdult: false, startDate_lesser: 1970, sort: POPULARITY_DESC) { ...MF }
  }
}`;

// Equivalencias entre OurAnimeList y MyAnimeList (para cuando se active la sincronización).
const MAL_STATUS = { PLANNING: 'plan_to_watch', CURRENT: 'watching', COMPLETED: 'completed' };
const MAL_STATUS_BACK = { plan_to_watch: 'PLANNING', watching: 'CURRENT', completed: 'COMPLETED' };

const SEASON_NAMES = { WINTER: 'Invierno', SPRING: 'Primavera', SUMMER: 'Verano', FALL: 'Otoño' };

const state = {
  tab: 'season', // 'season' | 'none' | 'list'
  season: seasonOf(new Date()),
  seasons: [], // catálogo de temporadas (id = s.SEASON.YEAR)
  hasItems: null, // id de temporada -> ¿tiene animes?
  data: {}, // clave de vista -> { items, page, hasMore, loaded }
  known: {}, // ficha de cada anime visto, para re-guardarlo
  list: loadJson(S.list, {}),
  mal: {
    token: localStorage.getItem(S.token),
    proxy: localStorage.getItem(S.proxy) || MAL_PROXY,
    user: null
  }
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
const saveList = () => {
  localStorage.setItem(S.list, JSON.stringify(state.list));
  mirrorList();
};

/* ---------- Espejo en IndexedDB (lo lee el service worker) ---------- */

let mirrorTimer;
function mirrorList() {
  clearTimeout(mirrorTimer);
  mirrorTimer = setTimeout(() => {
    const rows = Object.values(state.list).map((e) => ({
      key: e.key, anilist: e.anilist, mal: e.mal, title: e.title,
      start: e.start, season: e.season, seasonYear: e.seasonYear,
      noDate: e.noDate, notified: e.notified, premiered: e.premiered
    }));
    self.mirror?.putAll(rows).catch(() => {});
    // sincronización puntual: al volver la red, el SW revisa las fechas
    navigator.serviceWorker?.ready
      .then((reg) => reg.sync?.register('check-dates'))
      .catch(() => {});
  }, 400);
}

/** Trae del espejo lo que el service worker ya averiguó (fechas ya stitchadas). */
async function mergeMirror() {
  try {
    const rows = await self.mirror.getAll();
    let changed = false;
    for (const r of rows) {
      const e = state.list[r.key];
      if (!e) continue;
      if (r.start?.year && !e.start?.year) {
        e.start = r.start; e.season = r.season; e.seasonYear = r.seasonYear; changed = true;
      }
      if (r.notified) e.notified = true;
      if (r.premiered) e.premiered = true;
    }
    if (changed) saveList();
  } catch { /* sinIndexedDB */ }
}

/** Revisión en segundo plano (Chrome/Android con la PWA instalada). */
let bgSync = false;
async function registerPeriodicSync() {
  if (!('periodicSync' in navigator)) return false;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (navigator.permissions) {
      const st = await navigator.permissions.query({ name: 'periodic-background-sync' });
      if (st.state !== 'granted') return false;
    }
    await reg.periodicSync.register('check-dates', { minInterval: 12 * 3600e3 });
    return true;
  } catch { return false; }
}

function seasonOf(d) {
  const m = d.getMonth() + 1, y = d.getFullYear();
  if (m <= 3) return { season: 'WINTER', year: y };
  if (m <= 6) return { season: 'SPRING', year: y };
  if (m <= 9) return { season: 'SUMMER', year: y };
  if (m <= 11) return { season: 'FALL', year: y };
  return { season: 'WINTER', year: y + 1 }; // diciembre pertenece al invierno del año siguiente en AniList
}

function shiftSeason({ season, year }, delta) {
  const order = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
  const i = order.indexOf(season) + delta;
  return { season: order[(i + 4) % 4], year: year + Math.floor(i / 4) };
}

/** Catálogo de temporadas alrededor de la actual (las 4 antes y las 8 después). */
function buildSeasons() {
  const cur = seasonOf(new Date());
  const list = [];
  for (let i = -4; i <= 8; i++) {
    const s = shiftSeason(cur, i);
    list.push({ id: `s.${s.season}.${s.year}`, season: s.season, year: s.year, label: `${SEASON_NAMES[s.season]} ${s.year}` });
  }
  return list;
}

/** Consulta GraphQL con caché en localStorage: funciona sin conexión y tolera el rate limit. */
async function gql(query, variables = {}, cacheKey = null, ttl = 0) {
  if (cacheKey) {
    const hit = loadJson(S.cache + cacheKey, null);
    if (hit && Date.now() - hit.t < ttl) return hit.v;
  }
  const res = await fetch(API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: query.includes('...MF') ? query + FRAG : query, variables })
  });
  if (!res.ok) throw new Error('AniList respondió ' + res.status);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0].message);
  if (cacheKey) localStorage.setItem(S.cache + cacheKey, JSON.stringify({ t: Date.now(), v: json.data }));
  return json.data;
}

/* ---------- MyAnimeList (vía el proxy) ---------- */

function malProxy() {
  return (state.mal.proxy || '').replace(/\/+$/, '');
}

/** Llamada a la API de MAL a través del proxy (que añade X-MAL-CLIENT-ID). */
async function malApi(method, path, body) {
  const proxy = malProxy();
  if (!proxy) throw new Error('Falta la URL del proxy de MyAnimeList');
  const res = await fetch(proxy + path, {
    method,
    headers: {
      ...(state.mal.token ? { Authorization: 'Bearer ' + state.mal.token } : {}),
      ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {})
    },
    body: body ? new URLSearchParams(body) : undefined
  });
  if (!res.ok) throw new Error('MyAnimeList respondió ' + res.status);
  return res.status === 204 ? null : res.json();
}

function malConnect() {
  const proxy = $('#proxyUrl').value.trim();
  if (!proxy) { msg('Falta la URL del proxy de MyAnimeList.', true); return; }
  state.mal.proxy = proxy.replace(/\/+$/, '');
  localStorage.setItem(S.proxy, state.mal.proxy);
  location.href = malProxy() + '/auth?redirect=' + encodeURIComponent(location.origin + location.pathname);
}

function malLogout() {
  state.mal.token = null;
  state.mal.user = null;
  localStorage.removeItem(S.token);
  renderAccount();
  renderList();
  msg('Desconectado de MyAnimeList.');
}

/** Lee el token del fragmento al volver del login de MAL. */
function handleMalHash() {
  const h = new URLSearchParams(location.hash.slice(1));
  const err = h.get('mal_error');
  const token = h.get('mal_token');
  if (!err && !token) return null;
  history.replaceState(null, '', location.pathname + location.search);
  if (token) {
    state.mal.token = token;
    localStorage.setItem(S.token, token);
    return 'ok';
  }
  return err;
}

async function refreshMalUser() {
  if (!state.mal.token) { renderAccount(); return; }
  try {
    const user = await malApi('GET', '/v2/users/@me?fields=id,name,picture,anime_statistics');
    state.mal.user = user;
  } catch (e) {
    // token caducado o proxy mal configurado
    state.mal.token = null;
    state.mal.user = null;
    localStorage.removeItem(S.token);
  }
  renderAccount();
}

/** Sube los cambios locales a MAL y trae su lista de planificados. */
async function malSync() {
  if (!state.mal.token) return;
  const entries = Object.values(state.list);
  let up = 0, down = 0;
  for (const e of entries) {
    if (!e.dirty || !e.mal) continue;
    try {
      await malApi('PUT', `/v2/anime/${e.mal}/my_list_status`, { status: MAL_STATUS[e.status] || 'plan_to_watch' });
      e.dirty = false;
      e.inMal = true;
      up++;
    } catch (err) { msg('No se pudo subir ' + e.title + ': ' + err.message, true); }
  }
  try {
    const data = await malApi('GET', '/v2/users/@me/animelist?status=plan_to_watch&limit=1000&fields=list_status,id,title,main_picture,media_type,num_episodes');
    for (const item of data.data || []) {
      const key = 'm' + item.node.id;
      const local = state.list[key];
      if (local) {
        if (!local.dirty) local.status = MAL_STATUS_BACK[item.list_status?.status] || 'PLANNING';
        local.inMal = true;
      } else {
        state.list[key] = {
          key,
          mal: item.node.id,
          anilist: null,
          title: item.node.title,
          cover: item.node.main_picture?.medium || item.node.main_picture?.large || '',
          format: item.node.media_type || '',
          eps: item.node.num_episodes,
          status: MAL_STATUS_BACK[item.list_status?.status] || 'PLANNING',
          added: Date.now(),
          dirty: false,
          inMal: true
        };
        down++;
      }
    }
  } catch (e) {
    msg('No se pudo leer tu lista de MAL: ' + e.message, true);
  }
  saveList();
  renderList();
  msg(`Sincronizado con MAL: ${up} enviados, ${down} importados.`);
}

/* ---------- Avisos: ¿ya tiene fecha lo que guardé sin fecha? ---------- */

function updateNotifyBtn() {
  const b = $('#notifyBtn');
  if (!('Notification' in window)) { b.hidden = true; return; }
  b.hidden = false;
  b.disabled = false;
  const last = Number(localStorage.getItem(S.lastCheck) || 0);
  b.title = (last ? `Última revisión: ${new Date(last).toLocaleDateString('es')}` : 'Todavía no se ha revisado si tienen fecha')
    + (bgSync ? ' · revisión en segundo plano activa' : ' · la revisión en segundo plano depende del navegador');
  if (Notification.permission === 'granted') b.textContent = 'Comprobar fechas ahora';
  else if (Notification.permission === 'denied') b.textContent = 'Notificaciones bloqueadas';
  else b.textContent = 'Avisar si ya tienen fecha';
}

/** Una consulta a AniList para todos los guardados sin fecha: si ya tienen fecha, se avisa.
 *  Solo se revisa una vez al día (salvo que se pida a mano). */
async function checkDates(force = false) {
  const last = Number(localStorage.getItem(S.lastCheck) || 0);
  const hoy = new Date();
  const mismoDia = last && new Date(last).toDateString() === hoy.toDateString();
  if (!force && mismoDia) return;
  localStorage.setItem(S.lastCheck, String(Date.now()));

  // 1) los que guardaste sin fecha: ¿ya tienen fecha?
  const pending = Object.values(state.list).filter((e) => e.anilist && !e.start?.year && !e.notified);
  const changes = [];
  if (pending.length) {
    const parts = pending.map((e, i) =>
      `m${i}: Media(id: ${e.anilist}) { id startDate { year month day } season seasonYear }`);
    try {
      const data = await gql(`query {${parts.join(' ')}}`, {}, null, 0);
      pending.forEach((e, i) => {
        const m = data['m' + i];
        if (!m?.startDate?.year) return; // sigue sin fecha: se vuelve a mirar la próxima vez
        e.start = m.startDate;
        e.season = m.season;
        e.seasonYear = m.seasonYear;
        e.notified = true;
        if (e.noDate) changes.push({ title: e.title, date: fmtDate(m.startDate) });
      });
    } catch { /* sin conexión: se intentará mañana */ }
  }

  // 2) los de tu lista que se estrenan hoy, o que se te han pasado sin que vieras el aviso
  const estrenos = [];
  for (const e of Object.values(state.list)) {
    if (e.premiered || !e.start?.year || !e.start?.month || !e.start?.day) continue;
    const dia = new Date(e.start.year, e.start.month - 1, e.start.day);
    if (dia > hoy) continue; // todavía no
    e.premiered = true;
    estrenos.push({ title: e.title, hoy: dia.toDateString() === hoy.toDateString(), date: fmtDate(e.start) });
  }
  saveList();
  renderList();
  updateNotifyBtn();

  if (!changes.length && !estrenos.length) {
    if (force) msg(pending.length ? 'Nada nuevo: tus animes sin fecha siguen sin fecha.' : 'Nada que revisar.');
    return;
  }

  const lineas = [
    ...changes.map((c) => `${c.title} — ya tiene fecha: ${c.date}`),
    ...estrenos.map((e) => (e.hoy ? `¡${e.title} se estrena hoy!` : `${e.title} ya se ha estrenado (el ${e.date}) y no te avisamos`))
  ];
  const partes = [];
  if (changes.length) partes.push(`${changes.length} ya tienen fecha`);
  const hoyCount = estrenos.filter((e) => e.hoy).length;
  const tardeCount = estrenos.length - hoyCount;
  if (hoyCount) partes.push(`${hoyCount} se ${hoyCount === 1 ? 'estrena' : 'estrenan'} hoy`);
  if (tardeCount) partes.push(`${tardeCount} ya ${tardeCount === 1 ? 'se ha estrenado' : 'se han estrenado'} sin avisar`);
  msg(partes.join(' · '));

  if ('Notification' in window && Notification.permission === 'granted') {
    const titulo = changes.length && estrenos.length ? 'Novedades en tu lista'
      : (estrenos.length
        ? (hoyCount === estrenos.length ? '¡Se estrena hoy!' : (hoyCount ? 'Novedades en tu lista' : 'Estrenos sin avisar'))
        : 'Ya tienen fecha');
    new Notification(titulo, { body: lineas.join('\n'), icon: 'icons/icon-192.png' });
  }
}

/** ¿Qué puede hacer este navegador con los avisos en segundo plano? */
async function estadoSegundoPlano() {
  const notificaciones = 'Notification' in window ? Notification.permission : 'unsupported';
  const periodico = 'periodicSync' in navigator;
  let permiso = 'no';
  if (periodico && navigator.permissions) {
    try {
      permiso = (await navigator.permissions.query({ name: 'periodic-background-sync' })).state;
    } catch { permiso = 'desconocido'; }
  }
  return { notificaciones, periodico, permiso, activo: bgSync };
}

function textoSegundoPlano(e) {
  if (e.notificaciones === 'unsupported') return 'Este navegador no admite notificaciones.';
  if (e.activo) return 'Avisos en segundo plano activos: te aviso aunque no tengas la app abierta.';
  if (e.periodico && e.permiso === 'granted') {
    return 'Avisos en segundo plano: instalando la app y activando la sincronización en los permisos del sitio.';
  }
  if (e.periodico && e.permiso === 'denied') {
    return 'Este navegador bloquea la sincronización en segundo plano: actívala en los permisos del sitio (candado junto a la URL).';
  }
  return 'Este navegador no permite avisos con la app cerrada. Ábrela de vez en cuando: al entrar te avisamos de lo que se haya estrenado.';
}

async function updateBgStatus() {
  const e = await estadoSegundoPlano();
  $('#bgStatus').textContent = textoSegundoPlano(e);
}

/* ---------- Interfaz ---------- */

function fmtDate(d) {
  if (!d || !d.year) return 'sin fecha';
  const mes = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return d.month ? `${d.day || '?'} ${mes[d.month - 1]} ${d.year}` : String(d.year);
}

function mediaTitle(m) {
  return m.title?.english || m.title?.romaji || m.title?.native || 'Sin título';
}

/** Clave de la lista: el id de MAL si lo hay (para poder sincronizar), si no el de AniList. */
const keyOf = (m) => (m.idMal ? 'm' + m.idMal : 'a' + m.id);

function mediaFrom(m) {
  return {
    key: keyOf(m),
    anilist: m.id,
    mal: m.idMal || null,
    title: mediaTitle(m),
    cover: m.coverImage?.medium || m.coverImage?.extraLarge || '',
    format: m.format,
    eps: m.episodes,
    start: m.startDate || null, // { year, month, day }
    season: m.season || null,
    seasonYear: m.seasonYear || null,
    noDate: !m.startDate?.year // se guardó sin fecha → avisamos cuando la tenga
  };
}

/** Cuándo sale: fecha exacta si la hay, y su temporada. */
function entryWhen(e) {
  const season = e.season ? `${SEASON_NAMES[e.season]} ${e.seasonYear || ''}`.trim() : '';
  if (e.start?.year) {
    const hoy = new Date();
    const esHoy = e.start.year === hoy.getFullYear() && e.start.month === hoy.getMonth() + 1 && e.start.day === hoy.getDate();
    if (esHoy) return '¡se estrena hoy!';
    return season ? `${fmtDate(e.start)} · ${season}` : fmtDate(e.start);
  }
  if (season) return `${season} · sin fecha exacta`;
  return 'sin fecha';
}

function card(m, saved) {
  const studios = m.studios?.nodes?.map((s) => s.name).join(', ') || '';
  const mal = m.idMal ? `<a href="https://myanimelist.net/anime/${m.idMal}" target="_blank" rel="noopener">MAL</a>` : '';
  const next = m.nextAiringEpisode ? `· próx. ep ${m.nextAiringEpisode.episode}` : '';
  return `
  <article class="card" data-id="${m.id}">
    <img loading="lazy" src="${esc(m.coverImage?.extraLarge || m.coverImage?.medium || '')}" alt="">
    <div class="info">
      <h3>${esc(mediaTitle(m))}</h3>
      <p class="meta">${esc(m.format || '')}${m.episodes ? ` · ${m.episodes} eps` : ''}${m.duration ? ` · ${m.duration} min` : ''}
        ${m.averageScore ? ` · ★ ${m.averageScore}` : ''} ${mal}</p>
      <p class="sub">${esc(studios)}${studios && m.genres?.length ? ' · ' : ''}${esc((m.genres || []).slice(0, 3).join(', '))}</p>
      <p class="sub">${esc(fmtDate(m.startDate))}${next ? esc(next) : ''}</p>
      <button class="save ${saved ? 'on' : ''}" data-save="${keyOf(m)}">${saved ? 'Guardado ✓' : 'Guardar'}</button>
    </div>
  </article>`;
}

/** AniList a veces duplica la misma serie; nos quedamos con una entrada. */
const titleKey = (m) => (m.title?.romaji || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

function dedupe(list, seen = new Set()) {
  return list.filter((m) => {
    const key = titleKey(m);
    if (!key || seen.has(key) || seen.has(String(m.id))) return false;
    seen.add(key);
    seen.add(String(m.id));
    return true;
  });
}

function updateCounts() {
  const n = Object.keys(state.list).length;
  $('#listCount').textContent = n;
  $('#listEmpty').hidden = n > 0;
}

function renderGrid(key) {
  const d = state.data[key];
  const items = d?.items || [];
  $('#grid').innerHTML = items.length
    ? items.map((m) => card(m, !!state.list[keyOf(m)])).join('')
    : (d?.loaded ? '<p class="hint center">Todavía no hay animes en esta temporada.</p>' : '');
  $('#more').hidden = !d?.hasMore;
}

function renderList() {
  const entries = Object.values(state.list).sort((a, b) => (b.added || 0) - (a.added || 0));
  $('#grid-list').innerHTML = entries.map((e) => `
    <article class="card" data-id="${esc(e.key)}">
      <img loading="lazy" src="${esc(e.cover || '')}" alt="">
      <div class="info">
        <h3>${esc(e.title)}</h3>
        <p class="meta">${esc(e.format || '')}${e.eps ? ` · ${e.eps} eps` : ''}${e.mal ? ` · <a href="https://myanimelist.net/anime/${e.mal}" target="_blank" rel="noopener">MAL</a>` : ''}</p>
        <p class="sub">${esc(entryWhen(e))}</p>
        <button class="save on" data-save="${esc(e.key)}">Quitar</button>
      </div>
    </article>`).join('');
  $('#listInfo').textContent = `${entries.length} en la lista`;
  updateCounts();
}

function renderAccount() {
  if (!$('#acctSetup')) return; // la UI de cuenta está oculta de momento
  const configured = !!malProxy();
  $('#acctSetup').hidden = configured;
  $('#acctConnect').hidden = !configured || !!state.mal.user;
  $('#acctUser').hidden = !state.mal.user;
  $('#proxyUrl').value = malProxy();
  if (state.mal.user) {
    const stats = state.mal.user.anime_statistics || {};
    $('#malName').textContent = state.mal.user.name;
    $('#malAvatar').src = state.mal.user.picture || '';
    $('#malAvatar').hidden = !state.mal.user.picture;
    $('#malStats').textContent = [
      stats.num_planned ? `${stats.num_planned} planificados` : '',
      stats.num_watching ? `${stats.num_watching} viendo` : '',
      stats.num_completed ? `${stats.num_completed} completados` : ''
    ].filter(Boolean).join(' · ') || 'Conectado con MyAnimeList';
  }
}

function msg(text, isErr = false) {
  const el = $('#msg');
  el.textContent = text;
  el.hidden = !text;
  el.classList.toggle('err', isErr);
  if (text) setTimeout(() => { el.hidden = true; }, 5000);
}

/** Temporadas con contenido: las vacías no se listan. */
function seasonsWithItems() {
  if (!state.hasItems) return state.seasons;
  return state.seasons.filter((s) => state.hasItems[s.id] !== false);
}

/** Desplegable de temporadas: solo temporadas, con la seleccionada marcada. */
function renderMenu() {
  const current = `s.${state.season.season}.${state.season.year}`;
  $('#menu').innerHTML = seasonsWithItems().map((s) =>
    `<button data-season="${s.id}" class="${s.id === current ? 'active current' : ''}">${s.label}</button>`).join('');
}

function toggleMenu(force) {
  const m = $('#menu');
  const open = force ?? m.hidden;
  if (open) {
    renderMenu();
    const sel = m.querySelector('.current, .active');
    if (sel) m.scrollTop = Math.max(0, sel.offsetTop - m.offsetTop - 8);
  }
  m.hidden = !open;
  $('#seasonBtn').setAttribute('aria-expanded', String(open));
}

async function loadTab(key, append = false) {
  const d = state.data[key] || (state.data[key] = { items: [], page: 1, hasMore: true, loaded: false });
  const later = key === 'none';
  const [, season, year] = key.split('.');
  const page = append ? d.page + 1 : 1;
  const variables = later ? { page } : { season, year: Number(year), page };
  const query = later ? Q_LATER : Q_SEASON;
  const ttl = later ? 12 * 3600e3 : 3 * 3600e3;
  try {
    const data = await gql(query, variables, `${key}.p${page}`, ttl);
    const seen = new Set();
    d.items.forEach((m) => { seen.add(titleKey(m)); seen.add(String(m.id)); });
    const media = dedupe(data.Page.media, seen);
    media.forEach((m) => { state.known[keyOf(m)] = mediaFrom(m); });
    d.items = append ? [...d.items, ...media] : media;
    d.page = page;
    d.hasMore = data.Page.pageInfo.hasNextPage;
    d.loaded = true;
    renderGrid(key);
  } catch (e) {
    msg('Error de AniList: ' + e.message, true);
  }
}

function showTab(tab) {
  state.tab = tab;
  toggleMenu(false);
  $('#panel-main').hidden = tab === 'list';
  $('#panel-list').hidden = tab !== 'list';
  document.querySelectorAll('.tab.fixed').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));

  const seasonLabel = `${SEASON_NAMES[state.season.season]} ${state.season.year}`;
  $('#seasonBtn').textContent = tab === 'season' ? `${seasonLabel} ▾` : 'Temporadas ▾';

  if (tab === 'list') {
    renderList();
    updateBgStatus();
    return;
  }
  const key = tab === 'none' ? 'none' : `s.${state.season.season}.${state.season.year}`;
  $('#tabLabel').textContent = tab === 'none' ? 'Anunciados, aún sin fecha de estreno' : `Temporada ${seasonLabel}`;
  const d = state.data[key] || (state.data[key] = { items: [], page: 1, hasMore: true, loaded: false });
  renderGrid(key);
  if (!d.loaded) loadTab(key);
}

/** Cambia de temporada (◀ ▶) saltando a la siguiente/anterior que tenga animes. */
function moveSeason(delta) {
  const order = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];
  const pos = (s) => s.year * 4 + order.indexOf(s.season);
  const here = pos(state.season);
  const list = seasonsWithItems();
  const target = delta > 0
    ? list.find((s) => pos(s) > here)
    : [...list].reverse().find((s) => pos(s) < here);
  if (!target) {
    msg(delta > 0 ? 'No hay temporadas más nuevas con animes.' : 'No hay temporadas anteriores con animes.');
    return;
  }
  state.season = { season: target.season, year: target.year };
  showTab('season');
}

/** Una sola consulta comprueba qué temporadas tienen animes (para no listar las vacías). */
async function loadSeasonIndex() {
  const parts = state.seasons.map((s, i) =>
    `s${i}: Page(perPage:1){media(type:ANIME,season:${s.season},seasonYear:${s.year},isAdult:false){id}}`);
  const data = await gql(`query {${parts.join(' ')}}`, {}, 'seasonIndex', 24 * 3600e3);
  const v = {};
  state.seasons.forEach((s, i) => { v[s.id] = (data['s' + i]?.media || []).length > 0; });
  state.hasItems = v;
}

function toggleSave(key, info) {
  const existing = state.list[key];
  if (existing) {
    delete state.list[key];
    // si estaba en MAL y estamos conectados, se quita también de allí
    if (existing.inMal && existing.mal && state.mal.token) {
      malApi('DELETE', `/v2/anime/${existing.mal}/my_list_status`).catch(() => {});
    }
  } else {
    const hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    const dia = info.start?.year ? new Date(info.start.year, info.start.month - 1, info.start.day) : null;
    state.list[key] = {
      ...info,
      status: 'PLANNING',
      added: Date.now(),
      dirty: !!state.mal.token && !!info.mal, // sin id de MAL no se puede subir
      inMal: false,
      premiered: !!(dia && dia < hoy) // si la fecha ya paso, no hay nada que avisar
    };
  }
  saveList();
  renderList();
  if (state.tab !== 'list') renderGrid(state.tab === 'none' ? 'none' : `s.${state.season.season}.${state.season.year}`);
}

/* ---------- Arranque ---------- */

document.addEventListener('click', (e) => {
  const save = e.target.closest('[data-save]');
  if (save) {
    const key = save.dataset.save;
    toggleSave(key, state.known[key] || state.list[key] || { key });
    return;
  }
  const season = e.target.closest('[data-season]');
  if (season) {
    const [, s, y] = season.dataset.season.split('.');
    state.season = { season: s, year: Number(y) };
    showTab('season');
    return;
  }
  const tab = e.target.closest('[data-tab]');
  if (tab) showTab(tab.dataset.tab);
});

$('#more').addEventListener('click', () => {
  const key = state.tab === 'none' ? 'none' : `s.${state.season.season}.${state.season.year}`;
  loadTab(key, true);
});
$('#refresh').addEventListener('click', () => {
  Object.keys(localStorage).filter((k) => k.startsWith(S.cache)).forEach((k) => localStorage.removeItem(k));
  if (state.tab === 'list') return;
  const key = state.tab === 'none' ? 'none' : `s.${state.season.season}.${state.season.year}`;
  state.data[key].page = 1;
  loadTab(key);
});
$('#prevSeason').addEventListener('click', () => moveSeason(-1));
$('#nextSeason').addEventListener('click', () => moveSeason(1));
$('#seasonBtn').addEventListener('click', () => toggleMenu());
$('#notifyBtn').addEventListener('click', async () => {
  if (!('Notification' in window)) { msg('Tu navegador no soporta notificaciones.', true); return; }
  if (Notification.permission === 'denied') {
    msg('Tu navegador tiene bloqueadas las notificaciones: actívalas en los permisos del sitio (icono del candado junto a la URL).', true);
    return;
  }
  if (Notification.permission === 'granted') {
    await checkDates(true);
    return;
  }
  const p = await Notification.requestPermission();
  updateNotifyBtn();
  if (p === 'granted') {
    bgSync = await registerPeriodicSync();
    updateNotifyBtn();
    msg(bgSync
      ? 'Avisos activados: te aviso cuando un anime guardado tenga fecha, incluso con la app cerrada.'
      : 'Avisos activados: te aviso cuando un anime guardado tenga fecha.');
    await checkDates(true);
  } else {
    msg('Sin permiso de notificaciones: no te podré avisar, pero la fecha se ve igualmente en Mi lista.', true);
  }
});
$('#export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.list, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'mi-lista-anime.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

state.seasons = buildSeasons();
updateCounts();
updateNotifyBtn();
updateBgStatus();
mergeMirror().finally(() => {
  loadSeasonIndex()
    .catch(() => {}) // si falla, se listan todas las temporadas
    .finally(() => {
      showTab('season');
      checkDates(); // ¿ya tienen fecha los que guardé sin fecha?
    });
});

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js')
    .then(() => registerPeriodicSync())
    .catch(() => {});
  // al tocar la notificación del SW, abrir la app en la lista
  navigator.serviceWorker.addEventListener('message', (e) => {
    if (e.data?.type === 'open-list') showTab('list');
  });
}
