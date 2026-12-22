const API = 'https://graphql.anilist.co';
const S = {
  list: 'asp.list.v1',
  token: 'asp.token.v1',
  cid: 'asp.clientId.v1',
  cache: 'asp.cache.v1.'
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

const Q_USER_LIST = `query($userId: Int) {
  MediaListCollection(userId: $userId, type: ANIME) {
    lists {
      entries {
        status
        media { ...MF }
      }
    }
  }
}`;

const M_SAVE = `mutation($mediaId: Int, $status: MediaListStatus) {
  SaveMediaList(mediaId: $mediaId, status: $status) { id status }
}`;

const Q_VIEWER = `query { Viewer { id name avatar { medium } } }`;

const STATUS_LABELS = {
  PLANNING: 'Planificado', CURRENT: 'Viendo', COMPLETED: 'Completado', REPEATING: 'Repitiendo',
  PAUSED: 'Pausado', DROPPED: 'Abandonado'
};

const SEASON_NAMES = { WINTER: 'Invierno', SPRING: 'Primavera', SUMMER: 'Verano', FALL: 'Otoño' };

const state = {
  tab: 'season', // 'season' | 'none' | 'list'
  season: seasonOf(new Date()),
  seasons: [], // catálogo de temporadas con nombre (id = s.SEASON.YEAR)
  hasItems: null, // id de temporada -> ¿tiene animes?
  data: {}, // clave de vista -> { items, page, hasMore, loaded }
  known: {}, // ficha (id, mal, title, cover, format, eps) de cada anime visto, para re-guardarlo
  list: loadJson(S.list, {}),
  token: localStorage.getItem(S.token),
  clientId: localStorage.getItem(S.cid) || '',
  user: null
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
));

function loadJson(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
const saveList = () => localStorage.setItem(S.list, JSON.stringify(state.list));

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
async function gql(query, variables = {}, cacheKey = null, ttl = 0, token = null) {
  if (cacheKey) {
    const hit = loadJson(S.cache + cacheKey, null);
    if (hit && Date.now() - hit.t < ttl) return hit.v;
  }
  const res = await fetch(API, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: JSON.stringify({ query: query.includes('...MF') ? query + FRAG : query, variables })
  });
  if (!res.ok) throw new Error('AniList respondió ' + res.status);
  const json = await res.json();
  if (json.errors) throw new Error(json.errors[0].message);
  if (cacheKey) localStorage.setItem(S.cache + cacheKey, JSON.stringify({ t: Date.now(), v: json.data }));
  return json.data;
}

function fmtDate(d) {
  if (!d || !d.year) return 'sin fecha';
  const mes = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  return d.month ? `${d.day || '?'} ${mes[d.month - 1]} ${d.year}` : String(d.year);
}

function mediaTitle(m) {
  return m.title?.english || m.title?.romaji || m.title?.native || 'Sin título';
}

function mediaFrom(m) {
  return {
    id: m.id,
    mal: m.idMal,
    title: mediaTitle(m),
    cover: m.coverImage?.medium || m.coverImage?.extraLarge || '',
    format: m.format,
    eps: m.episodes
  };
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
      <button class="save ${saved ? 'on' : ''}" data-save="${m.id}">${saved ? 'Guardado ✓' : 'Guardar'}</button>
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
    ? items.map((m) => card(m, !!state.list[m.id])).join('')
    : (d?.loaded ? '<p class="hint center">Todavía no hay animes en esta temporada.</p>' : '');
  $('#more').hidden = !d?.hasMore;
}

function renderList() {
  const entries = Object.values(state.list).sort((a, b) => (b.added || 0) - (a.added || 0));
  const grid = $('#grid-list');
  grid.innerHTML = entries.map((e) => `
    <article class="card" data-id="${e.id}">
      <img loading="lazy" src="${esc(e.cover || '')}" alt="">
      <div class="info">
        <h3>${esc(e.title)}</h3>
        <p class="meta">${esc(e.format || '')}${e.eps ? ` · ${e.eps} eps` : ''}${e.mal ? ` · <a href="https://myanimelist.net/anime/${e.mal}" target="_blank" rel="noopener">MAL</a>` : ''}</p>
        <p class="sub">${esc(STATUS_LABELS[e.status] || e.status)}${e.dirty ? ' · pendiente de subir' : ''}</p>
        <select data-status="${e.id}">
          ${['PLANNING', 'CURRENT', 'COMPLETED'].map((s) =>
            `<option value="${s}" ${e.status === s ? 'selected' : ''}>${STATUS_LABELS[s]}</option>`).join('')}
        </select>
        <button class="save on" data-save="${e.id}">Quitar</button>
      </div>
    </article>`).join('');
  $('#listInfo').textContent = `${entries.length} en la lista`;
  updateCounts();
}

function msg(text, isErr = false) {
  const el = $('#msg');
  el.textContent = text;
  el.hidden = !text;
  el.classList.toggle('err', isErr);
  if (text) setTimeout(() => { el.hidden = true; }, 4000);
}

/** Temporadas con contenido: las vacías no se listan. */
function seasonsWithItems() {
  if (!state.hasItems) return state.seasons;
  return state.seasons.filter((s) => state.hasItems[s.id] !== false);
}

