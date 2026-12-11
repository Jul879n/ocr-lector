// @jul879n/ocr-lector — API simple. Lo avanzado (geometría, celdas sueltas) está en "@jul879n/ocr-lector/advanced".
import { toGray, detectTable, readSheetParallel, readPrepared, loadModel, loadWasm, netForward, decodeLogits, cropQuad, merge, nivelOf } from "./reader.js";
import { createPool } from "./pool.js";
import { prepareSheets } from "./sheets.js";
import accurate from "./models/accurate.js";
import tallas from "./models/tallas.js";

const MAX_SIDE = 2400; // lado mayor con el que se trabaja (las fotos más grandes se reducen)

/** Convierte cualquier fuente de imagen en la escala de grises que usa el lector. */
export async function decode(source) {
  if (source && source.gray && source.gray.g) return source; // ya decodificada
  const { image, scale } = await pixels(source);
  return { gray: toGray(image), width: image.width, height: image.height, scale }; // scale: px decodificado / px original
}

// Fuente -> ImageData reducida a MAX_SIDE. `own`: la creamos aquí (se puede transferir a un worker).
async function pixels(source) {
  if (typeof ImageData !== "undefined" && source instanceof ImageData) return { image: source, scale: 1, own: false };
  if (typeof source === "string") source = await (await fetch(source)).blob();
  const bmp = source instanceof Blob ? await createImageBitmap(source, { imageOrientation: "from-image" }) : source;
  const w0 = bmp.naturalWidth || bmp.videoWidth || bmp.width, h0 = bmp.naturalHeight || bmp.videoHeight || bmp.height;
  if (!w0 || !h0) throw new Error("ocr-lector: imagen vacía o aún sin cargar");
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0)), w = Math.round(w0 * s), h = Math.round(h0 * s);
  const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  if (source instanceof Blob && bmp.close) bmp.close();
  return { image: ctx.getImageData(0, 0, w, h), scale: s, own: true };
}

/**
 * Crea un lector reutilizable (mantiene los workers y el modelo en memoria).
 * @param {{ workers?: number, idleMs?: number, sheetModel?: object, numberModel?: object }} [opts]
 * sheetModel: modelo para read(); numberModel: modelo para readNumber() (ver ./models/*). idleMs: sin uso por este tiempo se liberan workers y modelo (0 = nunca).
 */
export function createReader(opts = {}) {
  let pool = null, engine = null;
  const sheetModel = opts.sheetModel || accurate, numberModel = opts.numberModel || accurate;
  // Motor para celdas sueltas, en el hilo principal: modelo y WASM se cargan una sola vez.
  const getEngine = () => (engine ||= (async () => {
    const L = loadModel(numberModel), wasm = await loadWasm(L);
    const run = (c, decimals) => { const { o, T } = wasm ? wasm(c) : netForward(L, c); return decodeLogits(o, T, c.w, decimals); };
    run.decimals = L.out.shape[0] > 11;
    return run;
  })());
  const getPool = () => (pool ||= createPool(sheetModel, opts.workers, tallas));
  const idleMs = opts.idleMs ?? 60000;
  let busy = 0, timer = null;
  const release = () => { clearTimeout(timer); pool?.close(); pool = null; engine = null; };
  const use = async (job) => {
    clearTimeout(timer); busy++;
    try { return await job(); }
    finally { if (!--busy && idleMs) timer = setTimeout(release, idleMs); }
  };
  return {
    /** Lee una hoja. `source`: File, Blob, URL, <img>, <canvas>, ImageBitmap o ImageData. */
    read(source, o = {}) {
      return use(async () => {
        if (o.located || source?.gray?.g) { // ya decodificada o ubicada: no hay trabajo pesado que mover
          const d = await decode(source);
          return readSheetParallel(getPool(), d.gray, o.corners || detectTable(d.gray).corners, o.located);
        }
        const { image, own } = await pixels(source), p = getPool();
        return readPrepared(p, await p.prepare(image, o.corners, own));
      });
    },
    /** Lee todas las hojas de una foto (giradas incluidas). Cada una trae `corners` y `photo`, en px de la foto decodificada. */
    readSheets(source) {
      return use(async () => {
        let found, photo;
        if (source?.gray?.g) { // ya decodificada
          photo = { width: source.width, height: source.height };
          found = prepareSheets(source.gray);
        } else {
          const { image, own } = await pixels(source);
          photo = { width: image.width, height: image.height };
          found = await getPool().prepare(image, undefined, own, true);
        }
        const sheets = [];
        for (const { corners, prep } of found) sheets.push({ ...(await readPrepared(getPool(), prep)), corners, photo });
        return sheets;
      });
    },
    /** Lee un número suelto. `quad`: 4 esquinas de la celda (TL, TR, BR, BL) en px de la imagen original. */
    readNumber(source, quad, { width = 96, decimals = false } = {}) { return use(async () => {
      const d = await decode(source), q = quad?.map(([x, y]) => [x * (d.scale ?? 1), y * (d.scale ?? 1)]);
      const c1 = cropQuad(d.gray, q, width), c2 = cropQuad(d.gray, q, width, 1);
      const read = await getEngine();
      if (decimals && !read.decimals) throw new Error("ocr-lector: this model does not read decimals");
      const r = merge(read(c1, decimals), read(c2, decimals));
      const { margen, nivel, revisar } = nivelOf({ ...r, col: "lpn", inkPx: Infinity }, numberModel.conf); // umbrales CONF.wide; vacío = a revisar
      return { valor: r.text, conf: r.conf, margen, nivel, revisar };
    }); },
    decode,
    dispose: release,
  };
}

let shared = null;
/** Lee una hoja con un lector compartido. */
export function readSheet(source, opts) { return (shared ||= createReader()).read(source, opts); }
/** Lee todas las hojas de una foto con el lector compartido. */
export function readSheets(source) { return (shared ||= createReader()).readSheets(source); }
/** Lee un número suelto con el lector compartido. */
export function readNumber(source, quad, opts) { return (shared ||= createReader()).readNumber(source, quad, opts); }
export { CONF } from "./reader.js";
