// Chequeos estáticos del archivo: no abren navegador.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');
const { readHtml, mainScript } = require('./helpers');

const html = readHtml();

test('el JS principal compila (node --check)', () => {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cat-')), 'main.js');
  fs.writeFileSync(tmp, mainScript(html));
  execFileSync(process.execPath, ['--check', tmp], { stdio: 'pipe' });
});

test('los tags HTML están balanceados (fuera de <script>/<style>)', () => {
  const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
  const body = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '<script></script>')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '<style></style>')
    .replace(/<!--[\s\S]*?-->/g, '');
  const stack = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)\b[^>]*?(\/?)>/g;
  let m;
  while ((m = re.exec(body))) {
    const [, close, rawName, selfClose] = m;
    const name = rawName.toLowerCase();
    if (VOID.has(name) || selfClose) continue;
    if (!close) { stack.push({ name, at: m.index }); continue; }
    const top = stack.pop();
    assert.ok(top, `</${name}> sin apertura cerca de ${body.slice(m.index - 80, m.index + 20)}`);
    assert.strictEqual(top.name, name, `<${top.name}> cerrado con </${name}> cerca de: ${body.slice(m.index - 120, m.index + 20)}`);
  }
  assert.deepStrictEqual(stack.map(s => s.name), [], 'tags sin cerrar');
});

test('no hay U+FFFD literal (debe ir como escape \\uFFFD)', () => {
  assert.ok(!html.includes('\uFFFD'), 'Carácter U+FFFD literal en el archivo; usar el escape \\uFFFD');
});

test('el archivo es UTF-8 válido', () => {
  const buf = fs.readFileSync(path.join(__dirname, '..', 'catalogo-gemini-v2.html'));
  assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(buf));
});

test('es autocontenido: solo carga recursos externos conocidos', () => {
  const allowed = ['cdn.tailwindcss.com', 'fonts.googleapis.com', 'fonts.gstatic.com'];
  const re = /<(?:script|link)\b[^>]*\b(?:src|href)=["'](https?:\/\/[^"']+)["']/gi;
  let m;
  while ((m = re.exec(html))) {
    const host = new URL(m[1]).host;
    assert.ok(allowed.includes(host), 'Recurso externo inesperado: ' + m[1]);
  }
});

test('Google Fonts pide todos los pesos de Poppins que usa el CSS', () => {
  const link = html.match(/fonts\.googleapis\.com\/css2\?[^"']+/)[0];
  const pop = link.match(/family=Poppins:wght@([\d;]+)/);
  assert.ok(pop, 'Poppins no está en el link de Google Fonts');
  const loaded = new Set(pop[1].split(';'));
  // Pesos usados en reglas CSS que fijan font-family Poppins (directo o vía var con fallback Poppins).
  const css = (html.match(/<style\b[^>]*>([\s\S]*?)<\/style>/i) || [])[1] || '';
  const used = new Set();
  for (const rule of css.match(/[^{}]+\{[^{}]*\}/g) || []) {
    if (!/Poppins|--title-font-family|--base-font-family/.test(rule)) continue;
    const w = rule.match(/font-weight:\s*(\d{3})/);
    if (w) used.add(w[1]);
  }
  const missing = [...used].filter(w => !loaded.has(w));
  assert.deepStrictEqual(missing, [], 'Pesos de Poppins usados en CSS pero no cargados: ' + missing.join(', '));
});
