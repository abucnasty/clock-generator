import { itemRef as fixtureItem, type ItemRef } from '../../src/data/item-ref';
import type { Logger } from "../../src/common/logger";
import type { Config } from "../../src/config";
import { withoutOutsideSupply } from "../../src/config/outside-supply";
import type { OpenRange } from "../../src/data-types";
import { copiesRequestOf } from "../../src/crafting/plan/run-backend";
import { copyNumberOf } from "../../src/crafting/sequence/build-copies";
import { copiesSpanSeamInput } from "../../src/crafting/shared-lanes/shared-lane-model";
import { type SharedLaneLayout } from "../../src/crafting/shared-lanes/shared-lane-layout";
import { recordedCoreRun } from "./core-backend";

type Column = { stock: { machine: string; item: ItemRef } } | { progress: string } | { bonus: string } | { hand: string };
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
    columns.set(`cu_${n}`, { stock: { machine, item: fixtureItem('copper-plate') } });
    columns.set(`gear_${n}`, { stock: { machine, item: fixtureItem('iron-gear-wheel') } });
    columns.set(`pack_${n}`, { stock: { machine, item: fixtureItem('automation-science-pack') } });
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
    const request = copiesRequestOf({ ...input, layout: { ...input.layout, trace: { ...trace, columns: reads, ...(trace.supply && { supply: { ...trace.supply, item: fixtureItem(trace.supply.item) } }) } } }, { copies: true });
    const recorded = recordedCoreRun(request.text).copies.trace as { end_of_run: number; rows: Row[] };
    if (recorded.rows.length !== trace.rows) throw new Error(`native trace returned ${recorded.rows.length} of ${trace.rows} rows`);
    return { ...recorded, read: i => new Map(names.map((name, j) => [name, recorded.rows[i][0][j]])) };
}

/** Observe the original warm-up duration, hands and final lane state after an ordinary copies run. */
export function laneEndOf(config: Config, windows: Map<string, OpenRange[]>, period: number, layout: SharedLaneLayout,
    cycles: number, logger: Logger, full_warmup = false) {
    const input = copiesSpanSeamInput(config, windows, period, layout, cycles, logger);
    const request = copiesRequestOf({ ...input, layout: { ...input.layout, lane_observation: { full_warmup } } }, { copies: true });
    const answer = recordedCoreRun(request.text);
    return { warm_up_ticks: answer.loops.warm_up as number, last_tick: answer.copies.last_tick as number,
        lanes: answer.copies.lanes as { key: string[]; cuts: number[] | null; initial: number; supplied: number; items: number }[],
        takers: answer.copies.takes as { copy: number; inserter_id: string; hands: { tick: number; item: string; items: number }[] }[] };
}
