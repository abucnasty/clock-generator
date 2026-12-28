import {describe, expect, test} from "vitest";
import {firstTick, ledger, statusSpans} from "./checks";
import {DETAIL_RUNS} from "./detail-cases";
import {type DetailRow, detailRowsOf, type FuelRecording, INVENTORY, inventoryAt, loadRecording, scenarioOf, statusName} from "./recording";

/**
 * The retained recordings of the detailed burner runs (detail-cases.ts, probe.lua), read offline: modules and beacons on
 * a biochamber, fuel that spoils, fuel that pays for exactly its crafts, other fuels and qualities, and circuits. Every
 * figure is the game's or its prototypes'; none comes from the simulator. See README.md.
 */
const modules = loadRecording("modules");
const stops = loadRecording("modules-stops");
const hand1 = loadRecording("modules-feed-hand-1");
const hand4 = loadRecording("modules-feed-hand-4");
const spoiling = loadRecording("spoiling");
const exact = loadRecording("exact");
const fuels = loadRecording("fuels-and-circuits");
const qualities = loadRecording("fuel-quality");

const names = (recording: FuelRecording) => recording.info.scenarios.map(scenario => scenario.name);
const caseOf = (run: string, name: string) => DETAIL_RUNS.find(it => it.name === run)!.scenarios.find(it => it.name === name)!;
/** A tick's energy with the effects of modules and beacons, J */
const usageOf = (recording: FuelRecording, name: string, row: DetailRow) => scenarioOf(recording, name).energy_usage * (1 + row.consumption_bonus);
const lastOf = <T>(rows: T[]): T => rows[rows.length - 1];
/** The items in the slot as they change: the first count, then every other */
const counts = (rows: DetailRow[]) => rows.map(row => row.slot_count).filter((count, k, all) => k === 0 || count !== all[k - 1]);

describe("what the prototypes say", () => {
    const {burners, fuels: accepted, burnt_results} = fuels.info.prototypes!;

    test("no fuel these burners take leaves anything behind when it is burned", () => {
        expect(Object.entries(accepted).filter(([, fuel]) => fuel.burnt_result !== "none")).toEqual([]);
        // the only item of the game with a burnt result is a nuclear fuel
        expect(burnt_results).toEqual({"uranium-fuel-cell": {categories: ["nuclear"], result: "depleted-uranium-fuel-cell"}});
        expect([...new Set(Object.values(burners).flatMap(burner => burner.fuel_categories))].sort()).toEqual(["chemical", "food", "nutrients"]);
    });

    test("nutrients are the only fuel of the biochamber and bioflux of the spawner; both spoil to spoilage", () => {
        const of = (category: string) => Object.keys(accepted).filter(name => accepted[name].categories.includes(category));
        expect([of("nutrients"), of("food")]).toEqual([["nutrients"], ["bioflux"]]);
        expect([accepted.nutrients.spoil_ticks, accepted.nutrients.spoil_result]).toEqual([18000, "spoilage"]);
        expect([accepted.bioflux.spoil_ticks, accepted.bioflux.spoil_result]).toEqual([432000, "spoilage"]);
    });

    test("only the biochamber has module slots, and every burner but the spawner takes a circuit wire", () => {
        expect(Object.entries(burners).filter(([, burner]) => burner.module_slots > 0).map(([name, burner]) => [name, burner.module_slots])).toEqual([["biochamber", 4]]);
        expect(Object.entries(burners).filter(([, burner]) => burner.circuit_wire_distance === 0).map(([name]) => name)).toEqual(["captive-biter-spawner"]);
    });
});

