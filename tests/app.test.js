// Tests en navegador (Chromium vía Playwright): render, geometría, precios, PDF.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const fs = require('fs');
const { launch, openApp, setPages, contentPage, normalProduct, ensureOutput } = require('./helpers');

let browser;
test.before(async () => { browser = await launch(); });
test.after(async () => { await browser.close(); });

/* Hace clic en una opción de un menú de la barra superior: primero abre el menú, como una persona */
async function menuClick(page, selector) {
  const item = page.locator(selector);
  const trigger = item.locator('xpath=ancestor::div[contains(@class,"tb-dd")]/button[contains(@class,"tb-trigger")]');
  if (await trigger.count()) await trigger.click();
  await item.click();
}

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

test('índice: se inserta después de la carátula y lista las secciones con su número de hoja', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [
      { pageType: 'cover', orientation: 'portrait', coverImage: null, products: [] },
      contentPage([normalProduct(1)], { title: 'HERRAMIENTAS', subtitle: 'MANUALES' }),
      contentPage([normalProduct(2)], { title: 'HERRAMIENTAS', subtitle: 'MANUALES' }),
      contentPage([normalProduct(3), { productType: 'spacer', title: '', items: [], specs: [], imgHeight: 75 }], { title: 'BULONERÍA', subtitle: 'FIJACIONES' }),
    ]);
    await page.evaluate(() => addIndexPage());
    const r = await page.evaluate(() => ({
      types: catalogPages.map(p => p.pageType),
      active: activePageIndex,
      entries: [...document.querySelectorAll('.index-page .idx-entry')].map(a => ({
        title: a.querySelector('.idx-title').textContent, num: a.querySelector('.idx-num').textContent, href: a.getAttribute('href'),
      })),
      footers: [...document.querySelectorAll('.a4-page:not(.cover-page):not(.index-page) .pg-num')].map(s => s.textContent.replace('|', '').trim()),
      thumb: document.querySelectorAll('.carousel-thumb-label')[1].textContent,
      ovf: document.querySelector('.index-page').classList.contains('is-overflowing'),
    }));
    assert.deepStrictEqual(r.types, ['cover', 'index', 'content', 'content', 'content']);
    assert.strictEqual(r.active, 1);
    assert.deepStrictEqual(r.entries, [
      { title: 'HERRAMIENTAS', num: '1–2', href: '#pagina-2' },
      { title: 'BULONERÍA', num: '3', href: '#pagina-4' },
    ]);
    assert.deepStrictEqual(r.footers, ['1', '2', '3'], 'el índice no cambia la numeración de las hojas');
    assert.strictEqual(r.thumb, 'ÍNDICE');
    assert.strictEqual(r.ovf, false);

    // Listar productos: sin spacers y sin repetir
    await page.evaluate(() => { catalogPages[1].indexShowProducts = true; renderPreview(); });
    const prods = await page.evaluate(() => [...document.querySelectorAll('.idx-prods')].map(d => d.textContent));
    assert.deepStrictEqual(prods, ['Producto 1 · Producto 2', 'Producto 3']);

    // Un segundo clic no agrega otro índice; el índice no acepta productos
    await page.evaluate(() => { addIndexPage(); activePageIndex = 1; addNewProduct(); });
    const after = await page.evaluate(() => ({ n: catalogPages.filter(p => p.pageType === 'index').length, prods: catalogPages[1].products.length }));
    assert.deepStrictEqual(after, { n: 1, prods: 0 });
    assert.deepStrictEqual(errors, []);
  });
});

test('índice: sin carátula va primero, sobrevive guardar/abrir y no entra en la lista de precios', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(() => addIndexPage());
    const r = await page.evaluate(() => {
      const first = catalogPages[0].pageType;
      const rowsBefore = buildPriceListRows().length;
      applyState(JSON.parse(JSON.stringify(collectState())));
      return { first, again: catalogPages[0].pageType, rowsBefore, rowsAfter: buildPriceListRows().length, entries: document.querySelectorAll('.idx-entry').length };
    });
    assert.strictEqual(r.first, 'index');
    assert.strictEqual(r.again, 'index');
    assert.strictEqual(r.rowsBefore, r.rowsAfter);
    assert.ok(r.entries >= 1);
  });
});

test('índice: el PDF incluye la hoja del índice y sus enlaces internos', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(() => { addCoverPage(); addIndexPage(); });
    const nPages = await page.evaluate(() => catalogPages.length);
    await page.emulateMedia({ media: 'print' });
    const out = ensureOutput();
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, path: path.join(out, 'con-indice.pdf') });
    const txt = pdf.toString('latin1');
    assert.strictEqual((txt.match(/\/Type\s*\/Page[^s]/g) || []).length, nPages);
    assert.ok(/\/Subtype\s*\/Link/.test(txt), 'el PDF tiene enlaces');
    await page.emulateMedia({ media: 'screen' });
    await page.locator('.index-page').screenshot({ path: path.join(out, 'indice.png') });
  });
});

test('aumento %: parsePrice entiende los formatos habituales', async () => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(() => ['$ 16.529,00', '16529,5', '16.529', '16529.50', '$1.234.567,89', '', 'consultar', '$ 0,00'].map(parsePrice));
    assert.deepStrictEqual(r, [16529, 16529.5, 16529, 16529.5, 1234567.89, null, null, 0]);
  });
});

test('aumento %: sube todos los precios de todos los tipos, redondea y se puede deshacer', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [
      contentPage([
        normalProduct(1, 2, { brand: 'BREMEN', items: [{ size: 'A', code: 'X1', pack: '', price: '$ 1.000,00' }, { size: 'B', code: 'X2', pack: '', price: 'consultar' }] }),
        { ...normalProduct(2), productType: 'paint', brand: 'PETRILAC', paintSizes: [{ pres: '1 L', pack: '', price: '$ 2.345,00' }], paintSwatches: [] },
        { ...normalProduct(3), productType: 'colorgroups', brand: 'PETRILAC', colorGroups: [{ name: 'G1', price: '$ 999,00', colors: [] }] },
      ]),
      contentPage([{ ...normalProduct(4), brand: 'BREMEN', productType: 'boltmatrix', matrixCols: ['1"'], matrixRows: [{ name: 'M6', cells: [{ code: 'B1', price: '$ 50,00' }] }] }]),
    ]);
    await menuClick(page, 'button[onclick="openPctUpdate()"]');
    await page.fill('#pct-value', '10');
    await page.selectOption('#pct-round', '10');
    await page.evaluate(() => pctPreview());
    const summary = await page.textContent('#pct-summary');
    assert.match(summary, /4 precios/);
    assert.match(summary, /1 sin precio/);
    await page.click('#pct-go');
    const after = await page.evaluate(() => ({
      a: catalogPages[0].products[0].items.map(i => i.price),
      paint: catalogPages[0].products[1].paintSizes[0].price,
      grp: catalogPages[0].products[2].colorGroups[0].price,
      bolt: catalogPages[1].products[0].matrixRows[0].cells[0].price,
      modalHidden: document.getElementById('pct-modal').classList.contains('hidden'),
      shown: document.querySelector('.a4-page td.col-price').textContent,
    }));
    // 1000→1100, 2345→2579.5→2580 (hacia arriba), 999→1098.9→1100, 50→55→60
    assert.deepStrictEqual(after.a, ['$ 1.100,00', 'consultar']);
    assert.strictEqual(after.paint, '$ 2.580,00');
    assert.strictEqual(after.grp, '$ 1.100,00');
    assert.strictEqual(after.bolt, '$ 60,00');
    assert.ok(after.modalHidden);
    assert.strictEqual(after.shown, '$ 1.100,00');
    await page.click('#app-toast button');
    assert.strictEqual(await page.evaluate(() => catalogPages[0].products[0].items[0].price), '$ 1.000,00');
  });
});

test('aumento %: por marca o por hoja, descuento con redondeo al más cercano', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [
      contentPage([normalProduct(1, 1, { brand: 'BREMEN', items: [{ size: 'A', code: 'X1', pack: '', price: '$ 1.000,00' }] }),
                   normalProduct(2, 1, { brand: 'GAMMA', items: [{ size: 'A', code: 'X2', pack: '', price: '$ 1.000,00' }] })]),
      contentPage([normalProduct(3, 1, { brand: 'BREMEN', items: [{ size: 'A', code: 'X3', pack: '', price: '$ 1.000,00' }] })]),
    ]);
    const prices = () => page.evaluate(() => catalogPages.flatMap(pg => pg.products.map(p => p.items[0].price)));
    await menuClick(page, 'button[onclick="openPctUpdate()"]');
    await page.selectOption('#pct-scope', 'brand');
    await page.selectOption('#pct-sub', 'BREMEN');
    await page.fill('#pct-value', '-7,5');
    await page.selectOption('#pct-round', '0');
    await page.uncheck('#pct-up');
    await page.click('#pct-go');
    assert.deepStrictEqual(await prices(), ['$ 925,00', '$ 1.000,00', '$ 925,00']);

    await menuClick(page, 'button[onclick="openPctUpdate()"]');
    await page.selectOption('#pct-scope', 'page');
    await page.selectOption('#pct-sub', '1');
    await page.fill('#pct-value', '20');
    await page.selectOption('#pct-round', '100');
    await page.click('#pct-go');
    assert.deepStrictEqual(await prices(), ['$ 925,00', '$ 1.000,00', '$ 1.100,00']);
  });
});

test('aumento %: porcentaje inválido no deja aplicar', async () => {
  await withApp(async ({ page }) => {
    await menuClick(page, 'button[onclick="openPctUpdate()"]');
    for (const v of ['0', 'abc', '-100']) {
      await page.fill('#pct-value', v);
      assert.ok(await page.isDisabled('#pct-go'), 'deshabilitado con ' + v);
    }
  });
});

test('sin precios: oculta todos los precios en pantalla y PDF, sin tocar los datos', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [
      contentPage([
        normalProduct(1, 2),
        { ...normalProduct(2), productType: 'paint', paintSizes: [{ pres: '1 L', pack: '4', price: '$ 2.345,00' }], paintSwatches: [] },
        { ...normalProduct(3), productType: 'colorgroups', colorGroups: [{ name: 'G1', price: '$ 999,00', colors: [] }] },
        { ...normalProduct(4), productType: 'paintgroups', pgGroups: [{ name: 'P1', price: '$ 888,00', colors: [] }] },
        { ...normalProduct(5), productType: 'colorswatches', csCols: 3, csColors: [{ hex: '#000000', name: 'Negro', code: 'N1', price: '$ 777,00' }] },
      ]),
      contentPage([{ ...normalProduct(6), productType: 'boltmatrix', matrixCols: ['1"'], matrixRows: [{ name: 'M6', cells: [{ code: 'B1', price: '$ 50,00' }] }] }]),
    ]);
    const visiblePriceText = () => page.evaluate(() => [...document.querySelectorAll('.a4-page *')]
      .filter(el => el.children.length === 0 && el.offsetParent !== null && /\$\s?\d/.test(el.textContent)).map(el => el.textContent.trim()));
    const before = await visiblePriceText();
    assert.ok(before.length >= 7, 'con precios se ven los precios: ' + before.join(' | '));

    await page.click('#price-toggle-btn');
    assert.deepStrictEqual(await visiblePriceText(), [], 'no queda ningún precio visible');
    const r = await page.evaluate(() => ({
      label: document.getElementById('price-toggle-label').textContent,
      title: document.title,
      priceHeader: [...document.querySelectorAll('.a4-page th')].filter(th => th.offsetParent !== null).map(th => th.textContent.trim()),
      data: catalogPages[0].products[0].items[0].price,
      saved: collectState().hidePrices,
    }));
    assert.strictEqual(r.label, 'Sin precios');
    assert.match(r.title, /sin precios/);
    assert.ok(!r.priceHeader.includes('Precio'), 'tampoco se ve el título de la columna Precio');
    assert.strictEqual(r.data, '100', 'los datos no cambian');
    assert.strictEqual(r.saved, true);
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.a4-page.has-gap').length), 0, 'sin precios no se propone ajustar alto');

    // En el PDF tampoco aparecen
    await page.emulateMedia({ media: 'print' });
    const pdfVisible = await visiblePriceText();
    await page.emulateMedia({ media: 'screen' });
    assert.deepStrictEqual(pdfVisible, []);
    const out = ensureOutput();
    await page.pdf({ preferCSSPageSize: true, printBackground: true, path: path.join(out, 'sin-precios.pdf') });

    // Se recuerda al abrir el proyecto, y se puede volver atrás
    await page.evaluate(() => applyState(JSON.parse(JSON.stringify(collectState()))));
    assert.ok(await page.evaluate(() => document.documentElement.classList.contains('prices-hidden')));
    await page.click('#price-toggle-btn');
    assert.ok((await visiblePriceText()).length >= 7);
    assert.ok(!(await page.evaluate(() => document.title)).includes('sin precios'));
    assert.deepStrictEqual(errors, []);
  });
});

test('índice: hojas con el mismo título y distinto subtítulo aparecen como subsecciones', async () => {
  await withApp(async ({ page }) => {
    const sub = (s, i) => contentPage([normalProduct(i)], { title: 'HERRAMIENTAS MANUALES', subtitle: s });
    await setPages(page, [
      { pageType: 'cover', orientation: 'portrait', coverImage: null, products: [] },
      sub('PINZAS Y ALICATES', 1), sub('PICO DE LORO', 2), sub('PINZAS MEDIA CAÑA', 3), sub('PINZAS MEDIA CAÑA', 4),
      contentPage([normalProduct(5)], { title: 'BULONERÍA', subtitle: 'FIJACIONES' }),
    ]);
    await page.evaluate(() => addIndexPage());
    const r = await page.evaluate(() => [...document.querySelectorAll('.idx-section')].map(sec => ({
      head: sec.querySelector('.idx-entry .idx-title').textContent + ' ' + sec.querySelector('.idx-entry .idx-num').textContent,
      sub: (sec.querySelector('.idx-entry .idx-sub') || {}).textContent || null,
      subs: [...sec.querySelectorAll('.idx-subentry')].map(a => a.querySelector('.idx-subtitle').textContent + ' ' + a.querySelector('.idx-subnum').textContent + ' ' + a.getAttribute('href')),
    })));
    assert.deepStrictEqual(r, [
      { head: 'HERRAMIENTAS MANUALES 1–4', sub: null, subs: ['PINZAS Y ALICATES 1 #pagina-2', 'PICO DE LORO 2 #pagina-3', 'PINZAS MEDIA CAÑA 3–4 #pagina-4'] },
      { head: 'BULONERÍA 5', sub: 'FIJACIONES', subs: [] },
    ]);
  });
});

