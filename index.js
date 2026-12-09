// @jul879n/ocr-lector — API simple. Lo avanzado (geometría, celdas sueltas) está en "@jul879n/ocr-lector/advanced".
import { toGray, detectTable, readSheetParallel, createPool } from "./reader.js";
import model from "./model.js";

const MAX_SIDE = 2400; // lado mayor con el que se trabaja (las fotos más grandes se reducen)

/** Convierte cualquier fuente de imagen en la escala de grises que usa el lector. */
export async function decode(source) {
  if (source && source.gray && source.gray.g) return source; // ya decodificada
  if (typeof ImageData !== "undefined" && source instanceof ImageData) return { gray: toGray(source), width: source.width, height: source.height };
  if (typeof source === "string") source = await (await fetch(source)).blob();
  const bmp = source instanceof Blob ? await createImageBitmap(source, { imageOrientation: "from-image" }) : source;
  const w0 = bmp.naturalWidth || bmp.videoWidth || bmp.width, h0 = bmp.naturalHeight || bmp.videoHeight || bmp.height;
  if (!w0 || !h0) throw new Error("ocr-lector: imagen vacía o aún sin cargar");
  const s = Math.min(1, MAX_SIDE / Math.max(w0, h0)), w = Math.round(w0 * s), h = Math.round(h0 * s);
  const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = c.getContext("2d", { willReadFrequently: true });
  ctx.drawImage(bmp, 0, 0, w, h);
  if (source instanceof Blob && bmp.close) bmp.close();
  return { gray: toGray(ctx.getImageData(0, 0, w, h)), width: w, height: h };
}

/**
 * Crea un lector reutilizable (mantiene los workers y el modelo en memoria).
 * @param {{ workers?: number }} [opts]
 */
export function createReader(opts = {}) {
  let pool = null;
  const getPool = () => (pool ||= createPool(model, opts.workers));
  return {
    /** Lee una hoja. `source`: File, Blob, URL, <img>, <canvas>, ImageBitmap o ImageData. */
    async read(source, o = {}) {
      const d = await decode(source);
      const corners = o.corners || detectTable(d.gray).corners;
      return readSheetParallel(getPool(), d.gray, corners, o.located);
    },
    decode,
    dispose() { pool?.close?.(); pool = null; },
  };
}

let shared = null;
/** Lee una hoja con un lector compartido. */
export function readSheet(source, opts) { return (shared ||= createReader()).read(source, opts); }
export { CONF } from "./reader.js";