describe("a biochamber with modules and beacons", () => {
    // the effect on energy usage the game reports: the modules' sum and the beacons' by their number, -0.8 at the least
    const EFFECT: Record<string, number> = {none: 0, speed: 2, productivity: 3.2, efficiency: -0.3, floor: -0.8, quality: 0, "one-of-each": 1, "beacon-1": 2.1,
        "beacon-1-floor": -0.8, "beacons-3-efficiency": 0.7217, "beacons-3": 6.837, "beacons-6": 8.3433, "beacons-8": 9.1388, "beacons-8-legendary": 13.098, "beacons-12": 7.2727};

    test.each(names(modules))("%s: the burn and the buffer follow the effect on energy usage", name => {
        const scenario = scenarioOf(modules, name), rows = detailRowsOf(modules, name);
        for (const row of rows) {
            expect(row.consumption_bonus).toBeCloseTo(EFFECT[name], 10);
            expect(row.heat_capacity).toBeCloseTo(scenario.energy_usage * (1 + EFFECT[name]) * 16 / 15, 6);
        }
        expect(ledger(rows, usageOf(modules, name, rows[0]), rows[0].heat_capacity, scenario.fuel_value)).toEqual([]);
        // from tick 2 it works every tick with a full buffer
        for (const row of rows.slice(1)) expect(row.heat).toBeCloseTo(row.heat_capacity, 6);
        // the fuel burned over the run: the buffer once, then a tick of usage for each tick of work
        const burned = (rows[0].slot_count - lastOf(rows).slot_count) * scenario.fuel_value - lastOf(rows).remaining;
        expect(burned).toBeCloseTo(rows[0].heat_capacity + (rows.length - 2) * usageOf(modules, name, rows[0]), 1);
    });

    test.each(names(stops).filter(name => !name.endsWith("runout") && name !== "floor-full-output"))("%s: stopped it holds a fifteenth of a tick and burns nothing; the restart makes a fifteenth of a tick", name => {
        const rows = detailRowsOf(stops, name), usage = usageOf(stops, name, rows[0]);
        const [span] = statusSpans(stops, rows, "full_output").filter(([from]) => from >= 600);
        const resume = firstTick(rows, (row, k) => k > span[0] && rows[k - 1].remaining - row.remaining > 0);
        expect(resume).toBe(901);
        for (let t = span[0]; t < resume; t++) {
            expect(rows[t].heat).toBeCloseTo(usage / 15, 5);
            expect(rows[t].remaining).toBe(rows[span[0]].remaining);
        }
        expect(rows[resume - 1].remaining - rows[resume].remaining).toBeCloseTo(usage * 16 / 15, 5);
        const step = rows[resume + 1].progress - rows[resume].progress;
        expect(rows[resume].progress).toBeCloseTo(step / 15, 12);
    });

    // [run, case, the tick it stops in, the tick the output is emptied in]
    test.each([[stops, "floor-full-output", 721, 900], [exact, "biochamber-fraction-restart-output", 313, 600]] as const)(
        "a bonus bar that is full before its craft stops the machine in the craft, with a full buffer (case %#)", (recording, name, stop, emptied) => {
            const rows = detailRowsOf(recording, name), usage = usageOf(recording, name, rows[0]);
            for (let t = stop; t < emptied; t++) {
                expect(statusName(recording, rows[t])).toBe("full_output");
                expect(rows[t].heat).toBeCloseTo(rows[t].heat_capacity, 6);
                expect([rows[t].remaining, rows[t].progress, rows[t].finished]).toEqual([rows[stop].remaining, rows[stop].progress, rows[stop].finished]);
            }
            expect(rows[stop].progress).toBeLessThan(1);
            expect(rows[stop].bonus).toBeCloseTo(1, 12);
            // the first tick back is a whole one
            expect(rows[emptied].remaining - rows[emptied + 1].remaining).toBeCloseTo(usage, 5);
        });

    test.each(names(stops).filter(name => name.endsWith("runout")))("%s: it works its buffer down, waits with its progress kept and goes on two ticks after the fuel", name => {
        const rows = detailRowsOf(stops, name);
        const span = statusSpans(stops, rows, "no_fuel")[0];
        expect(span[1]).toBe(499);
        for (let t = span[0]; t <= span[1]; t++) expect([rows[t].heat, rows[t].remaining, rows[t].progress]).toEqual([0, 0, rows[span[0]].progress]);
        expect([rows[500].slot_count, rows[501].slot_count]).toEqual([2, 1]);
        expect(rows[501].heat).toBe(rows[501].heat_capacity);
        expect(rows[501].progress).toBe(rows[500].progress);
        expect(rows[502].progress).toBeGreaterThan(rows[501].progress);
    });
});

