// Lector de la hoja de packing (spike desechable): detección de tabla (visión clásica) + lector de celdas (CNN-CTC propia).
// Sin dependencias. Geometría idéntica a synth/gen.py.
// Import estático: un import() dinámico rompe el build de workers en Vite (formato iife).
import wasmB64 from "./wasm.js";

export const RW = 1600, RH = 850, MX = 60, MY = 40, MT = 160; // MT: margen superior (incluye ORDEN)
const HDR = 70, ROW_H = (780 - 70) / 12, S0 = 0.447 * 1600, S1 = 0.94 * 1600, SW = (S1 - S0) / 14;
const LPN_X = [0.18 * 1600, 0.358 * 1600], TOTAL_ROW_Y = 990 - 214, TOTAL_ROW_H = 74;
const WIDTHS = { lpn: 96, cajas: 96, total: 40, orden: 96 };
const ORDEN = [1475 - 100, 1691 - 100, 89 - 214, 150 - 214]; // recuadro ORDEN (= ID) relativo a la tabla

// ---------- utilidades de imagen (gris Float32, w, h) ----------
export function toGray(imgData) {
  const { data, width: w, height: h } = imgData, g = new Float32Array(w * h), n = w * h;
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = 0.299 * data[j] + 0.587 * data[j + 1] + 0.114 * data[j + 2];
  return { g, w, h };
}

export function sample(img, x, y) { // bilineal, fuera de rango = 0 (como PIL)
  const { g, w, h } = img;
  const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
  if (x0 >= 0 && y0 >= 0 && x0 + 1 < w && y0 + 1 < h) { // dentro: sin comprobar cada vecino (mismas cuentas, mismo orden)
    const i = y0 * w + x0;
    return (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + w] * (1 - fx) + g[i + w + 1] * fx) * fy;
  }
  const at = (xx, yy) => (xx >= 0 && yy >= 0 && xx < w && yy < h ? g[yy * w + xx] : 0);
  return (at(x0, y0) * (1 - fx) + at(x0 + 1, y0) * fx) * (1 - fy) + (at(x0, y0 + 1) * (1 - fx) + at(x0 + 1, y0 + 1) * fx) * fy;
}

function solve(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    [A[c], A[p]] = [A[p], A[c]]; [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) { const f = A[r][c] / A[c][c]; for (let k = c; k < n; k++) A[r][k] -= f * A[c][k]; b[r] -= f * b[c]; }
  }
  const x = new Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = b[r]; for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k]; x[r] = s / A[r][r]; }
  return x;
}

export function homography(src, dst) { // dst ~ H·src
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}

// ---------- detección de la tabla ----------
// Umbral adaptativo -> componente conexo más grande (la rejilla impresa) -> esquinas extremas -> ajuste de bordes con rectas.
export function detectTable(gray) {
  const scale = Math.min(1, 1000 / Math.max(gray.w, gray.h));
  const w = Math.round(gray.w * scale), h = Math.round(gray.h * scale);
  const s = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = (x + 0.5) / scale - 0.5, sy = (y + 0.5) / scale - 0.5, x0 = Math.floor(sx), y0 = Math.floor(sy);
    if (x0 >= 0 && y0 >= 0 && x0 + 1 < gray.w && y0 + 1 < gray.h) { // dentro: igual que sample()
      const fx = sx - x0, fy = sy - y0, i = y0 * gray.w + x0, G = gray.g, gw = gray.w;
      s[y * w + x] = (G[i] * (1 - fx) + G[i + 1] * fx) * (1 - fy) + (G[i + gw] * (1 - fx) + G[i + gw + 1] * fx) * fy;
    } else s[y * w + x] = sample(gray, sx, sy);
  }
  // Umbral adaptativo (media local por imagen integral).
  const I = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) for (let x = 0, row = 0; x < w; x++) { row += s[y * w + x]; I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; }
  const r = Math.round(w / 60), m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const mean = (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    m[y * w + x] = s[y * w + x] < mean - 10 ? 1 : 0;
  }
  // Componente conexo más grande (8-vecinos) que no toque el borde de la foto
  // (con fondo oscuro, el fondo mismo es el componente más grande).
  const lab = new Int32Array(w * h);
  let best = 0, bestN = 0, cur = 0, anyBest = 0, anyN = 0;
  const comps = []; // {id, n, x0, y0, x1, y1} de componentes no triviales
  const stack = new Int32Array(w * h);
  for (let p = 0; p < w * h; p++) {
    if (!m[p] || lab[p]) continue;
    cur++; let sp = 0, n = 0, edge = false, x0 = w, y0 = h, x1 = 0, y1 = 0; stack[sp++] = p; lab[p] = cur;
    while (sp) {
      const q = stack[--sp], x = q % w, y = (q / w) | 0; n++;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
        const t = ny * w + nx;
        if (m[t] && !lab[t]) { lab[t] = cur; stack[sp++] = t; }
      }
    }
    if (n > 500) comps.push({ id: cur, n, x0, y0, x1, y1 });
    if (!edge && n > bestN) { bestN = n; best = cur; }
    if (n > anyN) { anyN = n; anyBest = cur; }
  }
  if (bestN < anyN * 0.05) best = anyBest; // nada aislado del borde: usar el mayor
  // Si el elegido encierra otro componente grande (anillo de sombra del papel), usar el interior.
  for (let changed = true; changed;) {
    changed = false;
    const B = comps.find((c) => c.id === best);
    const inner = comps.filter((c) => c.id !== best && c.n > B.n * 0.3 && c.x0 > B.x0 && c.y0 > B.y0 && c.x1 < B.x1 && c.y1 < B.y1 && (c.x1 - c.x0) > (B.x1 - B.x0) * 0.5)
      .sort((a, b) => b.n - a.n)[0];
    if (inner) { best = inner.id; changed = true; }
  }
  // Esquinas extremas en diagonal.
  let tl = null, tr = null, br = null, bl = null;
  for (let p = 0; p < w * h; p++) {
    if (lab[p] !== best) continue;
    const x = p % w, y = (p / w) | 0;
    if (!tl || x + y < tl[0] + tl[1]) tl = [x, y];
    if (!br || x + y > br[0] + br[1]) br = [x, y];
    if (!tr || x - y > tr[0] - tr[1]) tr = [x, y];
    if (!bl || x - y < bl[0] - bl[1]) bl = [x, y];
  }
  const inComp = (x, y) => { x = Math.round(x); y = Math.round(y); return x >= 0 && y >= 0 && x < w && y < h && lab[y * w + x] === best; };
  // Ajuste fino: por cada borde, desde fuera hacia dentro, el primer píxel de la rejilla; recta por mínimos cuadrados robusta.
  function edge(a, b, outward, t0, t1) {
    const pts = [], len = Math.hypot(b[0] - a[0], b[1] - a[1]), reach = len * 0.12;
    for (let i = 0; i <= 60; i++) {
      const t = t0 + (t1 - t0) * i / 60, px = a[0] + (b[0] - a[0]) * t, py = a[1] + (b[1] - a[1]) * t;
      for (let d = reach; d >= -reach; d -= 0.5) {
        if (inComp(px + outward[0] * d, py + outward[1] * d)) { pts.push([px + outward[0] * d, py + outward[1] * d]); break; }
      }
    }
    return fitLine(pts);
  }
  const norm = (dx, dy) => { const l = Math.hypot(dx, dy); return [dx / l, dy / l]; };
  const outTop = norm(tr[1] - tl[1], -(tr[0] - tl[0])), outRight = norm(br[1] - tr[1], -(br[0] - tr[0]));
  const outBottom = norm(bl[1] - br[1], -(bl[0] - br[0])), outLeft = norm(tl[1] - bl[1], -(tl[0] - bl[0]));
  const top = edge(tl, tr, outTop, 0.05, 0.95), right = edge(tr, br, outRight, 0.05, 0.95);
  const bottom = edge(br, bl, outBottom, 0.05, 0.95);
  const left = edge(bl, tl, outLeft, 0.05, 0.95);
  const corners = [cross(left, top), cross(top, right), cross(right, bottom), cross(bottom, left)];
  return { corners: corners.map(([x, y]) => [(x + 0.5) / scale - 0.5, (y + 0.5) / scale - 0.5]), mask: { m, lab, best, w, h, scale } };
}

