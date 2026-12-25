import {beforeAll, describe, expect, test} from "vitest";
import {TRAIN_RUNS, type TrainLine, type TrainRun} from "./cases";
import {loadRecording, rowsOf, type InserterRow, type LineRow, type TrainRecording} from "./recording";
import {simulateStanding, standingWagonConfig} from "./simulation";

/**
 * What the game's inserters do when a train arrives, stands and leaves, read from recordings/ without Factorio. A row is
 * read before the game updates its tick: what an update of tick t changes is in row t + 1. Rows are compared one by one and
 * a failure names the first that differs.
 */
const recordings = new Map<string, {recording: TrainRecording; rows: Map<string, LineRow[]>}>();

const rowsFor = (run: string, line: string): LineRow[] => recordings.get(run)!.rows.get(line)!;
const lineOf = (run: string, name: string): TrainLine => TRAIN_RUNS.find(it => it.name === run)!.lines.find(it => it.name === name)!;
const linesOf = (run: string): string[] => TRAIN_RUNS.find(it => it.name === run)!.lines.map(line => line.name);

beforeAll(() => {
    for (const run of TRAIN_RUNS) {
        const recording = loadRecording(run.name);
        recordings.set(run.name, {recording, rows: new Map(run.lines.map(line => [line.name, rowsOf(recording, line.name)]))});
    }
});

/** The first row in which train `k` (from 0) stands at the station, and the first in which it no longer does */
function stand(rows: LineRow[], k = 0): {from: number; to: number} {
    const at = (row: LineRow) => row.trains[k].state === "wait_station" && row.trains[k].station === "station";
    const from = rows.findIndex(at), after = rows.findIndex((row, t) => t > from && !at(row));
    if (from < 0) throw new Error(`train ${k + 1} never stands at the station`);
    return {from, to: after < 0 ? rows.length : after};
}

/** The rows from `from` up to `to` in which an inserter's hand is another than in the row before */
const handChanges = (rows: LineRow[], inserter: number, from: number, to: number): number[] =>
    rows.slice(from, to).filter(row => row.t > 0 && row.inserters[inserter].hand !== rows[row.t - 1].inserters[inserter].hand).map(row => row.t);

const count = (stack: string): number => stack === "" ? 0 : Number(stack.split(":")[1]);
const inSlots = (slots: string[], item = ""): number => slots.filter(slot => slot.startsWith(item)).reduce((sum, slot) => sum + count(slot), 0);
const itemsIn = (row: LineRow): number => row.trains.reduce((sum, train) => sum + inSlots(train.slots), 0)
    + row.inserters.reduce((sum, inserter) => sum + count(inserter.hand) + inserter.chest, 0);

const everyLine = (): [TrainRun, TrainLine, LineRow[]][] => TRAIN_RUNS.flatMap(run => run.lines.map(line => [run, line, rowsFor(run.name, line.name)] as [TrainRun, TrainLine, LineRow[]]));

test("the recordings are of these cases and one game version", () => {
    for (const run of TRAIN_RUNS) {
        const {recording} = recordings.get(run.name)!;
        expect(recording.info.version, run.name).toBe("2.1.24");
        expect(Object.keys(recording.lines).sort(), run.name).toEqual(run.lines.map(line => line.name).sort());
        for (const line of run.lines) expect(recording.lines[line.name], line.name).toHaveLength(run.ticks + 1);
    }
});

describe("in every line", () => {
    test("no item is lost or made in any tick", () => {
        for (const [run, line, rows] of everyLine()) {
            expect(rows.find(row => itemsIn(row) !== itemsIn(rows[0]))?.t, `${run.name} ${line.name}: first row with another total`).toBeUndefined();
        }
    });

    test("nothing goes into or out of a wagon that rolls", () => {
        // the script switches the parked train to automatic at tick 300, and it takes a drop in tick 301, in which it first moves
        const by_script = new Set(["manual-parked 302"]);
        for (const [run, line, rows] of everyLine()) line.trains.forEach((_, k) => {
            const moved = rows.find((row, t) => t > 0 && rows[t - 1].trains[k].wagon_y !== row.trains[k].wagon_y
                && rows[t - 1].trains[k].slots.join() !== row.trains[k].slots.join() && !by_script.has(`${line.name} ${t}`));
            expect(moved?.t, `${run.name} ${line.name} train ${k + 1}`).toBeUndefined();
        });
    });

    test("without a train that may be loaded, both inserters end up waiting for a train", () => {
        for (const line of [...linesOf("next-train").map(name => ["next-train", name]), ...linesOf("departure").map(name => ["departure", name])]) {
            const rows = rowsFor(line[0], line[1]), first = stand(rows), next = stand(rows, 1);
            for (const row of [...rows.slice(20, first.from), ...rows.slice(next.from - 10, next.from)]) {
                for (const inserter of row.inserters) if (inserter.status !== "waiting_for_train") throw new Error(`${line.join(" ")} row ${row.t}: ${inserter.status}`);
            }
        }
    });
});

