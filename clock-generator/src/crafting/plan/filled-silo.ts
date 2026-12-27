import { itemRefOf } from "../../data/item-ref";
import { capitalized, listedInText, textWords } from "../names/entity-name";

/** The form of `refusal` in clock-generator-core/crates/core/src/execution/filled_silo.rs */
const PREFIX = "silo_filled: ";

/** The engine's refusal of a build in which what fills a rocket silo keeps out the item that a machine waits for, in words for the user */
export function filledSiloError(refused: string): Error | undefined {
    if (!refused.startsWith(PREFIX)) return undefined;
    const { silo, items, machine, missing } = JSON.parse(refused.slice(PREFIX.length)) as { silo: string; items: unknown[]; machine: string; missing: unknown };
    const { item } = textWords(), numberOf = (id: string) => id.slice(id.indexOf(":") + 1);
    return new Error(`${capitalized(listedInText(items.map(it => item(itemRefOf(it, "silo_filled")))))} ${items.length === 1 ? "fills" : "fill"} rocket silo ${numberOf(silo)}, `
        + `so machine ${numberOf(machine)} gets no ${item(itemRefOf(missing, "silo_filled"))}. Use one rocket silo for each item.`);
}
