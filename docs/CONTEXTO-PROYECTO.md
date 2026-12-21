# Catálogo Ferretería Avenida — Contexto del proyecto

> Documento de handoff para continuar el desarrollo en Claude Code.
> Generado el 2026-12-19 a partir de una conversación larga en Claude (chat) donde se construyó y se fue iterando sobre este archivo.

## Qué es

Un generador de catálogos A4 "web-to-print" para una ferretería (Ferretería Avenida), implementado como **un único archivo HTML autocontenido** (sin build step, sin backend). Es a la vez editor y motor de impresión: se edita en el navegador y se exporta a PDF usando `window.print()` del propio navegador con CSS de impresión (`@page`, A4).

- **Archivo principal:** `catalogo-gemini-v2.html` (~3900 líneas, ~255 KB).
- **Stack:** HTML + Tailwind (CDN) + Google Fonts (CDN) + JavaScript vanilla (sin frameworks, sin npm, sin bundler). Todo vive en un solo `<script>` gigante.
- **Persistencia:** IndexedDB en el navegador (autoguardado local por dispositivo/navegador — no hay backend ni base de datos compartida).
- **Librerías externas cargadas por CDN:** Tailwind (`cdn.tailwindcss.com`), Google Fonts (Poppins, Inter, JetBrains Mono, Chivo Mono, Red Hat Mono), SheetJS/`XLSX` (`cdn.jsdelivr.net` con fallback a `unpkg.com`) para leer/escribir Excel.
- **Deploy actual:** publicado como prueba en Netlify Drop → `https://celadon-puffpuff-0ff175.netlify.app/` (deploy anónimo, sin cuenta; cada drag&drop nuevo genera otra URL salvo que se use una cuenta Netlify con sitio fijo).

## Modelo de datos (estado global en memoria)

- `catalogPages`: array de "hojas" del catálogo. Cada hoja tiene `pageType` (`'content'`, portada/`'cover'` o `'index'`), `title`, y `products` (array de productos) cuando es de contenido.
- **Índice** (`pageType: 'index'`): se inserta después de la carátula con `addIndexPage()` (uno solo por catálogo). No guarda entradas: `buildIndexEntries()` las arma en cada render a partir de las hojas de contenido; hojas seguidas con el mismo título son una sola sección ("1–2"); si dentro de la sección cambia el subtítulo, cada subtítulo aparece como subsección con su número. Opciones: `indexCols` (1/2) e `indexShowProducts`. Los números son los del pie "Hoja N", que solo cuenta hojas de contenido. Cada hoja tiene `id="pagina-<índice>"` y las entradas enlazan ahí, así que el PDF queda con enlaces internos. Ojo: cualquier código que antes asumía "no es carátula = contenido" tiene que chequear `pageType === 'content'`.
- `activePageIndex`: índice de la hoja actualmente en edición.
- `previewZoom`: nivel de zoom del preview (%), usado en varios cálculos de geometría en píxeles reales vs. pantalla.
- Cada **producto** tiene un `productType` que determina su forma de contenido (debajo de la cabecera común de tarjeta):
  - `normal` — `items[]`: `{size, code, pack, price}` (lista simple de variantes/medidas).
  - `boltmatrix` — bulonería en matriz: `matrixCols[]` / `matrixRows[]`, cada fila con `cells[]`: `{code, price}`.
  - `colorswatches` — muestrario de colores **con precio por color**: `csColors[]`: `{name, code, price, hex}`. **Usa `code`** (no se cambió, fue un error de interpretación corregido durante el desarrollo — ver sección "Cuidado con esto").
  - `paint` — pintura, muestrario **sin precio por color** (el precio va por presentación/envase): `paintSizes[]`: `{pres, pack, price}` (este campo se renombró de `code` a `pack` a pedido del usuario) y `paintSwatches[]`: `{name, pack, hex}` (sin precio).
  - `paintgroups` / `colorgroups` — grupos de colores con un precio por grupo: `groups[]`: `{name, price, colors[]: {name, hex}}`.
  - `spacer` — tarjeta de relleno (vacía o con imagen), sin precio ni código, usada para rellenar huecos al resolver desbordes.
