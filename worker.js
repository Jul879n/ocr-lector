// Worker del lector: recibe el modelo una vez; luego prepara hojas (gris, detección, recortes) o lee lotes de recortes.
import { toGray, detectTable, prepareSheet, loadModel, loadWasm, netForward, decodeCrop } from "./reader.js";
import { prepareSheets } from "./sheets.js";
let motores = null; // promesa de [lector, tallas]; los lotes que llegan mientras carga la esperan
const motor = async (json) => { const L = loadModel(json), f = await loadWasm(L); return f || ((c) => netForward(L, c)); };
onmessage = async ({ data }) => {
  if (data.model) { motores = Promise.all([motor(data.model), data.tallas && motor(data.tallas)]); return; }
  if (data.image) {
    try {
      const gray = toGray(data.image);
      const prep = data.multi ? prepareSheets(gray) : prepareSheet(gray, data.corners || detectTable(gray).corners);
      postMessage({ id: data.id, prep }, (data.multi ? prep.map((s) => s.prep) : [prep]).map((p) => p.rect.g.buffer));
    } catch (e) { postMessage({ id: data.id, error: e.message }); }
    return;
  }
  const [lector, tallas] = await motores;
  const res = data.crops.map((c) => decodeCrop(c, lector, tallas));
  postMessage({ id: data.id, res }, res.map((r) => r.lp.buffer)); // lp se transfiere (no se copia)
};
