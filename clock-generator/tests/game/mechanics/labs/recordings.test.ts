import {describe, expect, test} from "vitest";
import {CLOCKS, FOUR_KINDS, FRESHNESS, HUNDRED_TWENTY, LAB_RUNS, SHIFTS, SIXTY, SPOIL_TICKS, UNUSED, type LabCell, type LabRow, type LabRun} from "./cases";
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
        const rows = recording.rows ?? {};
        expect(Object.keys(rows).length).toBe(run.rows?.length ?? 0);
        for (const row of run.rows ?? []) expect(rows[row.name].t.length, row.name).toBeGreaterThanOrEqual(row.until ?? run.ticks);
    });
    test("no source and no other pack ran empty", () => {
        for (const cell of run.cells) {
            const log = recording.cells[cell.name];
            for (const name of Object.keys(log).filter(name => name.startsWith("count:"))) {
                expect(Math.min(...log[name].map(Number)), `${cell.name}, ${name}`).toBeGreaterThan(0);
            }
            if (run.brief) expect(Math.min(...log.others.map(Number)), `${cell.name}, others`).toBeGreaterThan(0);
            // an inserter without a filter takes the other packs out of the lab
            if (run.spoiling && !(cell.out && !cell.out.filter)) {
                const from = cell.others_from ?? 0;
                expect(Math.min(...log.others.slice(from + 1).map(Number)), `${cell.name}, others`).toBeGreaterThan(0);
                expect(Math.min(...log.control.slice(from + 1).map(Number)), `${cell.name}, control`).toBeGreaterThan(0);
            }
            // a belt with a set number of packs is empty behind the hand on purpose
            if (cell.mode !== "run" || !log.source_left || cell.supply) continue;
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

/** The gaps in which a lab has no packs: the first update without them and how many follow */
function gapsOf(recording: LabRecording, cell: string): [first: number, updates: number][] {
    const log = recording.cells[cell], missing = Number(Object.entries(recording.info.status).find(([, name]) => name === "missing_science_packs")![0]);
    const gaps: [number, number][] = [];
    log.status.forEach((status, k) => {
        const update = Number(log.t[k]) - 1, last = gaps.at(-1);
        if (status !== missing) return;
        if (last && last[0] + last[1] === update) last[1]++;
        else gaps.push([update, 1]);
    });
    return gaps;
}

/** The lowest and the highest count, from the row in which the lab took its first pack */
const rangeOf = (recording: LabRecording, cell: string, column = "count"): [number, number] => {
    const counts = recording.cells[cell][column].slice(2).map(Number);
    return [Math.min(...counts), Math.max(...counts)];
};

/** Whether the update of a tick is in a window of the cell's clock */
const windowOf = ({name, opens}: NonNullable<LabCell["clock"]>) => {
    const {cycle: [p, q], window} = CLOCKS[name];
    return (update: number) => (((update - opens) * q) % p + p) % p < window * q;
};

describe.each(["clock", "clock-long"])("%s: an inserter on a clock", name => {
    const recording = recordings[name], run = runOf(name);
    const cells = run.cells.filter(cell => cell.clock);

    test("the inserter is enabled 2 ticks after the position of the clock is in the window, and in no other update", () => {
        for (const cell of cells) {
            const log = recording.cells[cell.name], enabled = windowOf(cell.clock!);
            const wrong = (column: string, expected: (t: number) => number) =>
                log[column].findIndex((value, k) => Number(log.t[k]) >= 15 && value !== expected(Number(log.t[k])));
            expect(wrong("clock", t => Number(enabled(t + 2))), `${cell.name}, position`).toBe(-1);
            expect(wrong("signal", t => Number(enabled(t + 1))), `${cell.name}, signal`).toBe(-1);
            expect(wrong("disabled", t => Number(!enabled(t))), `${cell.name}, inserter`).toBe(-1);
        }
    });

    test("no hand takes packs outside a window, and a window without a new hand has a lab over its limit or a hand that was cut off", () => {
        for (const cell of cells) {
            const log = recording.cells[cell.name], enabled = windowOf(cell.clock!), count = byTick(log, "count"), hand = byTick(log, "hand");
            const second = log.second && byTick(log, "second"), research = byTick(recording.forces[cell.force], "research");
            for (let t = 15; t < run.ticks; t++) {
                if (Number(hand(t + 1)) > Number(hand(t))) expect(enabled(t), `${cell.name} at ${t}`).toBe(true);
            }
            for (let opens = 16; opens + 120 < run.ticks; opens++) {
                if (!enabled(opens) || enabled(opens - 1) || hand(opens) !== 0) continue;
                let started = false, over = true;
                for (let t = opens; enabled(t); t++) {
                    started ||= hand(t) === 0 && hand(t + 1) !== 0;
                    // a pack taken in the last update of the window is too late
                    const lowest = Math.min(Number(count(t)), second ? Number(second(t)) : Infinity);
                    if (enabled(t + 1)) over &&= lowest > (research(t) === SIXTY ? 9 : 5);
                }
                expect(started || over, `${cell.name}, window at ${opens}`).toBe(true);
            }
        }
    });
});

describe("clock: one research and two", () => {
    const recording = recordings.clock, long = recordings["clock-long"];

    test.each<[cell: string, gaps: [number, number][], range: [number, number]]>([
        ["s60-belt-A-150", [], [9, 25]], ["s60-belt-B-150", [], [2, 25]], ["s60-belt-D-150", [], [0, 25]], ["s60-belt-always", [], [9, 25]],
        ["s60-belt-C-150", [[5250, 84], [5594, 2]], [0, 25]],
        // this start puts the first refill at the edge of a window
        ["s60-belt-A-144", [[325, 85]], [0, 19]], ["s60-chest-A-138", [[325, 77]], [0, 19]], ["s120-chest-A-174", [[649, 48]], [0, 19]],
        ["s60-chest-B-138", [], [2, 25]], ["s60-chest-D-138", [], [0, 25]], ["s60-chest-always", [], [9, 25]], ["s60-chest-C-150", [[9655, 82]], [0, 25]],
        ["s120-belt-A-180", [], [5, 21]], ["s120-belt-B-180", [], [2, 21]], ["s120-belt-D-180", [], [1, 21]], ["s120-belt-always", [], [5, 21]],
        ["s120-belt-C-180", [[1686, 52], [2257, 2]], [0, 21]],
        ["s120-chest-B-180", [], [2, 21]], ["s120-chest-D-180", [], [1, 21]], ["s120-chest-always", [], [5, 21]], ["s120-chest-C-180", [[6351, 49]], [0, 21]],
    ])("%s in one research", (cell, gaps, range) => {
        expect(gapsOf(recording, cell)).toEqual(gaps);
        expect(rangeOf(recording, cell)).toEqual(range);
    });

    test.each<[cell: string, gaps: [number, number][], range: [number, number]]>([
        ["s60-belt-A-156", [], [9, 25]], ["s60-belt-B-156", [], [2, 25]], ["s60-belt-C-156", [[14321, 84], [14665, 2]], [0, 25]], ["s60-belt-D-156", [], [0, 25]],
        ["s120-belt-A-186", [], [5, 21]], ["s120-belt-B-186", [], [2, 21]], ["s120-belt-C-186", [[11016, 52], [11587, 2]], [0, 21]], ["s120-belt-D-186", [], [1, 21]],
    ])("%s in one research for 30,000 ticks", (cell, gaps, range) => {
        expect(gapsOf(long, cell)).toEqual(gaps);
        expect(rangeOf(long, cell)).toEqual(range);
    });

    // the changes to 120 seconds are the first, third, ... of SHIFTS
    test.each<[cell: string, gaps: [number, number][]]>([
        ["belt-A-12", [[1521, 52], [2092, 1], [2508, 103], [9069, 21], [9606, 3]]], ["belt-A-237", [[1521, 19], [2491, 86], [9519, 53]]],
        ["belt-A-160", [[2480, 20], [7329, 95]]], ["belt-B-112", [[4895, 23]]], ["belt-B-1", []], ["belt-B-60", []],
        ["belt-C-14", [[1521, 51], [2091, 2], [2508, 103], [9068, 18]]], ["belt-C-173", [[2480, 31], [4011, 52], [4582, 1], [7367, 65]]],
        ["belt-D-142", [[4895, 53]]], ["belt-D-1", []], ["belt-D-60", []], ["belt-always", []], ["chest-B-110", [[4895, 19]]], ["chest-D-140", [[4895, 49]]],
        ["two-A-12", [[1521, 63], [2103, 1], [2513, 109], [7452, 94]]], ["two-B-112", [[4895, 34]]], ["two-always", []],
    ])("shift-%s over changes between 60 and 120 seconds", (cell, gaps) => {
        expect(gapsOf(recording, `shift-${cell}`)).toEqual(gaps);
    });

    test("a hand that is cut off by the window or by a change waits over the belt, then goes on in a window", () => {
        // the update of the change to 120 seconds, or the first one after the window, and the update that takes the next packs
        for (const [cell, held, from, on] of [["shift-belt-B-1", 8, SHIFTS[0], 1441], ["shift-belt-A-160", 12, SHIFTS[0], 1456],
            ["shift-belt-B-112", 4, 4792, 4912], ["shift-belt-D-142", 4, 4792, 4942], ["shift-belt-always", 12, SHIFTS[0], 1326]] as const) {
            const hand = byTick(recording.cells[cell], "hand");
            for (let t = from; t <= on; t++) expect(hand(t), `${cell} at ${t}`).toBe(held);
            expect([hand(from - 1), hand(on + 1)], cell).toEqual([held - 4, held + 4]);
        }
    });

    test("one inserter brings two kinds of packs from one belt, one hand of each in a window", () => {
        for (const [cell, gaps, first, second] of [
            ["s60-two-A-150", [[325, 92], [677, 10]], [0, 19], [0, 25]], ["s60-two-B-150", [], [1, 24], [2, 25]], ["s60-two-always", [], [8, 24], [9, 25]],
            ["s120-two-A-180", [[649, 57], [1225, 10]], [0, 19], [0, 21]], ["s120-two-B-180", [], [1, 21], [2, 21]], ["s120-two-always", [], [5, 21], [5, 21]],
        ] as const) {
            expect(gapsOf(recording, cell), cell).toEqual(gaps);
            expect([rangeOf(recording, cell), rangeOf(recording, cell, "second")], cell).toEqual([first, second]);
        }
        const hands = handsOf(recording, "s60-two-A-150", 1500, 11900), held = byTick(recording.cells["s60-two-A-150"], "held");
        expect(new Set(hands.map(hand => hand.amounts.join()))).toEqual(new Set(["4,8,12,16"]));
        // the two hands of a window
        const pairs = hands.slice(1).map((hand, k) => hand.update - hands[k].update).filter(updates => updates < 60);
        expect(new Set(pairs)).toEqual(new Set([11]));
        hands.slice(1).forEach((hand, k) => expect(held(hand.update + 1), `${hand.update}`).not.toBe(held(hands[k].update + 1)));
    });
});

describe("clock: when a level is finished", () => {
    const recording = recordings.clock, run = runOf("clock");

    test("the levels end in the planned updates, without a gap from the queue and with 2 updates without a research from the decider", () => {
        for (const force of ["queued60", "queued120", "loop60", "loop120"]) {
            const researched = byTick(recording.forces[force], "research");
            const none = recording.forces[force].t.map(Number).filter(t => t > 12 && researched(t) === "none");
            expect(none, force).toEqual(force.startsWith("queued") ? [] : run.ends!.flatMap(end => [end + 1, end + 2]));
        }
    });

    test.each<[cell: string, gaps: [number, number][]]>([
        ["queued60-belt-A-150", []], ["queued60-belt-B-1", []], ["queued60-belt-always", []], ["queued120-belt-A-180", []], ["queued120-belt-B-1", []],
        ["loop60-belt-B-0", []], ["loop60-belt-B-1", []], ["loop60-belt-B-2", []], ["loop60-belt-B-3", []], ["loop60-belt-always", []], ["loop60-chest-B-1", []],
        ["loop120-belt-B-1", []], ["loop120-belt-B-2", []], ["loop120-belt-A-106", []],
        // the lab stands still in the updates without a research and the clock does not
        ["loop60-belt-A-165", [[8898, 84], [9242, 1]]], ["loop60-belt-A-154", [[3184, 85], [3529, 2]]],
    ])("%s over 12 levels", (cell, gaps) => {
        expect(gapsOf(recording, cell)).toEqual(gaps);
    });

    test("a window that opens in an update without a research starts a hand at up to 17 packs, no other window does", () => {
        const above = (cell: string, limit: number) => handsOf(recording, cell, 20, run.ticks - 1).filter(hand => hand.count > limit)
            .map(hand => [hand.update % 960, hand.count, hand.amounts[0]]);
        expect(above("loop60-belt-B-1", 9)).toEqual([13, 12, 17, 11, 16, 10, 15].map(count => [1, count, 4]));
        expect(above("loop60-belt-B-2", 9)).toEqual([13, 12, 17, 11, 16, 10, 15].map(count => [2, count, 4]));
        expect(above("loop60-chest-B-1", 9)).toEqual([13, 12, 17, 10, 15, 14].map(count => [1, count, 16]));
        for (const cell of ["loop60-belt-B-0", "loop60-belt-B-3", "loop60-belt-always", "queued60-belt-B-1", "queued60-belt-A-150"]) expect(above(cell, 9), cell).toEqual([]);
        for (const cell of ["queued120-belt-B-1", "queued120-belt-A-180"]) expect(above(cell, 5), cell).toEqual([]);
        expect(rangeOf(recording, "loop60-chest-B-1")).toEqual([2, 32]);
    });
});

describe("spoiling: packs that are partly or completely spoiled", () => {
    const recording = recordings.spoiling, {status} = recording.info;
    /** A normal pack a tick at a speed of 444.5 and a drain of 50% */
    const USE = {60: 444.5 / 2 / 3600, 120: 444.5 / 2 / 7200} as const;
    const TIMES = [60, 120] as const;
    const of = (cell: string, name: string) => {
        const read = byTick(recording.cells[cell], name);
        return (t: number) => Number(read(t));
    };
    const statusOf = (cell: string, name: "status" | "inserter_status", t: number) => status[String(byTick(recording.cells[cell], name)(t))];
    /** The largest difference between the bar of a lab and the rule, over the updates from..to; `spoils` is when its packs spoil */
    const error = (cell: string, use: number, from: number, to: number, spoils: (t: number) => number) => {
        const count = of(cell, "count"), bar = of(cell, "bar");
        let largest = 0;
        for (let t = from; t <= to; t++) {
            const taken = count(t) - count(t + 1), expected = bar(t) + taken * (spoils(t) - t) / SPOIL_TICKS - use;
            largest = Math.max(largest, Math.abs(bar(t + 1) - expected));
        }
        return largest;
    };

    test("a pack spoils in an hour and the lab looks at its freshness", () => {
        expect(recording.info.spoiling).toMatchObject({spoil_ticks: SPOIL_TICKS, result: "spoilage", lab_ignores: false, time_modifier: 1});
    });

    // the first row without packs and without a bar; undefined: 200 packs last for the whole run
    const EMPTY: Record<60 | 120, (number | undefined)[]> = {60: [3217, 3056, 2895, 2574, 1609, 323], 120: [undefined, undefined, 5747, 5108, 3193, 640]};
    const TAKEN = {60: [200, 3200, 200, 3040, 200, 2880, 200, 2560, 200, 1600, 200, 320], 120: [188, 5975, 198, 5975, 200, 5717, 200, 5082, 200, 3176, 200, 636]};
    describe.each(TIMES)("at %i seconds", time => {
        test.each(FRESHNESS.map((percent, index) => [percent, index]))("a pack of %i%% gives a bar of its freshness, and the use and the progress stay", (percent, index) => {
            const cell = `age-${time}-${percent}`, empty = EMPTY[time][index], last = (empty ?? 6000) - 2;
            const count = of(cell, "count"), bar = of(cell, "bar"), spoils = percent * SPOIL_TICKS / 100;
            // the first tick has no power yet
            expect(error(cell, USE[time], 1, last, () => spoils)).toBeLessThan(1e-12);
            const falls = fallsOf(recording, cell);
            expect([falls.length, falls.at(-1)]).toEqual(TAKEN[time].slice(2 * index, 2 * index + 2));
            // it takes a pack only when the bar does not cover the use
            expect(falls.filter(t => bar(t) >= USE[time])).toEqual([]);
            if (empty) {
                expect([count(empty), bar(empty), bar(empty - 1) > 0]).toEqual([0, 0, true]);
                expect([statusOf(cell, "status", empty), statusOf(cell, "status", empty + 1)]).toEqual(["working", "missing_science_packs"]);
            }
            const progress = byTick(recording.forces[cell], "progress");
            const technology = String(byTick(recording.forces[cell], "research")(1)), size = recording.info.forces[cell].technologies[technology].count;
            const {speed_bonus: speed, productivity_bonus: productivity, base_speed: base} = recording.info.cells[cell].effects;
            const each = base * (1 + speed) * (1 + productivity) / (time * 60);
            let largest = 0;
            for (let t = 1; t <= last; t++) largest = Math.max(largest, Math.abs((Number(progress(t + 1)) - Number(progress(t))) * size - each));
            expect(largest).toBeLessThan(1e-6);
        });
    });

    test.each(TIMES.flatMap(time => (["chest", "belt"] as const).flatMap(source => [100, 80, 50].map(percent => [time, source, percent] as const))))(
        "at %i seconds a hand from a %s with packs of %i%% starts at the limit of fresh packs and lasts for its freshness", (time, source, percent) => {
            const cell = `limit-${time}-${source}-${percent}`, falls = new Set(fallsOf(recording, cell)), hands = handsOf(recording, cell, 0, 5900);
            expect(new Set(hands.map(hand => hand.count))).toEqual(new Set([time === 60 ? 9 : 5]));
            expect(hands.every(hand => falls.has(hand.update - 1))).toBe(true);
            expect(hands[1].update - hands[0].update).toBe({60: {100: 259, 80: 207, 50: 130}, 120: {100: 516, 80: 413, 50: 258}}[time][percent as 100 | 80 | 50]);
        });

    test("a hand that goes into a lab with other packs gives one stack of the mean freshness, and the started pack stays as it is", () => {
        let mixed = 0, lower = 0;
        for (const time of TIMES) for (const cell of [`mix-${time}-50-gets-100`, `mix-${time}-100-gets-50`]) {
            const count = of(cell, "count"), bar = of(cell, "bar"), spoils = of(cell, "spoils"), hand = of(cell, "hand_spoils");
            for (const {empty} of handsOf(recording, cell, 0, 5990)) {
                const packs = count(empty!), mean = Math.floor((packs * spoils(empty!) + 16 * hand(empty!)) / (packs + 16));
                expect(packs).toBe(time === 60 ? 9 : 5);
                expect(count(empty! + 1)).toBe(packs + 16);
                expect([0, 1]).toContain(mean - spoils(empty! + 1));
                expect(bar(empty! + 1)).toBeCloseTo(bar(empty!) - USE[time], 12);
                mixed++;
                lower += mean - spoils(empty! + 1);
            }
        }
        expect([mixed, lower]).toEqual([97, 1]);
    });

    test("the freshness is fixed when the lab starts a pack", () => {
        for (const [time, falls] of [[60, [1, 1800, 4650]], [120, [1, 3600]]] as const) {
            const cell = `slow-${time}`;
            expect(fallsOf(recording, cell)).toEqual(falls);
            // after tick 1000 the packs behind the started one are fresher
            expect([of(cell, "spoils")(1000), of(cell, "spoils")(1001)]).toEqual([108_000, 172_800]);
            expect(error(cell, 1 / (time * 60), 1, 5999, of(cell, "spoils"))).toBeLessThan(1e-12);
        }
    });

    test("a lab at work takes as many old packs in an update as it needs, so none of them spoils in it", () => {
        for (const [time, sets] of [[60, [[1, 3, 135], [1001, 1015, 14], [2001, 2038, 6], [4001, 4075, 3]]],
            [120, [[1, 4, 68], [1001, 1030, 7], [2001, 2074, 3], [4001, 4148, 2]]]] as const) {
            const cell = `gone-${time}-working`, count = of(cell, "count"), bar = of(cell, "bar");
            expect(new Set(recording.cells[cell].trash)).toEqual(new Set(["-"]));
            for (const [from, empty, most] of sets) {
                expect([count(empty - 1) > 0, count(empty)]).toEqual([true, 0]);
                expect(error(cell, USE[time], from, empty - 2, of(cell, "spoils"))).toBeLessThan(1e-12);
                const amounts = Array.from({length: empty - from}, (_, index) => count(from + index) - count(from + index + 1));
                expect(Math.max(...amounts)).toBeLessThanOrEqual(most);
                expect(bar(empty - 1)).toBeLessThan(USE[time]);
            }
        }
    });

    test("packs that spoil in the lab go to its trash and a new hand comes, until the trash holds 200", () => {
        for (const time of TIMES) {
            const cell = `gone-${time}-idle`, log = recording.cells[cell], trash = byTick(log, "trash"), slot = byTick(log, "slot"), count = of(cell, "count");
            expect([count(300), trash(300), count(301), trash(301), slot(301)]).toEqual([30, "-", 0, "spoilage:30", "-"]);
            const hands = handsOf(recording, cell, 0, 5999);
            expect([hands[0].update, hands[0].empty]).toEqual([301, 305]);
            for (const spoiled of [1501, 2301]) expect(hands.some(hand => hand.update === spoiled + 1), `${cell} at ${spoiled}`).toBe(true);
            // 200 more: what the trash does not take stays where the packs lay
            const before = Number(String(trash(3102)).split(":")[1]);
            expect([trash(3103), slot(3103), slot(3900)]).toEqual(["spoilage:200", `spoilage:${before}`, `spoilage:${before}`]);
            expect([count(3103), count(3900), statusOf(cell, "status", 3900), statusOf(cell, "inserter_status", 3900)])
                .toEqual([0, 0, "missing_science_packs", "waiting_for_space_in_destination"]);
            expect(hands.filter(hand => hand.update > 3101)).toEqual([]);
        }
    });

    test("a hand that waits over the belt for more packs and spoils there goes into the trash of the lab, and the next one comes", () => {
        for (const time of TIMES) {
            const cell = `gone-${time}-hand-over-belt`, log = recording.cells[cell], held = byTick(log, "held"), trash = byTick(log, "trash");
            expect([of(cell, "hand")(499), held(499), held(500)]).toEqual([8, "agricultural-science-pack:normal", "spoilage:normal"]);
            expect(statusOf(cell, "inserter_status", 499)).toBe("waiting_for_more_items");
            expect([held(503), held(504), trash(503), trash(504)]).toEqual(["spoilage:normal", "none", "-", "spoilage:8"]);
            expect(handsOf(recording, cell, 505, 1500)[0]).toMatchObject({update: 1015, amounts: [4, 8, 12, 16], empty: 1022});
        }
    });

    test("a hand that goes in in the update in which it would spoil goes in as packs without freshness", () => {
        for (const [time, spoils, mean] of [[60, 426, 78_032], [120, 459, 51_778]] as const) {
            const cell = `gone-${time}-hand-over-lab`;
            expect([of(cell, "hand_spoils")(spoils), of(cell, "hand")(spoils), of(cell, "hand")(spoils + 1)]).toEqual([spoils, 16, 0]);
            expect(of(cell, "spoils")(spoils + 1)).toBe(mean);
            expect(new Set(recording.cells[cell].trash)).toEqual(new Set(["-"]));
        }
    });
});

describe("spoiled-hand: hands of spoilage and a full trash", () => {
    const recording = recordings["spoiled-hand"], {status} = recording.info;
    const at = (cell: string, name: string, t: number) => byTick(recording.cells[cell], name)(t);
    const PACK = "agricultural-science-pack:normal", SPOILAGE = "spoilage:normal";
    /** The items of one kind in a text such as spoilage:12+iron-plate:3 */
    const amount = (text: string | number, item: string) => Number(new RegExp(`(?:^|\\+)${item}:(\\d+)`).exec(String(text))?.[1] ?? 0);

    test.each(["way-60", "way-120"])("%s: a hand that spoils on its way goes into the trash and the next one comes", cell => {
        // spoilage two updates before it arrives
        expect([36, 37, 38, 39].map(t => at(cell, "held", t))).toEqual([PACK, SPOILAGE, SPOILAGE, "none"]);
        expect([at(cell, "trash", 38), at(cell, "trash", 39), at(cell, "slot", 39)]).toEqual(["-", "spoilage:16", "-"]);
        expect(handsOf(recording, cell, 39, 60)[0]).toMatchObject({update: 42, amounts: [16], empty: 46});
        expect(new Set(recording.cells[cell].status.slice(2).map(value => status[String(value)]))).toEqual(new Set(["working"]));
    });

    test.each([["way-60-full", 14, 16, 16], ["way-120-full", 14, 16, 16], ["belt-60-full", 401, 405, 8], ["belt-120-full", 401, 405, 8]])(
        "%s: with a full trash the arm keeps the spoilage over the lab until the trash is empty", (cell, spoiled, arrived, hand) => {
            expect([at(cell, "held", spoiled - 1), at(cell, "held", spoiled)]).toEqual([PACK, SPOILAGE]);
            const x = at(cell, "hand_x", arrived), rows = Array.from({length: 901 - arrived}, (_, index) => arrived + index);
            const moved = rows.filter(t => at(cell, "held", t) !== SPOILAGE || at(cell, "hand_x", t) !== x || at(cell, "trash", t) !== "spoilage:200"
                || at(cell, "slot", t) !== "-" || at(cell, "count", t) !== 0 || status[String(at(cell, "inserter_status", t))] !== "waiting_for_space_in_destination");
            expect(moved).toEqual([]);
            // the probe empties the trash after it read tick 900
            expect([at(cell, "held", 901), at(cell, "trash", 901)]).toEqual(["none", `spoilage:${hand}`]);
            expect(handsOf(recording, cell, 901, 1000)[0].update).toBe(904);
        });

    test("an inserter with a filter clears the slot, then the trash, and leaves the packs", () => {
        const cell = "clear-60-filter", {out_chest: chest, out_held: held} = recording.cells[cell];
        expect([at(cell, "slot", 301), at(cell, "trash", 301), at(cell, "count", 301)]).toEqual(["spoilage:60", "spoilage:200", 0]);
        expect([at(cell, "slot", 333), at(cell, "slot", 334), at(cell, "trash", 334)]).toEqual(["spoilage:12", "-", "spoilage:200"]);
        expect(handsOf(recording, cell, 301, 400)[0]).toMatchObject({update: 334, empty: 338});
        expect([at(cell, "trash", 470), at(cell, "out_chest", 474)]).toEqual(["-", "spoilage:260"]);
        // 13 packs that spoil later are taken as well
        expect(chest.at(-1)).toBe("spoilage:273");
        expect(new Set(held.map(value => String(value).split(":")[0]))).toEqual(new Set(["-", "spoilage"]));
    });

    test("an inserter without a filter takes the packs too, from the last slot on", () => {
        const cell = "clear-60-any";
        const first = (item: string) => recording.cells[cell].out_held.findIndex(value => String(value).startsWith(item));
        expect(["promethium", "cryogenic", "electromagnetic", "spoilage", "agricultural"].map(first)).toEqual([302, 438, 574, 710, 750]);
        const last = recording.cells[cell].out_chest.at(-1)!;
        expect(["promethium-science-pack", "cryogenic-science-pack", "electromagnetic-science-pack", "agricultural-science-pack", "spoilage"]
            .map(item => amount(last, item))).toEqual([200, 200, 200, 634, 72]);
    });
});

describe("rows: labs that pass packs on", () => {
    const recording = recordings.rows, {status, packs} = recording.info;
    const rows = runOf("rows").rows!, fed = rows.filter(row => row.source === "belt"), logs = recording.rows!;
    const numbers = (row: string, name: string): number[] => logs[row][name].map(Number);
    const statusOf = (row: string, name: string): string[] => logs[row][name].map(value => status[String(value)]);
    const armsOf = (row: LabRow): string[] => recording.info.rows![row.name].arms.map(arm => arm.name);
    /** Every hand of an inserter: the row that first shows it, the one that first shows it full, the first one without it, and its largest amount */
    const handsIn = (hand: number[]): {start: number; full: number; empty: number; most: number}[] => {
        const hands = [];
        for (let t = 1; t < hand.length; t++) {
            if (hand[t] === 0 || hand[t - 1] !== 0) continue;
            let empty = t, full = t;
            for (; empty < hand.length && hand[empty] !== 0; empty++) if (hand[empty] > hand[full]) full = empty;
            hands.push({start: t, full, empty, most: hand[full]});
            t = empty;
        }
        return hands;
    };
    /** For each lab the ticks from `from` on in which it is missing packs, after its first working tick; a lab that never worked gives -1 */
    const standing = (row: string, labs: number, from = 0): number[] => Array.from({length: labs}, (_, index) => {
        const lab = statusOf(row, `s${index + 1}`), first = lab.findIndex((value, t) => t > 1 && value === "working");
        return first < 0 ? -1 : lab.filter((value, t) => t > Math.max(first, from) && value === "missing_science_packs").length;
    });

    test("each row stands as described", () => {
        for (const row of rows) {
            const info = recording.info.rows![row.name];
            const [speed, beacons] = row.lab === "biolab" ? row.beacons ? [352.84375, 10] : [444.5, 0] : row.beacons ? [140.065625, 6] : [3.5, 0];
            expect(info.labs.length, row.name).toBe(2 * row.labs);
            for (const lab of info.labs) {
                expect(lab.base_speed * (1 + lab.speed_bonus), row.name).toBeCloseTo(speed, 6);
                expect([lab.beacons, lab.drain], row.name).toEqual([beacons, row.lab === "biolab" ? 50 : 100]);
            }
            for (const arm of info.arms) {
                const to = arm.name === "out" ? "steel-chest" : `lab ${arm.name === "top" ? 1 : arm.name}`;
                const from = arm.name === "out" ? `lab ${row.labs}` : arm.name === "1" || arm.name === "top" ? "turbo-transport-belt" : `lab ${Number(arm.name) - 1}`;
                expect([arm.pickup, arm.drop, arm.hand], row.name).toEqual([from, to, row.hand]);
            }
        }
    });

    test("no belt and no other pack ran empty", () => {
        for (const row of fed) {
            // a belt fills in the first ticks
            for (const name of Object.keys(logs[row.name]).filter(name => /^(source|above)_/.test(name))) {
                expect(Math.min(...numbers(row.name, name).slice(60)), `${row.name}, ${name}`).toBeGreaterThanOrEqual(8);
            }
            expect(Math.min(...numbers(row.name, "others")), row.name).toBeGreaterThan(0);
        }
    });

    test("a hand starts at the same count from a lab as from a belt, waits until it is full and goes in 4 updates later", () => {
        const limits: Record<string, number> = {"fast-60": 9, "fast-120": 5, "beaconed-60": 7, "beaconed-120": 4, "normal-60": 3, "normal-120": 2, "plain-60": 1};
        const highest: Record<string, number> = {};
        const wrong: string[] = [];
        let between = 0;
        for (const row of fed) {
            const build = row.name.split("-").slice(0, 2).join("-");
            for (const arm of armsOf(row)) {
                const from_lab = arm !== "1" && arm !== "top", lab = arm === "top" ? "1" : arm;
                const counts = row.kinds.map(kind => numbers(row.name, `c${lab}:${kind}`)), slots = row.kinds.length > 1 ? numbers(row.name, `k${arm}`) : [];
                for (const {start, full, empty, most} of handsIn(numbers(row.name, `h${arm}`))) {
                    const kind = slots.length ? row.kinds.indexOf(packs[slots[start] - 1]) : 0, key = `${build} ${from_lab ? "lab" : "belt"}`;
                    highest[key] = Math.max(highest[key] ?? 0, counts[kind][start]);
                    if (empty > recording.ticks) continue;
                    if (most !== row.hand || empty - full !== 4) wrong.push(`${row.name}, inserter ${arm}, row ${start}`);
                    if (from_lab) between++;
                }
            }
        }
        expect(highest).toEqual(Object.fromEntries(Object.entries(limits).flatMap(([build, limit]) => [[`${build} lab`, limit], [`${build} belt`, limit]])));
        expect(wrong).toEqual([]);
        expect(between).toBe(71376);
    });

    test("of the kinds the next lab lacks, the one in the last slot goes first", () => {
        let choices = 0;
        const others: string[] = [];
        for (const row of fed.filter(row => row.kinds.length > 1)) {
            const limit = row.lab === "biolab" ? 9 : 1;
            for (let lab = 2; lab <= row.labs; lab++) {
                const to = row.kinds.map(kind => numbers(row.name, `c${lab}:${kind}`)), from = row.kinds.map(kind => numbers(row.name, `c${lab - 1}:${kind}`));
                const slots = numbers(row.name, `k${lab}`);
                for (const {start} of handsIn(numbers(row.name, `h${lab}`))) {
                    const took = row.kinds.indexOf(packs[slots[start] - 1]);
                    const possible = row.kinds.flatMap((_, kind) => to[kind][start - 1] <= limit && from[kind][start - 1] > 0 ? [kind] : []);
                    if (possible.length < 2 || !possible.includes(took)) continue;
                    choices++;
                    if (took !== possible.at(-1)) others.push(`${row.name}, lab ${lab}, row ${start}`);
                }
            }
        }
        expect(FOUR_KINDS.map(kind => packs.indexOf(kind))).toEqual([0, 1, 3, 4]);
        expect(others).toEqual([]);
        expect(choices).toBe(4450);
    });

    test.each([
        ["fast-60-10-h16-empty", [68, 76, 80, 59, 33, 28, 29, 19, 10, 0]],
        ["fast-60-10-h16-filled", [159, 230, 250, 242, 346, 365, 365, 231, 127, 0]],
        ["fast-120-10-h16-empty", [46, 66, 84, 94, 98, 68, 60, 46, 26, 0]],
        ["fast-120-10-h16-filled", [61, 169, 220, 214, 314, 363, 377, 310, 315, 0]],
        ["beaconed-60-10-h16-empty", [104, 117, 123, 101, 77, 55, 41, 30, 17, 0]],
        ["beaconed-120-10-h16-empty", [8, 0, 60, 79, 50, 56, 36, 30, 18, 0]],
        ["normal-60-10-h16-empty", [264, 382, 590, 647, 690, 742, 653, 482, 33, 0]],
        ["normal-60-10-h16-filled", [185, 462, 568, 702, 781, 738, 720, 463, 346, 0]],
        ["normal-120-10-h16-empty", [14, 12, 46, 15, 37, 53, 14, 18, 7, 0]],
        ["normal-120-10-h16-filled", [7, 0, 17, 0, 0, 0, 0, 0, 0, 0]],
        ["plain-60-10-h16-empty", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
        ["plain-60-10-h16-filled", [0, 0, 0, 0, 0, 0, 0, 0, 0, 0]],
        ["fast-60-10-h16-k4-empty", [1581, 2900, 4477, 5797, 6022, 7106, 7299, 7180, 5632, 1839]],
        ["fast-60-10-h16-k4-filled", [1613, 2711, 4803, 5796, 6556, 6897, 7420, 7739, 6063, 2221]],
        // hands of 1: the first labs get the packs
        ["fast-60-3-h1-empty", [690, 690, 9928]],
        ["fast-60-6-h1-empty", [690, 690, 9928, -1, -1, -1]],
        ["fast-120-6-h1-empty", [690, 690, 690, 684, 8094, -1]],
        ["normal-60-6-h1-empty", [2244, 2244, 2239, 2238, -1, -1]],
        ["normal-120-6-h1-filled", [0, 0, 0, 0, 0, 0]],
    ])("%s: ticks without packs", (row, expected) => {
        expect(standing(row, expected.length)).toEqual(expected);
    });

    test("in rows of 3 and 6 with hands of 16 and 4 no lab stands in the last 3,000 ticks", () => {
        const short = fed.filter(row => row.labs < 10 && row.hand > 1);
        expect(short.length).toBe(50);
        for (const row of short) expect(standing(row.name, row.labs, 9000), row.name).toEqual(Array(row.labs).fill(0));
    });

    test("the inserter behind lab 1 leaves it without packs while the next hand is on its way", () => {
        const row = "fast-60-3-h16-filled", red = FOUR_KINDS[0];
        const lab = statusOf(row, "s1");
        expect(lab.flatMap((value, t) => t > 1 && value === "missing_science_packs" ? [t] : [])).toEqual([1072, 1316, 1317, 1318, 1319, 1320, 1321, 1322]);
        // row 1054 has 9 packs in lab 1; the inserter to lab 2 takes all 9 and waits for 7 more
        expect([1054, 1055].map(t => [numbers(row, `c1:${red}`)[t], numbers(row, "h2")[t]])).toEqual([[9, 0], [0, 9]]);
        expect([1062, 1063].map(t => [numbers(row, `c1:${red}`)[t], numbers(row, "h2")[t]])).toEqual([[16, 9], [9, 16]]);
        expect(statusOf(row, "a2")[1056]).toBe("waiting_for_more_items");
    });

    test.each([["one-60-chest-h16", 659], ["one-none-chest-h16", undefined]])("%s: an inserter takes every pack of the last slot and waits for more", (row, stands) => {
        const last = packs.at(-1)!;
        expect(numbers(row, `c1:${last}`).filter((count, t, all) => count !== all[t - 1])).toEqual([40, 24, 8, 0]);
        expect([numbers(row, "hout").at(-1), numbers(row, "kout").at(-1), statusOf(row, "aout").at(-1)]).toEqual([8, 12, "waiting_for_more_items"]);
        expect(recording.info.rows![row].sink).toBe(`${last}:32`);
        // the started pack stays in the lab
        expect(new Set(numbers(row, `b1:${last}`).slice(0, 900))).toEqual(new Set([0.5]));
        const lab = statusOf(row, "s1").indexOf("missing_science_packs");
        expect(lab < 0 ? undefined : lab).toBe(stands);
    });

    test("into a second lab go all kinds, also those the research does not use, from the last slot on", () => {
        const kinds = (row: string) => {
            const slots = numbers(row, "k2");
            return handsIn(numbers(row, "h2")).map(({start}) => slots[start]);
        };
        expect(kinds("one-60-lab-h16").slice(0, 12)).toEqual([12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
        // the limit without a research is 18: two hands of each kind
        expect(kinds("one-none-lab-h16")).toEqual([12, 12, 11, 11, 10, 10, 9, 9, 8, 8, 7, 7, 6, 6, 5, 5, 4, 4, 3, 3, 2, 2, 1, 1]);
        expect(packs.map(kind => numbers("one-none-lab-h16", `c1:${kind}`).at(-1))).toEqual(Array(12).fill(8));
        // the second lab has no chemical packs and 4 of promethium
        expect(kinds("one-60-mixed-h4")[0]).toBe(12);
    });

    test("an inserter with a part of a hand brings no other kind", () => {
        const row = "one-60-lab-h16", red = FOUR_KINDS[0], production = FOUR_KINDS[3];
        expect([numbers(row, "h2").at(-1), numbers(row, "k2").at(-1), statusOf(row, "a2").at(-1)]).toEqual([12, 5, "waiting_for_more_items"]);
        expect([numbers(row, `c2:${red}`).at(-1), numbers(row, `c1:${red}`).at(-1), numbers(row, `c1:${production}`).at(-1)]).toEqual([0, 12, 0]);
        expect([statusOf(row, "s1").at(-1), statusOf(row, "s2").at(-1)]).toEqual(["missing_science_packs", "missing_science_packs"]);
    });
});

describe("normal-labs: the limit at a lab and at every research time, and packs the research does not use", () => {
    const recording = recordings["normal-labs"], cells = runOf("normal-labs").cells, {status, packs} = recording.info;
    const secondsOf = (force: string): number | undefined => {
        const {queue, technologies} = recording.info.forces[force];
        return queue === "none" ? undefined : technologies[queue].seconds;
    };
    const speedOf = (cell: string): number => {
        const {base_speed, speed_bonus} = recording.info.cells[cell].effects;
        return base_speed * (1 + speed_bonus);
    };

    /** The highest count at which a hand starts, for each build */
    const LIMITS: [name: string, speed: number, seconds: number | undefined, limit: number][] = [
        ["bare-15-lab-h16", 1, 15, 1], ["bare-30-lab-h16", 1, 30, 1], ["bare-45-lab-h16", 1, 45, 1], ["bare-60-lab-h16", 1, 60, 1],
        ["bare-120-lab-h16", 1, 120, 1], ["bare-none-lab-h16", 1, undefined, 1],
        ["all-15-lab-h16", 3.5, 15, 1], ["all-30-lab-h16", 3.5, 30, 1], ["all-45-lab-h16", 3.5, 45, 1], ["all-60-lab-h16", 3.5, 60, 1],
        ["all-60-lab-h1", 3.5, 60, 1], ["all-120-lab-h16", 3.5, 120, 1], ["all-none-lab-h16", 3.5, undefined, 1], ["all-none-lab-h1", 3.5, undefined, 1],
        ["all-15-beaconed-h16", 78.2075, 15, 7], ["all-15-beaconed-h1", 78.2075, 15, 7], ["all-30-beaconed-h16", 78.2075, 30, 4],
        ["all-45-beaconed-h16", 78.2075, 45, 3], ["all-60-beaconed-h16", 78.2075, 60, 2], ["all-60-beaconed-h1", 78.2075, 60, 2],
        ["all-120-beaconed-h16", 78.2075, 120, 1], ["all-none-beaconed-h16", 78.2075, undefined, 4], ["all-none-beaconed-h1", 78.2075, undefined, 4],
        // 0.02% below and above a step of the formula
        ["below-15-lab-h16", 51.4477, 15, 4], ["above-15-lab-h16", 51.4683, 15, 5], ["below-15-biolab-h16", 257.2384, 15, 20], ["above-15-biolab-h16", 257.3413, 15, 21],
        ["below-30-lab-h16", 77.1715, 30, 3], ["above-30-lab-h16", 77.2024, 30, 4], ["below-30-biolab-h16", 385.8576, 30, 15], ["above-30-biolab-h16", 386.012, 30, 16],
        ["below-45-lab-h16", 77.1715, 45, 2], ["above-45-lab-h16", 77.2024, 45, 3], ["below-45-biolab-h16", 385.8576, 45, 10], ["above-45-biolab-h16", 386.012, 45, 11],
        ["below-60-lab-h16", 360.1338, 60, 7], ["above-60-lab-h16", 360.2779, 60, 8], ["below-60-biolab-h16", 1800.6690, 60, 35], ["above-60-biolab-h16", 1801.3894, 60, 36],
        ["below-60-biolab-h1", 1800.6690, 60, 35], ["above-60-biolab-h1", 1801.3894, 60, 36],
        ["below-120-lab-h16", 514.4768, 120, 5], ["above-120-lab-h16", 514.6827, 120, 6], ["below-120-biolab-h16", 2572.3842, 120, 25], ["above-120-biolab-h16", 2573.4134, 120, 26],
        ["below-none-lab-h16", 154.3431, undefined, 6], ["above-none-lab-h16", 154.4048, undefined, 7],
        ["below-none-biolab-h16", 771.7153, undefined, 30], ["above-none-biolab-h16", 772.024, undefined, 31],
        // the upper end
        ["upper-97-below-biolab-h16", 1260.5944, 15, 98], ["upper-98-above-biolab-h16", 1260.8465, 15, 99], ["upper-99-above-biolab-h16", 1273.7123, 15, 99],
        ["upper-150-biolab-h16", 1929.6741, 15, 99], ["upper-lab-lab-h16", 1929.6741, 15, 99], ["upper-60-biolab-h16", 7718.6964, 60, 99],
    ];

    test("every build is in the table, with the speed and the research the game reports", () => {
        expect(LIMITS.map(([name]) => name).sort()).toEqual(cells.map(cell => cell.name).sort());
        for (const [name, speed, seconds] of LIMITS) {
            const cell = cells.find(({name: other}) => other === name)!, {effects, force} = recording.info.cells[name];
            // the table has 4 decimals; a step is 40 times as far away as this allows
            expect(speedOf(name) / speed, name).toBeCloseTo(1, 5);
            expect(secondsOf(force), name).toBe(seconds);
            expect([effects.beacons, effects.drain], name).toEqual([cell.beacons, cell.lab ? 100 : 50]);
            expect(recording.info.cells[name].hand, name).toBe(cell.hand);
            if (seconds === undefined) continue;
            // the started pack falls by speed x drain / time in every tick in which the lab takes no new one
            const bar = byTick(recording.cells[name], "bar"), count = byTick(recording.cells[name], "count"), use = speedOf(name) * effects.drain / 100 / (seconds * 60);
            const falls = Array.from({length: 54}, (_, index) => index + 5).filter(t => count(t) === count(t + 1)).map(t => (Number(bar(t)) - Number(bar(t + 1))) / use);
            expect(falls.length, name).toBeGreaterThan(30);
            expect(Math.max(...falls.map(fall => Math.abs(fall - 1))), name).toBeLessThan(1e-6);
        }
    });

    test.each(LIMITS)("%s (speed %f): a hand starts at the limit and none over it", (name, _speed, seconds, limit) => {
        expect(limit).toBe(Math.min(99, Math.max(1, Math.ceil(1.166 * speedOf(name) / (seconds ?? 30)))));
        if (seconds === undefined) {
            const trials = recording.trials[name];
            expect(trials.filter(trial => trial.took).map(trial => trial.set)).toEqual(runOf("normal-labs").stocks.filter(count => count <= limit));
            return;
        }
        const count = byTick(recording.cells[name], "count"), hands = handsOf(recording, name, 0, Infinity);
        // the row of the tick in which the hand starts, and the one after it
        expect(Math.max(...hands.map(hand => Number(count(hand.update))))).toBe(limit);
        expect(Math.max(...hands.map(hand => hand.count))).toBe(limit);
        // before the first hand the arm was at rest at a full chest while the lab held one more
        expect(Array.from({length: hands[0].update}, (_, t) => Number(count(t))).filter(value => value === limit + 1).length).toBeGreaterThanOrEqual(2);
    });

    const rows = recording.rows!, COMING = ["automation-science-pack", "logistic-science-pack", "chemical-science-pack", UNUSED];
    const numbers = (row: string, name: string): number[] => rows[row][name].map(Number);
    const labOf = (row: string): string[] => rows[row].s1.map(value => status[String(value)]);
    /** The counts of a kind at which a hand of it started */
    const startsOf = (row: string, kind: string): number[] => ["1", "top"].filter(arm => rows[row][`h${arm}`]).flatMap(arm => {
        const hand = numbers(row, `h${arm}`), slot = numbers(row, `k${arm}`), count = numbers(row, `c1:${kind}`);
        return hand.flatMap((amount, t) => t > 0 && amount > 0 && hand[t - 1] === 0 && packs[slot[t] - 1] === kind ? [count[t - 1]] : []);
    });
    const upTo = (limit: number) => Array.from({length: limit + 1}, (_, count) => count);

    test("no belt with several kinds of packs ran empty", () => {
        for (const row of Object.keys(rows)) for (const name of Object.keys(rows[row]).filter(name => /^(source|above)_/.test(name))) {
            expect(Math.min(...numbers(row, name).slice(60)), `${row}, ${name}`).toBeGreaterThanOrEqual(8);
        }
    });

    test.each([["missing-lab-h16", [0], 16], ["missing-lab-h1", upTo(4), 5], ["missing-biolab-h1", upTo(18), 19]])(
        "%s: a lab that lacks one kind gets every other kind, also the unused one, up to its limit", (row, starts, last) => {
            expect(new Set(labOf(row).slice(2))).toEqual(new Set(["missing_science_packs"]));
            for (const kind of COMING) {
                expect(startsOf(row, kind), kind).toEqual(starts);
                expect(numbers(row, `c1:${kind}`).at(-1), kind).toBe(last);
            }
            expect(new Set(numbers(row, "c1:production-science-pack"))).toEqual(new Set([0]));
        });

    test.each([["runs-out-lab-h16", [4], 19, [0], 16], ["runs-out-lab-h1", [4, 4], 5, upTo(4), 5]])(
        "%s: the same when one kind runs out", (row, starts, last, unused, unused_last) => {
            const lab = labOf(row);
            expect([lab[81], ...new Set(lab.slice(82))]).toEqual(["working", "missing_science_packs"]);
            for (const kind of COMING.slice(0, 3)) expect([startsOf(row, kind), numbers(row, `c1:${kind}`).at(-1)], kind).toEqual([starts, last]);
            expect([startsOf(row, UNUSED), numbers(row, `c1:${UNUSED}`).at(-1)]).toEqual([unused, unused_last]);
        });

    test.each([["unused-lab-h16", [0], 16], ["unused-lab-h1", upTo(4), 5]])("%s: a lab at work keeps the unused packs, and red science goes on", (row, starts, last) => {
        expect([startsOf(row, UNUSED), numbers(row, `c1:${UNUSED}`).at(-1)]).toEqual([starts, last]);
        expect(new Set(labOf(row).slice(60))).toEqual(new Set(["working"]));
        const red = startsOf(row, "automation-science-pack");
        expect(red.length).toBeGreaterThanOrEqual(10);
        expect(Math.max(...red)).toBe(4);
    });
});