function fitLine(pts) { // recta a·x + b·y = c: RANSAC exhaustivo (pares) + mínimos cuadrados sobre los inliers
  const lsq = (use) => {
    const n = use.length, mx = use.reduce((s, p) => s + p[0], 0) / n, my = use.reduce((s, p) => s + p[1], 0) / n;
    let sxx = 0, sxy = 0, syy = 0;
    for (const [x, y] of use) { sxx += (x - mx) ** 2; sxy += (x - mx) * (y - my); syy += (y - my) ** 2; }
    const th = 0.5 * Math.atan2(2 * sxy, sxx - syy), a = -Math.sin(th), b = Math.cos(th);
    return { a, b, c: a * mx + b * my };
  };
  let bestIn = null;
  for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) {
    const dx = pts[j][0] - pts[i][0], dy = pts[j][1] - pts[i][1], l = Math.hypot(dx, dy);
    if (l < 10) continue;
    const a = -dy / l, b = dx / l, c = a * pts[i][0] + b * pts[i][1];
    const inl = pts.filter((p) => Math.abs(a * p[0] + b * p[1] - c) <= 1.5);
    if (!bestIn || inl.length > bestIn.length) bestIn = inl;
  }
  return lsq(bestIn && bestIn.length >= 2 ? bestIn : pts);
}
function cross(l1, l2) {
  const d = l1.a * l2.b - l2.a * l1.b;
  return [(l1.c * l2.b - l2.c * l1.b) / d, (l1.a * l2.c - l2.a * l1.c) / d];
}

// ---------- enderezado y recortes ----------
export function rectify(gray, corners) {
  const W = RW + 2 * MX, H = RH + MT + MY;
  const h = homography([[MX, MT], [MX + RW, MT], [MX + RW, MT + RH], [MX, MT + RH]], corners);
  const out = new Float32Array(W * H), { g, w: gw, h: gh } = gray, [h0, h1, h2, h3, h4, h5, h6, h7] = h;
  for (let v = 0; v < H; v++) for (let u = 0; u < W; u++) {
    // PIL PERSPECTIVE muestrea en el centro del píxel de salida.
    const uu = u + 0.5, vv = v + 0.5, z = h6 * uu + h7 * vv + 1;
    const x = (h0 * uu + h1 * vv + h2) / z - 0.5, y = (h3 * uu + h4 * vv + h5) / z - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    if (x0 >= 0 && y0 >= 0 && x0 + 1 < gw && y0 + 1 < gh) { // dentro: igual que sample()
      const fx = x - x0, fy = y - y0, i = y0 * gw + x0;
      out[v * W + u] = (g[i] * (1 - fx) + g[i + 1] * fx) * (1 - fy) + (g[i + gw] * (1 - fx) + g[i + gw + 1] * fx) * fy;
    } else out[v * W + u] = sample(gray, x, y);
  }
  return { g: out, w: W, h: H };
}

// Rejilla real de la hoja: cada línea esperada se ajusta al máximo de tinta cercano
// (la hoja impresa difiere algunos px de la plantilla). xs: 15 líneas de tallas; ys: 13 líneas de filas.
export function snapGrid(rect) {
  const W = rect.w, dark = (x, y) => rect.g[(y + MT) * W + x + MX] < 128;
  const snap = (e, r, prof) => { let b = e, bv = -1; for (let v = Math.round(e - r); v <= e + r; v++) if (prof[v] > bv) { bv = prof[v]; b = v; } return b; };
  const px = new Int32Array(RW), py = new Int32Array(RH);
  for (let x = 0; x < RW; x++) for (let y = HDR + 10; y < RH - 90; y += 2) px[x] += dark(x, y);
  for (let y = 0; y < RH; y++) for (let x = 100; x < 540; x += 2) py[y] += dark(x, y);
  const G = {
    xs: Array.from({ length: 15 }, (_, i) => snap(S0 + i * SW, 0.25 * SW, px)),
    ys: Array.from({ length: 13 }, (_, i) => snap(HDR + i * ROW_H, 0.3 * ROW_H, py)),
  };
  Object.assign(G, rowLines(rect, G, dark));
  return G;
}

// Líneas verticales por fila: con la hoja curvada, abajo las columnas se corren hasta medio casillero
// respecto de la rejilla global. Se busca cada línea cerca de su posición global en la franja de la fila
// (extendida 30 % arriba y abajo) y se acepta solo si cruza casi toda la franja: un «1» queda dentro
// de la celda y no la cruza.
function rowLines(rect, G, dark) {
  let found = 0;
  const rx = {}, rs = {}, yc0 = {}, M = new Uint8Array(RW * RH); // tinta ensanchada ±1 px en x, calculada una sola vez
  for (let y = 0; y < RH; y++) for (let x = 0; x < RW; x++) if (dark(x, y)) { const o = y * RW + x; M[o] = 1; if (x) M[o - 1] = 1; if (x < RW - 1) M[o + 1] = 1; }
  for (let row = 1; row <= 13; row++) {
    const y0 = row === 13 ? TOTAL_ROW_Y : G.ys[row - 1], h = row === 13 ? TOTAL_ROW_H : G.ys[row] - y0;
    const ya = Math.max(0, Math.round(y0 - 0.3 * h)), yb = Math.min(RH - 1, Math.round(y0 + 1.3 * h)), n = yb - ya + 1, yc = (ya + yb) / 2;
    yc0[row] = yc; const slopes = [];
    rx[row] = G.xs.map((gx, j) => {
      let best = gx, bv = 0, bs = 0;
      for (let x = Math.round(gx - 0.45 * SW); x <= gx + 0.45 * SW; x++) for (const sl of [0, -0.05, 0.05, -0.1, 0.1, -0.15, 0.15]) {
        let c = 0, miss = 0, maxMiss = n - Math.max(bv, Math.ceil(0.85 * n)); // línea posiblemente inclinada (sl px por px) por x a media franja
        for (let y = ya; y <= yb; y++) {
          const xx = Math.round(x + sl * (y - yc));
          if (xx >= 0 && xx < RW && M[y * RW + xx]) c++; else if (++miss > maxMiss) break; // ya no puede superar a la mejor
        }
        if (c > bv || (c === bv && Math.abs(x - gx) < Math.abs(best - gx))) { bv = c; best = x; bs = sl; }
      }
      slopes[j] = bv >= 0.85 * n ? bs : null;
      if (slopes[j] !== null) found++;
      return bv >= 0.85 * n ? best : null;
    });
    rs[row] = slopes.map((v, j) => { // inclinación no encontrada: la de la vecina más cercana
      if (v !== null) return v;
      for (let d = 1; d < slopes.length; d++) for (const k of [j - d, j + d]) if (slopes[k] != null) return slopes[k];
      return 0;
    });
    // Línea no encontrada: se corre igual que la vecina más cercana encontrada.
    const r = rx[row];
    rx[row] = r.map((v, j) => {
      if (v !== null) return v;
      for (let d = 1; d < r.length; d++) for (const k of [j - d, j + d]) if (r[k] != null) return G.xs[j] + r[k] - G.xs[k];
      return G.xs[j];
    });
  }
  return { rx, rs, yc: yc0, calidad: found / (13 * 15) }; // fracción de líneas verticales encontradas
}

