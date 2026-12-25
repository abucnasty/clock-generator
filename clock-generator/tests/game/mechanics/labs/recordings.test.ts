import {describe, expect, test} from "vitest";
import {HUNDRED_TWENTY, LAB_RUNS, SIXTY, type LabRun} from "./cases";
import {type Column, type LabRecording, loadRecording} from "./recording";

/**
 * The recordings of labs.game.test.ts, read offline: what an inserter brings to a biolab, how the biolab uses its packs, and what
 * both do when a level ends or the research changes. The expected numbers are written here, not read from the recording. See README.md.
 *
 * The probe reads before the game updates its entities, so what row t + 1 shows and row t does not happened in the update of tick t.
 */
const runOf = (name: string): LabRun => LAB_RUNS.find(run => run.name === name)!;
const recordings = Object.fromEntries(LAB_RUNS.map(run => [run.name, loadRecording(run.name)])) as Record<string, LabRecording>;

/** The column of a cell or a force by tick */
function byTick(log: Record<string, Column>, name: string): (t: number) => string | number {
    const first = Number(log.t[0]);
    return t => log[name][t - first];
}

interface Hand {
    /** The update in which the hand took its first items, and the count of the lab in the row after it */
    update: number;
    count: number;
    /** The amounts it held on the way, and the update that emptied it, if the log has it */
    amounts: number[];
    empty?: number;
}

/** Every hand of a cell that starts in the updates from..to */
function handsOf(recording: LabRecording, cell: string, from: number, to: number): Hand[] {
    const log = recording.cells[cell], hand = byTick(log, "hand"), count = byTick(log, "count"), last = Number(log.t.at(-1));
    const hands: Hand[] = [];
    for (let update = Math.max(from, Number(log.t[0])); update <= to && update < last; update++) {
        if (hand(update) !== 0 || hand(update + 1) === 0) continue;
        const amounts: number[] = [];
        let end = update;
        for (; end < last && hand(end + 1) !== 0; end++) {
            const amount = Number(hand(end + 1));
            if (amounts.at(-1) !== amount) amounts.push(amount);
        }
        hands.push({update, count: Number(count(update + 1)), amounts, ...(end < last && {empty: end})});
    }
    return hands;
}

/** The updates in which a cell's count falls by a pack */
function fallsOf(recording: LabRecording, cell: string, to = Infinity): number[] {
    const log = recording.cells[cell];
    return log.count.slice(1).flatMap((count, k) => count === Number(log.count[k]) - 1 && Number(log.t[k]) < to ? [Number(log.t[k])] : []);
}

describe.each(LAB_RUNS)("$name", run => {
    const recording = recordings[run.name];
    test("the probe ran to its end and logged every cell and every trial", () => {
        expect(recording.problem).toBeUndefined();
        expect(recording.ticks).toBe(run.ticks);
        expect(Object.keys(recording.cells).length).toBe(run.cells.length);
        for (const cell of run.cells) {
            expect(recording.cells[cell.name].t.length, cell.name).toBeGreaterThanOrEqual(cell.until ?? run.ticks);
            if (cell.mode !== "run") expect(recording.trials[cell.name].length, cell.name).toBe(run.stocks.length);
        }
    });
    test("no source ran empty while the inserter could take from it", () => {
        for (const cell of run.cells.filter(cell => cell.mode === "run" && cell.source === "chest")) {
            expect(Math.min(...recording.cells[cell.name].source.slice(1).map(Number)), cell.name).toBeGreaterThanOrEqual(cell.hand);
        }
    });
});

