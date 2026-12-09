// Worker de lectura de celdas: recibe el modelo una vez y luego lotes de recortes.
import { loadModel, readCell } from "./reader.js";
let L = null;
onmessage = ({ data }) => {
  if (data.model) { L = loadModel(data.model); return; }
  const res = data.crops.map((c) => readCell(L, c));
  postMessage({ id: data.id, res }, res.map((r) => r.lp.buffer)); // lp se transfiere (no se copia)
};
