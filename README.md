# @jul879n/ocr-lector

[![npm](https://img.shields.io/npm/v/@jul879n/ocr-lector.svg)](https://www.npmjs.com/package/@jul879n/ocr-lector) [![license](https://img.shields.io/npm/l/@jul879n/ocr-lector.svg)](LICENSE)

Reads handwritten quantities from photos of packing sheets, 100 % in the browser (no server, no network). A small CTC-CNN trained only on synthetic data, bundled in the package (~316 KB). Every value comes with a confidence so your UI can flag what a person should double-check.

```sh
npm install @jul879n/ocr-lector
```

```js
import { readSheet } from "@jul879n/ocr-lector";

const sheet = await readSheet(file);   // File, Blob, URL, <img>, <canvas>, ImageBitmap or ImageData
console.log(sheet.boxes);              // [{ lpn, total, qty: { "6": "9", "8": "12", … } }]
console.log(sheet.aRevisar);           // cells a person should review: fila, col, texto, conf, nivel, motivo
```

All heavy work runs in Web Workers, so the page stays responsive (at most 4 workers on touch devices, 8 elsewhere).

Reading several photos? Reuse a reader (it keeps the workers and the model in memory, and frees them after 60 s idle; `createReader({ idleMs: 0 })` keeps them):

```js
import { createReader } from "@jul879n/ocr-lector";

const reader = createReader();
for (const file of files) results.push(await reader.read(file));
reader.dispose();
```

TypeScript types are included.

## Choosing a model

Each action can use its own model. Only the models you import end up in your bundle.

```js
import { createReader } from "@jul879n/ocr-lector";
import accurate from "@jul879n/ocr-lector/models/accurate";

const reader = createReader({
  sheetModel: accurate,  // used by reader.read()
  numberModel: accurate, // used by reader.readNumber()
});
console.log(accurate.name, accurate.sizeKB, accurate.description);
```

| Model | Size | What it is for |
|---|---|---|
| `accurate` (default) | ~316 KB | Balanced and most conservative; use it unless you need fewer reviews. |
| `large` | ~600 KB | Marks far fewer values for review (about 26% vs 35% on clean photos), about twice the CPU. |
| `precise` | ~600 KB | Most accurate, especially on long numbers; recommended for `readNumber` (`createReader({ numberModel: precise })`). About 31% marked for review. |

Every model ships with its own confidence thresholds (`model.conf`).

## Result

- `orden`, `boxes[]` (`lpn`, `total`, `qty` per size), `totals`, `checks[]`.
- Per cell: `conf` (0–1), `margen`, `nivel` (`"ok"` | `"revisar"` | `"dudosa"`), `revisar` (`0 | 1`).
- `aRevisar[]` (cells to review, with the reason) and `resumen` `{ revisar, total }`. Totals that do not add up also flag their cells.
- `hojaDudosa`: the whole sheet is unreliable (badly located or totals that do not add up) — ask for a new photo.
- Thresholds are exported as `CONF`, per group: `qty`, `total`, `wide`.

## Several sheets in one photo

```js
const sheets = await reader.readSheets(file); // every sheet found, rotated ones included
for (const s of sheets) console.log(s.orden, s.corners, s.hojaDudosa);
```

Each result is a normal sheet plus `corners` (the table, TL-TR-BR-BL) and `photo` (`width`, `height`), both in decoded-photo pixels. Check `hojaDudosa`: a badly located sheet is flagged there.

## Sizes (header row)

`headers` (14 columns, `""` = unused) is read from the sheet, printed or handwritten numbers. When the reader is not sure it keeps the usual size for that column and lists it in `aRevisar` with `fila: 0` and `motivo: "talla dudosa"`; show those to the user. Sizes can be numbers (6, 8, 38…) or letters (XS, S, M, L, XL, XXL, XXXL), printed or handwritten, even written over correction fluid. A separate small model reads the header row; it ships inside the package and is used automatically (about 325 KB extra).

## Single numbers

```js
import { readNumber } from "@jul879n/ocr-lector";

// quad: the 4 corners of the cell (TL, TR, BR, BL) in pixels of the original image
const { valor, nivel } = await readNumber(file, [[10, 10], [200, 10], [200, 60], [10, 60]]);
```

## Notes

- Browser only (uses `Worker`, `createImageBitmap`); importing it during server rendering is safe. No configuration needed: tested with Next.js 16 (Turbopack), Vite 8, webpack 5 and plain ES modules with an import map.
- Inference runs in WebAssembly SIMD (inlined, no extra asset to serve) and falls back to plain JavaScript where SIMD is missing.
- Assumes one roughly upright sheet per photo. For rotated or several sheets see [`@jul879n/ocr-localizador`](https://github.com/Jul879n/ocr-localizador) (experimental).
- Pure reading, no autocorrection: doubtful values are flagged, not fixed. The confidence cannot see a misaligned grid.
- Low-level pieces (table detection, single cells) are available from `@jul879n/ocr-lector/advanced`.

## License

MIT