export function rectCell(row, col, G) {
  if (col === "orden") {
    const [x0, x1, y0, y1] = ORDEN;
    return [x0 - 0.03 * (x1 - x0), y0 - 0.25 * (y1 - y0), x1 + 0.03 * (x1 - x0), y1 + 0.2 * (y1 - y0)];
  }
  let y0 = row === 0 ? 0 : row === 13 ? TOTAL_ROW_Y : HDR + (row - 1) * ROW_H;
  let h = row === 0 ? HDR : row === 13 ? TOTAL_ROW_H : ROW_H;
  if (G && row >= 1 && row <= 12) { y0 = G.ys[row - 1]; h = G.ys[row] - y0; }
  if (col === "lpn" || col === "total" || col === "cajas") {
    let [x0, x1] = { lpn: LPN_X, total: [S1, RW], cajas: [280, 540] }[col];
    if (col === "total" && G?.rx?.[row]) x0 += G.rx[row][14] - G.xs[14]; // línea izquierda del TOTAL corrida en esta fila
    return [x0 - 0.03 * (x1 - x0), y0 - 0.3 * h, x1 + 0.03 * (x1 - x0), y0 + 1.3 * h];
  }
  const xs = G ? (G.rx?.[row] || G.xs) : null;
  const x0 = xs ? xs[col] : S0 + col * SW, sw = xs ? xs[col + 1] - x0 : SW;
  return [x0 - 0.2 * sw, y0 - 0.3 * h, x0 + 1.2 * sw, y0 + 1.3 * h];
}

export function crop(rect, row, col, G, variant = 0) { // -> {x: Float32 (32×w) normalizado, w, raw: Uint8 para miniatura}
  let [x0, y0, x1, y1] = rectCell(row, col, G);
  if (variant) { const dx = 0.03 * (x1 - x0), dy = 0.04 * (y1 - y0); x0 += dx; x1 -= dx; y0 += dy; y1 += dy; } // 2º encuadre
  const talla = row === 0 && typeof col === "number", w = talla ? 64 : WIDTHS[col] || 32, H = 32; // XXL y XXXL no se distinguen en 32 px
  // Cizalle según la inclinación local de las líneas verticales (hoja curvada): las deja rectas como en el entrenamiento.
  const rsr = G?.rs?.[row], k = typeof col === "number" && rsr ? (rsr[col] + rsr[col + 1]) / 2 : col === "total" && rsr ? rsr[14] : 0, yc = G?.yc?.[row] ?? 0;
  const raw = new Uint8ClampedArray(w * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < w; i++) {
    const yy = y0 + (j + 0.5) * (y1 - y0) / H - 0.5;
    raw[j * w + i] = sample(rect, x0 + MX + (i + 0.5) * (x1 - x0) / w - 0.5 + k * (yy - yc), yy + MT);
  }
  return talla ? { ...normCrop(raw, w), talla } : normCrop(raw, w);
}

// Recorte de un número suelto: quad = bordes de la celda (TL, TR, BR, BL en px de la imagen), con los mismos
// márgenes que las celdas anchas de la hoja (±3 % a los lados, ±30 % arriba y abajo). variant 1 = 2º encuadre.
export function cropQuad(gray, quad, width = 96, variant = 0) {
  const area = quad?.length === 4 ? Math.abs(quad.reduce((a, [x, y], i) => { const [u, v] = quad[(i + 1) % 4]; return a + x * v - u * y; }, 0)) / 2 : 0;
  if (!(area >= 64)) throw new Error("ocr-lector: quad inválido");
  const w = Math.max(32, Math.ceil(width / 4) * 4), H = 32, h = homography([[0, 0], [1, 0], [1, 1], [0, 1]], quad);
  let x0 = -0.03, x1 = 1.03, y0 = -0.3, y1 = 1.3;
  if (variant) { const dx = 0.03 * (x1 - x0), dy = 0.04 * (y1 - y0); x0 += dx; x1 -= dx; y0 += dy; y1 -= dy; }
  const raw = new Uint8ClampedArray(w * H);
  for (let j = 0; j < H; j++) for (let i = 0; i < w; i++) {
    const u = x0 + (i + 0.5) * (x1 - x0) / w, v = y0 + (j + 0.5) * (y1 - y0) / H, z = h[6] * u + h[7] * v + 1;
    raw[j * w + i] = sample(gray, (h[0] * u + h[1] * v + h[2]) / z - 0.5, (h[3] * u + h[4] * v + h[5]) / z - 0.5);
  }
  return normCrop(raw, w);
}

function normCrop(raw, w) {
  const H = 32, x = new Float32Array(w * H);
  let mean = 0;
  for (let i = 0; i < x.length; i++) { x[i] = (255 - raw[i]) / 255; mean += x[i]; }
  mean /= x.length;
  let v = 0;
  for (let i = 0; i < x.length; i++) v += (x[i] - mean) ** 2;
  const sd = Math.sqrt(v / x.length) + 0.05;
  for (let i = 0; i < x.length; i++) x[i] = (x[i] - mean) / sd;
  return { x, w, raw };
}

// ---------- red (pesos int8 por tensor) ----------
// Pesos decuantizados a Float32 una sola vez. La inferencia reusa buffers por ancho de recorte (sin asignaciones por
// celda salvo lo que se devuelve) y repite exactamente el mismo orden de operaciones de punto flotante que la versión
// directa original, así que las salidas son idénticas bit a bit.
export function loadModel(json) {
  const L = {};
  for (const [k, t] of Object.entries(json)) {
    if (!t?.q) { if (k === "conf") L.conf = t; continue; } // metadatos del modelo (nombre, descripción, umbrales)
    const bin = atob(t.q), q = new Int8Array(bin.length);
    for (let i = 0; i < bin.length; i++) q[i] = (bin.charCodeAt(i) << 24) >> 24;
    const f = new Float32Array(q.length);
    for (let i = 0; i < q.length; i++) f[i] = q[i] * t.scale;
    L[k] = { w: f, shape: t.shape, b: Float32Array.from(t.bias) };
  }
  return L;
}

const BUFS = new WeakMap(); // L -> Map(ancho -> buffers); las entradas con borde de ceros se reusan (el borde nunca se escribe)
function buffers(L, w) {
  let m = BUFS.get(L);
  if (!m) BUFS.set(L, (m = new Map()));
  let B = m.get(w);
  if (B) return B;
  const c = [L.b1.shape[0], L.b2.shape[0], L.b3.shape[0], L.b4.shape[0]], W1 = w / 2 | 0, W2 = W1 / 2 | 0;
  B = {
    x0: new Float32Array(34 * (w + 2)),
    x1: new Float32Array(c[0] * 18 * (W1 + 2)),
    x2: new Float32Array(c[1] * 10 * (W2 + 2)),
    x3: new Float32Array(c[2] * 6 * (W2 + 2)),
    tmp: new Float32Array(4 * 32 * w),
    f: new Float32Array(c[3] * W2),
  };
  m.set(w, B);
  return B;
}

