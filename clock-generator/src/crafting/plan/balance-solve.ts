/** The machine rows of the balance (balance.ts), solved in exact fractions */
import assert from "../../common/assert";
import Fraction, { fraction } from "../../data-types/fraction";
import { strongComponents } from "../../common/strong-components";

/** The named check of a singular loop: its machines use up everything they make */
export const loopUsesAll = (machine: string): string =>
    `Machine ${machine} is in a loop of machines that uses up everything it makes, so no amount of crafting meets the target.`;

/**
 * The strongly connected parts of the machine rows (Tarjan), each part after every part it is asked by: a machine
 * depends on the machines that ask of it (`asks.get(consumer).get(machine)`), so the consumers are solved first
 */
function partsOf(machines: readonly string[], asks: ReadonlyMap<string, ReadonlyMap<string, Fraction>>): string[][] {
    // the machines that ask of each machine
    const askers = new Map<string, string[]>(machines.map(it => [it, []]));
    for (const consumer of machines) {
        for (const [machine, amount] of asks.get(consumer)!) {
            if (amount.toDecimal() !== 0 && askers.has(machine)) askers.get(machine)!.push(consumer);
        }
    }
    // Keep consumers first across parts, and the original machine rows in their given order within each part.
    const part_of = new Map<string, string[]>();
    const parts = strongComponents(machines, askers).map(component => {
        const part: string[] = [];
        for (const machine of component) part_of.set(machine, part);
        return part;
    });
    for (const machine of machines) part_of.get(machine)!.push(machine);
    return parts;
}

/**
 * Solves `made = asked directly + what the machines that take from it ask of it` for every machine: part by part, the
 * consumers first, a loop as its own sub-system by Gaussian elimination on exact fractions
 */
export function solveMade(machines: readonly string[], direct: ReadonlyMap<string, Fraction>, asks: ReadonlyMap<string, ReadonlyMap<string, Fraction>>): Map<string, Fraction> {
    const made = new Map<string, Fraction>();
    const isZero = (value: Fraction) => value.toDecimal() === 0;
    for (const part of partsOf(machines, asks)) {
        const inside = new Set(part);
        const n = part.length;
        // row i: made[i] - sum over j in the part of (what an item of j asks of i) * made[j]
        //      = asked directly of i + sum over j solved before of (what an item of j asks of i) * made[j]
        const rows: Fraction[][] = part.map((row_id, i) => {
            let rhs = direct.get(row_id) ?? fraction(0);
            for (const [consumer, solved] of made) {
                if (!inside.has(consumer)) {
                    const amount = asks.get(consumer)!.get(row_id);
                    if (amount !== undefined) rhs = rhs.add(amount.multiply(solved));
                }
            }
            return [...part.map((column_id, j) => fraction(i === j ? 1 : 0).subtract(asks.get(column_id)!.get(row_id) ?? fraction(0))), rhs];
        });
        for (let column = 0; column < n; column++) {
            const pivot = rows.findIndex((row, at) => at >= column && !isZero(row[column]));
            assert(pivot !== -1, loopUsesAll(part[column]));
            [rows[column], rows[pivot]] = [rows[pivot], rows[column]];
            const pivot_row = rows[column].map(value => value.divide(rows[column][column]));
            rows[column] = pivot_row;
            for (let at = 0; at < n; at++) {
                if (at !== column && !isZero(rows[at][column])) {
                    const factor = rows[at][column];
                    rows[at] = rows[at].map((value, k) => value.subtract(pivot_row[k].multiply(factor)));
                }
            }
        }
        part.forEach((id, i) => made.set(id, rows[i][n]));
    }
    return made;
}