describe("arrival", () => {
    test("the wagon is found one tick after the train's state changes, for the first and the next train", () => {
        const rows = rowsFor("next-train", "next-train");
        for (const k of [0, 1]) {
            const {from} = stand(rows, k);
            // it stands still a few ticks before its state changes, and nothing happens in them
            expect(rows[from - 1].trains[k].speed).toBeLessThan(0.001);
            expect(rows[from].inserters.map(it => [it.status, it.hand])).toEqual([["waiting_for_source_items", ""], ["waiting_for_source_items", ""]]);
            expect(rows[from + 1].inserters.map(it => [it.status, it.hand, it.pickup, it.drop])).toEqual([
                ["working", "iron-plate:16", "steel-chest", `wagon${k + 1}`], ["working", "copper-plate:16", `wagon${k + 1}`, "steel-chest"]]);
            // the first hand is in the wagon and in the chest four ticks later, and again every eight ticks
            expect(handChanges(rows, 0, from, from + 22)).toEqual([1, 5, 9, 13, 17, 21].map(t => from + t));
            expect(handChanges(rows, 1, from, from + 22)).toEqual([1, 5, 9, 13, 17, 21].map(t => from + t));
        }
    });

    test("the filling inserter takes nothing from its chest before a train stands", () => {
        const rows = rowsFor("next-train", "next-train");
        expect(handChanges(rows, 0, 1, stand(rows).from)).toEqual([]);
        expect(rows[stand(rows).from].inserters[0]).toMatchObject({hand: "", chest: 4000});
    });
});