test('pie: solo el número de hoja, del lado del logo y con la barra hacia adentro', async () => {
  await withApp(async ({ page }) => {
    for (const orientation of ['portrait', 'landscape']) for (const headerFlip of ['logo-left', 'logo-right']) {
      await setPages(page, [contentPage([normalProduct(1)], { orientation, headerFlip }), contentPage([normalProduct(2)], { orientation, headerFlip })]);
      const r = await page.evaluate(() => [...document.querySelectorAll('.a4-page')].map(pg => {
        const pr = pg.getBoundingClientRect(), land = pg.classList.contains('landscape');
        const pos = el => { const b = el.getBoundingClientRect(); return land ? ((b.top + b.bottom) / 2 - pr.top) / pr.height : ((b.left + b.right) / 2 - pr.left) / pr.width; };
        const center = pos(pg.querySelector('.cat-grid'));
        return { text: pg.querySelector('.cat-footer').textContent.replace(/\s/g, ''), logo: pos(pg.querySelector('.cat-logo-box')), num: pos(pg.querySelector('.pg-num')), bar: pos(pg.querySelector('.pg-bar')), center };
      }));
      r.forEach((x, i) => {
        const tag = `${orientation}/${headerFlip} hoja ${i + 1}`;
        assert.ok(!/Ferreter/.test(x.text), tag + ': sin texto de la ferretería');
        assert.strictEqual(x.text.replace('|', ''), String(i + 1), tag);
        assert.ok((x.logo < 0.5) === (x.num < 0.5), `${tag}: número (${x.num.toFixed(2)}) del lado del logo (${x.logo.toFixed(2)})`);
        assert.ok(Math.abs(x.bar - x.center) < Math.abs(x.num - x.center) + 0.01, tag + ': la barra queda hacia adentro');
      });
    }
  });
});

test('el título "Precio" de las tablas tiene el mismo tamaño que los demás títulos de columna', async () => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(() => {
      const ths = [...document.querySelector('.a4-page .cat-table').querySelectorAll('th')].map(th => getComputedStyle(th));
      return { sizes: [...new Set(ths.map(c => c.fontSize))], weights: [...new Set(ths.map(c => c.fontWeight))] };
    });
    assert.strictEqual(r.sizes.length, 1, 'tamaños distintos: ' + r.sizes);
    assert.strictEqual(r.weights.length, 1, 'pesos distintos: ' + r.weights);
  });
});

test('render incremental: editar un producto solo redibuja su hoja', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1)]), contentPage([normalProduct(2)]), contentPage([normalProduct(3)])]);
    const r = await page.evaluate(() => {
      const before = [...document.querySelectorAll('.a4-page')];
      catalogPages[1].products[0].title = 'CAMBIADO';
      renderPreview();
      const after = [...document.querySelectorAll('.a4-page')];
      const same = after.map((el, i) => el === before[i]);
      // Reordenar hojas: el DOM sigue el orden de los datos
      catalogPages.reverse(); renderPreview();
      const order = [...document.querySelectorAll('.a4-page')].map(el => el.dataset.pageIndex + ':' + el.querySelector('.cat-card-title').textContent);
      catalogPages.splice(1, 1); renderPreview();
      return { same, title: after[1].querySelector('.cat-card-title').textContent, order, n: document.querySelectorAll('.a4-page').length };
    });
    assert.deepStrictEqual(r.same, [true, false, true]);
    assert.strictEqual(r.title, 'CAMBIADO');
    assert.deepStrictEqual(r.order, ['0:Producto 3', '1:CAMBIADO', '2:Producto 1']);
    assert.strictEqual(r.n, 2);
  });
});

test('render incremental: arrastrar un producto a otra hoja sigue funcionando', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2)]), contentPage([normalProduct(3)])]);
    await page.evaluate(() => { catalogPages[0].products[0].title = 'X'; renderPreview(); }); // hoja 0 reconstruida, hoja 1 reutilizada
    await page.evaluate(() => {
      const dt = new DataTransfer();
      const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
      fire(document.querySelector('.a4-page[data-page-index="0"] .cat-card[data-prod-idx="1"]'), 'dragstart');
      const target = document.querySelector('.a4-page[data-page-index="1"] .cat-footer');
      fire(target, 'dragover');
      fire(target, 'drop');
    });
    const n = await page.evaluate(() => catalogPages.map(p => p.products.map(x => x.title)));
    assert.deepStrictEqual(n, [['X'], ['Producto 3', 'Producto 2']]);
  });
});

test('fotos: optimizeImage achica, pasa a WebP y conserva la transparencia', async () => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(async () => {
      const cv = document.createElement('canvas'); cv.width = 2400; cv.height = 1600;
      const ctx = cv.getContext('2d');
      const id = ctx.createImageData(2400, 1600);
      for (let i = 0; i < id.data.length; i += 4) { id.data[i] = Math.random() * 255; id.data[i + 1] = 120; id.data[i + 2] = 200; id.data[i + 3] = 255; }
      ctx.putImageData(id, 0, 0);
      ctx.clearRect(0, 0, 200, 200); // esquina transparente
      const src = cv.toDataURL('image/png');
      const out = await optimizeImage(src, IMG_MAX_PX);
      const img = new Image(); img.src = out; await img.decode();
      const c2 = document.createElement('canvas'); c2.width = img.naturalWidth; c2.height = img.naturalHeight;
      const x = c2.getContext('2d'); x.drawImage(img, 0, 0);
      return {
        type: out.slice(0, 15), w: img.naturalWidth, h: img.naturalHeight, smaller: out.length < src.length / 3,
        alphaCorner: x.getImageData(10, 10, 1, 1).data[3], alphaMid: x.getImageData(900, 700, 1, 1).data[3],
        svg: await optimizeImage('data:image/svg+xml;base64,PHN2Zy8+', 100), url: await optimizeImage('https://x/y.png', 100),
      };
    });
    assert.strictEqual(r.type, 'data:image/webp');
    assert.deepStrictEqual([r.w, r.h], [1200, 800]);
    assert.ok(r.smaller);
    assert.strictEqual(r.alphaCorner, 0);
    assert.strictEqual(r.alphaMid, 255);
    assert.strictEqual(r.svg, 'data:image/svg+xml;base64,PHN2Zy8+');
    assert.strictEqual(r.url, 'https://x/y.png');
  });
});

test('fotos: al subir una foto se optimiza, y "Optimizar fotos" achica las ya cargadas con Deshacer', async () => {
  await withApp(async ({ page }) => {
    const pngB64 = await page.evaluate(() => {
      const cv = document.createElement('canvas'); cv.width = 2000; cv.height = 2000;
      const ctx = cv.getContext('2d'); const id = ctx.createImageData(2000, 2000);
      for (let i = 0; i < id.data.length; i += 4) { id.data[i] = Math.random() * 255; id.data[i + 1] = Math.random() * 255; id.data[i + 2] = 90; id.data[i + 3] = 255; }
      ctx.putImageData(id, 0, 0); return cv.toDataURL('image/png').split(',')[1];
    });
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2, 3, { image: 'data:image/png;base64,' + pngB64 })])]);
    await page.evaluate(() => { window._pendingProdImgIdx = 0; });
    await page.setInputFiles('#prod-img-file-input', { name: 'foto.png', mimeType: 'image/png', buffer: Buffer.from(pngB64, 'base64') });
    await page.waitForFunction(() => (catalogPages[0].products[0].image || '').startsWith('data:image/webp'));

    const before = await page.evaluate(() => catalogPages[0].products[1].image.length);
    await menuClick(page, 'button[onclick="optimizeAllImages()"]');
    await page.waitForFunction(() => /optimizada/.test(document.getElementById('app-toast').textContent));
    const after = await page.evaluate(() => catalogPages[0].products[1].image);
    assert.ok(after.startsWith('data:image/webp') && after.length < before / 3);
    await page.click('#app-toast button');
    assert.strictEqual(await page.evaluate(() => catalogPages[0].products[1].image.length), before);
  });
});

test('número de hoja: fuente, color, grosor y tamaño configurables y guardados', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1)])]);
    await page.click('.rail-btn[data-tab="textos"]');
    await page.click('.st-blk[data-blk="pgnum"] .st-head');
    await page.selectOption('#cfg-pgnum-font', "'Inter',sans-serif");
    await page.selectOption('#cfg-pgnum-weight', '900');
    await page.fill('#cfg-pgnum-color + .hex-text', '#cf2929');
    await page.locator('#cfg-sz-pgnum').evaluate(el => { el.value = '1.2'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    const r = await page.evaluate(() => {
      const cs = getComputedStyle(document.querySelector('.pg-num'));
      return { font: cs.fontFamily, weight: cs.fontWeight, color: cs.color, size: parseFloat(cs.fontSize), label: document.getElementById('lbl-sz-pgnum').textContent, saved: collectState().cfg['cfg-sz-pgnum'] };
    });
    assert.match(r.font, /Inter/);
    assert.strictEqual(r.weight, '900');
    assert.strictEqual(r.color, 'rgb(207, 41, 41)');
    assert.ok(Math.abs(r.size - 19.2) < 0.5, 'tamaño ' + r.size);
    assert.strictEqual(r.label, '1.2rem');
    assert.strictEqual(r.saved, '1.2');
  });
});

async function indexFixture(page) {
  const sub = (s, i, t = 'HERRAMIENTAS MANUALES') => contentPage([normalProduct(i)], { title: t, subtitle: s });
  await setPages(page, [
    { pageType: 'cover', orientation: 'portrait', coverImage: null, products: [] },
    sub('PINZAS Y ALICATES', 1), sub('PICO DE LORO', 2), sub('TENAZAS', 3),
    sub('ADHESIVOS', 4, 'QUÍMICOS'), sub('ÁCIDOS', 5, 'QUÍMICOS'),
  ]);
  await page.evaluate(() => addIndexPage());
}
const readIndex = page => page.evaluate(() => [...document.querySelectorAll('.index-page .idx-list > *')].map(el =>
  el.classList.contains('idx-letter') ? '[' + el.textContent + ']'
  : el.classList.contains('idx-section') ? [...el.querySelectorAll('.idx-title, .idx-sub, .idx-subtitle, .idx-num, .idx-subnum')].map(x => x.textContent).join(' ')
  : el.querySelector('.idx-subtitle').textContent + ' ' + el.querySelector('.idx-subnum').textContent));

test('índice editable: dividir "Pinzas y alicates", renombrar y ocultar', async () => {
  await withApp(async ({ page, errors }) => {
    await indexFixture(page);
    // El editor lista las entradas en el panel izquierdo
    assert.ok(await page.isVisible('#product-editors >> text=＋ Dividir'));
    // Dividir la primera subsección: propone "PINZAS" / "ALICATES"
    await page.locator('#product-editors button:has-text("Dividir")').first().click();
    const vals = await page.locator('#product-editors input[type="text"]').evaluateAll(els => els.map(e => e.value));
    assert.deepStrictEqual(vals.slice(0, 3), ['HERRAMIENTAS MANUALES', 'PINZAS', 'ALICATES']);
    // Renombrar la sección y ocultar "TENAZAS"
    await page.locator('#product-editors input[type="text"]').first().fill('HERRAMIENTAS');
    await page.locator('#product-editors input[type="checkbox"]').nth(2).check();
    assert.deepStrictEqual(await readIndex(page), [
      'HERRAMIENTAS 1–3 PINZAS 1 ALICATES 1 PICO DE LORO 2',
      'QUÍMICOS 4–5 ADHESIVOS 4 ÁCIDOS 5',
    ]);
    // Los títulos de las hojas no cambian, y las ediciones se guardan con el proyecto
    const r = await page.evaluate(() => ({ t: catalogPages[2].title, s: catalogPages[2].subtitle, saved: JSON.parse(JSON.stringify(collectState())).catalogPages[1].indexEdits }));
    assert.deepStrictEqual([r.t, r.s], ['HERRAMIENTAS MANUALES', 'PINZAS Y ALICATES']);
    assert.ok(r.saved['U|HERRAMIENTAS MANUALES|PINZAS Y ALICATES']);
    // Volver al automático
    page.once('dialog', d => d.accept());
    await page.click('#product-editors >> text=Volver al índice automático');
    assert.strictEqual((await readIndex(page))[0], 'HERRAMIENTAS MANUALES 1–3 PINZAS Y ALICATES 1 PICO DE LORO 2 TENAZAS 3');
    assert.deepStrictEqual(errors, []);
  });
});

test('índice alfabético: entradas sueltas A–Z con letras, sin grupos, acentos bien ordenados', async () => {
  await withApp(async ({ page }) => {
    await indexFixture(page);
    await page.locator('#product-editors button:has-text("Dividir")').first().click();
    await page.evaluate(() => { catalogPages[1].indexOrder = 'alpha'; renderPreview(); });
    assert.deepStrictEqual(await readIndex(page), [
      '[A]', 'ÁCIDOS 5', 'ADHESIVOS 4', 'ALICATES 1',
      '[P]', 'PICO DE LORO 2', 'PINZAS 1',
      '[T]', 'TENAZAS 3',
    ]);
    assert.strictEqual(await page.evaluate(() => document.querySelector('.index-page .idx-title')), null, 'sin títulos de grupo');
  });
});

