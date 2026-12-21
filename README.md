# Catálogo Ferretería Avenida

Editor web-to-print de catálogos A4: **un único archivo HTML autocontenido** (`catalogo-gemini-v2.html`), sin build ni backend. Se edita en el navegador, se autoguarda en IndexedDB y se exporta a PDF con la impresión del navegador.

Para usarlo: abrir `catalogo-gemini-v2.html` en el navegador, o subirlo a un hosting estático (Netlify, GitHub Pages). En el visor de Artifacts de Claude no funcionan imprimir ni las descargas.

Además del PDF: imágenes PNG por hoja, PDF para imprenta (sangrado y marcas de corte), cuadernillo para doble faz, listas de precios, historial de precios y una página para clientes que arma pedidos por WhatsApp.

Librerías incluidas dentro del HTML (para funcionar sin internet): qrcode-generator 2.0.4 y html-to-image 1.11.13, ambas MIT.

Contexto completo del proyecto, modelo de datos y particularidades: [`docs/CONTEXTO-PROYECTO.md`](docs/CONTEXTO-PROYECTO.md).

## Tests

Requieren Node 18+ y Playwright con Chromium instalado.

```bash
npm install
npm test
```

- `tests/static.test.js`: sintaxis del JS, balance de tags, UTF-8 válido, sin U+FFFD literal, recursos externos permitidos, pesos de Poppins cargados.
- `tests/app.test.js`: más de 50 pruebas en el navegador: carga sin errores, desborde y huecos, precios (actualizar, aumento %, listas, historial), índice, contratapa, barras y paneles, deshacer/rehacer, revisión, reordenar hojas, exportar PNG/ZIP, página para clientes con pedido por WhatsApp, recorte de fotos, PDF normal, de imprenta y cuadernillo.

Tailwind se compila localmente y las fotos de Unsplash y SheetJS se sirven desde copias locales, así que los tests no dependen de esos CDN. Google Fonts sí se carga de internet; sin salida, el test de fuentes en navegador se saltea. Capturas y PDF quedan en `tests/output/`.
