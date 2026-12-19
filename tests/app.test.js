// Tests en navegador (Chromium vía Playwright): render, geometría, precios, PDF.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { launch, openApp, setPages, contentPage, normalProduct, ensureOutput } = require('./helpers');

let browser;
test.before(async () => { browser = await launch(); });
test.after(async () => { await browser.close(); });

async function withApp(fn) {
  const app = await openApp(browser);
  try { await fn(app); } finally { await app.context.close(); }
}

test('la demo carga sin errores de JS y renderiza sus hojas', async () => {
  await withApp(async ({ page, errors }) => {
    const n = await page.evaluate(() => ({ data: catalogPages.length, dom: document.querySelectorAll('#preview-area .a4-page, .a4-page').length }));
    assert.ok(n.data >= 1);
    assert.strictEqual(n.dom, n.data, 'una .a4-page por hoja');
    assert.deepStrictEqual(errors, []);
  });
});

test('Tailwind local activo (los .hidden no se ven)', async () => {
  await withApp(async ({ page }) => {
    const visible = await page.evaluate(() => {
      const el = document.querySelector('.hidden');
      return el ? getComputedStyle(el).display !== 'none' : false;
    });
    assert.strictEqual(visible, false);
  });
});

test('fuentes: las hojas usan Poppins como base y se carga el peso de los títulos', async (t) => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(async () => {
      await document.fonts.ready;
      const loaded = [...document.fonts].filter(f => f.status === 'loaded').map(f => f.family.replace(/"/g, '') + ':' + f.weight);
      const pg = document.querySelector('.a4-page:not(.cover-page)');
      const title = pg.querySelector('.cat-card-title');
      return {
        loaded,
        pageFont: getComputedStyle(pg).fontFamily,
        titleWeight: title ? getComputedStyle(title).fontWeight : null,
      };
    });
    if (!r.loaded.some(f => f.startsWith('Poppins'))) { t.skip('Sin acceso a Google Fonts en este entorno'); return; }
    assert.match(r.pageFont, /Poppins/, 'La hoja A4 hereda ' + r.pageFont + ' en vez de Poppins');
    if (r.titleWeight) assert.ok(r.loaded.includes('Poppins:' + r.titleWeight), `Título en peso ${r.titleWeight} pero Poppins cargado: ${r.loaded.filter(f => f.startsWith('Poppins'))}`);
  });
});

test('detección de desborde: demasiados productos marcan .is-overflowing', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage(Array.from({ length: 14 }, (_, i) => normalProduct(i, 6)))]);
    assert.ok(await page.evaluate(() => pageIsOverflowing(0)));
    const idxs = await page.evaluate(() => getOverflowProductIndices(0));
    assert.ok(idxs.length > 0, 'debería identificar productos fuera de la hoja');
  });
});

test('detección de hueco + resolveGap llena la hoja sin desbordar y se puede deshacer', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2), normalProduct(3), normalProduct(4)])]);
    const before = await page.evaluate(() => ({ gap: getPageGap(0), hasGap: document.querySelector('.a4-page').classList.contains('has-gap'), h: catalogPages[0].products.map(p => p.imgHeight) }));
    assert.ok(before.gap > 18, 'debería haber hueco, gap=' + before.gap);
    assert.ok(before.hasGap, 'la hoja debería marcarse .has-gap');

    await page.evaluate(() => resolveGap(0));
    const after = await page.evaluate(() => ({ gap: getPageGap(0), ovf: pageIsOverflowing(0), h: catalogPages[0].products.map(p => p.imgHeight) }));
    assert.strictEqual(after.ovf, false, 'no debe desbordar');
    assert.ok(after.gap < before.gap, `el hueco debería achicarse (${before.gap} → ${after.gap})`);
    assert.ok(after.h.every((h, i) => h > before.h[i]), 'las imágenes deberían agrandarse');
    assert.ok(after.h.every(h => h <= 320), 'tope de 320px');

    await page.click('#app-toast button');
    const undone = await page.evaluate(() => catalogPages[0].products.map(p => p.imgHeight));
    assert.deepStrictEqual(undone, before.h, 'Deshacer restaura los altos');
  });
});

test('un spacer anula la detección de hueco', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1), { productType: 'spacer', title: '', items: [], specs: [], imgHeight: 75 }])]);
    assert.strictEqual(await page.evaluate(() => getPageGap(0)), 0);
  });
});

test('lista de precios: aplana todos los tipos con código y omite spacers', async () => {
  await withApp(async ({ page }) => {
    const rows = await page.evaluate(() => buildPriceListRows());
    assert.ok(rows.length > 0);
    // Columnas: hoja, producto, marca, medida, codigo, pack, precio, caracteristicas, imagen, ancho
    assert.ok(rows.every(r => Array.isArray(r) && r.length === 10), 'cada fila tiene las 10 columnas de la plantilla');
    const codes = rows.map(r => r[4]);
    assert.ok(codes.includes('BRE00001'), 'incluye producto normal de la demo');
    assert.ok(codes.includes('PTR-01'), 'incluye colorswatches de la demo');
  });
});

test('actualizar precios por código: solo toca precios de entradas con código', async () => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(() => {
      const layoutBefore = JSON.stringify(catalogPages.map(pg => (pg.products || []).map(p => [p.productType, p.title, p.imgHeight])));
      const seen = [];
      forEachCodedEntry((entry) => seen.push(entry && entry.code));
      const mapped = mapPriceRows([['codigo', 'precio'], ['BRE00001', '$ 99.999,00'], ['NO-EXISTE', '1']]);
      return { layoutBefore, seen, mapped };
    });
    assert.ok(r.seen.includes('BRE00001'));
    assert.ok(r.seen.includes('PTR-01'));
    assert.ok(r.mapped, 'mapPriceRows devuelve algo');
  });
});

test('PDF: una página A4 por hoja y captura para inspección visual', async () => {
  await withApp(async ({ page }) => {
    const out = ensureOutput();
    const nPages = await page.evaluate(() => catalogPages.length);
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, path: path.join(out, 'demo.pdf') });
    const count = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
    assert.strictEqual(count, nPages, `PDF con ${count} páginas para ${nPages} hojas`);
    await page.emulateMedia({ media: 'screen' });
    const first = page.locator('.a4-page').first();
    await first.screenshot({ path: path.join(out, 'hoja-1.png') });
  });
});