test('contratapa: va al final, las hojas nuevas quedan antes y no cambia la numeración', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1)]), contentPage([normalProduct(2)])]);
    await page.click('.rail-btn[data-tab="agregar"]');
    await page.click('.add-tile[onclick="addBackPage()"]');
    await page.evaluate(() => { addBackPage(); addNewPage(); });
    const r = await page.evaluate(() => ({
      types: catalogPages.map(p => p.pageType),
      nums: [...document.querySelectorAll('.pg-num')].map(n => n.textContent.replace('|', '').trim()),
      thumb: [...document.querySelectorAll('.carousel-thumb-label')].pop().textContent,
      ovf: document.querySelector('.back-page').classList.contains('is-overflowing'),
    }));
    assert.deepStrictEqual(r.types, ['content', 'content', 'content', 'back']);
    assert.deepStrictEqual(r.nums, ['1', '2', '3']);
    assert.strictEqual(r.thumb, 'CONTRATAPA');
    assert.strictEqual(r.ovf, false);
    assert.deepStrictEqual(errors, []);
  });
});

test('contratapa: solo muestra los datos cargados y el QR se lee', async () => {
  const jsQR = require('jsqr');
  await withApp(async ({ page }) => {
    await page.evaluate(() => addBackPage());
    const i = await page.evaluate(() => catalogPages.length - 1);
    // Cargar datos desde el panel, como el usuario
    await page.fill('#product-editors input[placeholder="(011) 4444-5555"]', '(011) 1234-5678');
    await page.fill('#product-editors input[placeholder^="https://"]', 'https://wa.me/5491155556666?text=Hola%20catálogo');
    await page.check('#product-editors input[type="checkbox"]');
    const r = await page.evaluate(() => ({
      labels: [...document.querySelectorAll('.back-page .bk-label')].map(l => l.textContent),
      phone: document.querySelector('.back-page .bk-value').textContent,
      name: document.querySelector('.back-page .bk-name').textContent,
      note: document.querySelector('.back-page .bk-note').textContent,
    }));
    assert.deepStrictEqual(r.labels, ['Teléfono']);
    assert.strictEqual(r.phone, '(011) 1234-5678');
    assert.strictEqual(r.name, 'FERRETERÍA AVENIDA');
    assert.match(r.note, /sujetos a modificación/);
    const img = await page.evaluate(async () => {
      const svg = document.querySelector('.back-page .bk-qr svg').outerHTML;
      const im = new Image(); im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg); await im.decode();
      const cv = document.createElement('canvas'); cv.width = cv.height = 400;
      const x = cv.getContext('2d'); x.imageSmoothingEnabled = false; x.drawImage(im, 0, 0, 400, 400);
      return Array.from(x.getImageData(0, 0, 400, 400).data);
    });
    const code = jsQR(Uint8ClampedArray.from(img), 400, 400);
    assert.ok(code, 'el QR se puede leer');
    assert.strictEqual(code.data, 'https://wa.me/5491155556666?text=Hola%20catálogo');
    // Sin QR
    await page.uncheck('#product-editors input[type="checkbox"]');
    assert.strictEqual(await page.evaluate(() => document.querySelector('.back-page .bk-qr')), null);
  });
});

test('contratapa: modo imagen propia y PDF con todas las hojas', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(() => { addCoverPage(); addIndexPage(); addBackPage(); });
    await page.selectOption('#active-page-config-box select', 'image');
    assert.ok(await page.isVisible('.back-page .cover-drop-zone'));
    const png = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 600; c.height = 848; const x = c.getContext('2d'); x.fillStyle = '#c00'; x.fillRect(0, 0, 600, 848); return c.toDataURL('image/png').split(',')[1]; });
    await page.evaluate(() => { pendingCoverPageIndex = catalogPages.length - 1; });
    await page.setInputFiles('#cover-file-input', { name: 'contratapa.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    await page.waitForSelector('.back-page .cover-image-wrapper img');
    const n = await page.evaluate(() => catalogPages.length);
    await page.emulateMedia({ media: 'print' });
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true, path: path.join(ensureOutput(), 'con-contratapa.pdf') });
    assert.strictEqual((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length, n);
  });
});

const snaps = page => page.evaluate(async () => (await idbGet('snaps')) || []);
// waitForFunction no espera promesas: se consulta IndexedDB en un bucle
async function until(page, fn, arg, ms = 10000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (await page.evaluate(fn, arg)) return; await page.waitForTimeout(150); }
  throw new Error('timeout esperando: ' + fn.toString().slice(0, 120));
}

test('copias: se guarda una copia automática al editar, no más de una cada 20 min, y se puede restaurar', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(() => { catalogPages[0].products[0].title = 'EDITADO 1'; renderPreview(); });
    await until(page, async () => ((await idbGet('snaps')) || []).length === 1);
    await page.evaluate(() => { catalogPages[0].products[0].title = 'EDITADO 2'; renderPreview(); });
    await until(page, async () => ((await idbGet('project')) || {}).catalogPages?.[0].products[0].title === 'EDITADO 2');
    assert.strictEqual((await snaps(page)).length, 1, 'dentro de los 20 min no hace otra');

    // "Nuevo" guarda antes una copia forzada
    page.once('dialog', d => d.accept());
    await menuClick(page, 'button[onclick="newProject()"]');
    await until(page, async () => ((await idbGet('snaps')) || []).length === 2);
    const list = await snaps(page);
    assert.strictEqual(list[0].reason, 'antes de empezar uno nuevo');
    assert.ok(list[0].products >= 1);

    // Restaurar desde el modal
    await menuClick(page, '#backup-btn');
    await page.waitForSelector('#bk-list button:has-text("Restaurar")');
    page.once('dialog', d => d.accept());
    await page.locator('#bk-list button:has-text("Restaurar")').first().click();
    await page.waitForFunction(() => catalogPages[0].products[0] && catalogPages[0].products[0].title === 'EDITADO 2');
    assert.ok(await page.evaluate(() => document.getElementById('backup-modal').classList.contains('hidden')));
    assert.strictEqual((await snaps(page))[0].reason, 'antes de restaurar');
  });
});

test('copias: se limitan a las últimas 15', async () => {
  await withApp(async ({ page }) => {
    const n = await page.evaluate(async () => {
      for (let k = 0; k < 18; k++) { catalogPages[0].title = 'V' + k; await takeSnapshot('prueba', true); }
      const list = await idbGet('snaps');
      const oldest = await idbGet('snap:' + list[list.length - 1].id);
      return { n: list.length, newest: (await idbGet('snap:' + list[0].id)).catalogPages[0].title, oldest: oldest.catalogPages[0].title };
    });
    assert.deepStrictEqual(n, { n: 15, newest: 'V17', oldest: 'V3' });
  });
});

test('copias: recordatorio si nunca se guardó en archivo; desaparece al guardar', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(async () => { _restoredFromBrowser = true; await checkBackupReminder(); });
    assert.match(await page.textContent('#app-toast'), /no guardaste una copia/);
    assert.ok(await page.isVisible('#backup-warn-top'), 'punto naranja en el menú Archivo');
    const dl = page.waitForEvent('download');
    await page.click('#app-toast button');
    const file = await dl;
    assert.match(file.suggestedFilename(), /^catalogo-2027-.*\.json$/);
    await page.waitForFunction(() => document.getElementById('backup-warn').classList.contains('hidden'));
    await menuClick(page, '#backup-btn');
    await page.waitForFunction(() => /Última copia en archivo/.test(document.getElementById('bk-file-status').textContent));
  });
});

test('barra superior: menús agrupados que se abren, se cierran y se manejan con teclado', async () => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(() => ({
      menus: [...document.querySelectorAll('.tb-trigger')].map(b => b.textContent.replace(/[▾\s]+/g, ' ').trim()),
      visibleButtons: [...document.querySelectorAll('header button:not(.hist-btn)')].filter(b => b.offsetParent !== null).length,
    }));
    assert.deepStrictEqual(r.menus, ['Archivo', 'Productos', 'Precios'], 'agregar hojas vive en la barra lateral');
    assert.ok(r.visibleButtons <= 7, 'a la vista quedan pocos botones: ' + r.visibleButtons);
    assert.strictEqual(await page.locator('#bento-root > header').evaluate(h => /[\u{1F300}-\u{1FAFF}]/u.test(h.textContent)), false, 'sin emojis en la barra');
    assert.ok(!(await page.isVisible('.tb-menu button[onclick="openPctUpdate()"]')), 'las opciones están escondidas hasta abrir el menú');

    await page.click('.tb-trigger:has-text("Precios")');
    assert.ok(await page.isVisible('.tb-menu button[onclick="openPctUpdate()"]'));
    // Teclado: flecha abajo y Enter
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    assert.ok(await page.isVisible('#pct-modal'), 'Enter eligió "Aumento o descuento %"');
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.tb-dd.open').length), 0, 'el menú se cierra al elegir');
    await page.evaluate(() => closePctUpdate && closePctUpdate());

    // Clic afuera y Escape cierran
    await page.click('.tb-trigger:has-text("Precios")');
    await page.mouse.click(5, 600);
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.tb-dd.open').length), 0);
    await page.click('.tb-trigger:has-text("Productos")');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.evaluate(() => document.querySelectorAll('.tb-dd.open').length), 0);
  });
});

test('contratapa: el bloque de contactos queda centrado en la hoja', async () => {
  await withApp(async ({ page }) => {
    await page.evaluate(() => { addBackPage(); Object.assign(catalogPages[catalogPages.length - 1].back, { address: 'Av. 33 Esq. Av 2 -Centro-', phone: '+54 3644 433036', whatsapp: '+54 3644 325695', email: 'correo.largo.de.prueba@ejemplo.com', web: 'www.ejemplo.com.ar', social: '@ejemplo' }); renderPreview(); });
    const r = await page.evaluate(() => {
      const pg = document.querySelector('.back-page').getBoundingClientRect();
      const items = [...document.querySelectorAll('.back-page .bk-item')].map(i => i.getBoundingClientRect());
      const left = Math.min(...items.map(i => i.left)), right = Math.max(...items.map(i => i.right));
      return { pageMid: (pg.left + pg.right) / 2, blockMid: (left + right) / 2 };
    });
    assert.ok(Math.abs(r.pageMid - r.blockMid) < 3, `centro de la hoja ${r.pageMid.toFixed(1)} vs bloque ${r.blockMid.toFixed(1)}`);
  });
});

test('barra lateral: una pestaña a la vez, tocar la activa oculta el panel y se recuerda', async () => {
  await withApp(async ({ page }) => {
    const vis = sel => page.locator(sel).isVisible();
    // De entrada: Hojas
    assert.strictEqual(await vis('#page-carousel'), true);
    assert.strictEqual(await vis('#cfg-color'), false);
    assert.strictEqual(await vis('#cfg-sz-title'), false);
    await page.click('.rail-btn[data-tab="textos"]');
    assert.strictEqual(await vis('#page-carousel'), false);
    assert.strictEqual(await vis('.st-blk[data-blk="title"] .st-head'), true);
    assert.strictEqual(await vis('#cfg-sz-title'), false);
    // Acordeón: abrir Precio cierra Título
    await page.click('.st-blk[data-blk="title"] .st-head');
    assert.strictEqual(await vis('#cfg-sz-title'), true);
    await page.click('.st-blk[data-blk="price"] .st-head');
    assert.strictEqual(await vis('#cfg-sz-title'), false);
    assert.strictEqual(await vis('#cfg-sz-price'), true);
    await page.locator('#cfg-sz-price').evaluate(el => { el.value = '0.9'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    await page.selectOption('#cfg-price-font', "'Poppins',sans-serif");
    assert.strictEqual(await page.textContent('#sum-price .sum-txt'), 'Poppins · 0.9');
    // Marca: el color principal funciona desde su pestaña
    await page.click('.rail-btn[data-tab="marca"]');
    await page.fill('#cfg-color + .hex-text', '#123456');
    assert.strictEqual(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand-color').trim()), '#123456');
    // Agregar: los atajos agregan hojas
    await page.click('.rail-btn[data-tab="agregar"]');
    const n0 = await page.evaluate(() => catalogPages.length);
    await page.click('.add-tile:has-text("Hoja de productos")');
    assert.strictEqual(await page.evaluate(() => catalogPages.length), n0 + 1);
    // Tocar la pestaña activa oculta el panel; el visor gana ancho
    const w0 = await page.evaluate(() => document.getElementById('center-panel').offsetWidth);
    await page.click('.rail-btn[data-tab="agregar"]');
    assert.strictEqual(await vis('#left-panel'), false);
    assert.ok(await page.evaluate(() => document.getElementById('center-panel').offsetWidth) > w0 + 250);
    assert.strictEqual(await page.locator('.rail-btn.active').count(), 0);
    // Recargar: sigue igual; tocar otra pestaña lo vuelve a mostrar
    await page.reload();
    await page.waitForFunction(() => document.querySelectorAll('.a4-page').length > 0);
    assert.strictEqual(await vis('#left-panel'), false);
    await page.click('.rail-btn[data-tab="marca"]');
    assert.strictEqual(await vis('#cfg-color'), true);
  });
});

test('panel izquierdo: restablecer textos vuelve a los valores de fábrica y se puede deshacer', async () => {
  await withApp(async ({ page }) => {
    const read = () => page.evaluate(() => ({
      font: document.getElementById('cfg-title-font').value, sz: document.getElementById('cfg-sz-title').value,
      color: document.getElementById('cfg-title-color').value, hex: document.querySelector('#cfg-title-color + .hex-text').value,
      w: document.getElementById('cfg-pgnum-weight').value, brand: document.getElementById('cfg-color').value,
      css: getComputedStyle(document.documentElement).getPropertyValue('--font-size-title').trim(),
    }));
    const factory = await read();
    await page.evaluate(() => {
      document.getElementById('cfg-title-font').value = "'Inter',sans-serif";
      document.getElementById('cfg-sz-title').value = '1.2';
      document.getElementById('cfg-title-color').value = '#ff0000';
      document.querySelector('#cfg-title-color + .hex-text').value = '#ff0000';
      document.getElementById('cfg-pgnum-weight').value = '400';
      document.getElementById('cfg-color').value = '#00aa00';
      updateGlobalConfig();
    });
    const changed = await read();
    await page.click('.rail-btn[data-tab="textos"]');
    await page.click('text=Restablecer textos');
    const reset = await read();
    assert.deepStrictEqual({ ...reset, brand: undefined }, { ...factory, brand: undefined });
    assert.strictEqual(reset.brand, '#00aa00', 'el color principal no es un "texto": no se toca');
    assert.strictEqual(reset.w, '700');
    await page.click('#app-toast button');
    assert.deepStrictEqual(await read(), changed);
  });
});

test('panel izquierdo: las miniaturas muestran el subtítulo y se actualizan al escribir', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [
      { ...contentPage([normalProduct(1)]), title: 'HERRAMIENTAS MANUALES', subtitle: 'PINZAS Y ALICATES' },
      { ...contentPage([normalProduct(2)]), title: 'HERRAMIENTAS MANUALES', subtitle: 'PICO DE LORO' },
      { ...contentPage([normalProduct(3)]), title: 'BULONERÍA', subtitle: '' },
    ]);
    const thumbs = () => page.evaluate(() => [...document.querySelectorAll('.carousel-page-thumb')].map(t => [t.querySelector('.carousel-thumb-label').textContent, t.title]));
    assert.deepStrictEqual(await thumbs(), [
      ['PINZAS Y ALICATES', 'HERRAMIENTAS MANUALES — PINZAS Y ALICATES'],
      ['PICO DE LORO', 'HERRAMIENTAS MANUALES — PICO DE LORO'],
      ['BULONERÍA', 'BULONERÍA'],
    ]);
    await page.evaluate(() => selectPage(1));
    const sub = page.locator('#active-page-config-box input[placeholder="Subtítulo"]');
    await sub.fill('TENAZAS');
    assert.deepStrictEqual((await thumbs())[1], ['TENAZAS', 'HERRAMIENTAS MANUALES — TENAZAS']);
    // Cuadrícula: varias miniaturas por fila, sin scroll horizontal
    const g = await page.evaluate(() => {
      const c = document.getElementById('page-carousel'), t = c.querySelectorAll('.carousel-page-thumb');
      return { sameRow: Math.abs(t[0].getBoundingClientRect().top - t[2].getBoundingClientRect().top) < 2, hScroll: c.scrollWidth > c.clientWidth + 1 };
    });
    assert.deepStrictEqual(g, { sameRow: true, hScroll: false });
  });
});

