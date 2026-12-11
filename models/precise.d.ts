import type { Model } from "../index.js";
/** Most accurate reader, especially on long numbers (about 450k parameters, same size and CPU cost as 'large'). Marks somewhat more values for review than 'large' (about 31% vs 26% on clean photos). Best choice for readNumber(). */
declare const model: Model;
export default model;
