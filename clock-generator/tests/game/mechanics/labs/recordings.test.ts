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
    /** The update in which it took its last items */
    full: number;
}

/** Every hand of a cell that starts in the updates from..to */
function handsOf(recording: LabRecording, cell: string, from: number, to: number): Hand[] {
    const log = recording.cells[cell], hand = byTick(log, "hand"), count = byTick(log, "count"), last = Number(log.t.at(-1));
    const hands: Hand[] = [];
    for (let update = Math.max(from, Number(log.t[0])); update <= to && update < last; update++) {
        if (hand(update) !== 0 || hand(update + 1) === 0) continue;
        const amounts: number[] = [];
        let end = update, full = update;
        for (; end < last && hand(end + 1) !== 0; end++) {
            const amount = Number(hand(end + 1));
            if (amounts.at(-1) !== amount) {
                amounts.push(amount);
                full = end;
            }
        }
        hands.push({update, count: Number(count(update + 1)), amounts, full, ...(end < last && {empty: end})});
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
    test("no source and no other pack ran empty", () => {
        for (const cell of run.cells) {
            const log = recording.cells[cell.name];
            for (const name of Object.keys(log).filter(name => name.startsWith("count:"))) {
                expect(Math.min(...log[name].map(Number)), `${cell.name}, ${name}`).toBeGreaterThan(0);
            }
            if (cell.mode !== "run" || !log.source_left) continue;
            const left = byTick(log, "source_left"), right = byTick(log, "source_right");
            for (const {update, amounts} of handsOf(recording, cell.name, 20, run.ticks - 1)) {
                expect(Number(left(update)) + Number(right(update)), `${cell.name} at ${update}`).toBeGreaterThanOrEqual(amounts[0]);
            }
        }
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

test("limit-and-pack: every refill of a hand of 16 has the same statuses tick by tick", () => {
    const recording = recordings["limit-and-pack"], {status} = recording.info;
    const SPACE = "waiting_for_space_in_destination", SOURCE = "waiting_for_source_items", WORKING = "working";
    // the rows from F + 0: the row before the update that takes the pack, then the rows after it
    const chest = [SPACE, SOURCE, WORKING, WORKING, WORKING, WORKING, SPACE, SPACE, SPACE, SPACE, SPACE];
    const belt = [SPACE, SOURCE, WORKING, WORKING, WORKING, WORKING, WORKING, WORKING, WORKING, SPACE, SPACE, SPACE, SPACE, SPACE];
    for (const [cell, statuses, refills] of [["s60-b16-chest-16", chest, 23], ["s60-b16-belt-16", belt, 23], ["s120-b16-chest-16", chest, 11],
        ["s120-b16-belt-16", belt, 11]] as const) {
        const log = recording.cells[cell], at = byTick(log, "inserter_status"), x = byTick(log, "hand_x");
        const hands = handsOf(recording, cell, 20, 5959);
        expect(hands.length, cell).toBe(refills);
        for (const {update} of hands) {
            const fall = update - 1;
            expect(statuses.map((_, k) => status[String(at(fall + k))]), `${cell} at ${fall}`).toEqual(statuses);
            // back over the source in the last of these rows, and not in the one before
            expect(x(fall + statuses.length - 1), `${cell} at ${fall}`).toBe(-4);
            expect(x(fall + statuses.length - 2), `${cell} at ${fall}`).not.toBe(-4);
        }
    }
});

describe("limit-and-pack: the pack", () => {
    const recording = recordings["limit-and-pack"];

    test("a row is read before the update, and the last rest gives one more working tick", () => {
        const log = recording.cells["s60-order"], [count, bar, status, quality] = ["count", "bar", "status", "bar_quality"].map(name => byTick(log, name));
        const statusAt = (t: number) => recording.info.status[String(status(t))];
        const use = 444.5 * 0.5 / 3600;
        // the probe puts 5 packs in at tick 1000, after it read the row
        expect([count(1000), statusAt(1000)]).toEqual([0, "missing_science_packs"]);
        expect([count(1001), statusAt(1001)]).toEqual([4, "working"]);
        expect(bar(1001)).toBeCloseTo(1 - use, 9);
        // the rest of the last pack is less than a use
        expect(count(1080)).toBe(0);
        expect(bar(1080)).toBeGreaterThan(0);
        expect(bar(1080)).toBeLessThan(use);
        expect([bar(1081), statusAt(1081), statusAt(1082)]).toEqual([0, "working", "missing_science_packs"]);
        // 3 legendary packs at tick 2000
        expect([count(2001), quality(2001)]).toEqual([2, "legendary"]);
        expect(bar(2001)).toBeCloseTo(6 - use, 9);
    });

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
            // the pack taken 3, 2 and 1 updates before the change: the hand goes in so many updates after it
            const ends = [3000, 4200, 5400];
            expect(held.slice(2).map((hand, k) => hand.empty! - ends[k]), force).toEqual([128, 131, 134]);
            const partial = held.slice(2).map((hand, k) => [byTick(recording.cells[`${force}-belt-on-its-way`], "hand")(ends[k] + 60), hand.count]);
            expect(partial, force).toEqual([[12, 9], [8, 9], [4, 9]]);
        }
    });

    test("from 60 to 120 seconds, a hand of 16 from a chest on its way goes in whole", () => {
        for (const force of ["by-queue", "mid-level"]) for (const [k, end] of [600, 1800, 3000, 4200, 5400].entries()) {
            const [hand] = handsOf(recording, `${force}-on-its-way`, end - 7, end + 1);
            // the pack taken 5, 4, 3, 2 and 1 updates before the change
            expect([hand.update - end, hand.amounts, hand.empty! - hand.update], `${force} at ${end}`).toEqual([k - 4, [16], 4]);
        }
    });

    test("between the limits, the next hand after a change starts at the new limit", () => {
        for (const force of ["by-queue", "mid-level"]) {
            // a pack taken in the update of the change leaves 9, 10, 11, 14 and 18 packs, and at the changes back 8, 9, 10 and 14
            const next = (end: number) => handsOf(recording, `${force}-high`, end + 1, end + 535)[0];
            expect([600, 1800, 3000, 4200, 5400].map(end => next(end).count), force).toEqual([5, 5, 5, 5, 5]);
            expect([1200, 2400, 3600, 4800].map(end => next(end).count), force).toEqual([8, 9, 9, 9]);
            expect([1200, 2400].map(end => next(end).update - end), force).toEqual([1, 1]);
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
        // the updates from the first 4 packs to the last 4, and to the lab
        for (const [force, limit, updates, waits, brought] of [["loop60", 9, 2, 123, 127], ["second60", 9, 3, 124, 128], ["gap1", 9, 1, 122, 126],
            ["gap2", 9, 2, 123, 127], ["gap5", 9, 5, 126, 130], ["loop120", 5, 2, 252, 256]] as const) {
            const hands = above(force, limit).filter(({cell}) => cell.startsWith("belt-back-8"));
            for (const {after, hand} of hands) {
                expect(hand.amounts, force).toEqual([4, 8]);
                expect([hand.full - hand.update, hand.empty! - hand.update], `${force}, update ${after}`).toEqual(after < updates ? [1, 5] : [waits, brought]);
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