test('barra inferior: número de hoja editable para ir a una hoja', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [1, 2, 3, 4, 5].map(k => ({ ...contentPage([normalProduct(k)]), subtitle: 'S' + k })));
    assert.strictEqual(await page.inputValue('#bb-page-input'), '1');
    assert.strictEqual(await page.textContent('#bb-page-total'), '5');
    await page.fill('#bb-page-input', '4');
    await page.press('#bb-page-input', 'Enter');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 3);
    await until(page, () => { const r = document.querySelectorAll('#preview-area > .a4-page')[3].getBoundingClientRect(), a = document.getElementById('preview-area').getBoundingClientRect(); return r.top < a.bottom && r.bottom > a.top; });
    // Fuera de rango: va a la última; texto inválido: vuelve al actual
    await page.fill('#bb-page-input', '99'); await page.press('#bb-page-input', 'Enter');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 4);
    assert.strictEqual(await page.inputValue('#bb-page-input'), '5');
    await page.fill('#bb-page-input', 'abc'); await page.press('#bb-page-input', 'Enter');
    assert.strictEqual(await page.inputValue('#bb-page-input'), '5');
    // Al elegir otra hoja desde el panel, el número se actualiza
    await page.evaluate(() => selectPage(1));
    assert.strictEqual(await page.inputValue('#bb-page-input'), '2');
  });
});

test('notas: por hoja, se guardan con el proyecto y no salen en la hoja ni en el PDF', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1)]), contentPage([normalProduct(2)])]);
    const html0 = await page.evaluate(() => document.querySelectorAll('#preview-area > .a4-page')[0].outerHTML);
    await page.click('#bb-notes');
    assert.strictEqual(await page.locator('#notes-text').isVisible(), true);
    await page.fill('#notes-text', 'Confirmar precio de la pinza');
    await page.evaluate(() => selectPage(1));
    assert.strictEqual(await page.inputValue('#notes-text'), '');
    await page.fill('#notes-text', 'Falta foto');
    await page.evaluate(() => selectPage(0));
    assert.strictEqual(await page.inputValue('#notes-text'), 'Confirmar precio de la pinza');
    const r = await page.evaluate(() => ({
      saved: collectState().catalogPages.map(p => p.notes),
      dot: !!document.querySelector('#bb-notes .bb-dot'),
      marks: [...document.querySelectorAll('#page-carousel .carousel-page-thumb')].map(t => !!t.querySelector('.thumb-note')),
      html: document.querySelectorAll('#preview-area > .a4-page')[0].outerHTML,
    }));
    assert.deepStrictEqual(r.saved, ['Confirmar precio de la pinza', 'Falta foto']);
    assert.strictEqual(r.dot, true);
    assert.deepStrictEqual(r.marks, [true, true]);
    assert.strictEqual(r.html, html0, 'la hoja no cambia por tener notas');
    await page.emulateMedia({ media: 'print' });
    assert.strictEqual(await page.locator('#notes-panel').isVisible(), false);
    assert.strictEqual(await page.locator('#bottom-bar').isVisible(), false);
    await page.emulateMedia({ media: 'screen' });
    // Al reabrir el proyecto las notas siguen
    await page.evaluate(() => applyState(JSON.parse(JSON.stringify(collectState()))));
    assert.strictEqual(await page.evaluate(() => catalogPages[1].notes), 'Falta foto');
    await page.click('#bb-notes');
    assert.strictEqual(await page.locator('#notes-panel').isVisible(), false, 'se cierra');
  });
});

test('barra inferior: zoom con menú, ajustar a la pantalla y al ancho', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1)])]);
    await page.click('#preview-zoom-label');
    await page.click('#zoom-menu button:has-text("150%")');
    assert.strictEqual(await page.evaluate(() => previewZoom), 150);
    assert.strictEqual(await page.textContent('#preview-zoom-label'), '150%');
    assert.strictEqual(await page.locator('#zoom-menu').isVisible(), false);
    const fits = async mode => {
      await page.click('#preview-zoom-label');
      await page.click(`#zoom-menu button:has-text("${mode}")`);
      return page.evaluate(() => {
        const a = document.getElementById('preview-area'), p = document.querySelector('#preview-area > .a4-page').getBoundingClientRect();
        return { w: p.width, h: p.height, aw: a.clientWidth - 64, ah: a.clientHeight - 64 };
      });
    };
    const f = await fits('Ajustar a la pantalla');
    assert.ok(f.w <= f.aw + 1 && f.h <= f.ah + 1, JSON.stringify(f));
    assert.ok(f.h > f.ah - 15 || f.w > f.aw - 15, 'ocupa el espacio disponible');
    const w = await fits('Ajustar al ancho');
    assert.ok(Math.abs(w.w - w.aw) < 10, JSON.stringify(w));
  });
});

test('barra inferior: tira de páginas y cuadrícula con miniaturas reales que llevan a la hoja', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [1, 2, 3, 4].map(k => ({ ...contentPage([normalProduct(k)]), subtitle: 'SECCIÓN ' + k })));
    const count = () => page.evaluate(() => ({ all: document.querySelectorAll('.a4-page').length, preview: document.querySelectorAll('#preview-area > .a4-page').length }));
    await page.click('#bb-pages');
    assert.strictEqual(await page.locator('#page-strip .pthumb').count(), 5, '4 hojas + botón de agregar');
    assert.strictEqual(await page.locator('#page-strip .pthumb .a4-page').count(), 4);
    assert.strictEqual(await page.locator('#page-strip [id]').count(), 0, 'las copias no repiten ids');
    await page.click('#page-strip .pthumb[data-idx="2"]');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 2);
    await until(page, () => document.querySelector('#page-strip .pthumb[data-idx="2"]')?.classList.contains('active'));
    // Editar una hoja actualiza su miniatura
    await page.evaluate(() => { catalogPages[0].title = 'TÍTULO NUEVO'; renderPreview(); });
    await until(page, () => (document.querySelector('#page-strip .pthumb[data-idx="0"]')?.textContent || '').includes('TÍTULO NUEVO'));
    // El "+" agrega una hoja
    await page.click('#page-strip .pthumb:not([data-idx])');
    assert.strictEqual(await page.evaluate(() => catalogPages.length), 5);
    // Se cierra
    await page.click('#bb-pages');
    assert.strictEqual(await page.locator('#page-strip').isVisible(), false);
    await page.click('#bb-pages');
    // Cuadrícula
    await page.click('#bb-grid');
    assert.strictEqual(await page.locator('#gv-grid .pthumb').count(), 5);
    assert.strictEqual(await page.textContent('#gv-grid .pthumb[data-idx="1"] small'), 'SECCIÓN 2');
    // Las copias no confunden a la app: la detección de desbordes sigue mirando solo las hojas reales
    assert.strictEqual((await count()).preview, 5);
    await page.evaluate(() => checkPageOverflow());
    await page.click('#gv-grid .pthumb[data-idx="1"]');
    assert.strictEqual(await page.locator('#grid-view').isVisible(), false);
    assert.strictEqual(await page.evaluate(() => activePageIndex), 1);
    await page.click('#bb-grid');
    await page.keyboard.press('Escape');
    assert.strictEqual(await page.locator('#grid-view').isVisible(), false);
    // PDF: las miniaturas no se imprimen
    await page.emulateMedia({ media: 'print' });
    assert.strictEqual(await page.locator('#page-strip').isVisible(), false);
  });
});

test('marcas: la paleta está en la pestaña Marcas, debajo del logo', async () => {
  await withApp(async ({ page }) => {
    assert.strictEqual(await page.locator('#right-panel #brand-palette-list').count(), 0, 'ya no está a la derecha');
    assert.strictEqual(await page.locator('#brand-palette-list').isVisible(), false);
    await page.click('.rail-btn[data-tab="marca"]');
    assert.strictEqual(await page.textContent('.rail-btn[data-tab="marca"]'), 'Marcas');
    assert.strictEqual(await page.locator('#brand-palette-list').isVisible(), true);
    const order = await page.evaluate(() => document.getElementById('panel-marca').compareDocumentPosition(document.getElementById('panel-marcas-paleta')) & Node.DOCUMENT_POSITION_FOLLOWING);
    assert.ok(order, 'debajo de Logo y color');
    const n0 = await page.evaluate(() => brandPalette.length);
    await page.click('text=Nueva marca');
    assert.strictEqual(await page.evaluate(() => brandPalette.length), n0 + 1);
    await page.click('.rail-btn[data-tab="textos"]');
    assert.strictEqual(await page.locator('#brand-palette-list').isVisible(), false);
  });
});

test('panel de productos: encabezado, plegar sin redibujar y plegar todos', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [{ ...contentPage([normalProduct(1), normalProduct(2), normalProduct(3)]), subtitle: 'PINZAS' }]);
    assert.strictEqual(await page.textContent('#products-section-title'), 'Productos');
    assert.strictEqual(await page.textContent('#products-section-sub'), 'Hoja 1 · 3 productos · PINZAS');
    const title1 = await page.textContent('.item-card-editor[data-prod-idx="1"] .ice-title');
    assert.ok(title1.length > 0);
    // Plegar uno: la tarjeta es la misma (no se rearma el panel)
    await page.evaluate(() => { window._card = document.querySelector('.item-card-editor[data-prod-idx="1"]'); });
    const wasCollapsed = await page.evaluate(() => catalogPages[0].products[1].collapsed);
    await page.click('.item-card-editor[data-prod-idx="1"] .item-card-header');
    assert.strictEqual(await page.evaluate(() => catalogPages[0].products[1].collapsed), !wasCollapsed);
    assert.strictEqual(await page.evaluate(() => window._card === document.querySelector('.item-card-editor[data-prod-idx="1"]')), true);
    // Plegar todos / desplegar todos
    await page.evaluate(() => catalogPages[0].products.forEach(p => p.collapsed = false) || renderEditors());
    await page.click('#rp-fold');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages[0].products.map(p => p.collapsed)), [true, true, true]);
    assert.strictEqual(await page.getAttribute('#rp-fold', 'title'), 'Desplegar todos');
    await page.click('#rp-fold');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages[0].products.map(p => p.collapsed)), [false, false, false]);
    // Botones con íconos de línea, sin emojis
    assert.strictEqual(await page.locator('#right-panel').evaluate(el => /[\u{1F300}-\u{1FAFF}▲▼⧉►]/u.test(el.querySelector('.rp-head').textContent + [...el.querySelectorAll('.item-card-header')].map(h => h.textContent).join(''))), false);
    // Editar el nombre actualiza el encabezado de la tarjeta
    await page.fill('.item-card-editor[data-prod-idx="0"] input[placeholder="Nombre del producto"]', 'PINZA NUEVA');
    assert.strictEqual(await page.textContent('.item-card-editor[data-prod-idx="0"] .ice-title'), 'PINZA NUEVA');
    // En el índice, el encabezado cambia y no ofrece "+ Producto"
    await page.evaluate(() => addIndexPage());
    assert.strictEqual(await page.textContent('#products-section-title'), 'Entradas del índice');
    assert.strictEqual(await page.locator('#rp-tools').isVisible(), false);
  });
});

