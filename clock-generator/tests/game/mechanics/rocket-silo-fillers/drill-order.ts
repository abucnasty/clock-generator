import {rowsOf, takesOf, type FillerRecording} from "./recording";

/**
 * Two orders in which big mining drills could drop into one full container, each replayed with the takes of a recorded cell.
 * "sleep": a drill that is left with ore goes to sleep. A take wakes all drills in sleep, and they act before the others, the longest in sleep first.
 * "empty": the drill whose hold ran empty longest ago acts first, the last built one on a tie.
 */
export type DrillOrder = "sleep" | "empty";

/** A big mining drill mines 2.5 a second before its speed bonus, and an iron ore takes 1 */
const STEP = 2.5 / 60;
/** A silo is built empty and takes a tonne, 500 ore. A chest and a car are built full */
const SILO_ROOM = 500;

interface Drill {id: string; step: number; bonus_step: number; bar: number; bonus: number; held: number; emptied: number; built: number}

/** The bar at `now` and the ore it gives. A rest under a thousandth is dropped */
function filled(now: number): [bar: number, ore: number] {
    const ore = Math.floor(now + 0.0001), rest = now - ore;
    return [ore > 0 && rest <= 0.001 ? 0 : rest, ore];
}

function mine(drill: Drill): void {
    const [bar, ore] = filled(drill.bar + drill.step), [bonus, extra] = filled(drill.bonus + drill.bonus_step);
    Object.assign(drill, {bar, bonus, held: drill.held + ore + extra});
}

/** The rows of a cell with drills alone, from 2 on in which a bar of a drill is not the one the order gives */
export function rowsAgainst(recording: FillerRecording, cell: string, order: DrillOrder): number[] {
    const {built, container} = recording.info.cells.find(({name}) => name === cell)!;
    const drills = built.filter(part => part.name === "big-mining-drill").map((part, k): Drill => {
        const step = STEP * (1 + part.speed_bonus!);
        return {id: part.id, step, bonus_step: step * part.productivity_bonus!, bar: 0, bonus: 0, held: 0, emptied: 0, built: k};
    });
    const bars = drills.map(({id}) => ["progress", "bonus"].map(bar => rowsOf(recording, cell, `${id}.${bar}`).map(Number)));
    // a take shows in the row after its update
    const taken = new Set(takesOf(recording, cell, ["iron-ore"]).map(({row}) => row - 1));
    let awake = [...drills].reverse(), in_sleep: Drill[] = [], room = container === "rocket-silo" ? SILO_ROOM : 0;
    const wrong: number[] = [];
    for (let update = 1; update < recording.last; update++) {
        if (taken.has(update)) [room, awake, in_sleep] = [room + 16, [...in_sleep, ...awake], []];
        const acting = order === "sleep" ? [...awake] : [...drills].sort((a, b) => a.emptied - b.emptied || b.built - a.built);
        for (const drill of acting) {
            const dropped = Math.min(room, drill.held), held = drill.held;
            room -= dropped;
            drill.held -= dropped;
            if (drill.held > 0) {
                if (awake.includes(drill)) [awake, in_sleep] = [awake.filter(other => other !== drill), [...in_sleep, drill]];
                continue;
            }
            if (held > 0) drill.emptied = update;
            mine(drill);
        }
        const near = (a: number, b: number) => Math.abs(a - b) < 2e-6 || Math.abs(Math.abs(a - b) - 1) < 2e-6;
        if (!drills.every((drill, k) => near(bars[k][0][update + 1], drill.bar) && near(bars[k][1][update + 1], drill.bonus))) wrong.push(update + 1);
    }
    return wrong;
}