describe("an inserter filling a biochamber that burns fast", () => {
    // 180 buffers of energy in whole nutrients, at least 5
    const LIMIT: Record<string, number> = {floor: 5, "beacons-3": 7, "beacons-6": 8, "beacons-8": 9, high: 12};

    test.each(Object.keys(LIMIT))("%s: a hand of one stops at the nutrients that hold 180 buffers", name => {
        const rows = detailRowsOf(hand1, `${name}-idle`);
        expect(Math.max(5, Math.ceil(rows[0].heat_capacity * 180 / 2e6))).toBe(LIMIT[name]);
        expect(Math.max(...rows.map(row => row.slot_count))).toBe(LIMIT[name]);
        expect(lastOf(rows).slot_count).toBe(LIMIT[name]);
    });

    test("larger hands drop whole while the slot is below the limit", () => {
        for (const recording of [hand1, hand4]) for (const name of names(recording)) {
            const rows = detailRowsOf(recording, name), limit = LIMIT[name.replace(/-(idle-stack|idle|work)$/, "")];
            for (let t = 1; t < rows.length; t++) if (rows[t].slot_count > rows[t - 1].slot_count) expect(rows[t - 1].slot_count, `${name} t=${t}`).toBeLessThan(limit);
        }
        expect(counts(detailRowsOf(hand1, "high-idle-stack"))).toEqual([0, 5, 10, 15]);
        expect(counts(detailRowsOf(hand4, "beacons-3-idle"))).toEqual([0, 4, 8]);
        expect(counts(detailRowsOf(hand4, "beacons-8-idle"))).toEqual([0, 4, 8, 12]);
        // a working machine at the limit less one, and a stack inserter's hand of 16
        expect(Math.max(...detailRowsOf(hand4, "high-work").map(row => row.slot_count))).toBe(27);
    });
});

