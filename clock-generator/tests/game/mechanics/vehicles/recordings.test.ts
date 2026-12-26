import {beforeAll, describe, expect, test} from "vitest";
import {START, VEHICLE_RUNS, type Cell} from "./cases";
import {loadRecording, rowsOf, type Row, type VehicleRecording} from "./recording";
import {containerOf, DRILL_SPEED_BONUS, simulateStanding, simulateWakes} from "./simulation";

/**
 * What the game's inserters and loaders do at a limited wagon, a car, a tank and a vehicle on a belt, read from recordings/
 * without Factorio. A row is read before the game updates its tick: what an update of tick t changes is in row t + 1. Rows are
 * compared one by one and a failure names the first that differs.
 */
const recordings = new Map<string, {recording: VehicleRecording; rows: Map<string, Row[]>}>();

beforeAll(() => {
    for (const run of VEHICLE_RUNS) {
        const recording = loadRecording(run.name);
        recordings.set(run.name, {recording, rows: new Map(run.cells.map(cell => [cell.name, rowsOf(recording, cell.name)]))});
    }
});

const rowsFor = (run: string, cell: string): Row[] => recordings.get(run)!.rows.get(cell)!;
const everyCell = (): [string, Cell, Row[]][] => VEHICLE_RUNS.flatMap(run => run.cells.map(cell => [run.name, cell, rowsFor(run.name, cell.name)] as [string, Cell, Row[]]));

/** The items in a value such as "coal:50||coal:12" or, of a belt lane, "coal:1@96" */
const count = (value: number | string, item = ""): number => String(value).split("|").reduce((sum, stack) =>
    sum + (stack !== "" && stack.startsWith(item) ? Number(stack.split(":")[1].split("@")[0]) : 0), 0);

/** The first tick from which on a value stays what it is at the end */
function settled(rows: Row[], key: string): number {
    let t = rows.length - 1;
    while (t > 0 && rows[t - 1][key] === rows.at(-1)![key]) t--;
    return t;
}

/** The ticks in which the value under `key` is another than in the row before, after the contents were put in */
const changes = (rows: Row[], key: string): Row[] => rows.filter(row => row.t > START && row[key] !== rows[row.t - 1][key]);

test("the recordings are of these cases and one game version", () => {
    for (const run of VEHICLE_RUNS) {
        const {recording} = recordings.get(run.name)!;
        expect(recording.info.version, run.name).toBe("2.1.24");
        expect(Object.keys(recording.cells).sort(), run.name).toEqual(run.cells.map(cell => cell.name).sort());
        for (const cell of run.cells) expect(recording.cells[cell.name], cell.name).toHaveLength(run.ticks + 1);
    }
});

/**
 * The outgoing belt of `bar-empty` ends beside the supply belt of `filter-fill` in the next cell. Both are turbo belts and form one
 * line, so the script took away part of what it fed there: the counters `fed` and `drained` of these two cells are not used
 */
const JOINED_BELTS = ["bar-empty", "filter-fill"];

test("no item is lost or made in any tick", () => {
    const held = /\.(slots|trunk|fuel|ammo|hand|items|line\d)$/;
    for (const [run, cell, rows] of everyCell()) {
        if (run === "loaders" && JOINED_BELTS.includes(cell.name)) continue;
        // a drill makes items: its own test counts them
        if (cell.parts.some(part => part.kind === "drill")) continue;
        const keys = Object.keys(rows[0]).filter(key => held.test(key)), at = (row: Row, field: string) =>
            Object.keys(row).filter(key => key.endsWith(field)).reduce((sum, key) => sum + Number(row[key]), 0);
        const total = (row: Row) => keys.reduce((sum, key) => sum + count(row[key]), 0) + Number(row.ground) - at(row, ".fed") + at(row, ".drained");
        expect(rows.find(row => row.t > START && total(row) !== total(rows[START]))?.t, `${run} ${cell.name}: first row with another total`).toBeUndefined();
    }
});