describe("limit-and-pack: the limit", () => {
    const recording = recordings["limit-and-pack"];

    test.each([
        // beacons, speed effect, the lab's speed
        ["s60-b16-chest-16", 16, 24.4, 444.5],
        ["s60-b14-chest-16", 14, 22.78, 416.15],
        ["s60-b0-chest-16", 0, -0.6, 7],
        ["force60-chest-16", 0, -0.6, 444.5],
    ])("%s: %i beacons, speed effect %f, speed %f", (cell, beacons, effect, speed) => {
        const {effects} = recording.info.cells[cell];
        expect(effects.beacons).toBe(beacons);
        expect(effects.speed).toBeCloseTo(effect, 6);
        expect(effects.base_speed * (1 + effects.speed_bonus)).toBeCloseTo(speed, 6);
        expect(effects.drain).toBe(50);
    });

    // the count of the lab in every row in which a hand starts
    test.each([
        ["b16-chest-16", 9, 5], ["b16-chest-4", 9, 5], ["b16-chest-1", 9, 5], ["b16-belt-16", 9, 5], ["b16-moving-16", 9, 5],
        ["b16-chest-16-legendary", 9, 5], ["b14-chest-16", 9, 5], ["b14-chest-1", 9, 5], ["b0-chest-16", 1, 1], ["b0-chest-1", 1, 1],
    ])("%s: a hand starts at %i packs at 60 seconds and at %i at 120", (name, sixty, hundred_twenty) => {
        for (const [force, expected] of [["s60", sixty], ["s120", hundred_twenty]] as const) {
            const hands = handsOf(recording, `${force}-${name}`, 0, 5999);
            expect(hands.length, force).toBeGreaterThan(0);
            expect(new Set(hands.map(hand => hand.count)), force).toEqual(new Set([expected]));
        }
    });

    test("the speed of 16 beacons from the bonus of the force alone gives the same limits", () => {
        expect(new Set(handsOf(recording, "force60-chest-16", 0, 5999).map(hand => hand.count))).toEqual(new Set([9]));
        expect(new Set(handsOf(recording, "force120-chest-16", 0, 5999).map(hand => hand.count))).toEqual(new Set([5]));
    });

    test.each([["b16", 18], ["b14", 17], ["b0", 1]])("%s: without a research the highest count with a hand is %i, whatever was researched before", (beacons, highest) => {
        const cells = Object.keys(recording.trials).filter(cell => cell.includes(`-${beacons}-`));
        expect(cells.length).toBeGreaterThanOrEqual(3);
        for (const cell of cells) for (const trial of recording.trials[cell]) {
            expect(trial.took !== undefined, `${cell} at ${trial.set}`).toBe(trial.set <= highest);
        }
    });

    test("an inserter wakes in the update after the pack was taken and brings its hand 4 updates later, 7 from a belt", () => {
        for (const [cell, amounts, brought] of [["s60-b16-chest-16", [16], 4], ["s60-b16-belt-16", [4, 8, 12, 16], 7]] as const) {
            const falls = new Set(fallsOf(recording, cell)), hands = handsOf(recording, cell, 0, 5900);
            expect(hands.length, cell).toBeGreaterThan(15);
            for (const hand of hands) {
                expect(falls.has(hand.update - 1), `${cell} at ${hand.update}`).toBe(true);
                expect(hand.amounts).toEqual(amounts);
                expect(hand.empty! - hand.update).toBe(brought);
            }
        }
    });
});

describe("limit-and-pack: the pack", () => {
    const recording = recordings["limit-and-pack"];

    test.each([["s60-b16-chest-16", 60], ["s120-b16-chest-16", 120]])("%s: the next pack is taken when the bar does not cover the use, and the rest counts", (cell, seconds) => {
        const log = recording.cells[cell], bar = byTick(log, "bar"), falls = new Set(fallsOf(recording, cell));
        const use = 444.5 * 0.5 / (seconds * 60);
        for (let t = 10; t < 5999; t++) {
            const before = Number(bar(t)), after = Number(bar(t + 1));
            if (Math.abs(before - use) > 1e-9) expect(falls.has(t), `${t}`).toBe(before < use);
            expect(after, `${t}`).toBeCloseTo(before - use + (falls.has(t) ? 1 : 0), 9);
        }
    });

    // life = time of a unit x 60 / (speed x drain), 6 times as long for a legendary pack
    test.each([
        ["s60-b16-chest-16", 16.198], ["s120-b16-chest-16", 32.396], ["s60-b16-chest-16-legendary", 97.188], ["s120-b16-chest-16-legendary", 194.376],
        ["s60-b14-chest-16", 17.301], ["s120-b14-chest-16", 34.603], ["s60-b0-chest-16", 1028.571], ["s120-b0-chest-16", 2057.143],
    ])("%s: a pack lasts %f ticks", (cell, life) => {
        const falls = fallsOf(recording, cell);
        expect(falls.length).toBeGreaterThan(1);
        // the first and the last fall are whole ticks
        expect(Math.abs(falls.at(-1)! - falls[0] - life * (falls.length - 1))).toBeLessThan(1.1);
    });
});

