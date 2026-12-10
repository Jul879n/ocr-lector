// Worker del lector: recibe el modelo una vez; luego prepara hojas (gris, detección, recortes) o lee lotes de recortes.
import { toGray, detectTable, prepareSheet, loadModel, loadWasm, netForward, decodeLogits } from "./reader.js";
import { prepareSheets } from "./sheets.js";
let L = null, wasm = null; // wasm: promesa; los lotes que llegan mientras carga la esperan
onmessage = async ({ data }) => {
  if (data.model) { L = loadModel(data.model); wasm = loadWasm(L); return; }
  if (data.image) {
    try {
      const gray = toGray(data.image);
      const prep = data.multi ? prepareSheets(gray) : prepareSheet(gray, data.corners || detectTable(gray).corners);
      postMessage({ id: data.id, prep }, (data.multi ? prep.map((s) => s.prep) : [prep]).map((p) => p.rect.g.buffer));
    } catch (e) { postMessage({ id: data.id, error: e.message }); }
    return;
  }
  const f = await wasm;
  const res = data.crops.map((c) => { const { o, T } = f ? f(c) : netForward(L, c); return decodeLogits(o, T, c.w); });
  postMessage({ id: data.id, res }, res.map((r) => r.lp.buffer)); // lp se transfiere (no se copia)
};