test('navegar entre hojas no rearma el visor; en pantalla completa se pasa de hoja con el teclado', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [1, 2, 3, 4].map(k => contentPage([normalProduct(k)])));
    await page.evaluate(() => { activePageIndex = 0; refreshSidePanels(true); window._pg0 = document.querySelectorAll('#preview-area > .a4-page')[0]; window._rp = 0; const o = renderPreview; window.renderPreview = function () { window._rp++; return o.apply(this, arguments); }; });
    await page.click('#page-carousel .carousel-page-thumb >> nth=2');
    await page.fill('#bb-page-input', '4'); await page.press('#bb-page-input', 'Enter');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 3);
    assert.strictEqual(await page.evaluate(() => window._rp), 0, 'no se volvió a dibujar ninguna hoja');
    assert.strictEqual(await page.textContent('#products-section-sub'), 'Hoja 4 · 1 producto · CATEGORÍA');
    // Pantalla completa (simulada): las teclas cambian de hoja y los paneles se actualizan al salir
    await page.evaluate(() => { window.isFullscreen = () => true; });
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('PageUp');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 1);
    assert.strictEqual(await page.textContent('#products-section-sub'), 'Hoja 4 · 1 producto · CATEGORÍA', 'los paneles esperan');
    await page.keyboard.press('Home');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 0);
    await page.keyboard.press('End');
    assert.strictEqual(await page.evaluate(() => activePageIndex), 3);
    await page.evaluate(() => { window.isFullscreen = () => false; refreshSidePanels(true); });
    assert.strictEqual(await page.textContent('#products-section-sub'), 'Hoja 4 · 1 producto · CATEGORÍA');
    assert.strictEqual(await page.evaluate(() => window._rp), 0);
  });
});

test('hoja en blanco: sin encabezado ni número, no corre la numeración y se convierte en hoja de productos', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1)]), contentPage([normalProduct(2)])]);
    await page.evaluate(() => { addBackPage(); selectPage(0); });
    await page.click('.rail-btn[data-tab="agregar"]');
    await page.click('.add-tile[onclick="addBlankPage()"]');
    const r = await page.evaluate(() => ({
      types: catalogPages.map(p => p.pageType),
      active: activePageIndex,
      blank: (() => { const el = document.querySelectorAll('#preview-area > .a4-page')[1]; return { header: !!el.querySelector('.cat-header, header'), num: !!el.querySelector('.pg-num'), cls: el.className }; })(),
      nums: [...document.querySelectorAll('#preview-area .pg-num')].map(n => n.textContent.replace('|', '').trim()),
      thumb: document.querySelectorAll('.carousel-thumb-label')[1].textContent,
    }));
    assert.deepStrictEqual(r.types, ['content', 'blank', 'content', 'back'], 'después de la hoja activa');
    assert.strictEqual(r.active, 1);
    assert.deepStrictEqual({ header: r.blank.header, num: r.blank.num }, { header: false, num: false });
    assert.deepStrictEqual(r.nums, ['1', '2']);
    assert.strictEqual(r.thumb, 'EN BLANCO');
    assert.strictEqual(await page.textContent('#products-section-title'), 'Hoja en blanco');
    assert.strictEqual(await page.locator('#rp-tools .rp-add').isVisible(), true, 'siempre se puede agregar un producto');
    assert.strictEqual(await page.locator('#rp-fold').isVisible(), false);
    // En el PDF no se ve nada en la hoja en blanco
    await page.emulateMedia({ media: 'print' });
    assert.strictEqual(await page.locator('#preview-area > .a4-page >> nth=1').locator('.blank-hint').isVisible(), false);
    assert.strictEqual(await page.locator('#preview-area > .a4-page >> nth=1').isVisible(), true, 'la hoja se imprime (vacía)');
    await page.emulateMedia({ media: 'screen' });
    // "+ Producto" la convierte y agrega el primer producto
    await page.click('#rp-tools .rp-add');
    const c = await page.evaluate(() => ({ t: catalogPages[1].pageType, n: catalogPages[1].products.length, title: catalogPages[1].title,
      nums: [...document.querySelectorAll('#preview-area .pg-num')].map(n => n.textContent.replace('|', '').trim()) }));
    assert.deepStrictEqual(c, { t: 'content', n: 1, title: 'HOJA DE PRUEBA', nums: ['1', '2', '3'] });
    // Convertir desde el visor, sin productos
    await page.evaluate(() => { selectPage(0); addBlankPage(); });
    await page.click('#preview-area > .a4-page >> nth=1 >> text=Convertir en hoja de productos');
    assert.deepStrictEqual(await page.evaluate(() => [catalogPages[1].pageType, catalogPages[1].products.length]), ['content', 0]);
    // Se guarda y se vuelve a abrir como hoja en blanco
    await page.evaluate(() => { addBlankPage(); applyState(JSON.parse(JSON.stringify(collectState()))); });
    assert.ok(await page.evaluate(() => catalogPages.some(p => p.pageType === 'blank')));
  });
});


test('deshacer y rehacer: Ctrl+Z / Ctrl+Y y botones, agrupando lo escrito', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2)])]);
    await page.evaluate(() => histReset());
    const n0 = await page.evaluate(() => catalogPages.length);
    assert.strictEqual(await page.$eval('#undo-btn', b => b.disabled), true);
    await page.evaluate(() => { addNewPage(); histCapture(); });
    assert.strictEqual(await page.evaluate(() => catalogPages.length), n0 + 1);
    await page.evaluate(() => { catalogPages[0].title = 'UNO'; scheduleSave(); catalogPages[0].title = 'UNO DOS'; scheduleSave(); histCapture(); });
    await page.click('body');
    await page.keyboard.press('Control+z');
    assert.strictEqual(await page.evaluate(() => catalogPages[0].title), 'HOJA DE PRUEBA', 'lo escrito seguido se deshace en un solo paso');
    await page.keyboard.press('Control+z');
    assert.strictEqual(await page.evaluate(() => catalogPages.length), n0, 'deshace la hoja agregada');
    await page.click('#redo-btn');
    await page.keyboard.press('Control+y');
    assert.strictEqual(await page.evaluate(() => catalogPages[0].title), 'UNO DOS');
    assert.strictEqual(await page.evaluate(() => catalogPages.length), n0 + 1);
    // Las fotos no se duplican en cada paso
    const pool = await page.evaluate(() => { catalogPages[0].products[0].image = 'data:image/png;base64,' + 'A'.repeat(5000); histCapture(); catalogPages[0].title = 'X'; histCapture(); return { pool: _hist.pool.size, len: _hist.stack[_hist.stack.length - 1].length }; });
    assert.ok(pool.pool >= 1 && pool.len < 5000, JSON.stringify(pool));
  });
});

test('revisión antes de imprimir: encuentra problemas, va al lugar y frena el PDF', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2)])]);
    await page.evaluate(() => {
      const p = catalogPages[0].products;
      p[0].image = ''; p[0].items[0].price = ''; p[1].items[0].code = p[0].items[1].code = 'DUP-1'; p[1].brand = 'MARCA INEXISTENTE';
      renderAll();
    });
    await page.click('button[onclick="openReview()"]');
    const items = await page.$$eval('#review-modal .rv-item', els => els.map(e => e.className + ' | ' + e.textContent.replace(/\s+/g, ' ')));
    const has = re => items.some(t => re.test(t));
    assert.ok(has(/error.*precio vacío/), items.join('\n'));
    assert.ok(has(/error.*DUP-1 repetido 2/), 'código repetido');
    assert.ok(has(/warn.*sin foto/), 'sin foto');
    assert.ok(has(/info.*MARCA INEXISTENTE/), 'marca');
    await page.click('#review-modal .rv-item.error .rv-go');
    assert.ok(await page.$eval('#review-modal', m => m.classList.contains('hidden')));
    // Exportar PDF con errores abre la revisión con "Exportar igual"
    await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
    await page.click('#export-pdf-btn');
    assert.strictEqual(await page.evaluate(() => window.__printed), 0);
    assert.match(await page.textContent('#review-modal footer'), /Exportar igual/);
    await page.click('#review-modal footer .btn-primary');
    assert.strictEqual(await page.evaluate(() => window.__printed), 1);
  });
});

test('reordenar hojas: botones, arrastre y carátula/contratapa fijas', async () => {
  await withApp(async ({ page }) => {
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2)])]);
    await page.evaluate(() => {
      catalogPages[0].subtitle = 'A'; addNewPage(); catalogPages[1].subtitle = 'B'; addNewPage(); catalogPages[2].subtitle = 'C';
      addCoverPage(); addBackPage(); renderAll();
    });
    const order = () => page.evaluate(() => catalogPages.map(p => p.pageType === 'content' ? p.subtitle : p.pageType));
    assert.deepStrictEqual(await order(), ['cover', 'A', 'B', 'C', 'back']);
    await page.evaluate(() => goToPage(3));
    await page.click('.pg-move button[title="Mover antes"]');
    assert.deepStrictEqual(await order(), ['cover', 'A', 'C', 'B', 'back']);
    assert.strictEqual(await page.evaluate(() => activePageIndex), 2, 'la hoja movida queda activa');
    // Arrastre en el panel de hojas: A después de B
    const thumbs = page.locator('#page-carousel .carousel-page-thumb');
    await thumbs.nth(1).dragTo(thumbs.nth(3), { targetPosition: { x: 50, y: 20 } });
    assert.deepStrictEqual(await order(), ['cover', 'C', 'B', 'A', 'back']);
    // La contratapa no se puede mover al medio
    await page.evaluate(() => movePage(4, 1));
    assert.deepStrictEqual(await order(), ['cover', 'C', 'B', 'A', 'back']);
    const nums = await page.$$eval('#preview-area > .a4-page .cat-footer', els => els.map(e => e.textContent.replace(/[^0-9]/g, '')));
    assert.deepStrictEqual(nums, ['1', '2', '3'], 'la numeración sigue el nuevo orden');
  });
});

test('etiquetas, precio anterior tachado y estilos de tarjeta', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([
      normalProduct(1, 2, { badge: 'oferta', showOldPrice: true, items: [{ size: '1', code: 'A', pack: '', price: '100', oldPrice: '130' }, { size: '2', code: 'B', pack: '', price: '200', oldPrice: '150' }] }),
      normalProduct(2, 2, { cardStyle: 'compact' }),
      normalProduct(3, 2, { cardStyle: 'featured' }),
    ])]);
    const r = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('#preview-area > .a4-page .cat-card')];
      return {
        badge: cards[0].querySelector('.cat-badge')?.textContent,
        old: [...cards[0].querySelectorAll('.old-price')].map(e => e.textContent),
        compactImg: getComputedStyle(cards[1].querySelector('.cat-card-img')).display,
        featuredFull: cards[2].classList.contains('full-width'),
      };
    });
    assert.deepStrictEqual(r, { badge: 'OFERTA', old: ['$ 130,00'], compactImg: 'none', featuredFull: true }, 'el precio anterior solo se tacha si es mayor');
    await page.evaluate(() => setHidePrices(true, true));
    assert.strictEqual(await page.$eval('#preview-area .old-price', e => getComputedStyle(e).display), 'none');
    // El editor cambia la etiqueta
    await page.evaluate(() => { setHidePrices(false, true); goToPage(0); refreshSidePanels(true); });
    await page.selectOption('#product-editors .ed-extra select >> nth=0', 'nuevo');
    assert.strictEqual(await page.$eval('#preview-area .cat-card .cat-badge', e => e.textContent), 'NUEVO');
    assert.deepStrictEqual(errors, []);
  });
});

test('listas de precios: ajuste, IVA y redondeo solo al mostrar; historial compara y tacha', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1, 2, { items: [{ size: '1', code: 'A', pack: '', price: '100' }, { size: '2', code: 'B', pack: '', price: '$ 1.000,00' }] })])]);
    const prices = () => page.$$eval('#preview-area .cat-card .col-price', e => e.map(x => x.textContent.trim()));
    await page.evaluate(() => { plAdd('Minorista', 35, false); priceLists[0].step = '10'; plAdd('Con IVA', 0, true); });
    await page.selectOption('#price-list-sel', await page.evaluate(() => priceLists[0].id));
    assert.deepStrictEqual(await prices(), ['$ 140,00', '$ 1.350,00']);
    assert.match(await page.title(), /Minorista/);
    await page.selectOption('#price-list-sel', await page.evaluate(() => priceLists[1].id));
    assert.deepStrictEqual(await prices(), ['$ 121,00', '$ 1.210,00']);
    assert.strictEqual(await page.evaluate(() => catalogPages[0].products[0].items[0].price), '100', 'los precios cargados no cambian');
    await page.selectOption('#price-list-sel', '');
    assert.deepStrictEqual(await prices(), ['$ 100,00', '$ 1.000,00']);
    // Historial: foto, cambio de precios, comparación y precio anterior
    await page.evaluate(() => { takePriceSnapshot('Foto'); catalogPages[0].products[0].items[0].price = '90'; catalogPages[0].products[0].items[1].price = '1100'; renderAll(); openPriceHistory(); });
    const rows = await page.$$eval('#history-modal .ph-diff tbody tr', e => e.map(x => [...x.cells].map(c => c.textContent.trim()).join(' ')));
    assert.deepStrictEqual(rows, ['A 1 · 1 $ 100,00 $ 90,00 -10,0 %', 'B 1 · 2 $ 1.000,00 $ 1.100,00 +10,0 %'].map(x => x.replace('1 · 1', 'Producto 1 · 1').replace('1 · 2', 'Producto 1 · 2')));
    await page.click('#history-modal footer button:has-text("Usar como precio anterior")');
    assert.deepStrictEqual(await page.$$eval('#preview-area .old-price', e => e.map(x => x.textContent)), ['$ 100,00']);
    // Se guarda con el proyecto
    const st = await page.evaluate(() => { const s = collectState(); return { lists: s.priceLists.length, hist: s.priceHistory.length }; });
    assert.deepStrictEqual(st, { lists: 2, hist: 1 });
    assert.deepStrictEqual(errors, []);
  });
});

