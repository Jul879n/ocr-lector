// Búsqueda de hojas en una foto: orientación (0/90/180/270°) y varias hojas por imagen.
// Usa detectTable de reader.js (que asume la hoja derecha y una sola) y corrige su salida.
import { RW, RH, MX, MT, homography, detectTable, prepareSheet } from "./reader.js";

const HDR = 70, ROW_H = (780 - 70) / 12, S0 = 0.447 * 1600, S1 = 0.94 * 1600, SW = (S1 - S0) / 14;

function sampler(gray, corners) {
  const h = homography([[MX, MT], [MX + RW, MT], [MX + RW, MT + RH], [MX, MT + RH]], corners);
  const { g, w, h: H } = gray;
  return (u, v) => { // u, v en coordenadas de la hoja rectificada (sin márgenes)
    const uu = u + MX + 0.5, vv = v + MT + 0.5, z = h[6] * uu + h[7] * vv + 1;
    const x = Math.round((h[0] * uu + h[1] * vv + h[2]) / z), y = Math.round((h[3] * uu + h[4] * vv + h[5]) / z);
    return x >= 0 && y >= 0 && x < w && y < H ? g[y * w + x] : 255;
  };
}

// Qué tan bien calza la rejilla impresa con estas esquinas: luminancia al centro de las celdas
// menos la de la línea esperada (lo más oscuro en ±3 px). Positivo y alto = orientación correcta.
export function layoutScore(gray, corners) {
  const at = sampler(gray, corners);
  let s = 0, n = 0;
  for (let i = 0; i <= 14; i++) {
    const x = S0 + i * SW;
    for (let y = HDR + 10; y < RH - 90; y += 6) {
      let on = 255; for (let d = -3; d <= 3; d++) on = Math.min(on, at(x + d, y));
      s += at(x + SW / 2, y) - on; n++;
    }
  }
  for (let r = 0; r <= 12; r++) {
    const y = HDR + r * ROW_H;
    for (let x = 100; x < RW - 100; x += 12) {
      let on = 255; for (let d = -3; d <= 3; d++) on = Math.min(on, at(x, y + d));
      s += at(x, y + ROW_H / 2) - on; n++;
    }
  }
  return s / n;
}

// Las 4 rotaciones del orden de esquinas [tl, tr, br, bl]; se queda con la que mejor calza.
export function orient(gray, corners) {
  let best = null;
  for (let k = 0; k < 4; k++) {
    const c = [0, 1, 2, 3].map((i) => corners[(i + k) % 4]);
    const score = layoutScore(gray, c);
    if (!best || score > best.score) best = { corners: c, score, rot: k * 90 };
  }
  return best;
}

const MIN_SCORE = 20; // calce mínimo para aceptar una hoja (calibrado con /tmp/ocr-run/robust.mjs: hojas reales ≥ 80)
const GOOD_SCORE = 80; // bajo esto la ubicación es sospechosa y se busca una mejor

// Zonas con rejilla (componentes de tinta grandes) en una versión de 500 px: barato, una sola pasada.
function blobs(gray) {
  const sc = Math.min(1, 500 / Math.max(gray.w, gray.h)), w = Math.round(gray.w * sc), h = Math.round(gray.h * sc);
  const s = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) s[y * w + x] = gray.g[Math.min(gray.h - 1, Math.floor((y + 0.5) / sc)) * gray.w + Math.min(gray.w - 1, Math.floor((x + 0.5) / sc))];
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) { row += s[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  const r = Math.max(2, Math.round(w / 60)), m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    m[y * w + x] = s[y * w + x] < (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0)) - 10 ? 1 : 0;
  }
  const lab = new Int32Array(w * h), stack = new Int32Array(w * h), out = [];
  for (let p = 0, cur = 0; p < w * h; p++) {
    if (!m[p] || lab[p]) continue;
    let sp = 0, n = 0, x0 = w, y0 = h, x1 = 0, y1 = 0; stack[sp++] = p; lab[p] = ++cur;
    while (sp) {
      const q = stack[--sp], x = q % w, y = (q / w) | 0; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy, t = ny * w + nx;
        if (nx >= 0 && ny >= 0 && nx < w && ny < h && m[t] && !lab[t]) { lab[t] = cur; stack[sp++] = t; }
      }
    }
    if (n > 200) out.push({ n, box: [x0 / sc, y0 / sc, (x1 + 1) / sc, (y1 + 1) / sc] });
  }
  return out;
}