describe("fuel that spoils", () => {
    test("partly spoiled nutrients and bioflux give their full energy", () => {
        for (const name of ["biochamber-fresh", "biochamber-half", "biochamber-nearly"]) {
            const rows = detailRowsOf(spoiling, name);
            expect(rows.findIndex(row => row.slot_count === 0), name).toBe(240);
            expect(firstTick(rows, row => statusName(spoiling, row) === "no_fuel"), name).toBe(482);
        }
        // the item is lit at 6 MJ, less what the top-up took
        const rows = detailRowsOf(spoiling, "spawner-half");
        expect(rows[179].slot_spoiled).toBeGreaterThan(0.5);
        expect(rows[180].remaining).toBeCloseTo(6e6 - 1000 / 9, 3);
    });

    test("an item that burns goes on when its time is over", () => {
        const rows = detailRowsOf(spoiling, "biochamber-while-burning");
        expect(rows[60].burning).toBe("nutrients");
        for (let t = 2; t < 240; t++) expect(rows[t - 1].remaining - rows[t].remaining).toBeCloseTo(25000 / 3, 5);
        const spawner = detailRowsOf(spoiling, "spawner-while-burning");
        expect([lastOf(spawner).burning, statusName(spoiling, lastOf(spawner))]).toEqual(["bioflux", "working"]);
    });

    test.each([["biochamber-slot-working", 4], ["biochamber-slot-idle", 5], ["biochamber-slot-run-out", 3], ["spawner-slot-working", 3], ["spawner-slot-disabled", 3]] as const)(
        "%s: what spoils in the slot goes to the trash slot, and new fuel is taken as ever", (name, items) => {
            const rows = detailRowsOf(spoiling, name);
            expect([rows[110].slot_count, rows[111].slot_count]).toEqual([items, 0]);
            expect(inventoryAt(rows, 110, INVENTORY.trash)).toBe("");
            expect(inventoryAt(rows, 111, INVENTORY.trash)).toBe(`spoilage=${items}`);
            // the item that burns is not touched
            expect(rows[111].burning).toBe(rows[110].burning);
            expect(statusName(spoiling, rows[699])).toBe(name.endsWith("working") ? "working" : "no_fuel");
            const refuelled = caseOf("spoiling", name).actions!.at(-1)!.t;
            expect([rows[refuelled].slot_count, rows[refuelled + 1].slot_count]).toEqual([2, 1]);
            expect(rows[refuelled + 2].progress).toBeGreaterThan(rows[refuelled + 1].progress);
        });

    test.each(["biochamber-feed-slot", "spawner-feed-slot"])("%s: an inserter fills the slot again after its fuel spoiled", name => {
        const rows = detailRowsOf(spoiling, name);
        expect([rows[110].slot_count, rows[111].slot_count]).toEqual([8, 0]);
        expect(rows[147].slot_count).toBe(4);
        expect(inventoryAt(rows, 1300, INVENTORY.trash)).toBe("spoilage=8");
    });

    test("fuel that spoils in the hand is put in the output: a biochamber then never empties its craft, a spawner goes on", () => {
        for (const name of ["biochamber-feed-hand", "spawner-feed-hand"]) {
            const rows = detailRowsOf(spoiling, name);
            expect([rows[9].hand_item, rows[10].hand_item, rows[15].hand, rows[16].hand]).toEqual([caseOf("spoiling", name).fuel, "spoilage", 4, 0]);
            expect(inventoryAt(rows, 16, INVENTORY.output)).toBe("spoilage=4");
            // the next hand brings fuel, and the machine starts
            expect(rows[40].slot_count).toBe(3);
        }
        const blocked = detailRowsOf(spoiling, "biochamber-feed-hand");
        for (let t = 221; t <= 1300; t++) expect([statusName(spoiling, blocked[t]), blocked[t].progress, blocked[t].finished]).toEqual(["full_output", 1, 0]);
        const spawner = detailRowsOf(spoiling, "spawner-feed-hand");
        expect([lastOf(spawner).finished, statusName(spoiling, lastOf(spawner)), inventoryAt(spawner, 1300, INVENTORY.output)]).toEqual([2, "working", "spoilage=4"]);
    });

    test("fresh fuel on old makes one stack with the mean of their spoiled shares by count", () => {
        for (const [name, t, fresh] of [["biochamber-fresh-on-old", 50, 0], ["spawner-fresh-on-old", 50, 0], ["biochamber-feed-on-old", 16, null]] as const) {
            const rows = detailRowsOf(spoiling, name), before = rows[t - 1], after = rows[t], added = after.slot_count - before.slot_count;
            const put = fresh ?? before.hand_spoiled;
            expect(after.slot_spoiled, name).toBeCloseTo((before.slot_spoiled * before.slot_count + put * added) / after.slot_count, 3);
        }
    });
});