// Conv 3×3 (pad 1) + sesgo de las salidas o0..o0+3 sobre la entrada con borde xp (C×(H+2)×(W+2)) -> tmp (4×H×W).
// Ventana deslizante en x (3 cargas por píxel) y 4 canales de salida por pasada; mismo orden de sumas que antes.
function conv4(xp, C, H, W, layer, o0, tmp) {
  const k = layer.w, PW = W + 2, PW2 = 2 * PW, PHW = (H + 2) * PW, HW = H * W, C9 = C * 9, HW2 = 2 * HW, HW3 = 3 * HW;
  for (let j = 0; j < 4; j++) tmp.fill(layer.b[o0 + j], j * HW, (j + 1) * HW);
  for (let c = 0; c < C; c++) {
    const qa = (o0 * C + c) * 9, qb = qa + C9, qc = qb + C9, qd = qc + C9, cb = c * PHW;
    const a0 = k[qa], a1 = k[qa + 1], a2 = k[qa + 2], a3 = k[qa + 3], a4 = k[qa + 4], a5 = k[qa + 5], a6 = k[qa + 6], a7 = k[qa + 7], a8 = k[qa + 8];
    const b0 = k[qb], b1 = k[qb + 1], b2 = k[qb + 2], b3 = k[qb + 3], b4 = k[qb + 4], b5 = k[qb + 5], b6 = k[qb + 6], b7 = k[qb + 7], b8 = k[qb + 8];
    const c0 = k[qc], c1 = k[qc + 1], c2 = k[qc + 2], c3 = k[qc + 3], c4 = k[qc + 4], c5 = k[qc + 5], c6 = k[qc + 6], c7 = k[qc + 7], c8 = k[qc + 8];
    const d0 = k[qd], d1 = k[qd + 1], d2 = k[qd + 2], d3 = k[qd + 3], d4 = k[qd + 4], d5 = k[qd + 5], d6 = k[qd + 6], d7 = k[qd + 7], d8 = k[qd + 8];
    for (let y = 0; y < H; y++) {
      let p = cb + y * PW, r = y * W;
      let t0 = xp[p], t1 = xp[p + 1], m0 = xp[p + PW], m1 = xp[p + PW + 1], u0 = xp[p + PW2], u1 = xp[p + PW2 + 1];
      for (let xx = 0; xx < W; xx++, p++, r++) {
        const t2 = xp[p + 2], m2 = xp[p + PW + 2], u2 = xp[p + PW2 + 2];
        tmp[r] += a0 * t0 + a1 * t1 + a2 * t2 + a3 * m0 + a4 * m1 + a5 * m2 + a6 * u0 + a7 * u1 + a8 * u2;
        tmp[r + HW] += b0 * t0 + b1 * t1 + b2 * t2 + b3 * m0 + b4 * m1 + b5 * m2 + b6 * u0 + b7 * u1 + b8 * u2;
        tmp[r + HW2] += c0 * t0 + c1 * t1 + c2 * t2 + c3 * m0 + c4 * m1 + c5 * m2 + c6 * u0 + c7 * u1 + c8 * u2;
        tmp[r + HW3] += d0 * t0 + d1 * t1 + d2 * t2 + d3 * m0 + d4 * m1 + d5 * m2 + d6 * u0 + d7 * u1 + d8 * u2;
        t0 = t1; t1 = t2; m0 = m1; m1 = m2; u0 = u1; u1 = u2;
      }
    }
  }
}
// Igual que conv4 para una sola salida (resto si O no es múltiplo de 4).
function conv1(xp, C, H, W, layer, o, tmp) {
  const k = layer.w, PW = W + 2, PW2 = 2 * PW, PHW = (H + 2) * PW, HW = H * W;
  tmp.fill(layer.b[o], 0, HW);
  for (let c = 0; c < C; c++) {
    const qa = (o * C + c) * 9, cb = c * PHW;
    const a0 = k[qa], a1 = k[qa + 1], a2 = k[qa + 2], a3 = k[qa + 3], a4 = k[qa + 4], a5 = k[qa + 5], a6 = k[qa + 6], a7 = k[qa + 7], a8 = k[qa + 8];
    for (let y = 0; y < H; y++) {
      let p = cb + y * PW, r = y * W;
      for (let xx = 0; xx < W; xx++, p++, r++) {
        tmp[r] += a0 * xp[p] + a1 * xp[p + 1] + a2 * xp[p + 2] + a3 * xp[p + PW] + a4 * xp[p + PW + 1] + a5 * xp[p + PW + 2]
                + a6 * xp[p + PW2] + a7 * xp[p + PW2 + 1] + a8 * xp[p + PW2 + 2];
      }
    }
  }
}
const relu = (v) => (v < 0 ? 0 : v);
// Conv + ReLU + max-pool (ph×pw) fusionados; escribe en el interior de dst (entrada con borde de la capa siguiente).
function convPool(xp, C, H, W, layer, tmp, dst, ph, pw) {
  const O = layer.shape[0], HW = H * W, oh = H / ph | 0, ow = W / pw | 0, DW = ow + 2, DHW = (oh + 2) * DW;
  for (let o0 = 0; o0 < O; o0 += 4) {
    const nb = Math.min(4, O - o0);
    if (nb === 4) conv4(xp, C, H, W, layer, o0, tmp); else for (let j = 0; j < nb; j++) conv1(xp, C, H, W, layer, o0 + j, tmp.subarray(j * HW));
    for (let j = 0; j < nb; j++) {
      const sb = j * HW, db = (o0 + j) * DHW;
      for (let y = 0; y < oh; y++) for (let xx = 0; xx < ow; xx++) {
        let m = -Infinity;
        for (let dy = 0; dy < ph; dy++) for (let dx = 0; dx < pw; dx++) m = Math.max(m, relu(tmp[sb + (y * ph + dy) * W + xx * pw + dx]));
        dst[db + (y + 1) * DW + xx + 1] = m;
      }
    }
  }
}
// Conv + ReLU + máximo sobre la altura -> f (O×W).
function convMaxH(xp, C, H, W, layer, tmp, f) {
  const O = layer.shape[0], HW = H * W;
  for (let o0 = 0; o0 < O; o0 += 4) {
    const nb = Math.min(4, O - o0);
    if (nb === 4) conv4(xp, C, H, W, layer, o0, tmp); else for (let j = 0; j < nb; j++) conv1(xp, C, H, W, layer, o0 + j, tmp.subarray(j * HW));
    for (let j = 0; j < nb; j++) for (let t = 0; t < W; t++) {
      let m = -Infinity;
      for (let y = 0; y < H; y++) m = Math.max(m, relu(tmp[j * HW + y * W + t]));
      f[(o0 + j) * W + t] = m;
    }
  }
}
// Conv 1D (k = 1 o 3, pad (k-1)/2): todos los pasos t de una salida a la vez, acumulando en Float64 en el mismo
// orden (c, luego j) que la suma escalar original.
function conv1d(x, C, T, layer, k, relu) {
  const [O] = layer.shape, w = layer.w, out = new Float32Array(O * T), acc = new Float64Array(T);
  for (let o = 0; o < O; o++) {
    acc.fill(layer.b[o]);
    for (let c = 0; c < C; c++) {
      const xb = c * T, q = (o * C + c) * k;
      if (k === 1) {
        const w0 = w[q];
        for (let t = 0; t < T; t++) acc[t] += w0 * x[xb + t];
      } else if (k === 3) {
        const w0 = w[q], w1 = w[q + 1], w2 = w[q + 2];
        let s = acc[0] + w1 * x[xb];
        if (T > 1) s += w2 * x[xb + 1];
        acc[0] = s;
        for (let t = 1; t < T - 1; t++) {
          s = acc[t] + w0 * x[xb + t - 1];
          s += w1 * x[xb + t];
          s += w2 * x[xb + t + 1];
          acc[t] = s;
        }
        if (T > 1) { s = acc[T - 1] + w0 * x[xb + T - 2]; s += w1 * x[xb + T - 1]; acc[T - 1] = s; }
      } else {
        const p = (k - 1) / 2;
        for (let t = 0; t < T; t++) for (let j = 0; j < k; j++) {
          const tt = t + j - p;
          if (tt >= 0 && tt < T) acc[t] += w[q + j] * x[xb + tt];
        }
      }
    }
    for (let t = 0; t < T; t++) out[o * T + t] = relu && acc[t] < 0 ? 0 : acc[t];
  }
  return out;
}

export function netForward(L, { x, w }) { // -> {o: logits clases×T con layout k*T+t, T}
  const B = buffers(L, w), PW = w + 2;
  for (let y = 0; y < 32; y++) B.x0.set(x.subarray(y * w, (y + 1) * w), (y + 1) * PW + 1);
  let H = 32, W = w;
  const c = [L.b1.shape[0], L.b2.shape[0], L.b3.shape[0], L.b4.shape[0]];
  convPool(B.x0, 1, H, W, L.b1, B.tmp, B.x1, 2, 2); H /= 2; W = W / 2 | 0;
  convPool(B.x1, c[0], H, W, L.b2, B.tmp, B.x2, 2, 2); H /= 2; W = W / 2 | 0;
  convPool(B.x2, c[1], H, W, L.b3, B.tmp, B.x3, 2, 1); H /= 2;
  const T = W, f = B.f;
  convMaxH(B.x3, c[2], H, W, L.b4, B.tmp, f);
  const s = conv1d(f, c[3], T, L.seq, 3, true), o = conv1d(s, c[3], T, L.out, 1, false);
  return { o, T };
}

export function readCell(L, crop) { // -> {text, conf, cands, lp, T}
  const { o, T } = netForward(L, crop);
  return decodeLogits(o, T, crop.w);
}

const CHARS = "0123456789,.-XSML"; // clase k (1..) = CHARS[k-1]; la 0 es el blanco de CTC. XSML: solo el modelo de tallas
const TALLAS = ["", "XS", "S", "M", "L", "XL", "XXL", "XXXL", ...Array.from({ length: 59 }, (_, i) => String(i + 2))];