test('exportar imágenes: PNG de la hoja actual y ZIP con todas', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1)]), contentPage([normalProduct(2)], { subtitle: 'SEGUNDA' })]);
    await page.evaluate(() => { previewZoom = 70; applyPreviewZoom(); });
    await menuClick(page, '.tb-menu button[onclick="openImgExport()"]');
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#ie-go')]);
    assert.strictEqual(dl.suggestedFilename(), 'hoja-01-categoria.png');
    const buf = fs.readFileSync(await dl.path());
    assert.strictEqual(buf.slice(1, 4).toString(), 'PNG');
    const w = buf.readUInt32BE(16), h = buf.readUInt32BE(20);
    assert.ok(Math.abs(w - 1588) <= 4 && Math.abs(h / w - 297 / 210) < 0.01, `tamaño A4 a 2x: ${w}x${h}`);
    assert.strictEqual(await page.evaluate(() => document.querySelector('#preview-area > .a4-page').style.zoom), '0.7', 'el zoom vuelve a como estaba');
    await menuClick(page, '.tb-menu button[onclick="openImgExport()"]');
    await page.check('input[name="ie-which"][value="all"]');
    await page.selectOption('#ie-ratio', '1.5');
    const [zip] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.click('#ie-go')]);
    assert.strictEqual(zip.suggestedFilename(), 'catalogo-imagenes.zip');
    const z = fs.readFileSync(await zip.path());
    assert.strictEqual(z.readUInt32LE(0), 0x04034b50);
    const names = [...z.toString('latin1').matchAll(/hoja-\d\d-[a-z-]+\.png/g)].map(m => m[0]);
    assert.deepStrictEqual([...new Set(names)], ['hoja-01-categoria.png', 'hoja-02-segunda.png']);
    assert.deepStrictEqual(errors, []);
  });
});

test('catálogo online: se arma el pedido tocando filas y sale el mensaje de WhatsApp', async () => {
  await withApp(async ({ page, context }) => {
    await setPages(page, [contentPage([normalProduct(1, 2), normalProduct(2, 2, { items: [{ size: '5', code: 'X-9', pack: '', price: '$ 1.000,00' }] })])]);
    await menuClick(page, '.tb-menu button[onclick="openClientExport()"]');
    await page.fill('#ce-wa', '+54 9 221 123-4567');
    const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#client-modal footer .btn-primary')]);
    const html = fs.readFileSync(await dl.path(), 'utf8');
    assert.ok(!/onclick=|draggable=|is-overflowing/.test(html.split('<script>')[0].replace(/<style>[\s\S]*?<\/style>/g, '')), 'sin restos del editor');
    const out = path.join(ensureOutput(), 'cliente.html');
    fs.writeFileSync(out, html);
    const cl = await context.newPage();
    const errs = []; cl.on('pageerror', e => errs.push(e.message));
    await cl.goto('file://' + out);
    await cl.click('tr[data-oc="C1-0"]');
    await cl.click('tr[data-oc="C1-0"]');
    await cl.click('tr[data-oc="X-9"]');
    assert.match(await cl.textContent('#cl-fab'), /Ver pedido \(3\) · \$ 1\.200,00/);
    await cl.click('#cl-fab');
    await cl.fill('#cl-name', 'Cliente Prueba');
    await cl.evaluate(() => { window.open = (u) => { window.__wa = u; }; });
    await cl.click('#cl-send');
    const url = await cl.evaluate(() => window.__wa);
    assert.match(url, /^https:\/\/wa\.me\/5492211234567\?text=/);
    const msg = decodeURIComponent(url.split('text=')[1]);
    assert.match(msg, /• 2 × C1-0 — Producto 1 · 1 mm \(\$ 100,00\)/);
    assert.match(msg, /• 1 × X-9 — Producto 2 · 5 \(\$ 1\.000,00\)/);
    assert.match(msg, /Total estimado: \$ 1\.200,00/);
    assert.match(msg, /Nombre: Cliente Prueba/);
    assert.deepStrictEqual(errs, []);
  });
});

test('recortar bordes: saca el blanco alrededor y deja igual las fotos sin borde', async () => {
  await withApp(async ({ page }) => {
    const r = await page.evaluate(async () => {
      const mk = (bg, w, h, box) => { const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); x.fillStyle = bg; x.fillRect(0, 0, w, h); x.fillStyle = '#c00'; x.fillRect(...box); return c.toDataURL('image/png'); };
      const size = u => new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight]); i.src = u; });
      const white = mk('#fff', 400, 300, [150, 100, 100, 80]);
      const scene = mk('#3a6', 400, 300, [150, 100, 100, 80]);
      const t1 = await trimImage(white), t2 = await trimImage(scene);
      return { trimmed: await size(t1), sceneSame: t2 === scene };
    });
    assert.ok(r.trimmed[0] <= 110 && r.trimmed[0] >= 100 && r.trimmed[1] <= 90 && r.trimmed[1] >= 80, JSON.stringify(r.trimmed));
    assert.strictEqual(r.sceneSame, true);
  });
});

test('PDF para imprenta y cuadernillo: tamaños de pliego, marcas y orden de páginas', async () => {
  await withApp(async ({ page }) => {
    const pages = [1, 2, 3, 4, 5].map(i => contentPage([normalProduct(i, 1)], { subtitle: 'P' + i }));
    await setPages(page, pages);
    await page.evaluate(() => addBackPage());
    // Imprenta: un pliego por hoja, 230 x 317 mm, con marcas de corte
    const n = await page.evaluate(() => buildPrintSheets('bleed'));
    assert.strictEqual(n, 6);
    assert.strictEqual(await page.$$eval('#print-sheets .ps-marks line', l => l.length), 6 * 8);
    let pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    let sizes = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\]/g)].map(m => [Math.round(+m[1] / 72 * 25.4), Math.round(+m[2] / 72 * 25.4)]);
    assert.strictEqual(sizes.length, 6);
    assert.deepStrictEqual(sizes[0], [230, 317]);
    await page.evaluate(() => clearPrintSheets());
    // Cuadernillo A3: 6 páginas → 8 (2 en blanco antes de la contratapa) → 2 hojas, 4 caras
    assert.strictEqual(await page.evaluate(() => buildPrintSheets('booklet', 'a3')), 4);
    const order = await page.$$eval('#print-sheets .ps-sheet', sh => sh.map(s => [...s.querySelectorAll('.ps-slot')].map(sl => {
      const pg = sl.querySelector('.a4-page'); if (!pg) return '-';
      const t = pg.querySelector('.cat-title-box p'); return t ? t.textContent : 'back';
    })));
    assert.deepStrictEqual(order, [['back', 'P1'], ['P2', '-'], ['-', 'P3'], ['P4', 'P5']]);
    pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    sizes = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\]/g)].map(m => [Math.round(+m[1] / 72 * 25.4), Math.round(+m[2] / 72 * 25.4)]);
    assert.deepStrictEqual(sizes, [[420, 297], [420, 297], [420, 297], [420, 297]]);
    await page.evaluate(() => clearPrintSheets());
    // Después de limpiar, el PDF normal vuelve a ser una A4 por hoja
    pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    sizes = [...pdf.toString('latin1').matchAll(/\/MediaBox\s*\[\s*0 0 ([\d.]+) ([\d.]+)\]/g)];
    assert.strictEqual(sizes.length, 6);
  });
});

test('PDF complemento: leyenda del pie, enlaces de la contratapa y aviso de peso', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1)])]);
    await page.evaluate(() => { setLeftTab('textos', { forceOpen: true }); document.querySelector('[data-blk="pgnum"]').classList.remove('collapsed'); });
    await page.click('.ft-today');
    await page.waitForTimeout(400);
    const note = await page.textContent('#preview-area .cat-footer .ft-note');
    assert.match(note, /^Precios vigentes al \d\d\/\d\d\/\d{4}, con IVA\. Precios sujetos a cambio sin previo aviso\.$/);
    // Un segundo "Hoy" cambia solo la fecha
    await page.fill('#footer-note', 'Precios vigentes al 01/01/2020, con IVA. Precios sujetos a cambio sin previo aviso.');
    await page.click('.ft-today'); await page.waitForTimeout(400);
    assert.doesNotMatch(await page.inputValue('#footer-note'), /01\/01\/2020/);
    // Con "Sin precios" la leyenda de precios no se ve; se guarda con el proyecto
    await page.evaluate(() => setHidePrices(true, true));
    assert.strictEqual(await page.$eval('#preview-area .ft-note', e => getComputedStyle(e).visibility), 'hidden');
    await page.evaluate(() => setHidePrices(false, true));
    assert.match(await page.evaluate(() => collectState().footerNote), /sujetos a cambio/);
    // Contratapa con enlaces que funcionan en el PDF
    await page.evaluate(() => { addBackPage(); const b = catalogPages[catalogPages.length - 1].back; Object.assign(b, { whatsapp: '+54 9 221 555-0000', phone: '(0221) 455-0000', email: 'ventas@ejemplo.com', web: 'www.ejemplo.com', social: '@ejemplo.ar', showQR: true, qrUrl: 'https://tienda.ejemplo.com' }); renderAll(); });
    const hrefs = await page.$$eval('#preview-area .a4-page:last-child a.bk-link', a => a.map(x => x.getAttribute('href')));
    assert.deepStrictEqual(hrefs.sort(), ['https://instagram.com/ejemplo.ar', 'https://tienda.ejemplo.com', 'https://wa.me/5492215550000', 'https://www.ejemplo.com', 'mailto:ventas@ejemplo.com', 'tel:+2214550000'].sort());
    const pdf = (await page.pdf({ preferCSSPageSize: true, printBackground: true })).toString('latin1');
    assert.ok(pdf.includes('wa.me/5492215550000') && pdf.includes('/URI'), 'el PDF lleva los enlaces');
    // Aviso de peso: con fotos pesadas se ofrece optimizar antes de exportar
    await page.evaluate(() => { catalogPages[0].products[0].image = 'data:image/png;base64,' + 'A'.repeat(20 * 1048576); window.__p = 0; window.print = () => window.__p++; });
    await page.evaluate(() => exportPDF());
    assert.ok(await page.isVisible('#weight-modal'));
    assert.match(await page.textContent('#weight-modal .mm-sub'), /15 MB/);
    await page.click('#wm-anyway');
    assert.strictEqual(await page.evaluate(() => window.__p), 1);
    assert.deepStrictEqual(errors, []);
  });
});

test('grilla fija por hoja: 2×3 llena la hoja, 3×3 saca el código si hay precio y reparte lo que sobra', async () => {
  await withApp(async ({ page, errors }) => {
    const prods = [1, 2, 3, 4, 5, 6, 7, 8].map(i => normalProduct(i, 2));
    prods[1].items[0].price = '';
    await setPages(page, [contentPage(prods)]);
    await page.evaluate(() => setPageGrid(0, '2x3'));
    let r = await page.evaluate(() => {
      const pg = document.querySelector('#preview-area > .a4-page'), cards = [...pg.querySelectorAll('.cat-card')];
      const g = pg.querySelector('.cat-grid').getBoundingClientRect();
      return { cls: pg.className, rows: new Set(cards.slice(0, 6).map(c => Math.round(c.getBoundingClientRect().top))).size, info: document.querySelector('.grid-info').textContent, fill: Math.round(cards[5].getBoundingClientRect().bottom - g.bottom) };
    });
    assert.match(r.cls, /grid-fixed/);
    assert.strictEqual(r.rows, 3, 'seis tarjetas en tres filas');
    assert.match(r.info, /8 lugares ocupados y la grilla tiene 6/);
    // Repartir: 6 quedan, 2 pasan a una hoja nueva con el mismo título y grilla
    await page.click('.grid-info button');
    r = await page.evaluate(() => catalogPages.map(p => [p.products.length, p.grid, p.title]));
    assert.deepStrictEqual(r, [[6, '2x3', 'HOJA DE PRUEBA'], [2, '2x3', 'HOJA DE PRUEBA']]);
    const fill = await page.evaluate(() => { const pg = document.querySelector('#preview-area > .a4-page'); const cards = pg.querySelectorAll('.cat-card'); return Math.round(cards[5].getBoundingClientRect().bottom - pg.querySelector('.cat-grid').getBoundingClientRect().bottom); });
    assert.ok(Math.abs(fill) <= 2, 'la última fila llega al final de la grilla: ' + fill);
    // 3×3: sin columna Código; la fila sin precio muestra el código
    await page.evaluate(() => { goToPage(0); setPageGrid(0, '3x3'); });
    r = await page.evaluate(() => {
      const cards = [...document.querySelectorAll('#preview-area > .a4-page:first-child .cat-card')];
      const vis = el => getComputedStyle(el).display !== 'none';
      return { heads: [...cards[0].querySelectorAll('th')].filter(vis).map(t => t.textContent), row0: [...cards[1].querySelectorAll('tbody tr')[0].cells].filter(vis).map(c => c.textContent.trim()), row1: [...cards[1].querySelectorAll('tbody tr')[1].cells].filter(vis).map(c => c.textContent.trim()) };
    });
    assert.deepStrictEqual(r.heads, ['Medida', 'Pack', 'Precio']);
    assert.deepStrictEqual(r.row0, ['1 mm', 'x10', 'C2-0'], 'sin precio va el código');
    assert.deepStrictEqual(r.row1, ['2 mm', 'x10', '$ 101,00']);
    // Sin precios: vuelve la columna Código
    await page.evaluate(() => setHidePrices(true, true));
    assert.ok(await page.evaluate(() => getComputedStyle(document.querySelector('#preview-area .cat-table-narrow .th-code-alt')).display !== 'none'));
    assert.deepStrictEqual(errors, []);
  });
});