describe("a wagon limited with the red bar", () => {
    test("takes items only into the slots before it", () => {
        const stack = rowsFor("one-of-each", "bar-fill"), plain = rowsFor("wagon-and-fuel", "bar-fill-plain");
        expect([settled(stack, "wagon.slots"), stack.at(-1)!["wagon.slots"], stack.at(-1)!["in.hand"], stack.at(-1)!["in.status"]])
            .toEqual([73, "iron-plate:100", "iron-plate:12", "waiting_for_space_in_destination"]);
        expect([settled(plain, "wagon.slots"), plain.at(-1)!["wagon.slots"], plain.at(-1)!["in.hand"]]).toEqual([126, "iron-plate:100", "iron-plate:2"]);
    });

    test("stops the inserter before it takes an item when only slots behind it would take one", () => {
        for (const name of ["bar-room-behind", "bar-filter-behind", "bar-no-slot-open"]) {
            const rows = rowsFor("wagon-and-fuel", name);
            for (const key of ["in.hand", "wagon.slots", "in_chest.slots"]) expect(changes(rows, key).map(row => row.t), `${name} ${key}`).toEqual([]);
            expect(rows.at(-1)!["in.status"], name).toBe("waiting_for_source_items");
        }
    });

    test("gives out what lies behind it, the last slot first", () => {
        // the stack inserter keeps a part hand of copper and never comes to the iron in slot 1; the plain one takes all
        const stack = rowsFor("one-of-each", "bar-empty"), plain = rowsFor("wagon-and-fuel", "bar-empty-plain");
        expect(stack[21]["wagon.slots"]).toBe("iron-plate:50|copper-plate:100|copper-plate:84");
        expect([settled(stack, "wagon.slots"), stack.at(-1)!["wagon.slots"], stack.at(-1)!["out.hand"], stack.at(-1)!["out.status"]])
            .toEqual([117, "iron-plate:50", "copper-plate:8", "waiting_for_more_items"]);
        expect(plain[21]["wagon.slots"]).toBe("iron-plate:8|copper-plate:10|copper-plate:6");
        expect([plain.at(-1)!["wagon.slots"], plain.at(-1)!["out_chest.slots"], plain.at(-1)!["out.hand"]]).toEqual(["", "copper-plate:20|iron-plate:8", ""]);
    });

    test("passes items through its one open slot at the speed of the inserter", () => {
        const rows = rowsFor("wagon-and-fuel", "bar-fill-and-empty"), out = changes(rows, "out_chest.slots");
        expect(out.map(row => row.t)).toEqual(Array.from({length: 85}, (_, index) => 25 + 8 * index));
        expect(rows.find(row => String(row["wagon.slots"]).split("|").slice(1).some(slot => slot.startsWith("iron")))?.t).toBeUndefined();
        expect(rows[69]["out.hand"]).toBe("iron-plate:16");
    });
});

