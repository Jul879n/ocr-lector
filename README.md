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
console.log(sheet.aRevisar);           // cells a person should review: row, col, text, conf, motivo
```

Reading several photos? Reuse a reader (it keeps the workers and the model in memory):

```js
import { createReader } from "@jul879n/ocr-lector";

const reader = createReader();
for (const file of files) results.push(await reader.read(file));
reader.dispose();
```

TypeScript types are included.

## Result

- `orden`, `boxes[]` (`lpn`, `total`, `qty` per size), `totals`, `checks[]`.
- Per cell: `conf` (0–1), `margen`, `nivel` (`"ok"` | `"revisar"` | `"dudosa"`), `revisar` (`0 | 1`).
- `aRevisar[]` (cells to review, with the reason) and `resumen` `{ revisar, total }`. Totals that do not add up also flag their cells.
- Thresholds are exported as `CONF`.

## Notes

- Browser only (uses `Worker`, `createImageBitmap`). Works with Vite, webpack 5 and other bundlers that support `new Worker(new URL(...))`.
- Assumes one roughly upright sheet per photo. For rotated or several sheets see [`@jul879n/ocr-localizador`](https://github.com/Jul879n/ocr-localizador) (experimental).
- Pure reading, no autocorrection: doubtful values are flagged, not fixed. The confidence cannot see a misaligned grid.
- Low-level pieces (table detection, single cells) are available from `@jul879n/ocr-lector/advanced`.

## License

MIT