- Todos los tipos comparten la misma estructura visual de "cabecera de tarjeta" (`.cat-card-top` → `.cat-card-img` + `.cat-card-header-info` con marca/título/specs), independiente del contenido específico de abajo (`contentHTML`).
- Campos de estilo por producto: `imgHeight`, `imgScale`, `titleMaxWidth` (ver "Funcionalidades" más abajo).
- Config global de estilos vía variables CSS (`--font-size-title`, `--font-size-size`, `--font-size-pack`, `--font-size-brand`, colores y font-family de cada rol) seteadas desde un panel de configuración (`cfg-*` ids), leídas por `collectState()` vía `document.querySelectorAll('[id^="cfg-"]')`.

## Funcionalidades implementadas (en orden cronológico de esta conversación)

1. **Exportar catálogo a lista de precios (CSV/Excel)** — `buildPriceListRows()` aplana todos los productos de todas las hojas al mismo formato de columnas que usa la plantilla de importación (`hoja, producto, marca, medida, codigo, pack, precio, caracteristicas, imagen, ancho`). `exportPriceListCSV()` / `exportPriceList('xlsx'|'csv')` generan el archivo. Modal `#export-modal`, botón "⬇️ Exportar precios".
2. **Actualizar precios por código (sin tocar el layout)** — Flujo para pegar o subir un archivo (CSV/Excel) con columnas código+precio, matchear por código contra todos los productos del catálogo que tengan campo `code` (normal, boltmatrix, colorswatches — explícitamente NO paint/paintgroups/colorgroups/spacer porque no tienen código), y actualizar solo el precio. Con preview de cuántos matchean/no matchean, y undo. Función clave: `forEachCodedEntry(cb)`, `mapPriceRows()`, `confirmPriceUpdate()`. Modal `#price-update-modal`, botón "💲 Actualizar precios".
3. **Renombrar "código" → "pack" en la tabla de Presentaciones de Pintura** (`paintSizes`), porque con pintura muchos colores comparten precio y el código no aportaba. **Importante:** esto se aplicó solo a `paint`, no a `colorswatches` (hubo una confusión inicial que se revirtió).
4. **Sincronizar tipografía de la tabla de pintura** — las columnas "Presentación" y "Pack" de la tabla de pintura ahora usan las mismas variables CSS globales que "Medida"/"Pack" del resto de tarjetas, en vez de estilos hardcodeados.
5. **Autoguardado** — se probó deshabilitarlo (porque tildaba al escribir) y se revirtió a pedido del usuario; queda el comportamiento original (debounce de 700ms sobre IndexedDB).
6. **Título como capa independiente de la imagen** — Reemplaza un primer intento (overlay estilo "hero banner" con gradiente oscuro, estilo página web) que el usuario rechazó explícitamente por no servir para catálogo impreso. La versión final:
   - CSS Grid con `grid-template-areas: "stack"` apila imagen y bloque de título en la misma celda.
   - La imagen mantiene su tamaño fijo de siempre (no cambió su comportamiento).
   - El título tiene un **slider individual por tarjeta** ("Título:", 30%–100%, campo `p.titleMaxWidth`, default 62%) que define su ancho propio, independiente del tamaño de imagen.
   - Si el título no entra al lado de la imagen, se **superpone por encima** (estilo capas de Canva/Photoshop) en vez de comprimirse en 3-5 renglones.
   - Hay un halo de `text-shadow` blanco permanente en el título para que siga siendo legible cuando se superpone sobre una imagen.
7. **Auto-ajuste de espacio en blanco al final de la hoja** — Si a una hoja le queda hueco entre las últimas tarjetas y el pie (y no hay ya una tarjeta `spacer` puesta a propósito), la hoja se marca con un borde punteado celeste (`.has-gap`) y aparece un botón flotante "↕ Ajustar alto para llenar la hoja". Al clickearlo:
   - `getPageGap(pgIdx)` mide el hueco real en píxeles (considerando zoom, orientación portrait/landscape, posición del pie).
   - `resolveGap(pgIdx)` agranda `imgHeight` de todas las tarjetas de esa hoja de forma pareja, remidiendo el hueco en cada pasada (converge en ~6 iteraciones), con tope de seguridad (imgHeight máx. 320px) y rollback automático si en algún punto generara desborde.
   - Con undo vía toast (`showToast(..., {label:'Deshacer', fn: ...})`).
   - Funciones clave: `getPageGap()`, `countGridRows()`, `pageIsOverflowing()`, `checkPageGaps()`, `resolveGap()`.

