/* Lógica pura de la app: temporadas y fechas.
   Se usa en la página, en el service worker y en los tests (sin duplicarla). */
(function (scope) {
  const SEASON_NAMES = { WINTER: 'Invierno', SPRING: 'Primavera', SUMMER: 'Verano', FALL: 'Otoño' };
  const MESES = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
  const ORDEN = ['WINTER', 'SPRING', 'SUMMER', 'FALL'];

  /** Temporada de una fecha. En AniList, diciembre pertenece al invierno del año siguiente. */
  function seasonOf(d) {
    const m = d.getMonth() + 1, y = d.getFullYear();
    if (m <= 3) return { season: 'WINTER', year: y };
    if (m <= 6) return { season: 'SPRING', year: y };
    if (m <= 9) return { season: 'SUMMER', year: y };
    if (m <= 11) return { season: 'FALL', year: y };
    return { season: 'WINTER', year: y + 1 };
  }

  function shiftSeason({ season, year }, delta) {
    const i = ORDEN.indexOf(season) + delta;
    return { season: ORDEN[(i + 4) % 4], year: year + Math.floor(i / 4) };
  }

  /** Catálogo de temporadas: las 4 anteriores, la actual y las 8 siguientes. */
  function buildSeasons(hoy = new Date()) {
    const cur = seasonOf(hoy);
    const list = [];
    for (let i = -4; i <= 8; i++) {
      const s = shiftSeason(cur, i);
      list.push({
        id: `s.${s.season}.${s.year}`,
        season: s.season,
        year: s.year,
        label: `${SEASON_NAMES[s.season]} ${s.year}`,
        current: i === 0
      });
    }
    return list;
  }

  function fmtDate(d) {
    if (!d || !d.year) return 'sin fecha';
    return d.month ? `${d.day || '?'} ${MESES[d.month - 1]} ${d.year}` : String(d.year);
  }

  /** 'hoy' | 'pasado' | null (si todavía no se ha estrenado o no hay fecha). */
  function premiered(d, hoy = new Date()) {
    if (!d || !d.year || !d.month || !d.day) return null;
    const dia = new Date(d.year, d.month - 1, d.day);
    if (dia > hoy) return null;
    return dia.toDateString() === hoy.toDateString() ? 'hoy' : 'pasado';
  }

  /** Lo que se ve en la tarjeta de "Mi lista". */
  function cuandoSale(entry, hoy = new Date()) {
    const est = premiered(entry.start, hoy);
    if (est === 'hoy') return '¡se estrena hoy!';
    if (est === 'pasado') return `ya se ha estrenado (${fmtDate(entry.start)})`;
    const temporada = entry.season ? `${SEASON_NAMES[entry.season]} ${entry.seasonYear || ''}`.trim() : '';
    if (entry.start?.year) return temporada ? `${fmtDate(entry.start)} · ${temporada}` : fmtDate(entry.start);
    if (temporada) return `${temporada} · sin fecha exacta`;
    return 'sin fecha';
  }

  const Core = { SEASON_NAMES, MESES, seasonOf, shiftSeason, buildSeasons, fmtDate, premiered, cuandoSale };
  scope.Core = Core;
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
})(typeof self !== 'undefined' ? self : this);
