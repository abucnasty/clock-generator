import type { Logger } from "../../src/common/logger";
import type { Config } from "../../src/config";
import { withoutOutsideSupply } from "../../src/config/outside-supply";
import type { OpenRange } from "../../src/data-types";
import { copiesRequestOf } from "../../src/crafting/plan/run-backend";
import { copyNumberOf } from "../../src/crafting/sequence/build-copies";
import { copiesSpanSeamInput, type SharedLaneLayout } from "../../src/crafting/shared-lane-model";
import { recordedCoreRun } from "./core-backend";

type Column = { stock: { machine: string; item: string } } | { progress: string } | { bonus: string } | { hand: string };
type Lane = { stacks: [number, number][]; feeders: number[] };
type Row = [number[], Lane | null];
interface Trace {
    start: { phase: "after_run"; settle: number; clock_place?: number } | { phase: "after_inserters"; first_tick: number };
    rows: number;
    lane?: { index: number; first_row: number; last_row: number };
    supply?: { item: string; cut_after_row: number; restore_after_row: number };
}

/** Columns in the order requested from the ordinary nine-copy world. */
const columns = new Map<string, Column>();
for (let copy = 0; copy < 9; copy++) {
    const n = copy + 1;
    const machine = `machine:${copyNumberOf(copy, 1)}`;
    columns.set(`cu_${n}`, { stock: { machine, item: "copper-plate" } });
    columns.set(`gear_${n}`, { stock: { machine, item: "iron-gear-wheel" } });
    columns.set(`pack_${n}`, { stock: { machine, item: "automation-science-pack" } });
    columns.set(`progress_${n}`, { progress: machine });
    columns.set(`bonus_${n}`, { bonus: machine });
    columns.set(`taker_${n}`, { hand: `inserter:${copyNumberOf(copy, 1)}` });
    columns.set(`out_${n}`, { hand: `inserter:${copyNumberOf(copy, 2)}` });
}

export function recordedCopies(under: Config, windows: Map<string, OpenRange[]>, period: number, layout: SharedLaneLayout, logger: Logger,
    trace: Trace, names = [...columns.keys()]): { end_of_run: number; rows: Row[]; read(i: number): Map<string, number> } {
    const input = copiesSpanSeamInput(withoutOutsideSupply(under), windows, period, layout, 1, logger);
    const reads = names.map(name => {
        const col = columns.get(name);
        if (!col) throw new Error(`unknown recorded column ${name}`);
        return col;
    });
    const request = copiesRequestOf({ ...input, layout: { ...input.layout, trace: { ...trace, columns: reads } } }, { copies: true });
    const recorded = recordedCoreRun(request.text).copies.trace as { end_of_run: number; rows: Row[] };
    if (recorded.rows.length !== trace.rows) throw new Error(`native trace returned ${recorded.rows.length} of ${trace.rows} rows`);
    return { ...recorded, read: i => new Map(names.map((name, j) => [name, recorded.rows[i][0][j]])) };
}