8. **Aumento / descuento por porcentaje** (botón "📈 Aumento %", modal `#pct-modal`) — A diferencia de "Actualizar precios", toca **todos** los campos de precio, tengan código o no (normal, boltmatrix, colorswatches, paint, paintgroups, colorgroups; no spacer), vía `forEachPricedEntry(cb)`. Alcance: todo el catálogo, una hoja o una marca. Redondeo a centavos/$1/$10/$50/$100, hacia arriba (por defecto) o al más cercano. Precios vacíos o no numéricos ("consultar") se dejan igual y se informan. Vista previa con ejemplos y Deshacer. `parsePrice()` entiende "$ 16.529,00", "16529,5", "16.529" y "16529.50"; `priceToText()` escribe siempre "$ 1.234,00".
9. **Índice** — ver modelo de datos.
11. **Pie de hoja** — Solo el número de hoja (cuenta solo hojas de contenido), del mismo lado que el logo y con la barra hacia adentro ("1 |" a la izquierda, "| 2" a la derecha). En horizontal el pie es una franja vertical y el lado se invierte (`numAtStart` en `renderPreview`). Se quitó "Ferretería Avenida Mayorista". El pie mantiene su alto aunque esté vacío (índice), porque las mediciones de hueco y desborde dependen de él.
10. **Versión sin precios** (botón "💲 Con precios / 🚫 Sin precios", `setHidePrices()`) — Solo visual: pone la clase `prices-hidden` en `<html>` y el CSS oculta `.col-price` (celdas), `.th-price` (título de columna; NO usar `.col-price` en el `<th>`, porque toma la letra del precio y agranda la fila), `.cs-swatch-price`, `.pg-group-price`, `.cg-group-price`, `.bolt-matrix-cell-price` dentro de `.a4-page`. Los datos no cambian. Se guarda en el proyecto (`hidePrices` en `collectState()`), cambia `document.title` (nombre sugerido del PDF) y desactiva el aviso de hueco mientras está activo. Si se agrega un tipo de producto nuevo con precio, sumar su clase a esa regla CSS (hay un test que busca precios visibles).

13. **Estilo del número de hoja** — Bloque "🔢 Número de hoja" en Estilos Globales (`cfg-pgnum-font`, `cfg-pgnum-color`, `cfg-pgnum-weight`, `cfg-pgnum-bar-color`, `cfg-sz-pgnum` → variables `--pgnum-*`). El pie en vertical tiene alto fijo (el original, `calc(0.62rem * 1.5 + 7px)`): agrandar el número no cambia el lugar de los productos, crece hacia el margen inferior.
14. **Índice editable y alfabético** — `pg.indexEdits` guarda cambios solo del índice (no toca las hojas): `'S|<TÍTULO>'` → `{labels:[nombre]}` renombra la sección; `'U|<TÍTULO>|<SUBTÍTULO>'` → `{labels:[...], hidden}` renombra (1 label), divide (varios labels, misma hoja) u oculta. Claves en mayúsculas normalizadas: si se cambia el título/subtítulo de una hoja, su edición queda huérfana y vuelve el nombre automático. Editor en el panel izquierdo (`renderIndexEditor`). `pg.indexOrder = 'alpha'` arma un índice A–Z con letras separadoras y sin grupos (`buildAlphaIndex`), juntando entradas repetidas ("PINZAS 1, 5").
12. **Rendimiento** — (a) `renderPreview()` es incremental: arma el HTML de cada hoja como texto y solo reemplaza en el DOM las hojas cuyo HTML cambió (firma guardada en `el._sig`); las demás se reutilizan tal cual, con sus imágenes ya decodificadas. Cualquier cosa que dependa de estado externo al HTML de la hoja tiene que estar reflejada en ese HTML o en su `className`, si no la hoja no se refresca. (b) Las fotos subidas se pasan por `optimizeImage()` (máx. `IMG_MAX_PX` = 1200 px, carátula 2480 px, WebP calidad 0.88, conserva transparencia; si no se gana ≥10 % o el navegador no genera WebP, queda la original). El botón "Optimizar fotos" hace lo mismo con las ya cargadas, con Deshacer. Con un proyecto real: 30 MB → 1,7 MB y de ~230 ms a ~20 ms por tecla. (c) El autoguardado espera 1,2 s y no corre mientras se está escribiendo.

