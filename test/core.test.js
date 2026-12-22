/* Tests de la lógica compartida y de los ficheros estáticos. Sin dependencias:
   node test/core.test.js */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const Core = require('../core.js');

const RAIZ = path.join(__dirname, '..');
const pruebas = [];
const test = (nombre, fn) => pruebas.push([nombre, fn]);

/* --- temporadas --- */

test('seasonOf: enero es invierno del mismo año', () => {
  assert.deepStrictEqual(Core.seasonOf(new Date(2027, 0, 15)), { season: 'WINTER', year: 2027 });
});
test('seasonOf: abril es primavera', () => {
  assert.deepStrictEqual(Core.seasonOf(new Date(2027, 3, 2)), { season: 'SPRING', year: 2027 });
});
test('seasonOf: julio es verano', () => {
  assert.deepStrictEqual(Core.seasonOf(new Date(2027, 6, 9)), { season: 'SUMMER', year: 2027 });
});
test('seasonOf: octubre es otoño', () => {
  assert.deepStrictEqual(Core.seasonOf(new Date(2027, 9, 30)), { season: 'FALL', year: 2027 });
});
test('seasonOf: diciembre pertenece al invierno del año siguiente', () => {
  assert.deepStrictEqual(Core.seasonOf(new Date(2026, 11, 22)), { season: 'WINTER', year: 2027 });
});
test('shiftSeason: salta de año al cruzar el invierno', () => {
  assert.deepStrictEqual(Core.shiftSeason({ season: 'WINTER', year: 2027 }, -1), { season: 'FALL', year: 2026 });
  assert.deepStrictEqual(Core.shiftSeason({ season: 'FALL', year: 2027 }, 1), { season: 'WINTER', year: 2028 });
});
test('buildSeasons: 13 temporadas y la actual marcada', () => {
  const s = Core.buildSeasons(new Date(2026, 11, 22));
  assert.strictEqual(s.length, 13);
  assert.strictEqual(s.filter((x) => x.current).length, 1);
  assert.strictEqual(s.find((x) => x.current).label, 'Invierno 2027');
  assert.strictEqual(s[0].label, 'Invierno 2026');
  assert.strictEqual(s[s.length - 1].label, 'Invierno 2029');
});

/* --- fechas --- */

test('fmtDate: formato corto', () => {
  assert.strictEqual(Core.fmtDate({ year: 2027, month: 1, day: 10 }), '10 ene 2027');
  assert.strictEqual(Core.fmtDate({ year: 2027 }), '2027');
  assert.strictEqual(Core.fmtDate(null), 'sin fecha');
});
test('premiered: hoy, pasado, futuro y sin fecha', () => {
  const hoy = new Date(2026, 11, 22);
  assert.strictEqual(Core.premiered({ year: 2026, month: 12, day: 22 }, hoy), 'hoy');
  assert.strictEqual(Core.premiered({ year: 2026, month: 12, day: 19 }, hoy), 'pasado');
  assert.strictEqual(Core.premiered({ year: 2026, month: 12, day: 23 }, hoy), null);
  assert.strictEqual(Core.premiered(null, hoy), null);
});
test('cuandoSale: lo que pone la tarjeta de Mi lista', () => {
  const hoy = new Date(2026, 11, 22);
  assert.strictEqual(Core.cuandoSale({ start: { year: 2026, month: 12, day: 22 } }, hoy), '¡se estrena hoy!');
  assert.strictEqual(
    Core.cuandoSale({ start: { year: 2026, month: 12, day: 19 } }, hoy),
    'ya se ha estrenado (19 dic 2026)');
  assert.strictEqual(
    Core.cuandoSale({ start: { year: 2027, month: 1, day: 10 }, season: 'WINTER', seasonYear: 2027 }, hoy),
    '10 ene 2027 · Invierno 2027');
  assert.strictEqual(Core.cuandoSale({ season: 'SPRING', seasonYear: 2027 }, hoy), 'Primavera 2027 · sin fecha exacta');
  assert.strictEqual(Core.cuandoSale({}, hoy), 'sin fecha');
});

/* --- ficheros --- */

test('los scripts del navegador tienen sintaxis válida', () => {
  const { execFileSync } = require('child_process');
  for (const f of ['app.js', 'sw.js', 'core.js', 'idb.js']) {
    try {
      execFileSync(process.execPath, ['--check', path.join(RAIZ, f)], { stdio: 'pipe' });
    } catch (e) {
      throw new Error(`${f} no compila: ${String(e.stderr).split('\n').slice(0, 3).join(' ')}`);
    }
  }
});

test('todos los ficheros del shell del service worker existen', () => {
  const sw = fs.readFileSync(path.join(RAIZ, 'sw.js'), 'utf8');
  const bloque = sw.match(/const SHELL = \[([\s\S]*?)\];/);
  assert.ok(bloque, 'no se encuentra la lista SHELL');
  const ficheros = [...bloque[1].matchAll(/'\.\/([^']*)'/g)].map((x) => x[1]).filter(Boolean);
  assert.ok(ficheros.length >= 8, 'el shell parece corto');
  for (const f of ficheros) {
    assert.ok(fs.existsSync(path.join(RAIZ, f)), `falta ${f}`);
  }
});
test('el manifest es válido y sus iconos existen', () => {
  const m = JSON.parse(fs.readFileSync(path.join(RAIZ, 'manifest.webmanifest'), 'utf8'));
  assert.ok(m.name && m.start_url && m.display);
  for (const i of m.icons) assert.ok(fs.existsSync(path.join(RAIZ, i.src)), `falta ${i.src}`);
});
test('index.html carga core.js e idb.js antes que app.js', () => {
  const html = fs.readFileSync(path.join(RAIZ, 'index.html'), 'utf8');
  assert.ok(html.indexOf('core.js') > -1, 'falta core.js');
  assert.ok(html.indexOf('idb.js') > -1, 'falta idb.js');
  assert.ok(html.indexOf('core.js') < html.indexOf('app.js'), 'core.js debe ir antes que app.js');
});
test('el service worker importa la lógica compartida', () => {
  const sw = fs.readFileSync(path.join(RAIZ, 'sw.js'), 'utf8');
  assert.ok(sw.includes("importScripts('idb.js', 'core.js')"), 'el SW debe importar core.js');
});

/* --- runner --- */

let ok = 0;
for (const [nombre, fn] of pruebas) {
  try {
    fn();
    ok++;
    console.log('  ✓ ' + nombre);
  } catch (e) {
    console.error('  ✗ ' + nombre + '\n      ' + e.message);
  }
}
console.log(`\n${ok}/${pruebas.length} pruebas correctas`);
process.exit(ok === pruebas.length ? 0 : 1);
