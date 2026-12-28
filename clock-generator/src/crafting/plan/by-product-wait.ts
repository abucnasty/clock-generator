import { itemRefOf } from "../../data/item-ref";
import { textWords } from "../names/entity-name";

/** The form of `refusal` in clock-generator-core/crates/core/src/execution/by_product_wait.rs */
const PREFIX = "by_product_wait: ";

/** The engine's refusal of a build in which a machine waits for a by-product of a machine that is full of its main product, in words for the user */
export function byProductWaitError(refused: string): Error | undefined {
    if (!refused.startsWith(PREFIX)) return undefined;
    const { machine, missing, maker, main } = JSON.parse(refused.slice(PREFIX.length)) as { machine: string; missing: unknown; maker: string; main: unknown };
    const item = (it: unknown) => textWords().item(itemRefOf(it, "by_product_wait")), nameOf = (id: string) => id.replace(":", " ");
    return new Error(`M${nameOf(machine).slice(1)} waits for ${item(missing)}, which ${nameOf(maker)} makes only as a by-product, and ${nameOf(maker)} is full of `
        + `${item(main)} before it makes enough. The clock generator cannot clock that yet.`);
}