15. **Contratapa** (`pageType: 'back'`, botón "🔚 Contratapa") — Siempre al final: `addNewPage()` y el importador insertan las hojas nuevas antes (`pushContentPage()`). Dos modos en `pg.back.mode`: `'template'` (logo, nombre, bajada, dirección, teléfono, WhatsApp, e-mail, web, redes, horarios, QR y franja inferior; campos vacíos no se muestran, `backPageHTML()`) o `'image'` (A4 completa en `pg.coverImage`, reusa la subida de la carátula). No lleva número de hoja. El QR se genera con **qrcode-generator 2.0.4 (MIT)**, minificado e incluido en un `<script>` propio antes del principal (sin CDN); `qrSvg(texto)` lo dibuja como SVG. Los tests lo leen con `jsqr` (solo dependencia de desarrollo).
16. **Copias de seguridad** (botón "🛟 Copias") — (a) Copias automáticas en IndexedDB: claves `snaps` (lista), `snap:<id>` (estado), `backup-meta`. Se toma una al autoguardar si pasaron 20 min desde la última y algo cambió, y siempre antes de "Abrir", "Nuevo" y "Restaurar"; se guardan las últimas 15 (`SNAP_MAX`). (b) Recordatorio: si el proyecto se recuperó del navegador, tiene productos y no se guardó en archivo hace 7 días (o nunca) y cambió desde entonces, aparece un aviso con "Guardar copia" y un punto naranja en el botón. (c) El modal muestra la última copia en archivo, la lista de copias (restaurar con Deshacer / descargar) y si el navegador marcó el sitio como almacenamiento persistente (`navigator.storage.persist()`). Las copias automáticas no sirven si se borran los datos del navegador: la protección real es el archivo.

17. **Barra superior con menús** — Las acciones se agrupan en cuatro menús desplegables (`.tb-dd` / `.tb-trigger` / `.tb-menu` / `.tb-item`, `toggleMenu()`): **Archivo** (nuevo, abrir, guardar, copias, optimizar fotos), **Agregar hoja** (hoja, carátula, índice, contratapa), **Productos** (importar, buscar y reemplazar) y **Precios** (actualizar por código, aumento %, exportar lista). A la vista quedan solo "Con/Sin precios" y "Exportar PDF". Cada opción tiene una línea de descripción. Se cierran con clic afuera, Escape o al elegir; flechas ↑/↓ para moverse. Los `onclick` de cada opción son los mismos de antes; en los tests, `menuClick(page, selector)` abre el menú antes de hacer clic.

## Funcionalidad preexistente (no tocada en esta conversación, pero relevante)

- **Resolver desborde** (lo opuesto al punto 7): cuando una hoja tiene *demasiado* contenido y se pasa del pie, se detecta (`checkPageOverflow()`), se marca `.is-overflowing`, y aparece un botón "Resolver →" que mueve el exceso a una hoja nueva o rellena con un spacer. Funciones: `resolveOverflow()`, `fillSpacerHeights()`.
- **Importar productos** desde Excel/Google Sheets/CSV con una plantilla de columnas fija.
- **Buscar y reemplazar** en campos de texto del catálogo, con opción de incluir/excluir campos tipo precio (cuidado con caracteres especiales de regex).
- **Carátula/portada**, múltiples hojas, zoom de preview, paleta de marcas, exportar PDF (imprimir del navegador).

## Resuelto en Claude Code (2026-12-19)

- **Poppins "no era la misma"**: dos causas. (1) `--base-font-family` estaba definida pero ninguna regla la usaba, así que `.a4-page` heredaba `Inter` del `body` (logo, subtítulo, etiquetas de specs, nombres de color salían en Inter). Se agregó `font-family: var(--base-font-family)` a `.a4-page`. (2) `.cat-card-title` usa `font-weight: 800` pero Google Fonts no cargaba Poppins 800, así que se renderizaba en 900; se agregó 800 al link. Ambas cosas quedan cubiertas por tests.
- **U+FFFD literal** en `readTextSmart()` había vuelto a aparecer; se reemplazó por `'\uFFFD'` y hay un test que lo vigila.