describe("fuel that pays for exactly its crafts", () => {
    test("a biochamber finishes the last craft on what rounding leaves in the buffer", () => {
        // one nutrient, two crafts of 120 ticks: 6.7e-9 J are left for the tick that ends the second
        const rows = detailRowsOf(exact, "biochamber-two-crafts");
        expect(rows[241].remaining).toBe(0);
        expect(rows[241].heat).toBeGreaterThan(0);
        expect(rows[241].heat).toBeLessThan(1e-8);
        expect(rows[241].progress).toBeLessThan(1);
        // two crafts and, at a bonus of +50%, a third product
        expect([rows[241].finished, rows[242].finished]).toEqual([1, 3]);
        expect(rows[242].progress).toBeLessThan(1e-14);
        expect(statusName(exact, rows[242])).toBe("no_fuel");
        // three nutrients, four crafts of 180 ticks
        const four = detailRowsOf(exact, "biochamber-four-crafts");
        expect([four[721].finished, four[722].finished, statusName(exact, four[722])]).toEqual([4, 6, "no_fuel"]);
    });

    test.each([["stone-three-crafts", 577, 2], ["steel-three-crafts", 289, 2], ["stone-one-craft-refuelled", 193, 0]] as const)(
        "%s: a furnace has nothing left, and its last craft waits a few 1e-15 short", (name, out, finished) => {
            const rows = detailRowsOf(exact, name);
            expect([rows[out].heat, rows[out].remaining, rows[out].finished, statusName(exact, rows[out])]).toEqual([0, 0, finished, "no_fuel"]);
            expect(rows[out].progress).toBeLessThan(1);
            expect(rows[out].progress).toBeGreaterThan(1 - 1e-14);
        });

    test("fuel put in finishes the waiting craft in the second tick after", () => {
        const rows = detailRowsOf(exact, "stone-one-craft-refuelled");
        expect([400, 401, 402].map(t => rows[t].finished)).toEqual([0, 0, 1]);
        expect(rows[402].progress).toBeCloseTo(1 / 192, 12);
    });

    test("the spawner's bar reaches 1 in time, a drill's waits short of it", () => {
        const spawner = detailRowsOf(exact, "spawner-one-craft");
        expect([spawner[600].finished, spawner[601].finished, statusName(exact, spawner[602])]).toEqual([0, 1, "no_fuel"]);
        const drill = detailRowsOf(exact, "drill-two-ores");
        expect([drill[481].output, statusName(exact, drill[481])]).toEqual([1, "no_fuel"]);
        expect(drill[481].progress).toBeGreaterThan(1 - 1e-14);
        expect(drill[481].progress).toBeLessThan(1);
    });

    // [case, the bar's step in a whole tick: the crafting speed / 60 over the recipe's seconds]
    test.each([["stone-restart-ingredients", 1 / 192], ["stone-restart-output", 1 / 192], ["steel-restart-ingredients", 1 / 96], ["steel-restart-output", 1 / 96],
        ["biochamber-restart-ingredients", 1 / 120], ["biochamber-restart-output", 1 / 120], ["biochamber-fraction-restart-ingredients", 5.9958 / 240]] as const)(
        "%s: the restart tick makes the share of a tick its buffer pays for, to the last digits", (name, step) => {
            const rows = detailRowsOf(exact, name), share = rows[600].heat / usageOf(exact, name, rows[600]);
            expect(share).toBeCloseTo(1 / 15, 12);
            expect(rows[601].progress).toBeCloseTo(step * share, 16);
            expect(rows[602].progress).toBeCloseTo(step * share + step, 15);
        });
});

describe("another fuel or quality than the one that burns", () => {
    // [case, the fuel in the slot, its value, the tick it is lit in]
    test.each([["stone-wood-on-coal", "wood", 2e6, 134], ["steel-solid-fuel-on-coal", "solid-fuel", 12e6, 134], ["drill-wood-on-coal", "wood", 2e6, 80]] as const)(
        "%s: the burning item is used up first, then the slot's fuel pays the rest of the top-up", (name, fuel, value, lit) => {
            const rows = detailRowsOf(fuels, name), usage = scenarioOf(fuels, name).energy_usage;
            expect([rows[lit - 1].burning, rows[lit].burning]).toEqual(["coal", fuel]);
            expect(rows[lit].remaining).toBeCloseTo(value - (usage - rows[lit - 1].remaining), 5);
            expect(rows[lit].heat).toBeCloseTo(rows[lit].heat_capacity, 6);
        });

    // [case, the tick the last item of the slot's own fuel is lit in]
    test.each([["stone-hand-wood", 334], ["drill-hand-wood", 200], ["biochamber-legendary-feed", 240]] as const)(
        "%s: an inserter picks up nothing until the slot is empty of the other fuel or quality", (name, empty) => {
            const rows = detailRowsOf(fuels, name);
            for (let t = 0; t < empty; t++) expect([rows[t].hand, rows[t].slot_count > 0]).toEqual([0, true]);
            expect(rows[empty].slot_count).toBe(0);
            expect(rows[empty + 1].hand).toBe(4);
        });

    test.each([["stone-hand-holds-wood", "coal", 334], ["drill-hand-holds-wood", "coal", 200], ["biochamber-hand-holds-normal", "nutrients:legendary", 120]] as const)(
        "%s: a full hand waits at the slot until that is empty, and drops in the next tick", (name, slot, empty) => {
            const rows = detailRowsOf(fuels, name);
            for (let t = 20; t < empty; t++) expect([rows[t].slot_item, rows[t].slot_count, rows[t].hand]).toEqual([slot, 1, 4]);
            expect([rows[empty].slot_count, rows[empty].hand]).toEqual([0, 4]);
            expect([rows[empty + 1].slot_count, rows[empty + 1].hand]).toEqual([4, 0]);
        });

    test("from a chest of coal and wood the first hand takes wood", () => {
        expect(detailRowsOf(fuels, "stone-mixed-chest").findIndex(row => row.hand_item === "wood")).toBe(9);
        expect(detailRowsOf(fuels, "stone-mixed-chest").some(row => row.hand_item === "coal")).toBe(false);
    });

    test("a higher quality gives the same energy", () => {
        for (const name of ["biochamber-legendary", "biochamber-uncommon"]) {
            const rows = detailRowsOf(fuels, name);
            expect(rows[1].burning_quality).not.toBe("normal");
            expect([1, 240, 480].map(t => rows[t].slot_count)).toEqual([2, 1, 0]);
            expect(statusName(fuels, rows[722])).toBe("no_fuel");
        }
        expect(detailRowsOf(fuels, "spawner-legendary")[180].remaining).toBeCloseTo(6e6 - 1000 / 9, 3);
    });
});

