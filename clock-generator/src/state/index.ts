export * from "./entity-status";
export * from "./status-category";
export * from "./factorio-state-names";

import type { ItemRef } from "../data/item-ref";

export interface InserterHandContents {
    item: ItemRef;
    quantity: number;
}