test('grilla fija: la foto no se recorta (entra entera) y el zoom sigue funcionando', async () => {
  await withApp(async ({ page, errors }) => {
    const wide = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = 1000; c.height = 300; const x = c.getContext('2d'); x.fillStyle = '#f00'; x.fillRect(0, 0, 1000, 300); return c.toDataURL('image/png'); });
    const prods = [1, 2, 3, 4].map(i => Object.assign(normalProduct(i, 1), { image: wide, imgHeight: 93, imgScale: 100 }));
    await setPages(page, [contentPage(prods)]);
    await page.evaluate(() => setPageGrid(0, '2x2'));
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => {
      const box = document.querySelector('#preview-area .cat-card-img'), img = box.querySelector('img');
      const b = box.getBoundingClientRect(), fit = getComputedStyle(img).objectFit;
      // con contain, la foto ancha ocupa todo el ancho de la caja y no se sale
      const shownH = b.width * 300 / 1000;
      return { fit, fits: shownH <= b.height + 1 };
    });
    assert.deepStrictEqual(r, { fit: 'contain', fits: true });
    await page.evaluate(() => { catalogPages[0].products[0].imgScale = 60; renderPreview(); });
    assert.match(await page.$eval('#preview-area .cat-card-img img', i => i.style.transform), /scale\(0\.6\)/);
    assert.deepStrictEqual(errors, []);
  });
});

test('grilla fija: con muchas medidas la tarjeta vuelve a foto arriba a la izquierda', async () => {
  await withApp(async ({ page, errors }) => {
    const img = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 400; c.getContext('2d').fillRect(0, 0, 400, 400); return c.toDataURL('image/png'); });
    const prods = [1, 2, 3, 4].map(i => Object.assign(normalProduct(i, i === 3 ? 14 : 2), { image: img }));
    await setPages(page, [contentPage(prods)]);
    await page.evaluate(() => setPageGrid(0, '2x2'));
    await page.waitForTimeout(300);
    const r = await page.evaluate(() => [...document.querySelectorAll('#preview-area .cat-card')].map(c => {
      const b = c.querySelector('.cat-card-img').getBoundingClientRect(), k = c.getBoundingClientRect();
      return { tight: c.classList.contains('grid-tight'), left: Math.round(b.left - k.left), ratio: b.width / k.width };
    }));
    assert.deepStrictEqual(r.map(x => x.tight), [false, false, true, false]);
    // 2×2: con 6 medidas ya pasa arriba a la izquierda, con 5 no
    await page.evaluate(() => { const ps = catalogPages[0].products; ps[0].items = Array.from({ length: 6 }, (_, k) => Object.assign({}, ps[0].items[0], { size: k + ' mm' })); ps[1].items = Array.from({ length: 5 }, (_, k) => Object.assign({}, ps[1].items[0], { size: k + ' mm' })); renderPreview(); });
    await page.waitForTimeout(200);
    assert.deepStrictEqual(await page.evaluate(() => [...document.querySelectorAll('#preview-area .cat-card')].map(c => c.classList.contains('grid-tight'))), [true, false, true, false]);
    // En 2×3 siempre van arriba a la izquierda
    await page.evaluate(() => { const ps = catalogPages[0].products; ps.push(...ps.slice(0, 2).map(p => JSON.parse(JSON.stringify(p)))); ps.forEach(p => { p.items = p.items.slice(0, 4); while (p.items.length < 4) p.items.push(Object.assign({}, p.items[0])); }); setPageGrid(0, '2x3'); });
    await page.waitForTimeout(300);
    assert.ok(await page.evaluate(() => [...document.querySelectorAll('#preview-area .cat-card')].every(c => c.classList.contains('grid-tight'))));
    assert.ok(r[2].left < 20, 'la foto queda a la izquierda');
    assert.ok(r[2].ratio < 0.6, 'foto chica a la izquierda'); assert.ok(r[0].ratio > 0.9, 'las demás siguen centradas a lo ancho');
    assert.deepStrictEqual(errors, []);
  });
});

test('selector de marca: píldoras con color, filtro al escribir y "+ Nueva" abre Marcas', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1)])]);
    await page.evaluate(() => { brandPalette = [{ name: 'BREMEN', bg: '#1a237e', color: '#ffffff' }, { name: 'WEMBLEY', bg: '#b91c1c', color: '#ffffff' }]; renderAll(); });
    const inp = '#product-editors input[placeholder="Marca"]';
    await page.click(inp);
    let pills = await page.$$eval('#brand-pop .bp-pill', b => b.map(x => [x.textContent.trim(), getComputedStyle(x).backgroundColor]));
    assert.deepStrictEqual(pills, [['＋ Nueva', 'rgb(255, 255, 255)'], ['BREMEN', 'rgb(26, 35, 126)'], ['WEMBLEY', 'rgb(185, 28, 28)']]);
    await page.click('#brand-pop .bp-pill:nth-child(3)');
    assert.deepStrictEqual(await page.evaluate(() => { const p = catalogPages[0].products[0]; return [p.brand, p.brandBg, document.getElementById('brand-pop').style.display]; }), ['WEMBLEY', '#b91c1c', 'none']);
    assert.strictEqual(await page.$eval(inp, e => getComputedStyle(e).backgroundColor), 'rgb(185, 28, 28)', 'el campo se ve como la píldora');
    // Escribir filtra
    await page.fill(inp, 'bre');
    assert.deepStrictEqual(await page.$$eval('#brand-pop .bp-pill:not(.bp-new)', b => b.map(x => x.textContent)), ['BREMEN']);
    // + Nueva: abre Marcas con una marca nueva que toma lo escrito
    await page.fill(inp, 'Stanley');
    await page.click('#brand-pop .bp-new');
    assert.deepStrictEqual(await page.evaluate(() => [document.getElementById('left-panel').dataset.tab, document.getElementById('left-panel').classList.contains('lp-closed'), brandPalette.length, brandPalette[2].name]), ['marca', false, 3, 'STANLEY']);
    assert.deepStrictEqual(errors, []);
  });
});

test('grilla fija: el deslizador Título cambia el ancho del título (centrada y arriba a la izquierda)', async () => {
  await withApp(async ({ page, errors }) => {
    const prods = [1, 2, 3, 4].map(i => normalProduct(i, i === 2 ? 8 : 2));
    await setPages(page, [contentPage(prods)]);
    for (const g of ['2x2', '3x3']) {
      await page.evaluate(g => setPageGrid(0, g), g);
      for (const i of [0, 1]) {
        const w = async v => page.evaluate(([i, v]) => { catalogPages[0].products[i].titleMaxWidth = v; renderPreview(); const c = document.querySelectorAll('#preview-area .cat-card')[i]; return c.querySelector('.cat-card-header-info').getBoundingClientRect().width / c.querySelector('.cat-card-top').getBoundingClientRect().width; }, [i, v]);
        const a = await w(40), b = await w(90);
        assert.ok(Math.abs(a - 0.4) < 0.03 && Math.abs(b - 0.9) < 0.03, `${g} tarjeta ${i}: ${a.toFixed(2)} / ${b.toFixed(2)}`);
      }
    }
    assert.deepStrictEqual(errors, []);
  });
});

test('grilla fija: tarjetas de varias celdas y deslizador Alto', async () => {
  await withApp(async ({ page, errors }) => {
    const img = await page.evaluate(() => { const c = document.createElement('canvas'); c.width = c.height = 400; c.getContext('2d').fillRect(0, 0, 400, 400); return c.toDataURL('image/png'); });
    const prods = [1, 2, 3, 4, 5, 6].map(i => Object.assign(normalProduct(i, 3), { image: img }));
    prods[0].cell = '2x2';
    await setPages(page, [contentPage(prods)]);
    await page.evaluate(() => setPageGrid(0, '3x3'));
    await page.waitForTimeout(300);
    let r = await page.evaluate(() => {
      const g = document.querySelector('#preview-area .cat-grid').getBoundingClientRect();
      const cards = [...document.querySelectorAll('#preview-area .cat-card')].map(c => c.getBoundingClientRect());
      return { big: [cards[0].width / g.width, cards[0].height / g.height], small: cards[1].width / g.width, info: document.querySelector('.grid-info').textContent,
        heads: [...document.querySelectorAll('#preview-area .cat-card')].map(c => [...c.querySelectorAll('th')].filter(t => getComputedStyle(t).display !== 'none').length) };
    });
    assert.ok(Math.abs(r.big[0] - 0.66) < 0.03 && Math.abs(r.big[1] - 0.66) < 0.03, 'la grande ocupa 2×2: ' + r.big);
    assert.ok(Math.abs(r.small - 0.32) < 0.03);
    assert.match(r.info, /9 de 9 lugares/);
    assert.deepStrictEqual(r.heads, [4, 3, 3, 3, 3, 3], 'la grande tiene lugar para la columna Código');
    // El selector de tamaño está en el editor y avisa si no entra
    assert.ok(await page.$('#product-editors .cp-tiles .gp-tile[data-v="2x2"]'));
    assert.strictEqual(await page.$$eval('#product-editors .cp-tiles', e => e[0].querySelector('.gp-tile.on').dataset.v), '2x2');
    assert.strictEqual(await page.textContent('.grid-cfg .gp-tile[data-v="3x2"]'), '3 × 2', 'existe la grilla 3 × 2, sin "experimental"');
    assert.strictEqual(await page.$eval('.grid-cfg .gp-tile.on', e => e.dataset.v), '3x3');
    await page.evaluate(() => setProdField(1, 'cell', '2x1'));
    assert.match(await page.textContent('.grid-info'), /10 lugares ocupados y la grilla tiene 9/);
    // Alto: pone tope a la foto; al máximo vuelve a Auto
    await page.evaluate(() => setProdField(1, 'cell', '1x1'));
    const h = () => page.$eval('#preview-area .cat-card .cat-card-img', e => Math.round(e.getBoundingClientRect().height));
    const auto = await h();
    await page.evaluate(() => setGridImg(0, 120));
    assert.ok(await h() <= 121 && auto > 140, `tope 120: ${auto} → ${await h()}`);
    assert.strictEqual(await page.textContent('#lbl-ih-0'), '120px');
    await page.evaluate(() => setGridImg(0, 400));
    assert.strictEqual(await h(), auto);
    assert.strictEqual(await page.textContent('#lbl-ih-0'), 'Auto');
    assert.deepStrictEqual(errors, []);
  });
});

test('fotos: pegar con Ctrl+V y arrastrar un archivo sobre el producto o la carátula', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1), normalProduct(2)])]);
    await page.waitForTimeout(700); // cada acción, su propio paso de deshacer
    // Arma un File de imagen dentro de la página
    const mk = color => `(async () => { const c = document.createElement('canvas'); c.width = 300; c.height = 200; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 300, 200); x.fillStyle = '${color}'; x.fillRect(60, 40, 180, 120); const b = await new Promise(r => c.toBlob(r, 'image/png')); return new File([b], 'foto.png', { type: 'image/png' }); })()`;
    // 1) Pegar con el mouse sobre la segunda tarjeta
    await page.hover('#preview-area .cat-card[data-prod-idx="1"]');
    await page.evaluate(async mk => { const f = await eval(mk); const dt = new DataTransfer(); dt.items.add(f); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, mk('#f00'));
    await page.waitForFunction(() => !!catalogPages[0].products[1].image);
    assert.ok(!catalogPages0Image(await page.evaluate(() => catalogPages[0].products[0].image)), 'la primera no cambia');
    await page.waitForTimeout(700);
    // 2) Soltar un archivo sobre el editor del primer producto (panel derecho)
    await page.evaluate(async mk => {
      const f = await eval(mk); const dt = new DataTransfer(); dt.items.add(f);
      const ed = document.querySelector('#product-editors .item-card-editor[data-prod-idx="0"]');
      ed.dispatchEvent(new DragEvent('dragover', { dataTransfer: dt, bubbles: true, cancelable: true }));
      window.__hl = ed.classList.contains('img-drop');
      ed.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, mk('#00f'));
    await page.waitForFunction(() => !!catalogPages[0].products[0].image);
    assert.ok(await page.evaluate(() => window.__hl), 'se resalta el destino al arrastrar');
    assert.ok(await page.evaluate(() => !document.querySelector('.img-drop')));
    await page.waitForTimeout(700);
    // se recortó el borde blanco y se puede deshacer
    assert.ok(await page.evaluate(() => new Promise(r => { const i = new Image(); i.onload = () => r(i.width < 300); i.src = catalogPages[0].products[0].image; })));
    await page.evaluate(() => histUndo());
    assert.ok(await page.evaluate(() => !catalogPages[0].products[0].image));
    // 3) Pegar sin destino avisa y no cambia nada
    await page.mouse.move(5, 5);
    await page.evaluate(() => { _lastProd = null; });
    await page.evaluate(async mk => { const f = await eval(mk); const dt = new DataTransfer(); dt.items.add(f); document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, mk('#0f0'));
    assert.match(await page.textContent('#app-toast'), /pasá el mouse sobre el producto/);
    // 4) Carátula: soltar sobre la hoja de carátula
    await page.evaluate(() => { addCoverPage(); });
    await page.evaluate(async mk => {
      const f = await eval(mk); const dt = new DataTransfer(); dt.items.add(f);
      const cov = [...document.querySelectorAll('#preview-area > .a4-page')].find(p => catalogPages[+p.dataset.pageIndex].pageType === 'cover');
      cov.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, mk('#0f0'));
    await page.waitForFunction(() => catalogPages.some(p => p.pageType === 'cover' && p.coverImage));
    assert.deepStrictEqual(errors, []);
  });
});
function catalogPages0Image(v) { return !!v; }

