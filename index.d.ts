export type Source = File | Blob | string | HTMLImageElement | HTMLCanvasElement | ImageBitmap | ImageData;
export type Nivel = "ok" | "revisar" | "dudosa";
/** Columna: 0..13 = talla (índice en `headers`); "total", "lpn", "cajas" u "orden" para el resto. */
export type Col = number | "total" | "lpn" | "cajas" | "orden";
export interface Cell { row: number; col: Col; text: string; conf: number; margen: number | null; nivel: Nivel; revisar: 0 | 1; motivo: string[]; skipped?: boolean; }
/** Un valor leído con su confianza. */
export interface Value { valor: string; conf: number; margen: number | null; nivel: Nivel; revisar: 0 | 1; }
/** `qty` va indexado por columna de talla; `total` es la suma calculada y `written` el total escrito en la hoja. */
export interface Box { lpn: string; total: string; written: string; qty: Record<string, string>; }
export interface Totals { col: Record<string, string>; grand: string; cajas: string; }
export interface Check { what: string; ok: boolean; kind?: "row" | "col" | "lpn"; at?: number; reread?: string; }
export interface Sheet {
  orden: string;
  /** Tallas por columna, leídas del encabezado ("" = columna sin talla). Las dudosas salen en aRevisar con fila 0. */
  headers: string[];
  boxes: Box[];
  nBoxes: number;
  /** Calculados desde las cantidades; `written` = lo escrito en la hoja. */
  totals: Totals & { written: Totals };
  checks: Check[];
  valores: {
    orden: Value;
    /** Sizes read from the header row, by column. */
    headers: Record<string, Value>;
    boxes: Array<{ lpn: Value; total: Value; qty: Record<string, Value> }>;
    totals: { col: Record<string, Value>; grand: Value; cajas: Value };
  };
  /** Celdas que una persona debe revisar. `fila` -1 = orden, 13 = fila de totales. */
  aRevisar: Array<{ fila: number; col: Col; texto: string; conf: number; nivel: Nivel; motivo: string }>;
  resumen: { revisar: number; total: number };
  /** La hoja completa no es confiable (mal ubicada o totales que no cuadran): conviene repetir la foto. */
  hojaDudosa: boolean;
  cells: Cell[];
  [k: string]: unknown;
}
/** A sheet found in a photo: `corners` (TL, TR, BR, BL of the table) and `photo` size are in decoded-photo pixels. */
export interface LocatedSheet extends Sheet { corners: number[][]; photo: { width: number; height: number }; }
/** 4 esquinas de la celda: arriba-izquierda, arriba-derecha, abajo-derecha, abajo-izquierda, en px de la imagen. */
export type Quad = [number, number][];
export interface NumberRead { valor: string; conf: number; margen: number | null; nivel: Nivel; revisar: 0 | 1; }
export interface Reader { /** Reads every sheet in the photo, including rotated ones. */ readSheets(source: Source): Promise<LocatedSheet[]>; read(source: Source, opts?: { corners?: number[][]; located?: unknown }): Promise<Sheet>; readNumber(source: Source, quad: Quad, opts?: { width?: number; /** Allow ',', '.' and '-'. Needs a model that learned them. */ decimals?: boolean }): Promise<NumberRead>; decode(source: Source): Promise<unknown>; dispose(): void; }
/** idleMs: sin uso por este tiempo se liberan workers y modelo (por defecto 60000; 0 = nunca). */
export function createReader(opts?: {
  workers?: number;
  idleMs?: number;
  /** Model used by read(). Default: "@jul879n/ocr-lector/models/accurate". */
  sheetModel?: Model;
  /** Model used by readNumber(). Default: "@jul879n/ocr-lector/models/accurate". */
  numberModel?: Model;
}): Reader;
/** A cell-reading model. Import one from "@jul879n/ocr-lector/models/<name>". */
export interface Model {
  name: string;
  /** What the model is and what it is for. */
  description: string;
  sizeKB: number;
  /** Confidence thresholds calibrated for this model. */
  conf: typeof CONF;
  [layer: string]: unknown;
}
export function readSheet(source: Source, opts?: { corners?: number[][] }): Promise<Sheet>;
export function readSheets(source: Source): Promise<LocatedSheet[]>;
export function decode(source: Source): Promise<unknown>;
export function readNumber(source: Source, quad: Quad, opts?: { width?: number; decimals?: boolean }): Promise<NumberRead>;
export interface Umbral { ok: number; margen: number; }
export const CONF: { qty: Umbral; total: Umbral; wide: Umbral; dudosa: number; margenDudosa: number };