// Modelo de tallas: se elige la más probable entre las tallas que existen (no cualquier combinación de caracteres).
export function decodeTalla(o, T) {
  const K = o.length / T, lp = new Float32Array(T * K);
  for (let t = 0; t < T; t++) {
    let mx = -Infinity; for (let k = 0; k < K; k++) mx = Math.max(mx, o[k * T + t]);
    let z = 0; for (let k = 0; k < K; k++) z += Math.exp(o[k * T + t] - mx);
    for (let k = 0; k < K; k++) lp[t * K + k] = o[k * T + t] - mx - Math.log(z);
  }
  const sc = TALLAS.map((text) => ({ text, nll: ctcOne({ lp, T }, text) })).sort((a, b) => a.nll - b.nll), best = sc[0].nll;
  const conf = 1 / sc.reduce((s, c) => s + Math.exp(best - c.nll), 0);
  return { text: sc[0].text, conf, cands: sc.slice(0, 8).map((c) => ({ text: c.text, cost: c.nll - best })), lp, T, talla: true };
}

// Un recorte con el modelo que le toca. `main` y `sizes` son funciones crop -> {o, T}. Sin modelo de tallas, el recorte
// del encabezado (64 px) se reduce a 32 y lo lee el modelo principal.
export function decodeCrop(c, main, sizes) {
  if (c.talla && sizes) { const { o, T } = sizes(c); return decodeTalla(o, T); }
  if (c.talla) c = normCrop(Uint8ClampedArray.from({ length: 32 * 32 }, (_, i) => { const j = (i / 32 | 0) * 64 + (i % 32) * 2; return (c.raw[j] + c.raw[j + 1]) / 2; }), 32);
  const { o, T } = main(c);
  return decodeLogits(o, T, c.w);
}

// decimals: permite coma, punto y menos (solo modelos que los aprendieron). Sin él, nunca aparecen.
export function decodeLogits(o, T, w, decimals) {
  const K = decimals ? o.length / T : 11;
  // CTC voraz + confianza = mínima prob. de los pasos elegidos.
  // Candidatos: se cambian a su 2ª clase los pasos más dudosos (hasta 4 -> 16 caminos).
  const k1 = new Int8Array(T), k2 = new Int8Array(T), l1 = new Float32Array(T), l2 = new Float32Array(T);
  let conf = 1;
  for (let t = 0; t < T; t++) {
    let a = 0, b = -1, mx = -Infinity;
    for (let k = 0; k < K; k++) if (o[k * T + t] > mx) { mx = o[k * T + t]; a = k; }
    let sum = 0;
    for (let k = 0; k < K; k++) sum += Math.exp(o[k * T + t] - mx);
    for (let k = 0; k < K; k++) if (k !== a && (b < 0 || o[k * T + t] > o[b * T + t])) b = k;
    k1[t] = a; k2[t] = b; l1[t] = -Math.log(sum); l2[t] = o[b * T + t] - mx - Math.log(sum);
    conf = Math.min(conf, 1 / sum);
  }
  const decode = (path) => { let s = "", prev = 0; for (const k of path) { if (k !== prev && k !== 0) s += CHARS[k - 1]; prev = k; } return s; };
  const doubt = [...Array(T).keys()].filter((t) => l2[t] - l1[t] > -8).sort((p, q) => (l2[q] - l1[q]) - (l2[p] - l1[p])).slice(0, w > 40 ? 6 : 4);
  const base = l1.reduce((s, v) => s + v, 0), seen = new Map();
  for (let m = 0; m < 1 << doubt.length; m++) {
    const path = Array.from(k1); let sc = base;
    doubt.forEach((t, i) => { if (m >> i & 1) { path[t] = k2[t]; sc += l2[t] - l1[t]; } });
    const txt = decode(path);
    if (!seen.has(txt) || seen.get(txt) < sc) seen.set(txt, sc);
  }
  const lp = new Float32Array(T * K);
  for (let t = 0; t < T; t++) {
    let mx = -Infinity; for (let k = 0; k < K; k++) mx = Math.max(mx, o[k * T + t]);
    let z = 0; for (let k = 0; k < K; k++) z += Math.exp(o[k * T + t] - mx);
    for (let k = 0; k < K; k++) lp[t * K + k] = o[k * T + t] - mx - Math.log(z);
  }
  const text = decode(k1), best = seen.get(text);
  const cands = [...seen].map(([t, sc]) => ({ text: t, cost: best - sc })).sort((p, q) => p.cost - q.cost).slice(0, 8);
  return { text, conf, cands, lp, T };
}

// ---------- motor WASM SIMD (wasm/src/lib.rs) ----------
const SIMD_PROBE = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11);
// Mismo cálculo que netForward, varias veces más rápido. Devuelve null sin SIMD (o si falla): se usa el motor JS.
export async function loadWasm(L) {
  try {
    if (!WebAssembly.validate(SIMD_PROBE)) return null;
    const { instance } = await WebAssembly.instantiate(Uint8Array.from(atob(wasmB64), (ch) => ch.charCodeAt(0)));
    const { memory, alloc, set_layer, forward } = instance.exports;
    const put = (a) => { const p = alloc(a.length * 4); new Float32Array(memory.buffer, p, a.length).set(a); return p; };
    ["b1", "b2", "b3", "b4", "seq", "out"].forEach((k, i) => { const l = L[k]; set_layer(i, put(l.w), put(l.b), l.shape[0], l.shape[1], l.shape[2]); });
    const bufs = new Map(), C = L.out.shape[0]; // ancho -> punteros de entrada y salida; C = nº de clases
    return ({ x, w }) => {
      const T = w >> 2;
      let B = bufs.get(w);
      if (!B) bufs.set(w, (B = { x: alloc(32 * w * 4), o: alloc(C * T * 4) }));
      new Float32Array(memory.buffer, B.x, 32 * w).set(x);
      forward(B.x, w, B.o);
      return { o: new Float32Array(memory.buffer, B.o, C * T).slice(), T };
    };
  } catch {
    return null;
  }
}

// -log P(texto | celda) con el algoritmo forward de CTC (exacto, suma sobre todos los alineamientos).
export function ctcNLL(cell, text) {
  return ctcOne(cell, text) + (cell.alt ? ctcOne(cell.alt, text) : 0);
}
function ctcOne({ lp, T }, text) {
  if (!lp) return text === "" ? 0 : Infinity;
  const K = lp.length / T, lab = [0];
  for (const ch of text) { const k = CHARS.indexOf(ch) + 1; if (k < 1 || k >= K) return Infinity; lab.push(k, 0); }
  const S = lab.length, NEG = -Infinity, lse = (a, b) => (a === NEG ? b : b === NEG ? a : Math.max(a, b) + Math.log1p(Math.exp(-Math.abs(a - b))));
  let al = new Float64Array(S).fill(NEG);
  al[0] = lp[lab[0]]; if (S > 1) al[1] = lp[lab[1]];
  for (let t = 1; t < T; t++) {
    const nx = new Float64Array(S).fill(NEG);
    for (let i = 0; i < S; i++) {
      let v = al[i];
      if (i > 0) v = lse(v, al[i - 1]);
      if (i > 1 && lab[i] !== 0 && lab[i] !== lab[i - 2]) v = lse(v, al[i - 2]);
      nx[i] = v === NEG ? NEG : v + lp[t * K + lab[i]];
    }
    al = nx;
  }
  const end = S > 1 ? lse(al[S - 1], al[S - 2]) : al[S - 1];
  return -end;
}

// ---------- hoja completa ----------
// Reglas de la hoja usadas para corregir lecturas dudosas (se elige la combinación de candidatos
// de menor costo que las cumple):
//  - tallas: números pares estrictamente crecientes;
//  - cantidades: suma por caja = TOTAL de la caja, suma por talla = TOTAL de la talla, suma = total general;
//  - LPN: correlativo (caja i = LPN de la caja 1 + i - 1) cuando ese valor está entre los candidatos.
const num = (t) => (t === "" ? 0 : +t);