describe("departure", () => {
    test("a train stands for the ticks of its wait condition", () => {
        for (let phase = 0; phase < 8; phase++) {
            const stack = stand(rowsFor("departure", `stack-${phase}`)), slow = stand(rowsFor("departure", `slow-${phase}`));
            expect([stack.to - stack.from, slow.to - slow.from]).toEqual([120 + phase, 150 + 9 * phase]);
        }
    });

    /** The hand of an inserter in the last row of the stand, in the row after it, and once it has come to rest */
    const around = (name: string, inserter: number): string[] => {
        const rows = rowsFor("departure", name), {to} = stand(rows), next = stand(rows, 1).from;
        return [rows[to - 1], rows[to], rows[next]].map(row => {
            const it = row.inserters[inserter];
            return `${it.hand || "-"}@${it.hand_x.toFixed(2)}`;
        });
    };

    test("a filling hand with items keeps them and waits over the rail, an empty one goes back and stays empty", () => {
        expect(Array.from({length: 8}, (_, phase) => around(`stack-${phase}`, 0))).toEqual([
            ["-@0.31", "-@-0.31", "-@-1.00"],
            // picks up in the tick in which the train leaves
            ["-@-0.31", "iron-plate:16@-1.00", "iron-plate:16@1.20"],
            ["iron-plate:16@-1.00", "iron-plate:16@-0.97", "iron-plate:16@1.20"],
            ["iron-plate:16@-0.97", "iron-plate:16@-0.37", "iron-plate:16@1.20"],
            ["iron-plate:16@-0.37", "iron-plate:16@0.37", "iron-plate:16@1.20"],
            // drops into the wagon in the tick in which the train leaves
            ["iron-plate:16@0.37", "-@1.20", "-@-1.00"],
            ["-@1.20", "-@0.81", "-@-1.00"],
            ["-@0.81", "-@0.31", "-@-1.00"],
        ]);
        expect(Array.from({length: 8}, (_, phase) => around(`slow-${phase}`, 0)[2])).toEqual([
            ...Array(3).fill("iron-plate:4@1.20"), ...Array(4).fill("-@-1.00"), "iron-plate:4@1.20"]);
    });

    test("an emptying hand with items drops them into its chest and waits empty", () => {
        for (const name of linesOf("departure").filter(it => /^(stack|slow)-/.test(it))) {
            const rows = rowsFor("departure", name), {to} = stand(rows), next = stand(rows, 1).from;
            expect(rows[next].inserters[1], name).toMatchObject({hand: "", chest: rows[to].inserters[1].chest + count(rows[to].inserters[1].hand)});
        }
    });

    test("both inserters still act in the tick of the departure, with the wagon that leaves", () => {
        const pickup = rowsFor("departure", "stack-1"), drop = rowsFor("departure", "stack-5");
        const at = stand(pickup).to, dropped = stand(drop).to;
        expect(inSlots(pickup[at - 1].trains[0].slots, "copper") - inSlots(pickup[at].trains[0].slots, "copper")).toBe(16);
        expect(inSlots(drop[dropped].trains[0].slots, "iron") - inSlots(drop[dropped - 1].trains[0].slots, "iron")).toBe(16);
    });

    test("the next wagon gets a kept hand one tick after the train's state changes", () => {
        for (const name of linesOf("departure").filter(it => it !== "five-in-the-chest")) {
            const rows = rowsFor("departure", name), {from} = stand(rows, 1), inserter = rows[from].inserters[0];
            if (inserter.hand === "" || inserter.pickup !== "steel-chest") continue;
            expect(rows[from].inserters[0].status, name).toBe("waiting_for_space_in_destination");
            expect(rows[from + 1].inserters[0].hand, name).toBe("");
            expect(inSlots(rows[from + 1].trains[1].slots, "iron"), name).toBe(count(inserter.hand));
        }
    });

    const resting = (name: string): InserterRow => {
        const rows = rowsFor("departure", name);
        return rows[stand(rows).to - 1].inserters[0];
    };

    test("a hand that waits for room or for more items is kept as it is", () => {
        // the wagon has room for 8 of 16
        expect(resting("room-for-half-a-hand")).toMatchObject({status: "waiting_for_space_in_destination", hand: "iron-plate:8"});
        expect(around("room-for-half-a-hand", 0)[2]).toBe("iron-plate:8@1.20");
        // 5 items left in the wagon: the next wagon fills the hand to 16
        expect(resting("five-in-the-wagon")).toMatchObject({status: "waiting_for_more_items", hand: "copper-plate:5"});
        const rows = rowsFor("departure", "five-in-the-wagon"), {from} = stand(rows, 1);
        expect([rows[from], rows[from + 1]].map(row => row.inserters[0].hand)).toEqual(["copper-plate:5", "copper-plate:16"]);
        // 5 items in the chest: they stay in the hand, train after train
        expect(rowsFor("departure", "five-in-the-chest").at(-1)!.inserters[0].hand).toBe("iron-plate:5");
    });

    test("at a full wagon the filling inserter waits with an empty hand", () => {
        const rows = rowsFor("departure", "full-wagon"), {from, to} = stand(rows);
        expect(handChanges(rows, 0, from, to)).toEqual([]);
        expect(resting("full-wagon")).toMatchObject({status: "waiting_for_source_items", hand: "", chest: 4000});
    });
});

describe("a next train for another item", () => {
    const copperLoaded = (name: string, train = 1): number => {
        const rows = rowsFor("other-item", name), {from, to} = stand(rows, train);
        return inSlots(rows[to - 1].trains[train].slots, "copper") - inSlots(rows[from].trains[train].slots, "copper");
    };

    test("a kept hand that its wagon refuses stops the filling inserter as long as the train stands", () => {
        for (const [name, hand] of [["stack-kept", "iron-plate:16"], ["slow-kept", "iron-plate:4"]]) {
            const rows = rowsFor("other-item", name), {from, to} = stand(rows, 1);
            expect(handChanges(rows, 0, from, to), name).toEqual([]);
            expect(rows[to - 1].inserters[0], name).toMatchObject({status: "waiting_for_space_in_destination", hand, drop: "wagon2"});
            expect(copperLoaded(name), name).toBe(0);
        }
        // a third train that takes iron gets it
        const rows = rowsFor("other-item", "stack-kept"), {from} = stand(rows, 2);
        expect(rows[from + 1].inserters[0].hand).toBe("");
        expect(inSlots(rows[from + 1].trains[2].slots, "iron")).toBe(16);
    });

    test("with an empty hand at the departure the same station loads the other item", () => {
        expect(copperLoaded("stack-empty")).toBe(240);
        expect(copperLoaded("slow-empty")).toBeGreaterThan(0);
    });

    test("one slot that takes the kept hand is enough", () => {
        const rows = rowsFor("other-item", "one-slot-open"), {from} = stand(rows, 1);
        expect([rows[from + 1], rows[from + 5]].map(row => row.inserters[0].hand)).toEqual(["", "copper-plate:16"]);
        expect(rows[from + 1].trains[1].slots[39]).toBe("iron-plate:16");
    });

    test("a part hand of an emptying stack inserter waits for its own item", () => {
        const rows = rowsFor("other-item", "part-hand-other-item"), {from, to} = stand(rows, 1), third = stand(rows, 2).from;
        expect(handChanges(rows, 0, from, to)).toEqual([]);
        expect(rows[to - 1].inserters[0]).toMatchObject({status: "waiting_for_more_items", hand: "copper-plate:5", chest: 0});
        expect(rows[third + 1].inserters[0].hand).toBe("copper-plate:16");
        // a wagon with both items completes the hand from its first slot, then the last slot's item follows
        const both = rowsFor("other-item", "part-hand-both-items"), next = stand(both, 1).from;
        expect([both[next + 1], both[next + 9]].map(row => row.inserters[0].hand)).toEqual(["copper-plate:16", "iron-plate:16"]);
    });
});