describe("fuel and ammunition at a car or a tank", () => {
    test("the slots the game gives them", () => {
        const {car, tank} = recordings.get("one-of-each")!.recording.info.prototypes;
        const fuel = "coal,wood,solid-fuel,rocket-fuel,nuclear-fuel", magazines = "firearm-magazine,piercing-rounds-magazine,uranium-rounds-magazine";
        expect([car.fuel, car.ammo, car.supports_bar]).toEqual([[fuel], [magazines], false]);
        expect([tank.fuel, tank.ammo, tank.supports_bar]).toEqual([[fuel, fuel], ["cannon-shell,explosive-cannon-shell", magazines, "flamethrower-ammo"], false]);
    });

    /** Cells with a filling inserter: what the fuel or ammunition slots hold at the end and from which tick on, and the trunk's first item */
    test.each<[run: string, cell: string, key: string, end: string, tick: number, trunk: number]>([
        ["one-of-each", "coal-into-empty-car", "car.fuel", "coal:50", 49, 49],
        ["one-of-each", "magazines-into-empty-car", "car.ammo", "firearm-magazine:100", 73, 73],
        ["wagon-and-fuel", "coal-into-full-fuel", "car.fuel", "coal:50", 20, 25],
        ["wagon-and-fuel", "wood-into-car-with-coal", "car.fuel", "coal:10", 20, 25],
        ["wagon-and-fuel", "coal-into-tank", "tank.fuel", "coal:50|coal:50", 73, 73],
        ["wagon-and-fuel", "magazines-into-full-slot", "car.ammo", "firearm-magazine:100", 20, 25],
        ["wagon-and-fuel", "piercing-into-car-with-magazines", "car.ammo", "firearm-magazine:10", 20, 25],
        ["wagon-and-fuel", "shells-into-car", "car.ammo", "", 0, 25],
        ["wagon-and-fuel", "shells-into-tank", "tank.ammo", "cannon-shell:100", 73, 73],
        ["wagon-and-fuel", "magazines-into-tank", "tank.ammo", "|firearm-magazine:100", 73, 73],
    ])("%s %s: into %s first, the rest into the trunk", (run, cell, key, end, tick, trunk) => {
        const rows = rowsFor(run, cell);
        expect([rows.at(-1)![key], settled(rows, key)]).toEqual([end, tick]);
        expect(changes(rows, `${key.split(".")[0]}.trunk`)[0].t).toBe(trunk);
    });

    test("one hand is divided between the fuel slot and the trunk", () => {
        const row = rowsFor("wagon-and-fuel", "coal-into-part-fuel")[25];
        expect([row["car.fuel"], row["car.trunk"]]).toEqual(["coal:50", "coal:36"]);
    });

    test("the fuel slot fills up although the trunk is full", () => {
        const rows = rowsFor("wagon-and-fuel", "coal-into-full-trunk");
        expect([rows.at(-1)!["car.fuel"], settled(rows, "car.fuel"), rows.at(-1)!["in.hand"]]).toEqual(["coal:50", 49, "coal:14"]);
    });

    test("no inserter takes from them", () => {
        const coal = rowsFor("one-of-each", "coal-out-of-car"), magazines = rowsFor("wagon-and-fuel", "magazines-out-of-car");
        expect([coal.at(-1)!["car.trunk"], coal.at(-1)!["out.hand"], settled(coal, "car.fuel"), coal.at(-1)!["car.fuel"]]).toEqual(["", "coal:4", 20, "coal:50"]);
        expect([magazines.at(-1)!["car.trunk"], settled(magazines, "car.ammo"), magazines.at(-1)!["car.ammo"]]).toEqual(["", 20, "firearm-magazine:50"]);
        // of coal that passes through an empty car, the taker gets none before the fuel slot is full
        const through = rowsFor("wagon-and-fuel", "coal-through-car");
        expect([changes(through, "in.hand")[0].t, changes(through, "out.hand")[0].t, through[50]["car.fuel"]]).toEqual([21, 50, "coal:50"]);
    });

    test("a vehicle that stands burns nothing and does not fuel itself from its trunk", () => {
        for (const [run, cell, rows] of everyCell()) for (const key of Object.keys(rows[0]).filter(it => it.endsWith(".burning")))
            expect(rows.find(row => row[key] !== "")?.t, `${run} ${cell.name}`).toBeUndefined();
        expect(changes(rowsFor("wagon-and-fuel", "coal-in-trunk-only"), "car.trunk")).toEqual([]);
    });
});

/** Row by row, what a drop into a car changes there: the coal that the fuel slot and the trunk get, and the state then shown for the inserter that waits */
const dropsInto = (rows: Row[], from: number): [t: number, fuel: number, trunk: number, waiting: string][] => rows.slice(from).flatMap(row => {
    const [fuel, trunk] = ["car.fuel", "car.trunk"].map(key => count(row[key], "coal") - count(rows[row.t - 1][key], "coal"));
    return fuel || trunk ? [[row.t, fuel, trunk, String(row["out.status"])]] : [];
});
const every8 = (from: number) => Array.from({length: Math.floor((100 - from) / 8) + 1}, (_, index) => from + 8 * index);
const own = (cell: string) => rowsFor("own-slots", cell);