## Particularidades / cosas para tener en cuenta al seguir trabajando

- **Un solo archivo, un solo `<script>`**: cualquier herramienta de refactor que parta el archivo en módulos tiene que mantener el resultado final como **un solo HTML autocontenido**, porque así se distribuye y se aloja (no hay servidor de build).
- **Encoding**: el archivo tuvo un bug donde un carácter U+FFFD literal (parte de una detección de mojibake al leer archivos subidos: `readTextSmart()`, línea ~3017) rompía la publicación como artifact en algunas plataformas por validación estricta de UTF-8/manifiesto. Ya se corrigió reemplazándolo por el escape `'\uFFFD'`. Si se vuelve a tocar esa función, mantenerlo como escape, no como carácter literal pegado en el código.
- **Imágenes remotas vs. `data:` URIs**: los productos de demo usan URLs de Unsplash (`https://images.unsplash.com/...`). Si el archivo se aloja en un entorno con política de contenido restrictiva (como el visor de Artifacts de Claude.ai, que bloquea imágenes remotas y solo permite `data:`/`blob:`), esas imágenes no cargan — pero las imágenes que el usuario sube sí funcionan porque se guardan como `data:` URI en base64. En un hosting normal (Netlify, GitHub Pages, Vercel) esto no es un problema.
- **`window.print()` y descargas** (CSV/Excel/guardar proyecto) **no funcionan** si el archivo se aloja en el visor sandboxeado de Claude Artifacts (bloquea `window.print`, `<a download>` y el guardado por script). Para uso real del catálogo (imprimir a PDF, exportar) hace falta un hosting normal sin ese sandbox — por eso se migró a Netlify.
- **Autoguardado es local y por navegador**: IndexedDB no sincroniza entre dispositivos ni usuarios. Si en algún momento se necesita que varias personas editen el mismo catálogo compartido, hace falta repensar la arquitectura (backend/DB real), no es un ajuste menor.
- **Todas las funciones de "detectar espacio y ajustar"** (desborde y hueco en blanco) dependen de medir geometría real del DOM renderizado (`getBoundingClientRect()`), considerando `previewZoom` como factor de escala. Cualquier cambio de CSS en `.cat-card`, `.cat-grid`, `.cat-footer` o el padding de `.a4-page` puede requerir revisar esas funciones de medición.
- **Convención de testing usada en esta conversación** (no versionada en el repo, pero vale la pena recrearla en Claude Code): scripts Python con Playwright (`chromium.launch(args=["--no-sandbox"])`) que:
  1. Abren el HTML con `file://`.
  2. Inyectan productos de prueba via `page.evaluate()` mutando `catalogPages` directamente y llamando `renderAll()`.
  3. Miden geometría con `getBoundingClientRect()` dentro de `page.evaluate()`.
  4. Generan PDF con `page.pdf(prefer_css_page_size=True, print_background=True)` y lo rasterizan a PNG con `pymupdf`/`fitz` para inspección visual.
  5. Chequean sintaxis JS extrayendo el `<script>` más largo del HTML y corriendo `node --check`.
  6. Chequean balance de tags HTML con un `HTMLParser` de Python.
  - **Ojo**: el sandbox de pruebas usado en esta conversación no tenía acceso a internet (ni a CDNs ni a Unsplash), así que Tailwind no cargaba ahí — eso generaba falsos positivos visuales en screenshots (ej. elementos `.hidden` se veían visibles). Si se recrean tests en Claude Code con acceso a internet real, esto no debería pasar, pero si el entorno de CI no tiene salida a internet, hay que tenerlo en cuenta o mockear/inlinear los recursos.

## Cómo seguir

- Repo: este. Tests: `npm install` y `npm test` (ver README).
- Antes de tocar CSS de `.cat-card`, `.cat-grid`, `.cat-footer` o el padding de `.a4-page`, correr los tests de desborde/hueco.
- Si se agregan features grandes (guardado compartido, multi-dispositivo), evaluar un build step liviano manteniendo como salida un solo HTML, o un backend: es un cambio de arquitectura que se discute antes.
