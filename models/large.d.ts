import type { Model } from "../index.js";
/** Bigger model (about 450k parameters, twice the size of 'accurate'). Marks far fewer values for review (about 26% vs 35% on clean photos) at roughly twice the CPU cost. On badly framed photos it can miss a few filled cells. */
declare const model: Model;
export default model;