describe("the fuel slot of a car: a drill, and an inserter that waits", () => {
    test("a drill's coal goes into the fuel slot until it is full, then into the trunk", () => {
        const empty = own("drill-into-empty-fuel"), part = own("drill-into-part-fuel");
        expect(dropsInto(empty, 1).map(([t, fuel, trunk]) => [t, fuel, trunk])).toEqual(every8(10).map(t => [t, 1, 0]));
        expect(dropsInto(part, 1).map(([t, fuel, trunk]) => [t, fuel, trunk])).toEqual(every8(10).map((t, index) => index < 4 ? [t, 1, 0] : [t, 0, 1]));
        expect([empty[100], part[100]].map(row => [row["car.fuel"], row["car.trunk"]])).toEqual([["coal:12", ""], ["coal:50", "coal:8"]]);
        for (const cell of ["drill-into-empty-fuel", "drill-into-part-fuel"]) {
            const {speed_bonus, productivity_bonus} = recordings.get("own-slots")!.recording.info.cells[cell].drill;
            expect([speed_bonus, productivity_bonus], cell).toEqual([DRILL_SPEED_BONUS, 0]);
        }
    });

    test("a drop that goes into the fuel slot alone wakes the inserter that waits at the car", () => {
        // a woken inserter with a part hand is "working" for one row, although nothing is there for it
        const inserter = dropsInto(own("coal-beside-part-hand"), START + 1);
        expect(inserter.map(([t, fuel, trunk]) => [t, fuel, trunk])).toEqual(every8(25).map((t, index) => [t, index < 3 ? 16 : index === 3 ? 2 : 0, index < 3 ? 0 : index === 3 ? 14 : 16]));
        for (const [cell, from] of [["coal-beside-part-hand", START + 1], ["drill-into-empty-fuel", 2], ["drill-into-part-fuel", 2]] as const) {
            const rows = own(cell).slice(from), drops = dropsInto(own(cell), from).map(([t]) => t);
            expect(rows.find(row => row["out.hand"] !== "iron-plate:4")?.t, cell).toBeUndefined();
            expect(rows.filter(row => row["out.status"] === "working").map(row => row.t), cell).toEqual(drops);
            expect(rows.find(row => !drops.includes(row.t) && row["out.status"] !== "waiting_for_more_items")?.t, cell).toBeUndefined();
        }
    });

    test("a build of an earlier run comes out the same again", () => {
        expect(own("coal-through-car")).toEqual(rowsFor("wagon-and-fuel", "coal-through-car").slice(0, 101));
    });
});

