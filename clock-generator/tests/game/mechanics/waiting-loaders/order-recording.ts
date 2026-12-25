import type {OrderCell, OrderRun} from "./order-cases";
import {armOf, arrivesIn, seriesOf, statusOf, type LoaderRecording} from "./recording";

/** A row of a cell: the container's items and what each hand holds, the hands in the order the inserters are built */
export function orderRows(recording: LoaderRecording, cell: OrderCell): number[][] {
    const series = ["contents", ...cell.built.filter(id => id !== "drill").map(id => `${id}.hand`)].map(name => seriesOf(recording, cell.name, name));
    return series[0].map((_, t) => series.map(values => values[t]));
}

/** The first row from which on the inserter waits at the container, up to row `to`. Undefined when it does not wait there in row `to` */
function waitsFrom(recording: LoaderRecording, cell: OrderCell, id: string, to: number): number | undefined {
    const [over, status] = cell.arms[id].role === "load" ? ["drop", "waiting_for_space_in_destination"] : ["pickup", "waiting_for_source_items"];
    const waits = armOf(recording, cell.name, id).slice(0, to + 1).map(row => row.over === over && row.status === status);
    return waits[to] ? waits.lastIndexOf(false) + 1 : undefined;
}

/** Tick after tick the drill's bars move by the same step, from the update of tick 1 on, up to the first whole ore */
const BAR_STEP = 2.5 * 1.7 / 60, MINING_TIME = 5;

/** What of a cell's setup does not hold. The rows before its first take or drop are read, of a run with takes or without */
export function orderSetupFaults(recording: LoaderRecording, run: OrderRun): string[] {
    return run.cells.flatMap(cell => {
        const faults: string[] = [];
        const hold = (ok: boolean, what: string) => {if (!ok) faults.push(`${cell.name}: ${what}`);};
        const contents = seriesOf(recording, cell.name, "contents");
        // before the update that makes the first take or drop
        const first = contents.findIndex(count => count !== cell.contents), quiet = first === -1 ? recording.last : first - 1;
        for (const [id, tick] of Object.entries(cell.arrives ?? {})) {
            hold(arrivesIn(recording, cell.name, id, cell.arms[id].role === "load" ? "drop" : "pickup", tick), `${id} does not arrive in tick ${tick}`);
        }
        // in row 1 every switched inserter is off: the combinator that is on from the start has not reached it yet
        for (const [id, {switched}] of Object.entries(cell.arms)) if (switched && switched.on <= recording.last) {
            const off = statusOf(recording, cell.name, id).flatMap((status, t) => status === "disabled_by_control_behavior" && t > 1 ? [t] : []);
            hold(off[0] === switched.off && off.at(-1) === switched.on - 1 && off.length === switched.on - switched.off, `${id} is switched in another tick`);
            hold(armOf(recording, cell.name, id)[switched.off - 1].over === "drop", `${id} was not over the container when it was switched off`);
        }
        const from = cell.asleep.map(id => waitsFrom(recording, cell, id, quiet));
        hold(from.every(row => row !== undefined), `not asleep before the first take or drop: ${JSON.stringify(from)}`);
        hold(from.every((row, k) => k === 0 || row! > from[k - 1]!), `they fall asleep in another order: ${JSON.stringify(from)}`);
        if (cell.arms.taker?.held && quiet >= cell.arms.taker.held && cell.asleep.length > 0) hold(armOf(recording, cell.name, "taker")[quiet].over === "pickup", "the taker is not over the container");
        if (cell.drill) {
            const facts = recording.info.cells.find(({name}) => name === cell.name)?.drill;
            hold(facts?.speed_bonus === 0.7 && facts.productivity_bonus === run.mining_productivity, `the drill has other bonuses: ${JSON.stringify(facts)}`);
            const bars = ["progress", "bonus"].map(bar => seriesOf(recording, cell.name, `drill.${bar}`));
            [BAR_STEP, BAR_STEP * (run.mining_productivity ?? 0)].forEach((step, k) => {
                const row = bars[k].findIndex((bar, t) => t * step < MINING_TIME && Math.abs(bar - Math.max(0, t - 1) * step) > 2e-6);
                hold(row === -1, `the drill's ${["bar", "bonus bar"][k]} is another one in row ${row}`);
            });
        }
        return faults;
    });
}