/** Desplegable de temporadas: dentro, la seleccionada. */
function renderMenu() {
  const current = `s.${state.season.season}.${state.season.year}`;
  $('#menu').innerHTML =
    seasonsWithItems().map((s) => `<button data-season="${s.id}" class="${s.id === current ? 'active current' : ''}">${s.label}</button>`).join('') +
    `<button data-tab="none" class="${state.tab === 'none' ? 'active' : ''}">Later · sin fecha</button>` +
    `<button data-tab="list" class="${state.tab === 'list' ? 'active' : ''}">Mi lista (${Object.keys(state.list).length})</button>`;
}

function toggleMenu(force) {
  const m = $('#menu');
  const open = force ?? m.hidden;
  if (open) {
    renderMenu();
    // deja a la vista la temporada seleccionada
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
    media.forEach((m) => { state.known[m.id] = mediaFrom(m); });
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

function toggleSave(id, info) {
  if (state.list[id]) {
    delete state.list[id];
  } else {
    state.list[id] = { ...info, status: 'PLANNING', added: Date.now(), dirty: !!state.token };
  }
  saveList();
  renderList();
  if (state.tab !== 'list') renderGrid(state.tab === 'none' ? 'none' : `s.${state.season.season}.${state.season.year}`);
}

/* ---------- Sesión con AniList (OAuth2 implicit grant) ---------- */

function handleTokenFragment() {
  const hash = new URLSearchParams(location.hash.slice(1));
  if (!hash.get('access_token')) return;
  state.token = hash.get('access_token');
  localStorage.setItem(S.token, state.token);
  history.replaceState(null, '', location.pathname + location.search);
  msg('Conectado con AniList.');
}

async function refreshUser() {
  if (!state.token) { renderAccount(); return; }
  try {
    const d = await gql(Q_VIEWER, {}, null, 0, state.token);
    state.user = d.Viewer;
  } catch {
    state.token = null;
    localStorage.removeItem(S.token);
    state.user = null;
  }
  renderAccount();
}

function renderAccount() {
  $('#acctState').textContent = state.user ? `Conectado como ${state.user.name}` : 'Sin conectar.';
  $('#logoutBtn').hidden = !state.user;
  $('#sync').hidden = !state.user;
  $('#clientId').value = state.clientId;
}

function login() {
  const cid = $('#clientId').value.trim();
  if (!cid) { msg('Necesitas un Client ID de AniList.', true); return; }
  state.clientId = cid;
  localStorage.setItem(S.cid, cid);
  const redirect = location.origin + location.pathname;
  location.href = `https://anilist.co/api/v2/oauth/authorize?client_id=${encodeURIComponent(cid)}&response_type=token&redirect_uri=${encodeURIComponent(redirect)}`;
}

/** Sube los cambios locales a AniList y trae su lista de vuelta. */
async function sync() {
  if (!state.token || !state.user) return;
  const dirty = Object.values(state.list).filter((e) => e.dirty);
  let ok = 0, fail = 0;
  for (const e of dirty) {
    try {
      await gql(M_SAVE, { mediaId: e.id, status: e.status }, null, 0, state.token);
      e.dirty = false;
      ok++;
    } catch { fail++; }
  }
  saveList();
  try {
    const d = await gql(Q_USER_LIST, { userId: state.user.id }, null, 0, state.token);
    for (const lists of d.MediaListCollection.lists) {
      for (const entry of lists.entries) {
        const id = entry.media.id;
        const local = state.list[id];
        if (local) {
          if (!local.dirty) local.status = entry.status;
        } else {
          state.list[id] = { ...mediaFrom(entry.media), status: entry.status, added: Date.now(), dirty: false };
        }
      }
    }
    saveList();
    renderList();
  } catch (e) {
    msg('No se pudo leer la lista de AniList: ' + e.message, true);
  }
  msg(fail ? `Sincronizado: ${ok} subidos, ${fail} fallidos.` : `Sincronizado (${ok} actualizados).`);
}

/* ---------- Arranque ---------- */

document.addEventListener('click', (e) => {
  const save = e.target.closest('[data-save]');
  if (save) {
    const id = Number(save.dataset.save);
    toggleSave(id, state.known[id] || state.list[id] || { id });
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

document.addEventListener('change', (e) => {
  const sel = e.target.closest('[data-status]');
  if (!sel) return;
  const entry = state.list[sel.dataset.status];
  if (!entry) return;
  entry.status = sel.value;
  entry.dirty = !!state.token;
  saveList();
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
$('#acctBtn').addEventListener('click', () => {
  const p = $('#acct');
  p.hidden = !p.hidden;
  $('#acctBtn').setAttribute('aria-expanded', String(!p.hidden));
});
$('#loginBtn').addEventListener('click', login);
$('#logoutBtn').addEventListener('click', () => {
  state.token = null; state.user = null;
  localStorage.removeItem(S.token);
  Object.values(state.list).forEach((e) => { e.dirty = false; });
  saveList();
  renderAccount();
  renderList();
});
$('#clientId').addEventListener('change', (e) => {
  state.clientId = e.target.value.trim();
  localStorage.setItem(S.cid, state.clientId);
});
$('#sync').addEventListener('click', sync);
$('#export').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify(state.list, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'mi-lista-anime.json';
  a.click();
  URL.revokeObjectURL(a.href);
});

state.seasons = buildSeasons();
handleTokenFragment();
refreshUser();
updateCounts();
loadSeasonIndex()
  .catch(() => {}) // si falla, se listan todas las temporadas
  .finally(() => showTab('season'));

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