export const STD_HEADERS = ["", "", "6", "8", "10", "12", "14", "16", "38", "40", "42", "44", "46", "48"];
// Celda sin tinta en su interior (sin líneas de la rejilla) -> vacía sin pasar por la red.
// Conservador: basta un trazo corto de ~4 píxeles oscuros para leerla. n = píxeles de tinta vistos (n ≥ 1 en una
// celda saltada la deja en «revisar»).
export function isBlank({ raw, w, talla }) {
  const H = 32, wide = w > 32 && !talla, x0 = Math.round(w * (wide ? 0.08 : 0.25)), x1 = Math.round(w * (wide ? 0.92 : 0.75));
  const hist = new Uint16Array(256); for (let i = 0; i < raw.length; i++) hist[raw[i]]++;
  let bg = 0; for (let acc = hist[0], k = Math.floor(raw.length * 0.8); acc <= k; ) acc += hist[++bg]; // percentil 80 (igual que ordenar)
  const th = bg - 35; // 35 y no más: en fotos oscuras la tinta apenas se separa del papel
  // Líneas de la rejilla: filas/columnas oscuras en más del 80 % de la celda (verticales solo cerca de los bordes; ±1 px).
  const lineR = new Uint8Array(H), lineC = new Uint8Array(w);
  for (let y = 0; y < H; y++) { let d = 0; for (let x = 0; x < w; x++) d += raw[y * w + x] < th; if (d > w * 0.8) lineR[Math.max(0, y - 1)] = lineR[y] = lineR[Math.min(H - 1, y + 1)] = 1; }
  for (let x = 0; x < w; x++) { if (x > w * 0.3 && x < w * 0.7) continue; let d = 0; for (let y = 0; y < H; y++) d += raw[y * w + x] < th; if (d > H * 0.8) lineC[Math.max(0, x - 1)] = lineC[x] = lineC[Math.min(w - 1, x + 1)] = 1; }
  let n = 0;
  for (let y = 9; y < 23; y++) if (!lineR[y]) for (let x = x0; x < x1; x++) if (!lineC[x] && raw[y * w + x] < th) n++;
  // Una celda real siempre muestra algo de su rejilla (una fila o columna mayormente oscura). Si no, no se está
  // viendo: flash, rejilla corrida o algo encima (esquina doblada). Medio recorte basta: la línea puede venir inclinada.
  let linea = false;
  for (let y = 0; y < H && !linea; y++) { let d = 0; for (let x = 0; x < w; x++) d += raw[y * w + x] < th; linea = d > w * 0.5; }
  for (let x = 0; x < w && !linea; x++) { let d = 0; for (let y = 0; y < H; y++) d += raw[y * w + x] < th; linea = d > H * 0.5; }
  return { blank: n < 4, n, sinRejilla: !linea };
}

// Filas cuyo número impreso en «Nro.Caja» está encerrado en círculo (tinta alrededor del número, no sobre él).
export function circledRows(rect, G) {
  const W = rect.w, x0 = 0.358 * RW, x1 = 0.447 * RW, cx = (x0 + x1) / 2, out = [];
  for (let r = 1; r <= 12; r++) {
    const y0 = G.ys[r - 1], y1 = G.ys[r], cy = (y0 + y1) / 2;
    let n = 0;
    for (let y = Math.round(y0 + 5); y < y1 - 5; y++) for (let x = Math.round(x0 + 8); x < x1 - 8; x++) {
      if (Math.abs(x - cx) < 20 && Math.abs(y - cy) < 17) continue; // número impreso
      if (rect.g[(y + MT) * W + x + MX] < 110) n++;
    }
    out.push(n);
  }
  // Mayor k tal que las k primeras filas tengan claramente más tinta que el resto (≥ 1,8× el máximo del resto).
  const med = (v) => { if (!v.length) return 0; const t = [...v].sort((p, q) => p - q); return t[t.length >> 1]; };
  // Se elige el corte con mayor contraste (mín. de las primeras / máx. del resto); los círculos son opcionales.
  let k = 0, bestRatio = 1.8;
  for (let i = 1; i <= 12; i++) {
    const lo = Math.min(...out.slice(0, i)), hi = Math.max(0, ...out.slice(i)), ratio = lo / Math.max(hi, 1);
    if (lo >= 60 && ratio >= bestRatio) { bestRatio = ratio; k = i; }
  }
  return Array.from({ length: k }, (_, i) => i + 1);
}

// Paso 1: enderezar, ubicar la rejilla y recortar todas las celdas (barato). Las que no tienen tinta no pasan por la red.
// loc (opcional, de findSheetsLoc en locator.js): rejilla y ocupación del localizador por IA en vez de snapGrid/isBlank.
export function prepareSheet(gray, corners, loc) {
  const t0 = performance.now(), rect = loc?.rect || rectify(gray, corners);
  const t1 = performance.now(), G = loc ? loc.G : snapGrid(rect), items = [];
  const t2 = performance.now();
  const keys = [[-1, "orden"]];
  for (let c = 0; c < 14; c++) keys.push([0, c]); // fila de tallas
  for (let r = 1; r <= 12; r++) { for (let c = 0; c < 14; c++) keys.push([r, c]); keys.push([r, "total"], [r, "lpn"]); }
  for (let c = 0; c < 14; c++) keys.push([13, c]);
  keys.push([13, "total"], [13, "cajas"]);
  for (const [row, col] of keys) {
    const c = crop(rect, row, col, G), k = `${row}:${col}`;
    if (loc && k in loc.occ) items.push({ row, col, crop: c, skipped: !loc.occ[k] });
    else { const { blank, n, sinRejilla } = isBlank(c); items.push({ row, col, crop: c, skipped: blank, inkPx: n, sinRejilla }); }
  }
  return { rect, G, items, loc, ms: { rectify: t1 - t0, grid: t2 - t1, crops: performance.now() - t2 } };
}

// 2ª lectura (otro encuadre) para números largos y celdas de baja confianza: se combinan las dos
// verosimilitudes CTC y se elige el texto más probable en ambas.
const needsSecond = (it, r) => r && (it.crop.w > 40 || r.conf < 0.85);
export function merge(r1, r2) {
  const r = { ...r1, alt: r2 };
  const texts = new Set([...r1.cands, ...r2.cands].map((c) => c.text));
  const sc = [...texts].map((t) => ({ text: t, nll: ctcNLL(r, t) })).sort((a, b) => a.nll - b.nll);
  r.text = sc[0].text;
  r.cands = sc.slice(0, 8).map((c) => ({ text: c.text, cost: c.nll - sc[0].nll }));
  return r;
}

export function readSheet(L, gray, corners, loc, Ls) { // Ls: modelo de tallas (opcional)
  const prep = prepareSheet(gray, corners, loc), G = prep.G;
  const leer = (c) => decodeCrop(c, (x) => netForward(L, x), Ls && ((x) => netForward(Ls, x)));
  return finishSheet(prep, prep.items.map((it) => {
    if (it.skipped) return null;
    const r = leer(it.crop);
    return needsSecond(it, r) ? merge(r, leer(crop(prep.rect, it.row, it.col, G, 1))) : r;
  }), L.conf);
}

export function readSheetParallel(pool, gray, corners, loc) { return readPrepared(pool, prepareSheet(gray, corners, loc)); }

// Igual, con la hoja ya preparada (p. ej. por pool.prepare, fuera del hilo principal).
export async function readPrepared(pool, prep) {
  const todo = prep.items.filter((it) => !it.skipped);
  let t = performance.now();
  const res = await pool.infer(todo.map((it) => it.crop)), byItem = new Map(todo.map((it, i) => [it, res[i]]));
  prep.ms.pass1 = performance.now() - t; t = performance.now();
  const again = todo.filter((it) => needsSecond(it, byItem.get(it)));
  if (again.length) {
    const res2 = await pool.infer(again.map((it) => crop(prep.rect, it.row, it.col, prep.G, 1)));
    again.forEach((it, i) => byItem.set(it, merge(byItem.get(it), res2[i])));
  }
  prep.ms.pass2 = performance.now() - t;
  return finishSheet(prep, prep.items.map((it) => byItem.get(it) || null), pool.conf);
}