describe("a loader", () => {
    const loaders = (cell: string) => rowsFor("loaders", cell);

    test("fills and empties a standing wagon at the speed of its belt", () => {
        for (const [cell, ticks] of [["through", 8], ["fast-through", 4]] as const) {
            // two items, one from each lane, every so many ticks
            const rows = loaders(cell), out = changes(rows, "away.drained").slice(-20);
            expect(out.at(-1)!.t - out[0].t, cell).toBe(19 * ticks);
            expect(Number(out.at(-1)!["away.drained"]) - Number(out[0]["away.drained"]), cell).toBe(38);
        }
        expect([360, 600].map(t => loaders("express-through")[t]["away.drained"]).map((value, _, all) => Number(value) - Number(all[0]))).toEqual([0, 180]);
        const fills = rowsFor("one-of-each", "loader-fills"), empties = rowsFor("one-of-each", "loader-empties"), stacked = loaders("stacked-supply");
        expect(count(fills[600]["wagon.slots"]) - count(fills[100]["wagon.slots"])).toBe(500);
        expect(count(empties[100]["wagon.slots"]) - count(empties[600]["wagon.slots"])).toBe(500);
        // from a belt with stacks of 4
        expect(count(stacked[700]["wagon.slots"]) - count(stacked[100]["wagon.slots"])).toBe(2400);
    });

    test("keeps to the bar and to the filters, and takes from behind the bar", () => {
        const bar = loaders("bar-fill"), filter = loaders("filter-fill"), out = loaders("bar-empty");
        expect([bar.at(-1)!["wagon.slots"], settled(bar, "wagon.slots")]).toEqual(["iron-plate:100", 145]);
        expect([filter[143], filter[243], filter.at(-1)!].map(row => row["wagon.slots"]))
            .toEqual(["||iron-plate:98", "|iron-plate:98|iron-plate:100", "|iron-plate:100|iron-plate:100|iron-plate:100"]);
        expect(out[21]["wagon.slots"]).toBe("iron-plate:50|copper-plate:51|copper-plate:48");
        expect(["wagon.slots", "out.line1", "out.line2", "away.items"].map(key => out.at(-1)![key])).toEqual(["", "", "", ""]);
    });

    test("finds the wagon 2.5 tiles from its middle and not 3.5", () => {
        const rows = loaders("wagon-ends");
        expect([rows.at(-1)!["in1.container"], rows.at(-1)!["in2.container"]]).toEqual(["wagon", ""]);
        expect(count(rows.at(-1)!["wagon.slots"], "copper-plate")).toBe(0);
    });

    test("does nothing at a car", () => {
        for (const [cell, loader] of [["coal-into-car", "in"], ["coal-out-of-car", "out"]]) {
            const rows = loaders(cell);
            expect(rows.find(row => row[`${loader}.container`] !== "")?.t, cell).toBeUndefined();
            for (const key of ["car.fuel", "car.trunk"]) expect(changes(rows, key), `${cell} ${key}`).toEqual([]);
        }
    });
});