describe("a train that stands without being at the stop, or passes", () => {
    /** The rows in a state in which the train stands still, without the first four: a hand on its way finishes its swing in them */
    const still = (name: string, state: string): LineRow[] => rowsFor("standing", name).filter(row => row.trains[0].state === state && row.trains[0].speed === 0).slice(4);
    const moved = (name: string, state: string): number[] => {
        const rows = still(name, state);
        expect(rows.length, `${name} ${state}`).toBeGreaterThan(100);
        return [0, 1].map(inserter => handChanges(rowsFor("standing", name), inserter, rows[0].t, rows.at(-1)!.t + 1).length);
    };

    test("at a red signal, with a full destination, without a path or a schedule it is neither loaded nor emptied", () => {
        for (const [name, state] of [["red-signal", "wait_signal"], ["red-signal-after-station", "wait_signal"],
            ["destination-full", "destination_full"], ["no-path", "no_path"], ["no-schedule", "no_schedule"]]) {
            expect(moved(name, state), name).toEqual([0, 0]);
            expect(still(name, state).find(row => row.inserters.some(it => it.status !== "waiting_for_train"))?.t, name).toBeUndefined();
        }
        // the wagon stands where it stood at the station
        const rows = rowsFor("standing", "red-signal-after-station"), {to} = stand(rows);
        expect(rows[to + 100].trains[0].wagon_y).toBe(rows[to - 1].trains[0].wagon_y);
    });

    test("in manual mode it is worked on, from one tick after it stands", () => {
        for (const [name, first] of [["manual-while-braking", 156], ["creeping", 205], ["red-signal-to-manual", 300]] as const) {
            const rows = rowsFor("standing", name);
            expect(rows[first - 1].trains[0].state === "manual_control" && rows[first - 1].trains[0].speed === 0, name).toBe(false);
            expect(rows[first].trains[0], name).toMatchObject({state: "manual_control", speed: 0});
            expect([handChanges(rows, 0, first - 100, first + 10)[0], handChanges(rows, 1, first - 100, first + 10)[0]], name).toEqual([first + 1, first + 1]);
        }
        // switched at the station, the inserters go on in their cycle
        const rows = rowsFor("standing", "manual-at-station");
        expect(handChanges(rows, 0, 163, 570)).toEqual(Array.from({length: 102}, (_, index) => 164 + 4 * index));
    });

    test("a train that passes, or creeps by in manual mode, is not touched", () => {
        const passing = rowsFor("standing", "passing");
        expect(passing.slice(2).find(row => row.inserters.some(it => it.status !== "waiting_for_train" || it.hand !== ""))?.t).toBeUndefined();
        expect(passing.at(-1)!.trains[0].slots.join()).toBe(passing[0].trains[0].slots.join());
        const creeping = rowsFor("standing", "creeping");
        expect(creeping[204].trains[0].slots.join()).toBe(creeping[50].trains[0].slots.join());
    });
});