const bboxOf = (c) => [Math.min(...c.map((p) => p[0])), Math.min(...c.map((p) => p[1])), Math.max(...c.map((p) => p[0])), Math.max(...c.map((p) => p[1]))];
const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const area = (b) => (b[2] - b[0]) * (b[3] - b[1]);

function subGray(gray, [x0, y0, x1, y1]) {
  x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(gray.w, Math.ceil(x1)); y1 = Math.min(gray.h, Math.ceil(y1));
  const w = x1 - x0, h = y1 - y0, g = new Float32Array(w * h);
  for (let y = 0; y < h; y++) g.set(gray.g.subarray((y + y0) * gray.w + x0, (y + y0) * gray.w + x1), y * w);
  return { gray: { g, w, h }, dx: x0, dy: y0 };
}

// -> [{corners, score, rot}], hojas ordenadas de arriba abajo y de izquierda a derecha.
// La hoja principal sale de detectTable sobre la foto completa; las demás, de zonas con rejilla grandes
// que no se superponen con las ya encontradas (detectTable solo sobre ese recorte). Si hay varias hojas o alguna
// calza mal, se busca además por franjas (mitades y tercios): un cambio de fondo entre hojas puede confundir a
// la detección. De las que se superponen gana la que mejor calza.
export function findSheets(gray, max = 6) {
  const found = [];
  const same = (a, b) => { const x = bboxOf(a.corners), y = bboxOf(b.corners); return overlap(x, y) > 0.5 * Math.min(area(x), area(y)); };
  const accept = (corners) => {
    const o = orient(gray, corners);
    if (o.score >= MIN_SCORE) found.push(o);
  };
  const search = (box) => {
    const { gray: sub, dx, dy } = subGray(gray, box);
    let d; try { d = detectTable(sub); } catch { return; }
    if (d?.corners) accept(d.corners.map(([x, y]) => [x + dx, y + dy]));
  };
  let first;
  try { first = detectTable(gray); } catch { return []; }
  if (!first?.corners) return [];
  accept(first.corners);
  const ref = area(bboxOf(first.corners));
  const taken = () => found.map((f) => bboxOf(f.corners));
  const cands = blobs(gray).filter((b) => area(b.box) > ref * 0.25).sort((a, b) => b.n - a.n);
  for (const b of cands) {
    if (found.length >= max) break;
    if (taken().some((t) => overlap(t, b.box) > area(b.box) * 0.3)) continue;
    const bw = b.box[2] - b.box[0], bh = b.box[3] - b.box[1];
    search([b.box[0] - bw * 0.15, b.box[1] - bh * 0.35, b.box[2] + bw * 0.15, b.box[3] + bh * 0.15]);
  }
  if (found.length !== 1 || found[0].score < GOOD_SCORE) {
    const wide = gray.w >= gray.h;
    for (const n of [2, 3]) for (let k = 0; k < n; k++) {
      const a = (k / n) * (wide ? gray.w : gray.h), z = ((k + 1) / n) * (wide ? gray.w : gray.h);
      search(wide ? [a, 0, z, gray.h] : [0, a, gray.w, z]);
    }
  }
  const best = [];
  for (const f of found.sort((a, b) => b.score - a.score)) if (best.length < max && !best.some((g) => same(f, g))) best.push(f);
  const ctr = (s) => s.corners.reduce((a, p) => [a[0] + p[0] / 4, a[1] + p[1] / 4], [0, 0]);
  return best.sort((a, b) => { const [ax, ay] = ctr(a), [bx, by] = ctr(b); return Math.abs(ay - by) > gray.h * 0.2 ? ay - by : ax - bx; });
}

// Todas las hojas de la foto, ya recortadas. Si ninguna calza lo suficiente, se intenta con la detección simple.
export function prepareSheets(gray) {
  let found = findSheets(gray);
  if (!found.length) found = [{ corners: detectTable(gray).corners }];
  return found.map(({ corners }) => ({ corners, prep: prepareSheet(gray, corners) }));
}