// Alrededor de una tabla bien ubicada hay margen de papel. Si la detección tomó el borde de la hoja (u otra cosa),
// justo afuera queda la mesa. -> fracción de papel del peor de los cuatro lados (0..1).
function margenPapel(rect) {
  const at = (x, y) => rect.g[Math.round(y) * rect.w + Math.round(x)], dentro = [];
  for (let y = 20; y < RH; y += 17) for (let x = 20; x < RW; x += 23) dentro.push(at(MX + x, MT + y));
  const th = 0.65 * dentro.sort((a, b) => a - b)[Math.floor(dentro.length * 0.7)]; // 65 % del brillo del papel
  const lados = [(i, d) => [MX - d, MT + i * RH], (i, d) => [MX + RW + d, MT + i * RH], (i, d) => [MX + i * RW, MT + RH + d - 8], (i, d) => [MX + i * RW, MT - d]];
  return Math.min(...lados.map((p) => {
    let ok = 0, n = 0;
    for (let i = 0.03; i < 0.97; i += 0.01) for (const d of [20, 30, 40]) { n++; ok += at(...p(i, d)) > th; }
    return ok / n;
  }));
}

// Paso 3: reglas de la hoja sobre las lecturas.
// Umbrales de confianza (calibrados con tools/calib.mjs, ver LECTOR-API.md): conf = mínima probabilidad de los pasos CTC;
// margen = costo (nats) de la 2ª mejor lectura (mayor = más segura). "ok" exige ambos; por debajo de dudosa = "dudosa".
// "ok" se calibra por grupo: cantidades (qty), totales de caja (total) y números anchos (wide: LPN, cajas, orden).
export const CONF = { qty: { ok: 0.9, margen: 6 }, total: { ok: 0.5, margen: 2 }, wide: { ok: 0.995, margen: 0 }, dudosa: 0.6, margenDudosa: 1 };
const grpOf = (col) => (typeof col === "number" ? "qty" : col === "total" ? "total" : "wide");
export const nivelOf = (c, conf = CONF) => { // conf: umbrales propios del modelo
  if (c.skipped && c.sinRejilla) return { margen: null, nivel: "revisar", revisar: 1, motivo: "celda no visible" };
  // Tinta a la vista y nada leído: no se puede dar por vacía. Saltada: basta un píxel. Leída como vacía por la red:
  // desde 30 (bajo eso casi siempre es ruido o un resto de línea).
  if (c.skipped ? c.inkPx >= 1 : c.text === "" && c.inkPx >= 30) return { margen: null, nivel: "revisar", revisar: 1, motivo: "posible tinta" };
  const margen = c.cands?.[1]?.cost ?? Infinity;
  if (c.talla) return margen >= 4 ? { margen, nivel: "ok", revisar: 0, motivo: "" } : { margen, nivel: "revisar", revisar: 1, motivo: "confianza baja" }; // ≥ 4: 99 % de acierto (medido)
  const th = conf[grpOf(c.col)];
  const nivel = c.skipped || (c.conf >= th.ok && margen >= th.margen) ? "ok" : c.conf < conf.dudosa || margen < conf.margenDudosa ? "dudosa" : "revisar";
  return { margen: Number.isFinite(margen) ? margen : null, nivel, revisar: nivel === "ok" ? 0 : 1, motivo: nivel === "ok" ? "" : nivel === "dudosa" ? "lectura dudosa" : "confianza baja" };
};
export function finishSheet({ rect, G, items, loc, ms }, results, conf) {
  const t0 = performance.now(), cells = [], map = new Map();
  items.forEach((it, i) => map.set(`${it.row}:${it.col}`, { it, r: results[i] }));
  const read = (row, col) => {
    const { it, r } = map.get(`${row}:${col}`);
    const cell = { row, col, ...(r || { text: "", conf: 1, cands: [{ text: "", cost: 0 }], skipped: true, sinRejilla: it.sinRejilla }), inkPx: it.inkPx, crop: it.crop };
    cells.push(cell); return cell;
  };
  const orden = read(-1, "orden");
  // Cajas = filas con cantidades o total (el LPN es opcional: solo se anota al reutilizar uno).
  const qAll = [], tAll = [];
  for (let r = 1; r <= 12; r++) { qAll.push(Array.from({ length: 14 }, (_, c) => read(r, c))); tAll.push(read(r, "total")); }
  // Número de cajas: 1) números encerrados en círculo en «Nro.Caja»; 2) total CAJAS si todas sus filas tienen datos;
  // 3) última fila con datos.
  const hasData = (r) => !!(tAll[r - 1].text || qAll[r - 1].some((c) => c.text));
  const circled = loc ? loc.circled : circledRows(rect, G);
  const cajasCell = read(13, "cajas"), kC = num(cajasCell.text);
  let nBoxes = 0;
  for (let r = 1; r <= 12; r++) if (hasData(r)) nBoxes = r;
  // Los círculos nunca agregan cajas más allá de la última fila con datos (en algunas fotos la tinta de los
  // números impresos parece círculo y daría cajas vacías).
  if (circled.length && circled.every((r, i) => r === i + 1)) nBoxes = Math.min(circled.length, nBoxes);
  else if (kC >= 1 && kC <= 12 && kC < nBoxes && Array.from({ length: kC }, (_, i) => hasData(i + 1)).every(Boolean)) nBoxes = kC;
  if (loc?.nBoxes != null) nBoxes = loc.nBoxes; // localizador: última fila ocupada o con número encerrado
  const q = qAll.slice(0, nBoxes), rowT = tAll.slice(0, nBoxes), q0 = (c) => q.some((r) => r[c].text); // ¿la columna tiene cantidades?
  const lpns = Array.from({ length: nBoxes }, (_, i) => read(i + 1, "lpn"));
  const colT = Array.from({ length: 14 }, (_, c) => read(13, c)), grand = read(13, "total"), cajas = cajasCell;
  // Tallas: se leen del encabezado. Si la lectura no es segura se deja la talla habitual (STD_HEADERS) y se marca
  // para revisar; una columna con cantidades nunca se queda sin talla por una lectura dudosa.
  const tallaCells = Array.from({ length: 14 }, (_, c) => read(0, c)), tallaDudosa = [];
  const legible = (cell) => (/^(\d{1,2}|XS|S|M|X{0,3}L)$/.test(cell.text) ? cell.text : "");
  // Hoja con las tallas habituales: si casi todas las columnas coinciden, una que no coincide casi seguro está mal leída.
  const estandar = tallaCells.filter((cell, c) => STD_HEADERS[c] && legible(cell) === STD_HEADERS[c]).length >= 4;
  const headers = tallaCells.map((cell, c) => {
    const leida = legible(cell), std = STD_HEADERS[c];
    if (leida === std && leida) return std;
    // La talla habitual también es verosímil en esa celda (típico con tallas encerradas en círculo o escritas encima): sin alarma.
    if (std && cell.lp && ctcNLL(cell, std) - ctcNLL(cell, cell.text) < 6) return std;
    const conDatos = q0(c);
    if (!conDatos && (cell.skipped || (!std && !leida))) return ""; // columna vacía
    if (estandar && std && !cell.skipped) { tallaDudosa.push(cell); return std; }
    if (leida && nivelOf(cell, conf).nivel === "ok") return leida;
    tallaDudosa.push(cell);
    return std || leida;
  });
  // Valores = lectura pura del modelo (sin corrector): las correcciones las hace el usuario a mano.
  // Los totales escritos solo se comparan con los calculados para levantar alarmas.
  const vars = [], idx = new Map(), add = (cell) => { idx.set(cell, vars.length); vars.push(cell); return vars.length - 1; };
  const qi = q.map((row) => row.map((cell, c) => (headers[c] ? add(cell) : -1)));
  const ri = rowT.map(add), ci = colT.map((cell, c) => (headers[c] ? add(cell) : -1)), gi = add(grand);
  const V = (i) => vars[i].text;
  const lpnTxt = lpns.slice(0, nBoxes).map((c) => c.text);
  const boxes = [];
  for (let r = 0; r < nBoxes; r++) {
    const qty = {};
    qi[r].forEach((i, c) => { if (i >= 0 && V(i)) qty[c] = V(i); });
    boxes.push({ lpn: lpnTxt[r], qty, total: String(sum(Object.values(qty))), written: V(ri[r]) });
  }
  // Los totales se calculan desde las cantidades; los escritos en la hoja (opcionales) solo sirven para verificar.
  const onSheet = { col: {}, grand: V(gi), cajas: cajas.text };
  ci.forEach((i, c) => { if (i >= 0 && V(i)) onSheet.col[c] = V(i); });
  const totals = { col: {}, grand: String(boxes.reduce((t, b) => t + num(b.total), 0)), cajas: String(boxes.length), written: onSheet };
  for (let c = 0; c < 14; c++) if (headers[c]) { const s = boxes.reduce((t, b) => t + num(b.qty[c] || ""), 0); if (s) totals.col[c] = String(s); }
  // Un total escrito que no cuadra solo es alarma si el modelo no puede leer ahí el valor calculado:
  // si el valor calculado es casi tan verosímil como la lectura, fue un error al leer el total (falsa alarma).
  const RELEER = 6;
  const distintos = []; // totales cuya lectura no coincide con la suma, aunque el control termine en ok
  const check = (what, cell, writtenTxt, calc, kind, at) => {
    if (!writtenTxt) return;
    let ok = num(writtenTxt) === num(calc), reread = false;
    if (!ok) distintos.push(cell);
    if (!ok && cell?.lp) {
      const t = String(num(calc)), alt = [t, t.padStart(2, "0")];
      if (alt.some((x) => ctcNLL(cell, x) - ctcNLL(cell, cell.text) < RELEER)) { ok = true; reread = true; }
    }
    checks.push({ what, ok, kind, at, ...(reread ? { reread: writtenTxt } : {}) });
  };
  const checks = [];
  boxes.forEach((b, i) => check(`total caja ${i + 1}`, rowT[i], b.written, b.total, "row", i));
  for (let c = 0; c < 14; c++) if (headers[c] && (onSheet.col[c] || (totals.col[c] && !colT[c].skipped)))
    check(`total talla ${headers[c]}`, colT[c], onSheet.col[c] || "0", totals.col[c] || "0", "col", c);
  if (boxes.length) {
    check("gran total", grand, onSheet.grand, totals.grand);
    check("nº de cajas", cajas, onSheet.cajas, String(boxes.length));
  }
  // LPN casi correlativo: si difiere en UN dígito del siguiente al de la caja anterior, probablemente está mal leído
  // (un LPN reutilizado suele ser muy distinto y no se marca). Solo alarma; el valor no se cambia.
  for (let i = 1; i < boxes.length; i++) {
    const a = boxes[i - 1].lpn, b = boxes[i].lpn;
    if (!a || !b) continue;
    const exp = String(num(a) + 1);
    const diff = exp.length === b.length ? [...b].filter((ch, k) => ch !== exp[k]).length : 99;
    if (diff === 1) checks.push({ what: `LPN caja ${i + 1} (¿${exp}?)`, ok: false, kind: "lpn", at: i });
  }
  // Corroboración cruzada: un total de talla que falla mientras cuadran el gran total y los totales escritos de
  // todas las cajas con cantidad en esa talla (y viceversa) indica que lo mal leído es ese total, no las cantidades.
  const okOf = (kind, at) => checks.find((x) => x.kind === kind && x.at === at);
  const grandOk = checks.find((x) => x.what === "gran total")?.ok;
  if (grandOk) for (const x of checks) if (!x.ok && (x.kind === "col" || x.kind === "row")) {
    const others = x.kind === "col"
      ? boxes.map((b, i) => (b.qty[x.at] ? okOf("row", i) : true))
      : Object.keys(boxes[x.at].qty).map((c) => okOf("col", +c));
    if (others.length && others.every((o) => o === true || (o && o.ok && o !== x))) { x.ok = true; x.reread = "corroborado por los demás totales"; }
  }
  // Celdas con el valor finalmente elegido (para la vista de errores).
  for (const [cell, i] of idx) cell.final = V(i);
  // Confianza por valor (ver LECTOR-API.md): nivel "ok" | "revisar" | "dudosa" según conf y margen (umbrales CONF).
  const inScope = (c) => c.row === -1 || c.row === 13 || c.row <= nBoxes;
  for (const c of cells) { Object.assign(c, nivelOf(c, conf)); c.motivo = c.revisar ? [c.motivo] : []; }
  const flag = (cell, why) => { if (!cell || !inScope(cell)) return; cell.motivo.push(why); if (cell.nivel === "ok") cell.nivel = "revisar"; cell.revisar = 1; };
  // El control puede pasar por relectura o corroboración, pero el valor leído en ese total sigue sin ser confiable.
  for (const c of distintos) flag(c, "total distinto de la suma");
  // Las tallas se aceptan o marcan por la regla de arriba, no por el umbral de las cantidades.
  for (const c of tallaCells) Object.assign(c, { nivel: "ok", revisar: 0, motivo: [] });
  for (const c of tallaDudosa) flag(c, "talla dudosa");
  for (const x of checks) if (!x.ok) {
    const W = "totales no cuadran";
    if (x.kind === "row") { q[x.at].forEach((c) => flag(c, W)); flag(rowT[x.at], W); }
    else if (x.kind === "col") { q.forEach((r) => flag(r[x.at], W)); flag(colT[x.at], W); }
    else if (x.what === "gran total") flag(grand, W);
    else if (x.what === "nº de cajas") flag(cajas, W);
    else if (x.kind === "lpn") { flag(lpns[x.at], "LPN no correlativo"); flag(lpns[x.at - 1], "LPN no correlativo"); }
  }
  // Hoja dudosa: si falla el conjunto, ningún valor suelto es confiable. Señales: sin margen de papel alrededor, rejilla
  // mal ubicada (pocas líneas verticales encontradas), ninguna cantidad leída, 4 o más controles fallidos, o 3 o más cajas que no cuadran.
  // El gran total solo no basta (un dígito mal leído lo descuadra): ahí se marcan solo sus celdas.
  const dudosa = margenPapel(rect) < 0.7 || G.calidad < 0.9 || checks.filter((x) => !x.ok && x.kind !== "lpn").length >= 4 || !boxes.some((b) => Object.keys(b.qty).length) || checks.filter((x) => x.kind === "row" && !x.ok).length >= 3;
  if (dudosa) for (const c of cells) { c.motivo.push("hoja dudosa"); if (c.nivel === "ok") c.nivel = "revisar"; c.revisar = 1; }
  const scoped = cells.filter((c) => inScope(c) && !(c.skipped && !c.revisar));
  const aRevisar = scoped.filter((c) => c.revisar).map((c) => ({ fila: c.row, col: c.col, texto: c.text, conf: c.conf, nivel: c.nivel, motivo: c.motivo.join(" · ") }));
  const val = (c) => ({ valor: c.text, conf: c.conf, margen: c.margen, nivel: c.nivel, revisar: c.revisar });
  const valores = {
    orden: val(orden),
    headers: Object.fromEntries(tallaCells.map((c, i) => [i, c]).filter(([i]) => headers[i]).map(([i, c]) => [i, val(c)])),
    boxes: boxes.map((b, i) => ({ lpn: val(lpns[i]), total: val(rowT[i]), qty: Object.fromEntries(Object.keys(b.qty).map((c) => [c, val(q[i][c])])) })),
    totals: { col: Object.fromEntries(colT.map((c, i) => [i, c]).filter(([i, c]) => headers[i] && c.text).map(([i, c]) => [i, val(c)])), grand: val(grand), cajas: val(cajas) },
  };
  const resumen = { revisar: aRevisar.length, total: cells.filter((c) => inScope(c) && !c.skipped).length };
  return { calidad: G.calidad ?? null, hojaDudosa: dudosa, orden: orden.text, headers, boxes, totals, checks, cells, rect, G, circled, nBoxes, valores, aRevisar, resumen, blank: items.filter((it) => it.skipped).map((it) => `${it.row}:${it.col}`), ms: { ...ms, finish: performance.now() - t0 } };
}
const sum = (arr) => arr.reduce((t, v) => t + num(v), 0);