describe("the simulator's standing wagon", () => {
    /** The stands of one line: at the station, and in manual mode from the first row in which the train stands.
     * `manual-parked` and the first 50 ticks of `creeping` are left out: they begin in the tick in which the power comes on */
    const STANDS: [run: string, line: string, train: number, from: number, to: number][] = [];
    beforeAll(() => {
        for (const run of TRAIN_RUNS) for (const line of run.lines) line.trains.forEach((_, k) => {
            const rows = rowsFor(run.name, line.name);
            if (!rows.some(row => row.trains[k].station === "station")) return;
            const {from, to} = stand(rows, k);
            STANDS.push([run.name, line.name, k, from, line.name === "manual-at-station" ? 571 : to]);
        });
        STANDS.push(["standing", "manual-while-braking", 0, 156, 701], ["standing", "red-signal-to-manual", 0, 300, 701],
            ["standing", "creeping", 0, 205, 701]);
    });

    const simulated = (run: string, name: string, k: number, from: number, to: number, hands: string[]) => {
        const line = lineOf(run, name), start = rowsFor(run, name)[from];
        // a chest of one item holds what the game's holds then; the two-item chests stay well filled
        const inserters = line.inserters.map((it, index) => it.chest?.length === 1 ? {...it, chest: [[it.chest[0][0], start.inserters[index].chest] as [string, number]]} : it);
        return simulateStanding(standingWagonConfig(inserters, start.trains[k].slots, line.trains[k].filters), to - from, hands);
    };
    const slotsText = (slots: string[]): string => slots.join("|").replace(/\|+$/, "");

    test("has every hand and slot of the game in every tick, from hands at the pickup side", () => {
        let stands = 0;
        const refused: string[] = [];
        for (const [run, name, k, from, to] of STANDS) {
            const rows = rowsFor(run, name);
            if (rows[from].inserters.some(it => it.hand !== "" && it.hand_x > 0)) continue;
            // the simulator's build knows no item that is only in a hand
            if (rows[from].inserters.some(it => it.hand !== "" && inSlots(rows[from].trains[k].slots, it.hand.split(":")[0]) === 0)) { refused.push(`${name} ${k + 1}`); continue; }
            const sim = simulated(run, name, k, from, to, rows[from].inserters.map(it => it.hand));
            for (let t = from + 1; t < to; t++) {
                const row = rows[t], is = sim[t - from - 1];
                const game = `${row.inserters.map(it => it.hand).join(",")} ${slotsText(row.trains[k].slots)}`;
                if (game !== `${is.hands.join(",")} ${slotsText(is.slots)}`) throw new Error(`${run} ${name} train ${k + 1} row ${t}: game ${game}, simulator ${is.hands.join(",")} ${slotsText(is.slots)}`);
            }
            stands++;
        }
        expect(refused).toEqual(["five-in-the-chest 2", "part-hand-other-item 2"]);
        // 62 stands at the station and 3 in manual mode, less the 14 of the next test and the 2 above
        expect(STANDS).toHaveLength(65);
        expect(stands).toBe(49);
    });

    test("goes on as the game from the tick in which a hand kept over the rail is emptied", () => {
        // the simulator's hand starts at the pickup side, so each inserter is compared by itself: the kept one from its drop on
        const compared: string[] = [];
        for (const [run, name, k, from, to] of STANDS) {
            const rows = rowsFor(run, name), kept = rows[from].inserters[0];
            if (kept.hand === "" || kept.hand_x < 0) continue;
            const sim = simulated(run, name, k, from, to, rows[from].inserters.map(it => it.hand));
            const dropped = rows.findIndex((row, t) => t > from && t < to && row.inserters[0].hand === ""), in_sim = sim.findIndex(row => row.hands[0] === "");
            expect(dropped < 0, `${name}: refused in the game and in the simulator`).toBe(in_sim < 0);
            for (let t = 0; dropped >= 0 && dropped + t < to && in_sim + t < sim.length; t++) {
                if (rows[dropped + t].inserters[0].hand !== sim[in_sim + t].hands[0]) throw new Error(`${name} row ${dropped + t}: ${rows[dropped + t].inserters[0].hand}, simulator ${sim[in_sim + t].hands[0]}`);
            }
            for (let t = from + 1; rows[from].inserters.length > 1 && t < to; t++) {
                if (rows[t].inserters[1].hand !== sim[t - from - 1].hands[1]) throw new Error(`${name} emptying, row ${t}: ${rows[t].inserters[1].hand}, simulator ${sim[t - from - 1].hands[1]}`);
            }
            compared.push(`${name} ${k + 1}`);
        }
        expect(compared).toEqual([...[1, 2, 3, 4].map(phase => `stack-${phase} 2`), ...[0, 1, 2, 7].map(phase => `slow-${phase} 2`),
            "room-for-half-a-hand 2", "stack-kept 2", "stack-kept 3", "slow-kept 2", "one-slot-open 2", "creeping 1"]);
    });
});