describe("an inserter that brings fuel of a higher quality", () => {
    test.each(["coal", "nutrients"])("%s: the machine is fed and works as on the normal fuel in every tick", fuel => {
        const normal = detailRowsOf(qualities, `${fuel}-normal`), legendary = detailRowsOf(qualities, `${fuel}-legendary`);
        expect([9, 44].map(t => [legendary[t].hand_item, legendary[t].burning_quality])).toEqual([[`${fuel}:legendary`, ""], ["", "legendary"]]);
        expect(lastOf(legendary).finished).toBeGreaterThan(0);
        const same = ({ hand, slot_count, heat, remaining, progress, finished, status, inserter_status }: DetailRow) => ({ hand, slot_count, heat, remaining, progress, finished, status, inserter_status });
        expect(legendary.map(same)).toEqual(normal.map(same));
    });

    // the hand takes from the last filled slot of the chest, and the first quality in the machine's slot keeps the other out
    test.each([["coal-normal-then-legendary", "coal:legendary"], ["coal-legendary-then-normal", "coal"]])("%s: only the last coal of the chest is brought", (name, brought) => {
        expect(new Set(detailRowsOf(qualities, name).flatMap(row => [row.hand_item, row.slot_item]).filter(item => item !== ""))).toEqual(new Set([brought]));
    });

    test("the other quality follows in the tick after the slot is empty, and the biochamber does not stop", () => {
        const rows = detailRowsOf(qualities, "nutrients-two-of-each");
        expect([rows[282].slot_item, rows[283].slot_item, rows[284].hand_item, rows[319].slot_item]).toEqual(["nutrients:legendary", "", "nutrients", "nutrients"]);
        expect([rows[522].burning_quality, rows[523].burning_quality]).toEqual(["legendary", "normal"]);
        expect(rows.slice(283, 524).map(row => statusName(qualities, row)).filter(status => status !== "working")).toEqual([]);
    });
});

describe("switched by a circuit", () => {
    test.each(names(fuels).filter(name => name.startsWith("circuit-")))("%s: off it holds a full buffer and its bar and burns nothing; its first tick back is a whole one", name => {
        const rows = detailRowsOf(fuels, name), usage = scenarioOf(fuels, name).energy_usage;
        // the wire's signal is switched in tick `off` and `on` of the probe: the machine follows two ticks later
        const [off, on] = caseOf("fuels-and-circuits", name).actions!.map(action => action.t);
        // the first ticks of the run, before the signal is on the wire, are off as well
        const span = statusSpans(fuels, rows, "disabled_by_control_behavior").at(-1)!;
        expect(span).toEqual([off + 2, on + 1]);
        for (let t = span[0]; t <= span[1]; t++) {
            expect(rows[t].heat).toBeCloseTo(rows[t].heat_capacity, 6);
            expect([rows[t].remaining, rows[t].progress, rows[t].switched_off]).toEqual([rows[span[0]].remaining, rows[span[0]].progress, 1]);
        }
        expect(rows[on + 3].remaining).toBeCloseTo(rows[on + 2].remaining - usage, 5);
        expect(rows[on + 3].progress - rows[on + 2].progress).toBeCloseTo(rows[on + 4].progress - rows[on + 3].progress, 12);
    });
});
