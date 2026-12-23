import { expect, it } from "vitest";
import { itemRef, type ItemRef } from "../../data/item-ref";
import { checkTaktRecordedAllowance, checkTaktWitnessLedger } from "./takt-output-hands";

const item = itemRef("supercapacitor");
const output_ids = ["inserter:7", "inserter:11", "inserter:21", "inserter:24"];
const hands = [248, 236, 236, 248];

it("attributes a hand filled across two bins to its original opening and requires its continuation", () => {
    const cycle = [16, 8, 0, 0, 0, 0, 8, 8];
    const held = [...cycle, ...cycle, ...cycle];
    const held_item: (ItemRef | null)[] = held.map(amount => amount > 0 ? item : null);
    const hand = { inserter_id: output_ids[0], held, held_item, status: [], factorio_state: [] };
    const stock = { ticks: held.length, machines: [], inserters: [hand] };
    const span = { stage: "replay" as const, period: cycle.length, first_cycle: 1, cycles: 1,
        ledger: [{ inserter: hand.inserter_id, item, hands: 1, items: 16 }],
        openings: new Map([[hand.inserter_id, [6]]]), recording: { machine_stock: stock } };
    expect(() => checkTaktWitnessLedger(span)).not.toThrow();
    const wrong_item = [...held_item];
    wrong_item[16] = itemRef("iron-plate");
    expect(() => checkTaktWitnessLedger({ ...span, recording: { machine_stock: { ...stock,
        inserters: [{ ...hand, held_item: wrong_item }] } } })).toThrow("unexpected hand at tick 17");
    const partial = { ...hand, held: held.slice(0, 16), held_item: held_item.slice(0, 16) };
    expect(() => checkTaktWitnessLedger({ ...span, recording: { machine_stock: { ...stock, ticks: 16,
        inserters: [partial] } } })).toThrow("no complete recording");
});

function ledgerControl(declared: number[]) {
    const period = 1024;
    const roster = output_ids.map(inserter => ({ inserter, item }));
    const planner_ledger = Object.fromEntries(output_ids.map((id, index) =>
        [id, { hands: declared[index], items: 16 * declared[index] }]));
    return {
        stage: "replay" as const,
        period,
        first_cycle: 1,
        cycles: 1,
        roster,
        planner_ledger,
        target: [{ item, count: 15488 }],
        actual_output: 15488,
        recording: { machine_stock: {
            ticks: 3 * period,
            machines: [],
            inserters: roster.map(({ inserter }, arm) => {
                const held = Array.from({ length: 3 * period }, (_, index) =>
                    index % period < hands[arm] * 4 && index % 4 === 1 ? 16 : 0);
                return { inserter_id: inserter, held, held_item: held.map(amount => amount ? item : null),
                    status: [], factorio_state: [] };
            }),
        } },
    };
}

it.each([
    { name: "a reduced arm allowance", declared: [248, 235, 236, 248] },
    { name: "a one-hand swap between arms", declared: [249, 235, 236, 248] },
    { name: "a weighted hand swap", declared: [253, 231, 231, 253] },
])("refuses $name despite matching aggregate delivery", ({ declared }) => {
    const span = ledgerControl(declared);
    const ledger = span.roster.map(arm => ({ ...arm, ...span.planner_ledger[arm.inserter] }));
    const openings = new Map(output_ids.map((id, index) =>
        [id, Array.from({ length: hands[index] }, (_, slot) => 4 * slot + 1)]));
    expect(() => checkTaktRecordedAllowance(span)).not.toThrow();
    expect(() => checkTaktWitnessLedger({ ...span, ledger, openings })).toThrow();
});
