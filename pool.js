// Vive aparte de reader.js: worker.js importa reader.js, y si ahí hubiera un `new Worker(worker.js)` el ciclo cuelga
// `next build` (Turbopack).
// Lectura en paralelo con Web Workers (worker.js). pool.infer(crops) -> resultados de readCell en el mismo orden.
// Reparto a demanda: lotes pequeños (anchos de mayor a menor) al worker que se libera, así un núcleo cargado o un
// lote de recortes anchos no deja a los demás esperando. Hasta 8 workers: con ~30 celdas por hoja, 8 leen la pasada 1
// en ~la mitad de tiempo que 4 (medido en un i9 de 16 hilos).
// En teléfonos y tablets (puntero táctil) el tope es 4: menos memoria y calor.
const maxWorkers = () => (globalThis.matchMedia?.("(pointer: coarse)").matches ? 4 : 8);
export function createPool(modelJson, n = Math.max(1, Math.min(maxWorkers(), (globalThis.navigator?.hardwareConcurrency || 2) - 1)), tallasJson) {
  const ws = Array.from({ length: n }, () => { const w = new Worker(new URL("./worker.js", import.meta.url), { type: "module" }); w.postMessage({ model: modelJson, tallas: tallasJson }); return w; });
  let seq = 0;
  return {
    size: n,
    conf: modelJson.conf, // umbrales del modelo (undefined = los de reader.js)
    /** Gris + detección + recortes en un worker. `image`: ImageData; `own`: su buffer se puede transferir. */
    prepare(image, corners, own, multi) { // multi: todas las hojas -> [{corners, prep}]
      const w = ws[0], id = ++seq;
      return new Promise((resolve, reject) => {
        const h = (e) => {
          if (e.data.id !== id) return;
          w.removeEventListener("message", h);
          e.data.error ? reject(new Error(e.data.error)) : resolve(e.data.prep);
        };
        w.addEventListener("message", h);
        w.postMessage({ id, image: { data: image.data, width: image.width, height: image.height }, corners, multi }, own ? [image.data.buffer] : []);
      });
    },
    infer(crops) {
      const out = new Array(crops.length);
      if (!crops.length) return Promise.resolve(out);
      const order = crops.map((_, i) => i).sort((a, b) => crops[b].w - crops[a].w || a - b);
      const per = Math.max(1, Math.ceil(order.length / (4 * n)));
      let next = 0, pending = 0;
      return new Promise((resolve) => {
        const feed = (w) => {
          if (next >= order.length) { if (!pending) resolve(out); return; }
          const idx = order.slice(next, (next += per)), id = ++seq;
          pending++;
          const h = (e) => {
            if (e.data.id !== id) return;
            w.removeEventListener("message", h); pending--;
            e.data.res.forEach((r, j) => (out[idx[j]] = r));
            feed(w);
          };
          w.addEventListener("message", h);
          w.postMessage({ id, crops: idx.map((i) => { const { x, w: ancho, raw, talla } = crops[i]; return talla ? { x, w: ancho, raw, talla } : { x, w: ancho }; }) });
        };
        ws.forEach(feed);
      });
    },
    close() { ws.forEach((w) => w.terminate()); },
  };
}