test('varios productos, copiar formato, mover a otra hoja y barra de la hoja', async () => {
  await withApp(async ({ page, errors }) => {
    await page.evaluate(() => { brandPalette = [{ name: 'BREMEN', bg: '#1a237e', color: '#ffffff' }, { name: 'WEMBLEY', bg: '#b91c1c', color: '#ffffff' }]; });
    await setPages(page, [contentPage([1, 2, 3, 4].map(i => normalProduct(i))), Object.assign(contentPage([normalProduct(9)]), { title: 'OTRA', subtitle: 'DESTINO' })]);
    await page.evaluate(() => selectPage(0));
    // Selección con casillas (Shift = rango) y cambio en bloque
    await page.click('#product-editors .item-card-editor[data-prod-idx="0"] .ice-sel');
    await page.click('#product-editors .item-card-editor[data-prod-idx="2"] .ice-sel', { modifiers: ['Shift'] });
    assert.match(await page.textContent('#bulk-bar'), /3 seleccionados/);
    await page.selectOption('#bulk-bar select >> nth=0', 'WEMBLEY');
    const brands = await page.evaluate(() => catalogPages[0].products.map(p => p.brand));
    assert.deepStrictEqual(brands.slice(0, 3), ['WEMBLEY', 'WEMBLEY', 'WEMBLEY']);
    assert.notStrictEqual(brands[3], 'WEMBLEY');
    assert.strictEqual(await page.$$eval('#preview-area .cat-card.is-sel', e => e.length), 3);
    // Copiar formato del 1 y pegarlo haciendo clic en la tarjeta 4 de la hoja
    await page.evaluate(() => { const p = catalogPages[0].products[0]; p.badge = 'oferta'; p.imgScale = 140; renderEditors(); renderPreview(); });
    await page.click('#product-editors .item-card-editor[data-prod-idx="0"] .fmt-btn');
    assert.ok(await page.isVisible('#fmt-banner'));
    await page.click('#preview-area .cat-card[data-prod-idx="3"]');
    assert.deepStrictEqual(await page.evaluate(() => { const p = catalogPages[0].products[3]; return [p.brand, p.badge, p.imgScale, p.title]; }), ['WEMBLEY', 'oferta', 140, 'Producto 4']);
    await page.keyboard.press('Escape');
    assert.ok(!(await page.isVisible('#fmt-banner')));
    // Mover los seleccionados a la otra hoja
    await page.click('#bulk-bar button:has-text("Mover a hoja")');
    await page.click('#move-menu button:has-text("DESTINO")');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages.map(p => p.products.map(x => x.title))), [['Producto 4'], ['Producto 9', 'Producto 1', 'Producto 2', 'Producto 3']]);
    assert.ok(await page.evaluate(() => document.getElementById('bulk-bar').classList.contains('hidden')));
    // Barra de la hoja: va al costado, solo si hay lugar fuera de la hoja
    await page.evaluate(() => { setPreviewZoom(250); _ptIdx = 0; fillPageTools(); positionPageTools(); });
    assert.ok(!(await page.isVisible('#page-tools')), 'sin lugar al costado no aparece');
    await page.evaluate(() => { setPreviewZoom(40); _ptIdx = 0; fillPageTools(); positionPageTools(); });
    assert.ok(await page.isVisible('#page-tools'));
    const side = await page.evaluate(() => { const t = document.getElementById('page-tools').getBoundingClientRect(), p = document.querySelector('#preview-area > .a4-page').getBoundingClientRect(); return t.left >= p.right; });
    assert.ok(side, 'no tapa la hoja');
    await page.click('#page-tools button[title="Agregar hoja nueva a continuación"]');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages.map(p => p.products.length)), [1, 0, 4]);
    await page.waitForTimeout(600);
    await page.evaluate(() => { document.querySelectorAll('#preview-area > .a4-page')[2].scrollIntoView({ block: 'center', behavior: 'instant' }); _ptIdx = 2; fillPageTools(); positionPageTools(); });
    await page.click('#page-tools button[title="Duplicar hoja"]');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages.map(p => p.products.length)), [1, 0, 4, 4]);
    await page.waitForTimeout(600);
    await page.evaluate(() => { document.querySelectorAll('#preview-area > .a4-page')[0].scrollIntoView({ block: 'center', behavior: 'instant' }); _ptIdx = 0; fillPageTools(); positionPageTools(); });
    await page.click('#page-tools button[title="Mover después"]');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages.map(p => p.products.length)), [0, 1, 4, 4]);
    page.once('dialog', d => d.accept());
    await page.waitForTimeout(600);
    await page.evaluate(() => { document.querySelectorAll('#preview-area > .a4-page')[0].scrollIntoView({ block: 'center', behavior: 'instant' }); _ptIdx = 0; fillPageTools(); positionPageTools(); });
    await page.click('#page-tools button[title="Borrar hoja"]');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages.map(p => p.products.length)), [1, 4, 4]);
    assert.deepStrictEqual(errors, []);
  });
});

test('plantillas de hoja, logos de marca, repartir subsección, vista de impresión y versiones', async () => {
  await withApp(async ({ page, errors }) => {
    page.on('dialog', d => d.accept(d.type() === 'prompt' ? 'Mi plantilla' : undefined));
    await page.evaluate(() => { brandPalette = [{ name: 'BREMEN', bg: '#1a237e', color: '#ffffff', logo: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' }]; });
    const sub = (ps, n) => Object.assign(contentPage(ps), { title: 'SEC', subtitle: 'SUB' + n });
    await setPages(page, [sub([1, 2, 3].map(i => normalProduct(i, 2, { brand: 'BREMEN' })), 1), sub([4, 5].map(i => normalProduct(i, 2)), 1), sub([6].map(i => normalProduct(i, 2)), 1), sub([normalProduct(7)], 2)]);
    // Logo en vez de píldora
    assert.strictEqual(await page.$$eval('#preview-area .cat-card-brand-logo', e => e.length), 3);
    // Repartir las 3 hojas de SUB1 (6 productos) en 2x2 → 2 hojas; SUB2 no se toca
    await page.evaluate(() => { selectPage(0); setPageGrid(0, '2x2'); });
    await page.click('.grid-dist');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages.map(p => p.subtitle + ':' + p.products.length + ':' + (p.grid || ''))), ['SUB1:4:2x2', 'SUB1:2:2x2', 'SUB2:1:']);
    // Plantilla: guardar la composición de la hoja 1 y aplicarla a SUB2
    await page.evaluate(() => { const p = catalogPages[0].products[0]; p.cell = '2x1'; p.imgScale = 130; renderAll(); });
    await page.click('.tpl-head button');
    await page.evaluate(() => selectPage(2));
    await page.click('.tpl-apply');
    assert.deepStrictEqual(await page.evaluate(() => { const p = catalogPages[2]; return [p.grid, p.products[0].cell, p.products[0].imgScale, pageTemplates.length]; }), ['2x2', '2x1', 130, 1]);
    // Vista de impresión
    await page.click('#bb-pp');
    assert.ok(await page.evaluate(() => document.body.classList.contains('print-preview')));
    assert.ok(await page.isVisible('#pp-tag'));
    await page.keyboard.press('Escape');
    assert.ok(!(await page.evaluate(() => document.body.classList.contains('print-preview'))));
    // Versiones con nombre: guardar, cambiar un precio, comparar y restaurar
    await page.evaluate(() => openBackups());
    await page.fill('#ver-name', 'Antes del aumento');
    await page.click('#backup-modal button:has-text("Guardar versión")');
    await page.waitForSelector('#ver-list td:has-text("Antes del aumento")');
    await page.evaluate(() => { catalogPages[0].products[0].items[0].price = priceToText(150); renderAll(); });
    await page.click('#ver-list button:has-text("Comparar")');
    await page.waitForSelector('.ver-cmp');
    assert.match(await page.textContent('.ver-cmp'), /1\s*precio cambiado/);
    await page.click('#ver-list button:has-text("Restaurar")');
    await page.waitForTimeout(400);
    assert.strictEqual(await page.evaluate(() => parsePrice(catalogPages[0].products[0].items[0].price)), 100);
    assert.deepStrictEqual(errors, []);
  });
});

test('grilla de 3 columnas: los textos usan los tamaños de Textos, sin achicarse', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([1, 2, 3].map(i => normalProduct(i, 2, { specs: ['Acero'] })))]);
    const sizes = () => page.evaluate(() => { const c = document.querySelector('#preview-area .cat-card'); return ['.cat-card-title', '.col-size', '.col-price', '.spec-pill'].map(s => getComputedStyle(c.querySelector(s)).fontSize); });
    const libre = await sizes();
    await page.evaluate(() => setPageGrid(0, '3x2'));
    assert.deepStrictEqual(await sizes(), libre);
    await page.evaluate(() => { const e = document.getElementById('cfg-sz-price'); e.value = 1; e.dispatchEvent(new Event('input', { bubbles: true })); });
    assert.strictEqual((await sizes())[2], '16px');
    assert.deepStrictEqual(errors, []);
  });
});

test('tamaño de medidas y precios por hoja: escala la tabla de esa hoja, no el título', async () => {
  await withApp(async ({ page, errors }) => {
    await setPages(page, [contentPage([normalProduct(1, 2)]), contentPage([normalProduct(2, 2)])]);
    await page.evaluate(() => selectPage(0));
    const sz = i => page.evaluate(i => { const c = document.querySelectorAll('#preview-area > .a4-page')[i].querySelector('.cat-card'); return ['.cat-card-title', '.col-size', '.col-code', '.col-pack', '.col-price'].map(s => parseFloat(getComputedStyle(c.querySelector(s)).fontSize)); }, i);
    const base = await sz(0);
    await page.evaluate(() => { const e = document.getElementById('pg-tbl-scale'); e.value = 80; e.dispatchEvent(new Event('input', { bubbles: true })); });
    const a = await sz(0);
    assert.strictEqual(a[0], base[0], 'el título no cambia');
    for (let k = 1; k < 5; k++) assert.ok(Math.abs(a[k] - base[k] * 0.8) < 0.3, `columna ${k}`);
    assert.deepStrictEqual(await sz(1), base, 'la otra hoja no cambia');
    await page.waitForTimeout(700);
    await page.evaluate(() => histUndo());
    assert.deepStrictEqual(await sz(0), base, 'deshacer vuelve al tamaño');
    assert.deepStrictEqual(errors, []);
  });
});

test('precios desde Drive: lee la planilla, busca por código y actualiza solo precios', async () => {
  await withApp(async ({ page, errors }) => {
    // Planilla de prueba con el formato de una lista real: títulos en la fila 3, precio sin título, códigos repetidos
    const csv = [
      '"","","25,00%","MARGEN"',
      '"Precios con IVA","","",""',
      '"Código INTERNO","PRODUCTO","","","MARCA"',
      '"C1-0","Producto 1","150,00","187,50","X"',
      '"C1-1","Producto 1","102,00","127,50","X"',
      '"C2-0","Producto 2","0,00","0,00","X"',
      '"C1-0","Repetido","999,00","1,00","X"',
      '"OTRO","Otro","5,00","6,25","X"',
      ...Array.from({ length: 6 }, (_, k) => `"Z${k}","Relleno","${10 + k},00","1,00","X"`),
    ].join('\n');
    let hits = 0;
    await page.route(/docs\.google\.com\/spreadsheets/, r => { hits++; r.fulfill({ status: 200, contentType: 'text/csv', body: csv }); });
    await setPages(page, [contentPage([normalProduct(1, 2), normalProduct(2, 2), normalProduct(3, 1)])]);
    const before = await page.evaluate(() => JSON.stringify(catalogPages.map(p => p.products.map(x => [x.title, x.items.map(i => [i.code, i.size])]))));
    await page.evaluate(() => setLeftTab('drive', { forceOpen: true }));
    await page.fill('#drive-url', 'https://docs.google.com/spreadsheets/d/ABCDEFGHIJKLMNOPQRSTUVWXYZ0123/edit#gid=0');
    await page.click('#drive-body button:has-text("Conectar")');
    await page.waitForSelector('#drive-body .dv-sum');
    const info = await page.evaluate(() => ({ code: driveLink.codeCol, price: driveLink.priceCol, ch: _drive.plan.changes.map(c => c.code + '=' + c.now), zero: _drive.plan.zero, miss: _drive.plan.missing, dups: _drive.dups }));
    assert.deepStrictEqual(info, { code: 0, price: 2, ch: ['C1-0=150', 'C1-1=102'], zero: ['C2-0'], miss: ['C2-1', 'C3-0'], dups: ['C1-0'] });
    assert.ok(await page.isVisible('#drive-dot'));
    await page.click('#drive-body button:has-text("Actualizar 2 precios")');
    assert.deepStrictEqual(await page.evaluate(() => catalogPages[0].products[0].items.map(i => i.price)), ['$ 150,00', '$ 102,00']);
    assert.strictEqual(await page.evaluate(() => JSON.stringify(catalogPages.map(p => p.products.map(x => [x.title, x.items.map(i => [i.code, i.size])])))), before, 'la estructura no cambia');
    await page.waitForSelector('#drive-body .dv-ok');
    // Elegir otra columna de precio (la +25 %)
    await page.selectOption('#drive-body select >> nth=1', '3');
    await page.waitForFunction(() => _drive && _drive.plan && _drive.plan.changes.length === 2 && _drive.plan.changes[0].now === 187.5);
    // Se guarda con el proyecto
    assert.strictEqual(await page.evaluate(() => collectState().driveLink.priceCol), 3);
    assert.ok(hits >= 2);
    assert.deepStrictEqual(errors, []);
  });
});

test('precios desde Drive: avisa claro si la planilla no está compartida', async () => {
  await withApp(async ({ page, errors }) => {
    await page.route(/docs\.google\.com\/spreadsheets/, r => r.fulfill({ status: 200, contentType: 'text/html', body: '<!DOCTYPE html><html>Iniciar sesión</html>' }));
    await page.evaluate(() => setLeftTab('drive', { forceOpen: true }));
    await page.fill('#drive-url', 'https://docs.google.com/spreadsheets/d/ABCDEFGHIJKLMNOPQRSTUVWXYZ0123/edit');
    await page.click('#drive-body button:has-text("Conectar")');
    await page.waitForSelector('#drive-body .dv-err');
    assert.match(await page.textContent('#drive-body .dv-err'), /compartida/);
    assert.deepStrictEqual(errors, []);
  });
});