/** The rows of a force in which nothing is researched, after the first level ended */
const without = (recording: LabRecording, force: string, from: number) =>
    recording.forces[force].research.filter((research, k) => research === "none" && Number(recording.forces[force].t[k]) > from).length;

describe("level-end-and-change", () => {
    const recording = recordings["level-end-and-change"], run = runOf("level-end-and-change");
    const cellsOf = (force: string) => run.cells.filter(cell => cell.force === force);

    test("a level that is queued, or set by a lab on a constant signal, leaves no row without a research", () => {
        for (const force of ["queued60", "queued120", "circuit60", "circuit120", "circuit60-level", "circuit60-started"]) {
            expect(without(recording, force, 10), force).toBe(0);
            // nine levels ended
            expect(Number(recording.forces[force].level.at(-1)), force).toBe(29);
        }
    });

    test("no lab loses an update when the next level is queued, the labs behind the one that ends it lose one on a constant signal", () => {
        const none = Number(Object.entries(recording.info.status).find(([, name]) => name === "no_research_in_progress")![0]);
        for (const [force, idle] of [["queued60", 0], ["queued120", 0], ["circuit60", 5], ["circuit120", 5]] as const) for (const end of run.ends!) {
            const statuses = cellsOf(force).map(cell => byTick(recording.cells[cell.name], "status"));
            expect(statuses.length).toBe(10);
            // the row of the update that ends the level, and the row after it
            expect(statuses.filter(status => status(end + 1) === none).length, `${force} at ${end}`).toBe(idle);
            expect(statuses.filter(status => status(end + 2) === none).length, `${force} at ${end}`).toBe(0);
        }
    });

    test("there no hand starts above the limit of the research", () => {
        for (const [forces, limit] of [[["queued60", "circuit60"], 9], [["queued120", "circuit120"], 5]] as const) {
            for (const force of forces) for (const cell of cellsOf(force)) for (const hand of handsOf(recording, cell.name, 0, 5999)) {
                expect(hand.count, `${cell.name} at ${hand.update}`).toBeLessThanOrEqual(limit);
            }
        }
    });

    test("an infinite research alone in the queue does not go on, and no arm at rest starts though the limit is higher", () => {
        for (const force of ["nothing60", "nothing120"]) {
            expect(without(recording, force, 600), force).toBe(5400);
            for (const cell of cellsOf(force)) expect(handsOf(recording, cell.name, 600, 1699), cell.name).toEqual([]);
        }
        const alone = recordings["limit-and-pack"];
        expect(without(alone, "alone", 1099)).toBe(4901);
    });

    test("from 60 to 120 seconds, a hand of 16 that is still loading from a belt waits until the lab holds 5 packs", () => {
        for (const force of ["by-queue", "mid-level"]) {
            // the ends of the tests with a pack taken 5, 4, 3, 2 and 1 updates before the change
            const held = [600, 1800, 3000, 4200, 5400].map(end => handsOf(recording, `${force}-belt-on-its-way`, end - 7, end + 1).at(-1)!);
            expect(held.slice(0, 2).every(hand => hand.empty! - hand.update === 7), force).toBe(true);
            for (const [k, hand] of held.slice(2).entries()) {
                expect(hand.empty! - hand.update, `${force}, test ${k + 3}`).toBeGreaterThan(125);
                expect(hand.empty! - hand.update, `${force}, test ${k + 3}`).toBeLessThan(140);
            }
        }
    });

    test("from 120 to 60 seconds, the change wakes the arms below the new limit in the next update", () => {
        for (const force of ["by-queue", "mid-level"]) for (const end of [1200, 2400, 3600, 4800]) {
            const [hand] = handsOf(recording, `${force}-ticks`, end - 9, end + 20);
            expect(hand.update, `${force} at ${end}`).toBe(end + 1);
        }
    });
});

