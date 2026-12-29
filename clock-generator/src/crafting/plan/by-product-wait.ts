import { listed } from "../../config/feasibility-errors";
import { itemRefOf } from "../../data/item-ref";
import { textWords } from "../names/entity-name";

/** The form of `refusal` in clock-generator-core/crates/core/src/execution/by_product_wait.rs, and in planning/by_product_short.rs there */
const WAIT = "by_product_wait: ", SHORT = "by_product_short: ";

const item = (it: unknown) => textWords().item(itemRefOf(it, "by_product_wait"));
const nameOf = (id: string) => id.replace(":", " ");
/** A rate a second, with three digits that count */
const rate = (value: number) => String(Number(value.toPrecision(3)));

/** The engine's refusal of a build in which a machine gets no, or too little, by-product of a machine that is full of its main product, in words for the user */
export function byProductWaitError(refused: string): Error | undefined {
    if (refused.startsWith(SHORT)) {
        const it = JSON.parse(refused.slice(SHORT.length)) as { machines: string[]; item: unknown; needed: number; maker: string; makes: number; main: unknown; taken: number };
        const [maker, users] = [nameOf(it.maker), listed(it.machines.map(id => id.split(":")[1]))];
        return new Error(`${it.machines.length > 1 ? `Machines ${users} need` : `Machine ${users} needs`} ${rate(it.needed)} ${item(it.item)} a second, but ${maker} makes only `
            + `${rate(it.makes)}: it stops when it is full of ${item(it.main)}, and only ${rate(it.taken)} ${item(it.main)} a second are taken away. Take more ${item(it.main)} away from ${maker}.`);
    }
    if (!refused.startsWith(WAIT)) return undefined;
    const { machine, missing, maker, main } = JSON.parse(refused.slice(WAIT.length)) as { machine: string; missing: unknown; maker: string; main: unknown };
    return new Error(`M${nameOf(machine).slice(1)} waits for ${item(missing)}, which ${nameOf(maker)} makes only as a by-product, and ${nameOf(maker)} is full of `
        + `${item(main)} before it makes enough. The clock generator cannot clock that yet.`);
}
