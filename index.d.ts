export type Source = File | Blob | string | HTMLImageElement | HTMLCanvasElement | ImageBitmap | ImageData;
export type Nivel = "ok" | "revisar" | "dudosa";
export interface Cell { text: string; conf: number; margen?: number; nivel: Nivel; revisar: 0 | 1; }
export interface Box { lpn: string; total: string; qty: Record<string, string>; }
export interface Sheet {
  orden: string; boxes: Box[]; totals: unknown; checks: Array<{ what: string; ok: boolean }>;
  aRevisar: Array<{ row: number; col: number | string; text: string; conf: number; motivo: string }>;
  resumen: { revisar: number; total: number };
  [k: string]: unknown;
}
export interface Reader { read(source: Source, opts?: { corners?: number[][]; located?: unknown }): Promise<Sheet>; decode(source: Source): Promise<unknown>; dispose(): void; }
export function createReader(opts?: { workers?: number }): Reader;
export function readSheet(source: Source, opts?: { corners?: number[][] }): Promise<Sheet>;
export function decode(source: Source): Promise<unknown>;
export const CONF: { ok: number; margen: number; dudosa: number; margenDudosa: number };