describe("a vehicle on a belt", () => {
    /** The drops into and the hands out of the vehicle */
    const passes = (rows: Row[], id: string) => [1, -1].map(sign => changes(rows, `${id}.trunk`)
        .map(row => count(row[`${id}.trunk`]) - count(rows[row.t - 1][`${id}.trunk`])).filter(moved => moved * sign > 0));
    const sum = (moved: number[]) => moved.reduce((all, one) => all + one, 0);

    test("moves at the belt's speed until its middle has left the belt, and keeps its orientation", () => {
        for (const [cell, speed] of [["tank-basic", 0.03125], ["tank-fast", 0.0625], ["tank-express", 0.09375], ["tank-turbo-plain", 0.125]] as const) {
            const rows = rowsFor("on-belts", cell);
            expect(rows.slice(1, 200).find(row => Number(rows[row.t - 1]["tank.y"]) - Number(row["tank.y"]) !== speed)?.t, cell).toBeUndefined();
        }
        // the belt ends at -21
        expect(rowsFor("one-of-each", "tank-past-gap").at(-1)!["tank.y"]).toBe(-21.125);
        const missing = rowsFor("on-belts", "car-missing-tile"), corner = rowsFor("on-belts", "car-round-a-corner");
        expect([settled(missing, "car.y"), missing.at(-1)!["car.y"]]).toEqual([89, 4.875]);
        expect([corner.at(-1)!["car.x"], corner.at(-1)!["car.y"]].map(at => Math.round(Number(at) * 10) / 10)).toEqual([4, -4.5]);
        expect(corner.find(row => row["car.orientation"] !== 0)?.t).toBeUndefined();
    });

    test("is not touched by an inserter whose drop or pickup place lies on the belt", () => {
        for (const [cell, id] of [["car-past-belt-side", "car"], ["tank-on-two-belts", "tank"]]) {
            const rows = rowsFor("one-of-each", cell);
            expect(changes(rows, `${id}.trunk`), cell).toEqual([]);
            expect(rows.find(row => row["in.drop"] === id || row["out.pickup"] === id)?.t, cell).toBeUndefined();
        }
    });

    /** Past inserters with one empty tile between them and the belt: the drops in with their items, and the hands out with theirs */
    test.each<[run: string, cell: string, id: string, drops: number, dropped: number, hands: number, taken: number]>([
        ["on-belts", "tank-basic", "tank", 15, 239, 14, 224],
        ["on-belts", "tank-fast", "tank", 8, 127, 7, 112],
        ["on-belts", "tank-express", "tank", 5, 79, 5, 79],
        ["one-of-each", "tank-past-gap", "tank", 4, 63, 4, 63],
        ["on-belts", "car-basic", "car", 12, 191, 12, 191],
        ["one-of-each", "car-past-gap", "car", 3, 47, 3, 47],
        ["on-belts", "car-sideways", "car", 3, 47, 3, 47],
        ["on-belts", "tank-basic-plain", "tank", 2, 7, 2, 7],
        ["on-belts", "tank-turbo-plain", "tank", 1, 3, 1, 3],
        ["on-belts", "tank-turbo-normal-stack", "tank", 2, 31, 2, 31],
    ])("%s %s", (run, cell, id, drops, dropped, hands, taken) => {
        const rows = rowsFor(run, cell), [into, out] = passes(rows, id);
        expect([into.length, sum(into), out.length, -sum(out)]).toEqual([drops, dropped, hands, taken]);
        // with nothing to drop into, the filling inserter has put one item on the ground
        expect(rows.at(-1)!.ground).toBe(1);
    });

    test("gets more on a slow piece of a fast belt, and is filled without end where a tile is missing", () => {
        const slow = passes(rowsFor("on-belts", "tank-slow-piece"), "tank")[0], stopped = passes(rowsFor("on-belts", "car-missing-tile"), "car")[0];
        expect([slow.length, sum(slow)]).toEqual([15, 239]);
        expect([stopped.length, sum(stopped)]).toEqual([103, 1647]);
    });

    test("stops behind the one before it", () => {
        const rows = rowsFor("on-belts", "two-tanks"), last = rows.at(-1)!;
        expect([last["tank1.y"], last["tank2.y"]]).toEqual([-6.125, -3.5]);
        // a part hand from the first tank waits at the second for more of its item
        expect([last["out.hand"], last["out.status"]]).toEqual(["iron-plate:15", "waiting_for_more_items"]);
    });
});