describe("gap: updates without a research", () => {
    const recording = recordings.gap, run = runOf("gap");

    test.each([
        ["loop60", 2, SIXTY], ["loop120", 2, HUNDRED_TWENTY], ["second60", 3, SIXTY], ["relay60", 0, SIXTY], ["constant60", 0, SIXTY],
        ["gap1", 1, SIXTY], ["gap2", 2, SIXTY], ["gap5", 5, SIXTY],
    ])("%s: %i whole updates without a research after each level", (force, updates, research) => {
        const log = recording.forces[force], researched = byTick(log, "research"), status = byTick(recording.cells[`${force}-asleep`], "status");
        const working = Number(Object.entries(recording.info.status).find(([, name]) => name === "working")![0]);
        const ends = run.ends!.filter((_, index) => force !== "loop120" || index % 2 === 0);
        for (const end of ends) {
            expect(researched(end), `${end}`).toBe(research);
            // the updates after the end in which the lab does not work
            let idle = 0;
            while (status(end + 2 + idle) !== working) idle++;
            expect(idle, `${end}`).toBe(updates);
        }
    });

    /** Hands above the limit of the research, with the update after the end in which they start */
    const above = (force: string, limit: number) => run.cells.filter(cell => cell.force === force)
        .flatMap(cell => run.ends!.flatMap(end => handsOf(recording, cell.name, end - 13, Math.min(end + 239, 2398))
            .filter(hand => hand.count > limit).map(hand => ({cell: cell.name.slice(force.length + 1), end, after: hand.update - end, hand}))));

    test.each([
        // the hands of 1, 4 and 8 from a chest and of 4 and 8 from a belt, one in each update of the gap; loop120 has no belt cell with a hand of 4
        ["loop60", 9, 2, 5], ["loop120", 5, 2, 4], ["second60", 9, 3, 5], ["relay60", 9, 0, 5], ["constant60", 9, 0, 5], ["gap1", 9, 1, 5],
        ["gap2", 9, 2, 5], ["gap5", 9, 5, 5],
    ])("%s: above %i packs a hand starts only in the %i updates of the gap, where the arm comes back in it", (force, limit, updates, cells) => {
        const hands = above(force, limit);
        expect(hands.length).toBe(updates * cells);
        for (const {cell, after, hand} of hands) {
            expect(cell).toMatch(/back-[148]/);
            expect(after, cell).toBeGreaterThanOrEqual(1);
            expect(after, cell).toBeLessThanOrEqual(updates);
            expect(hand.count, cell).toBeLessThan(19);
        }
    });

    test("a hand of 8 from a belt that starts in the last update of the gap is stuck with 4 until the lab is at the limit", () => {
        for (const [force, limit, updates, least, most] of [["loop60", 9, 2, 125, 132], ["second60", 9, 3, 125, 132], ["gap1", 9, 1, 125, 132],
            ["gap2", 9, 2, 125, 132], ["gap5", 9, 5, 125, 132], ["loop120", 5, 2, 250, 260]] as const) {
            const hands = above(force, limit).filter(({cell}) => cell.startsWith("belt-back-8"));
            for (const {after, hand} of hands) {
                expect(hand.amounts, force).toEqual([4, 8]);
                const took = hand.empty! - hand.update;
                if (after < updates) expect(took, force).toBe(5);
                else {
                    expect(took, force).toBeGreaterThanOrEqual(least);
                    expect(took, force).toBeLessThanOrEqual(most);
                }
            }
            expect(hands.filter(({after}) => after === updates).length, force).toBe(1);
        }
    });

    test("a return to a research with a higher limit wakes the arms below it, the end of the research does not", () => {
        // 7 and 8 packs at rest at 120 seconds, 5 updates without a research, then 60 seconds
        for (const cell of ["asleep-16", "asleep-4", "asleep-1", "asleep-belt"]) for (const end of [300, 900]) {
            expect(handsOf(recording, `swap-${cell}`, end - 13, end + 20)[0].update, `${cell} at ${end}`).toBe(end + 6);
        }
    });
});
