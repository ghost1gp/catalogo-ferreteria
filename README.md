# Catálogo Ferretería Avenida

Editor web-to-print de catálogos A4: **un único archivo HTML autocontenido** (`catalogo-gemini-v2.html`), sin build ni backend. Se edita en el navegador, se autoguarda en IndexedDB y se exporta a PDF con la impresión del navegador.

Para usarlo: abrir `catalogo-gemini-v2.html` en el navegador, o subirlo a un hosting estático (Netlify, GitHub Pages). En el visor de Artifacts de Claude no funcionan imprimir ni las descargas.

Contexto completo del proyecto, modelo de datos y particularidades: [`docs/CONTEXTO-PROYECTO.md`](docs/CONTEXTO-PROYECTO.md).

## Tests

Requieren Node 18+ y Playwright con Chromium instalado.

```bash
npm install
npm test
```

- `tests/static.test.js`: sintaxis del JS, balance de tags, UTF-8 válido, sin U+FFFD literal, recursos externos permitidos, pesos de Poppins cargados.
- `tests/app.test.js`: la demo carga sin errores, fuentes de la hoja, detección de desborde, detección de hueco y "Ajustar alto" (con Deshacer), exportar lista de precios, actualizar precios por código, PDF con una página A4 por hoja.

Tailwind se compila localmente y las fotos de Unsplash y SheetJS se sirven desde copias locales, así que los tests no dependen de esos CDN. Google Fonts sí se carga de internet; sin salida, el test de fuentes en navegador se saltea. Capturas y PDF quedan en `tests/output/`.