describe("the simulator's standing wagon and vehicle", () => {
    const standing = () => everyCell().filter(([run, cell]) => run !== "own-slots" && cell.parts.some(part => part.kind === "inserter") && !cell.parts.some(part => part.kind === "belt"));
    /** Cells whose items go into a fuel or an ammunition slot, which the simulator does not have: how many end there */
    const INTO_OWN_SLOTS: Record<string, number> = {"coal-into-empty-car": 50, "magazines-into-empty-car": 100, "coal-into-part-fuel": 10, "coal-into-tank": 100,
        "shells-into-tank": 100, "magazines-into-tank": 100};

    test("compared with the game in every tick", () => {
        const equal: string[] = [], own_slots: string[] = [], other: string[] = [], refused: string[] = [];
        for (const [, cell, rows] of standing()) {
            const container = containerOf(cell), slots = container.kind === "wagon" ? "wagon.slots" : `${container.id}.trunk`;
            let sim;
            try {sim = simulateStanding(cell, rows.length - 1 - START);} catch (error) {
                expect(String(error)).toContain("is blocked and cannot hold");
                refused.push(cell.name);
                continue;
            }
            const game = (index: number) => rows[START + 1 + index];
            const hand = sim.findIndex((row, index) => Object.entries(row.hands).some(([id, held]) => held !== game(index)[`${id}.hand`]));
            const slot = sim.findIndex((row, index) => row.slots !== game(index)[slots]);
            if (hand < 0 && slot < 0) {equal.push(cell.name); continue;}
            other.push(`${cell.name}: hand ${hand < 0 ? "equal" : game(hand).t}, slots ${slot < 0 ? "equal" : game(slot).t}`);
            if (!(cell.name in INTO_OWN_SLOTS)) continue;
            // the game's fuel and ammunition slots hold what its trunk has less than the simulator's, in every tick
            const own = (row: Row) => count(row[`${container.id}.fuel`]) + count(row[`${container.id}.ammo`]);
            const wrong = sim.findIndex((row, index) => count(row.slots) - count(game(index)[slots]) !== own(game(index)) - own(rows[START]));
            expect(wrong < 0 ? undefined : game(wrong).t, `${cell.name}: first row in which the missing items are elsewhere`).toBeUndefined();
            expect(own(rows.at(-1)!) - own(rows[START]), cell.name).toBe(INTO_OWN_SLOTS[cell.name]);
            own_slots.push(cell.name);
        }
        expect(equal).toEqual(["bar-fill", "bar-empty", "coal-out-of-car", "bar-fill-plain", "bar-filter-behind", "bar-no-slot-open", "bar-empty-plain",
            "coal-into-full-fuel", "wood-into-car-with-coal", "magazines-into-full-slot", "piercing-into-car-with-magazines", "magazines-out-of-car", "shells-into-car"]);
        expect(own_slots.sort()).toEqual(Object.keys(INTO_OWN_SLOTS).sort());
        expect(other).toEqual([
            "coal-into-empty-car: hand equal, slots 25", "magazines-into-empty-car: hand equal, slots 25", "coal-into-part-fuel: hand equal, slots 25",
            // the simulator's taker gets coal from the first drop on, and its filler takes none for a full trunk
            "coal-through-car: hand 25, slots 49", "coal-into-full-trunk: hand 21, slots equal",
            "coal-into-tank: hand equal, slots 25", "shells-into-tank: hand equal, slots 25", "magazines-into-tank: hand equal, slots 25"]);
        // items behind the bar with an inserter that fills
        expect(refused).toEqual(["bar-room-behind", "bar-fill-and-empty"]);
    });

    /**
     * A known difference: the simulator has no fuel slot. All coal goes into its trunk, so the trunk differs from the game's in every row
     * from the first drop on, by the coal that the game's fuel slot got. When the simulator gets the slot, the trunk is to be equal. The hands and wakes are to stay equal
     */
    test.each<[cell: string, from: number, first: number, more: number]>([
        ["coal-beside-part-hand", START, 25, 50],
        ["drill-into-empty-fuel", 1, 10, 12],
        ["drill-into-part-fuel", 1, 10, 4],
    ])("own-slots %s: the hands and wakes are equal, the trunk is not", (name, from, first, more) => {
        const cell = everyCell().find(([run, {name: it}]) => run === "own-slots" && it === name)![1], rows = own(name);
        // the row in which the contents are put in is not compared: the inserters have not acted yet
        const sim = simulateWakes(cell, 100 - from).map((row, index) => ({...row, game: rows[from + index]})).slice(1);
        expect(sim.find(({hands, game}) => Object.entries(hands).some(([id, held]) => held !== game[`${id}.hand`]))?.game.t, "first row with another hand").toBeUndefined();
        expect(sim.find(({states, game}) => Object.entries(states).some(([id, state]) => state !== game[`${id}.status`]))?.game.t, "first row with another state").toBeUndefined();
        expect(sim.filter(({slots, game}) => slots !== game["car.trunk"]).map(({game}) => game.t), "rows with another trunk").toEqual(Array.from({length: 101 - first}, (_, index) => first + index));
        expect(sim.find(({slots, game}) => count(slots) - count(game["car.trunk"]) !== count(game["car.fuel"]) - count(rows[from]["car.fuel"]))?.game.t, "first row in which the missing coal is elsewhere").toBeUndefined();
        expect(count(sim.at(-1)!.slots) - count(sim.at(-1)!.game["car.trunk"])).toBe(more);
    });
});
