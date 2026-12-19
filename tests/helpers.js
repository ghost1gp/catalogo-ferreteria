// Utilidades compartidas por los tests.
// Los recursos remotos que el entorno de CI puede no alcanzar (Tailwind CDN,
// Unsplash, SheetJS) se sirven desde copias locales para que los resultados no
// dependan de la red. Google Fonts se deja pasar a internet si hay salida; si no,
// los tests de fuentes se saltean solos.
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { chromium } = require('playwright');

const ROOT = path.resolve(__dirname, '..');
const HTML_PATH = path.join(ROOT, 'catalogo-gemini-v2.html');
const HTML_URL = 'file://' + HTML_PATH;
const CACHE = path.join(__dirname, '.cache');
const OUTPUT = path.join(__dirname, 'output');

function readHtml() {
  return fs.readFileSync(HTML_PATH, 'utf8');
}

/* El <script> más largo del archivo es la app. */
function mainScript(html = readHtml()) {
  const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  let best = '';
  let m;
  while ((m = re.exec(html))) if (m[1].length > best.length) best = m[1];
  return best;
}

/* Compila con Tailwind v3 las clases usadas en el HTML (mismo config que el CDN). */
function tailwindCss() {
  fs.mkdirSync(CACHE, { recursive: true });
  const out = path.join(CACHE, 'tailwind.css');
  const htmlMtime = fs.statSync(HTML_PATH).mtimeMs;
  if (fs.existsSync(out) && fs.statSync(out).mtimeMs > htmlMtime) return fs.readFileSync(out, 'utf8');
  const cfg = path.join(CACHE, 'tailwind.config.js');
  const input = path.join(CACHE, 'input.css');
  fs.writeFileSync(input, '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
  fs.writeFileSync(cfg, `module.exports = {
  content: [${JSON.stringify(HTML_PATH)}],
  theme: { extend: {
    colors: { brand: '#CF2929', dark: '#121212', navy: '#003366', bentoBg: '#F4F4F6', bentoCard: '#FFFFFF', bentoBorder: '#E4E4E7' },
    boxShadow: { 'bento': '0 4px 20px -2px rgba(0,0,0,0.05), 0 2px 6px -1px rgba(0,0,0,0.03)', 'bento-hover': '0 10px 25px -3px rgba(0,0,0,0.08), 0 4px 6px -2px rgba(0,0,0,0.04)' }
  } }
};\n`);
  execFileSync(path.join(ROOT, 'node_modules', '.bin', 'tailwindcss'), ['-c', cfg, '-i', input, '-o', out], { stdio: 'pipe' });
  return fs.readFileSync(out, 'utf8');
}

// PNG 1x1 gris claro, para reemplazar las fotos de Unsplash.
const PLACEHOLDER_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN89+7dfwAJjAPsJvGqVQAAAABJRU5ErkJggg==',
  'base64'
);

async function launch() {
  return chromium.launch();
}

/* Abre la app con estado de demo limpio (cada contexto trae su propio IndexedDB vacío). */
async function openApp(browser, { viewport = { width: 1600, height: 1000 } } = {}) {
  const css = tailwindCss();
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const errors = [];
  await context.route('https://cdn.tailwindcss.com/**', route =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.tailwind = {};document.write('<style id="tw-local">' + ${JSON.stringify(css)} + '</style>');`,
    })
  );
  await context.route(/images\.unsplash\.com/, route => route.fulfill({ contentType: 'image/png', body: PLACEHOLDER_PNG }));
  await context.route(/xlsx\.full\.min\.js/, route =>
    route.fulfill({ contentType: 'application/javascript', path: path.join(ROOT, 'node_modules/xlsx/dist/xlsx.full.min.js') })
  );
  const page = await context.newPage();
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    if (m.type() !== 'error') return;
    const t = m.text();
    // Fallos de red de fuentes no son errores de la app.
    if (/Failed to load resource/.test(t)) return;
    errors.push('console: ' + t);
  });
  await page.goto(HTML_URL, { waitUntil: 'load' });
  await page.waitForFunction(() => typeof catalogPages !== 'undefined' && document.querySelector('.a4-page'));
  await page.evaluate(() => document.fonts && document.fonts.ready);
  return { context, page, errors };
}

/* Reemplaza las hojas del catálogo y vuelve a renderizar. */
async function setPages(page, pages, active = 0) {
  await page.evaluate(
    ({ pages, active }) => {
      catalogPages = pages;
      activePageIndex = active;
      renderAll();
    },
    { pages, active }
  );
  await page.evaluate(() => document.fonts && document.fonts.ready);
}

function contentPage(products, extra = {}) {
  return {
    pageType: 'content',
    orientation: 'portrait',
    headerFlip: 'logo-left',
    titleAlign: 'left',
    titleSize: '1.2rem',
    subtitleSize: '0.85rem',
    title: 'HOJA DE PRUEBA',
    subtitle: 'CATEGORÍA',
    products,
    ...extra,
  };
}

function normalProduct(i, nItems = 3, extra = {}) {
  return {
    productType: 'normal',
    title: 'Producto ' + i,
    titleSize: '14px', titleHeight: '1.1',
    brand: 'MARCA', brandBg: '#1a237e', brandColor: '#FFFFFF',
    specs: ['Spec A'],
    image: '',
    imgHeight: 75, imgScale: 100,
    fullWidth: false, matrixCols: [], matrixRows: [],
    items: Array.from({ length: nItems }, (_, k) => ({ size: k + 1 + ' mm', code: `C${i}-${k}`, pack: 'x10', price: String(100 + k) })),
    ...extra,
  };
}

function ensureOutput() {
  fs.mkdirSync(OUTPUT, { recursive: true });
  return OUTPUT;
}

module.exports = {
  ROOT, HTML_PATH, HTML_URL, OUTPUT,
  readHtml, mainScript, launch, openApp, setPages, contentPage, normalProduct, ensureOutput,
};
