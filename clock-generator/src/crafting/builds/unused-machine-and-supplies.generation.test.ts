import { beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import type { EnableControlOverrideConfig } from "../../config/schema-entities";
import { itemRef } from "../../data/item-ref";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { quiet } from "../generate-blueprint-test-helpers";
import { windowMap } from "../installation";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { unclockedRun } from "../plan/unclocked-run-build";
import { validateConfig } from "../plan/validate-config";
import { EntityId } from "../../entities";
import { OpenRange } from "../../data-types";
import type { InserterClock } from "../sequence/unplanned-inserter-clock";
import { buildAsBuiltConfig, runClockOnBuild, withExportedWiring, type WindowsCutAway } from "../trial/trial-core";
import { stockSeriesOf } from "../wake-ups/machine-stock";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

type End = `${"chest" | "machine"} ${number}`;
const at = (end: End) => ({ type: end.split(" ")[0], id: Number(end.split(" ")[1]) });
const arm = (id: number, source: End, sink: End, more: object = {}) =>
    ({ id, source: at(source), sink: at(sink), prototype: "stack-inserter", quality: "legendary", stack_size: 16, ...more });
const small = { prototype: "inserter", stack_size: 1 };
const stock = (id: number, item: string, request_count = 100) => ({ id, type: "infinity-chest", item_filter: [{ item_name: itemRef(item), request_count }] });
const trash = (id: number) => ({ id, type: "infinity-chest", item_filter: [], remove_unfiltered_items: true });
const car = (id: number) => ({ id, type: "car" });
const maker = (id: number, recipe: string, prototype: string, crafting_speed: number, more: object = {}) =>
    ({ id, recipe: itemRef(recipe), prototype, crafting_speed, productivity: 0, ...more });
const make = <I extends { id: number }>(item: string, items_per_second: number, machines: { id: number }[], chests: object[], inserters: I[]) =>
    ({ format: 2, setpoint: { item: itemRef(item), items_per_second, copies: 1 }, machines, belts: [], chests, inserters });

const science = (rules: Record<number, object> = {}) => make("automation-science-pack", 0.35,
    [maker(1, "automation-science-pack", "assembling-machine-3", 2), maker(2, "automation-science-pack", "assembling-machine-3", 0.5)],
    [stock(1, "copper-plate"), stock(3, "iron-gear-wheel"), trash(2)],
    [arm(1, "chest 1", "machine 1"), arm(5, "chest 3", "machine 1"), arm(2, "chest 1", "machine 2"), arm(6, "chest 3", "machine 2"),
        arm(3, "machine 1", "chest 2"), arm(4, "machine 2", "chest 2")]
        .map(it => it.id in rules ? { ...it, overrides: { enable_control: rules[it.id] } } : it));
const plants = (rate: number) => make("cryogenic-science-pack", rate,
    [maker(1, "cryogenic-science-pack", "cryogenic-plant", 20), maker(2, "cryogenic-science-pack", "cryogenic-plant", 5)],
    [stock(1, "ice"), stock(2, "lithium-plate"), trash(3)],
    [arm(1, "chest 1", "machine 1"), arm(2, "chest 2", "machine 1"), arm(3, "chest 1", "machine 2"), arm(4, "chest 2", "machine 2"),
        arm(5, "machine 1", "chest 3"), arm(6, "machine 2", "chest 3")]);
const gears = (places: boolean) => make("iron-gear-wheel", 0.5,
    [maker(1, "iron-gear-wheel-recycling", "recycler", 4, places ? { result_target: { type: "chest", id: 2 } } : {}), maker(2, "iron-gear-wheel", "assembling-machine-3", 2)],
    [stock(1, "iron-gear-wheel"), car(2), trash(3)],
    [arm(1, "chest 1", "machine 1"), ...(places ? [] : [arm(4, "machine 1", "chest 2")]), arm(2, "chest 2", "machine 2"), arm(3, "machine 2", "chest 3")]);
/** Two like groups: each has a recycler that places plates into a car, and a direct supply of plates beside it */
const groups = () => ({
    ...make("transport-belt", 2,
        [maker(1, "iron-gear-wheel", "assembling-machine-3", 12),
            ...[[2, 12], [3, 13]].map(([id, chest]) => maker(id, "iron-gear-wheel-recycling", "recycler", 0.1, { result_target: { type: "chest", id: chest } })),
            maker(4, "transport-belt", "assembling-machine-3", 1), maker(5, "transport-belt", "assembling-machine-3", 1)],
        [stock(1, "iron-plate", 200), trash(2), car(12), car(13)],
        [arm(1, "chest 1", "machine 1"), arm(2, "machine 1", "machine 2"), arm(3, "machine 1", "machine 3"), arm(4, "machine 1", "machine 4"),
            arm(5, "machine 1", "machine 5"), arm(6, "chest 1", "machine 4"), arm(7, "chest 1", "machine 5"), arm(8, "machine 4", "chest 2"),
            arm(9, "machine 5", "chest 2"), arm(10, "chest 12", "machine 4"), arm(11, "chest 13", "machine 5")]),
    overrides: { search_for_fewer_wake_ups: true },
});
/** Centrifuges side by side, each with its own inserters */
const uranium = (centrifuges = 1) => {
    const ids = Array.from({ length: centrifuges }, (_, index) => index);
    const takes = (item: string) => ({ ...small, filters: [itemRef(item)] });
    return make("uranium-235", 0.02 * centrifuges, ids.map(k => maker(k + 1, "kovarex-enrichment-process", "centrifuge", 2)),
        [stock(1, "uranium-235", 200), stock(4, "uranium-238", 200), trash(3)],
        ids.flatMap(k => [arm(10 * k + 1, "chest 1", `machine ${k + 1}`, small), arm(10 * k + 4, "chest 4", `machine ${k + 1}`, small),
            arm(10 * k + 2, `machine ${k + 1}`, "chest 3", takes("uranium-235")), arm(10 * k + 3, `machine ${k + 1}`, "chest 3", takes("uranium-238"))]));
};
const jelly = () => make("jelly", 8, [maker(1, "jellynut-processing", "biochamber", 40, { productivity: 50 })],
    [{ ...stock(1, "jellynut"), item_filter: [{ item_name: itemRef("jellynut"), request_count: 200 }, { item_name: itemRef("nutrients"), request_count: 100 }] }, trash(2)],
    [["jellynut", 1], ["nutrients", 2]].map(([item, id]) => arm(Number(id), "chest 1", "machine 1", { filters: [itemRef(String(item))] }))
        .concat([["jelly", 3], ["jellynut-seed", 4]].map(([item, id]) => arm(Number(id), "machine 1", "chest 2", { filters: [itemRef(String(item))] }))));

const configOf = (build: object) => parseConfig(JSON.stringify(build));
const generated = async (build: object) => {
    const config = await configOf(build);
    const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
    return { config, alternatives, selected: alternatives[selected_index] };
};
type Generated = Awaited<ReturnType<typeof generated>>;
/** What the tests of a shared build read of its result: plain data, with none of the histories, Maps and typed arrays of a full one */
type KeptResult = Pick<BlueprintGenerationResult & WindowsCutAway, "clock_windows" | "schedule" | "subtick" | "unplanned_inserter_clocks" | "unused_machines" | "windows_cut_away"> & {
    simulation_duration: Pick<BlueprintGenerationResult["simulation_duration"], "ticks" | "exact_ticks">;
    stability_check: Pick<BlueprintGenerationResult["stability_check"], "expected_output_items">;
};
type Kept = { config: Generated["config"]; selected: Pick<Generated["selected"], "verdict" | "insights"> & { result: KeptResult } };
/** The part of a generation that a `beforeAll` keeps for its tests; each test takes a `structuredClone` of it, so none sees what another changed */
const keptOf = ({ config, selected: { verdict, insights, result } }: Generated): Kept => {
    const { clock_windows, schedule, subtick, unplanned_inserter_clocks, unused_machines, windows_cut_away }: KeptResult = result;
    const { simulation_duration: { ticks, exact_ticks }, stability_check: { expected_output_items } } = result;
    return { config, selected: { verdict, insights, result: {
        clock_windows, schedule, subtick, unplanned_inserter_clocks, unused_machines, windows_cut_away,
        simulation_duration: { ticks, exact_ticks }, stability_check: { expected_output_items },
    } } };
};
const ticksOf = (result: KeptResult) => result.simulation_duration.exact_ticks ?? result.simulation_duration.ticks;
/** `withExportedWiring` reads the schedules, the unused machines and the windows cut away, which are all kept */
const wiredAsExported = (config: Kept["config"], result: KeptResult) => withExportedWiring(config, result as BlueprintGenerationResult);
/** The machines of the finished clock, run as its blueprint is wired */
const machinesOf = (config: Kept["config"], result: KeptResult, simulate_window_cycles = 5) =>
    runClockOnBuild(wiredAsExported(config, result), windowMap(result.clock_windows), ticksOf(result), quiet, { simulate_window_cycles, machine_stock: true }).machine_stock!.machines;
/** Hands a cycle by inserter and item, as Check plans them */
const handsOf = async (build: object): Promise<Record<string, Record<string, number>>> => {
    const { transfer_plan } = validateConfig(await configOf(build));
    return Object.fromEntries(transfer_plan.entities.map(({ entity_id, item_transfers }) =>
        [entity_id, Object.fromEntries(item_transfers.map(({ item_name, numerator, denominator }) => [item_name.name, numerator / denominator]))]));
};
const unusedNotes = (alternative: { insights: readonly { id: string; title: string }[] }) =>
    alternative.insights.filter(({ id }) => id.startsWith("unused-machine")).map(({ title }) => title);

/** The clock of a build that Check accepts: stable, at the build's rate and on the plan that Check shows */
const expectAsChecked = ({ config, selected }: Kept) => {
    expect(selected.verdict).toBe("stable");
    expect(selected.result.stability_check.expected_output_items / selected.result.simulation_duration.ticks * 60).toBeCloseTo(config.setpoint.items_per_second as number, 9);
    expect(unclockedRun(config, { logger: quiet }).run.serializable_transfer_plan).toEqual(validateConfig(config).transfer_plan);
};

describe("a build that Check accepts gets clocks", () => {
    it.each<[string, object]>([
        ["plants", plants(1)], ["gears", gears(true)],
    ])("%s, at its rate and on the plan that Check shows", async (_, build) => {
        expectAsChecked(await generated(build));
    });

    it.each<[string, object, string, [string, string, number][]]>([
        ["plants at a rate that needs both machines", plants(1.2), "inserter:3",
            [["takt_batches_observed", "unstable", 4800], ["time_division_windows", "unstable", 4800], ["takt_batches_observed_exact_hands", "unstable", 4800]]],
        ["gears with an inserter that fills the car", gears(false), "inserter:4",
            [["takt_batches_observed", "stable", 1920], ["time_division_windows", "unstable", 1920], ["takt_batches_observed_swings_2", "unstable", 3840]]],
    ])("%s keeps its clocks", async (_, build, inserter, clocks) => {
        const { config, alternatives } = await generated(build);
        expect(alternatives.map(it => [it.id, it.verdict, it.result.simulation_duration.ticks])).toEqual(clocks);
        expect(alternatives.flatMap(unusedNotes)).toEqual([]);
        expect(alternatives[0].result.clock_windows[inserter].length).toBeGreaterThan(0);
        expect(unclockedRun(config, { logger: quiet }).run.serializable_transfer_plan).toEqual(validateConfig(config).transfer_plan);
    });

    it("jelly keeps the clock of its by-product, which is no ingredient", async () => {
        const { alternatives } = await generated(jelly());
        const clock = alternatives.find(it => it.id.startsWith("takt_batches_observed"))!.result.unplanned_inserter_clocks!["inserter:4"];
        expect(clock).toEqual({ kind: "by-product", modulus: 48, own_clock: false, window: { start: 6, end: 10 } });
    });
});

describe("a machine that the target does not need", () => {
    const NOTE = "Machine 2 (automation science pack) is not needed for this setpoint";

    describe("science build without user overrides", () => {
        let shared: Kept;
        beforeAll(async () => { shared = keptOf(await generated(science())); });

        it("science, at its rate and on the plan that Check shows", () => {
            expectAsChecked(structuredClone(shared));
        });

        it("never crafts, and the blueprint has a decider that never enables its inserters", () => {
            const { config, selected: { result, ...selected } } = structuredClone(shared);
            expect(unusedNotes(selected)).toEqual([`${NOTE}, so the clock keeps its inserters off.`]);
            const [used, unused] = machinesOf(config, result);
            expect(used.crafts_started.at(-1)).toBeGreaterThan(32);
            expect(unused.crafts_started.at(-1)).toBe(0);
            for (const id of [2, 4, 6]) expect(result.clock_windows[`inserter:${id}`]).toEqual([]);

            const { blueprint, schedule } = result.subtick!;
            const wired = schedule.inserter_combinators.filter(({ inserter_ids }) => inserter_ids.some(id => [2, 4, 6].includes(id)));
            expect(wired).toEqual([{ entity_number: expect.any(Number), inserter_ids: [2, 4, 6] }]);
            const decider = blueprint.entities.find(({ entity_number }) => entity_number === wired[0].entity_number)!;
            expect(decider.player_description).toMatch(/^3 inserters .*\(2, 4, 6\)/);
            expect(decider.player_description).toMatch(/\n0 enable windows per 5485\.714-tick period$/);
            expect(decider.tags!.clock_generator.inserters).toEqual([2, 4, 6]);
            const conditions = decider.control_behavior!.decider_conditions!.conditions!;
            expect(conditions).toEqual([expect.objectContaining({ first_signal: expect.objectContaining({ name: "signal-clock" }), comparator: "<", constant: 0 })]);
            expect(decider.control_behavior!.decider_conditions!.outputs!.length).toBeGreaterThan(0);
        });

        it("still refuses the same build with empty windows after a build with the clock's off form has passed", () => {
            /** A control without the mark of the clock's off form, with the same members */
            const unmarked = (control: object) => Object.fromEntries(Object.entries(control));
            const { config, selected: { result } } = structuredClone(shared);
            const built = buildAsBuiltConfig(wiredAsExported(config, result), windowMap(result.clock_windows), result.simulation_duration.ticks);
            expect(() => unclockedRun(built, { logger: quiet })).not.toThrow();
            const user = { ...built, inserters: built.inserters.map(it => it.overrides?.enable_control?.mode === "CLOCKED"
                ? { ...it, overrides: { ...it.overrides, enable_control: unmarked(it.overrides.enable_control) } } : it) };
            expect(() => unclockedRun(user as typeof built, { logger: quiet })).toThrow("has its own enable windows, but none of them can open in the period");
        });
    });

    const windows = { mode: "CLOCKED", ranges: [{ start: 1, end: 9 }] }, always = { mode: "ALWAYS" };
    it.each<[string, Record<number, object>, number[], string]>([
        ["one", { 6: windows }, [2, 4], ". Inserter 6 keeps the enable rule that you set; the clock keeps its other inserters off."],
        ["several", { 4: always, 6: windows }, [2], ". Inserters 4 and 6 keep the enable rules that you set; the clock keeps its other inserters off."],
        ["all", { 2: windows, 4: always, 6: windows }, [], ". Its inserters keep the enable rules that you set."],
    ])("keeps what the user set for %s of its inserters", async (_, rules, off, note) => {
        const { config, selected } = await generated(science(rules));
        expect(unusedNotes(selected)).toEqual([NOTE + note]);
        const clocks = selected.result.unplanned_inserter_clocks ?? {};
        expect(Object.keys(clocks).filter(id => clocks[id].kind === "off")).toEqual(off.map(id => `inserter:${id}`));
        const built = buildAsBuiltConfig(withExportedWiring(config, selected.result), windowMap(selected.result.clock_windows), selected.result.simulation_duration.ticks);
        const controlOf = (id: number) => built.inserters.find(it => it.id === id)!.overrides!.enable_control;
        for (const id of off) expect(controlOf(id)).toMatchObject({ mode: "CLOCKED", ranges: [] });
        for (const id of Object.keys(rules).map(Number)) {
            expect(controlOf(id)).toMatchObject(rules[id] === always ? always : { mode: "CLOCKED", ranges: [{}] });
        }
    });

    it("leaves off what feeds only that machine, and not what also feeds another", async () => {
        const base = science(), feeder = arm(7, "chest 4", "machine 3");
        const fed = (ids: number[]) => ({ ...base, machines: [...base.machines, maker(3, "iron-gear-wheel", "assembling-machine-3", 2)], chests: [...base.chests, stock(4, "iron-plate")],
            inserters: [...base.inserters.map(it => ids.includes(it.id) ? { ...it, source: at("machine 3") } : it), feeder] });
        const offOf = async (ids: number[]) => {
            const { selected } = await generated(fed(ids));
            return [unusedNotes(selected).length, Object.entries(selected.result.unplanned_inserter_clocks!).flatMap(([id, { kind }]) => kind === "off" ? [id] : []).sort()];
        };
        expect(await offOf([6])).toEqual([2, ["inserter:2", "inserter:4", "inserter:6", "inserter:7"]]);
        expect(await offOf([5, 6])).toEqual([1, ["inserter:2", "inserter:4", "inserter:6"]]);
    });

    it("gives no other meaning to a missing entry or to an empty list", async () => {
        const base = science();
        const config = await configOf({ ...base, chests: [...base.chests, car(9)], drills: { mining_productivity_level: 0, configs: [
            { id: 1, type: "electric-mining-drill", mined_item_name: itemRef("iron-ore"), speed_bonus: 0, productivity: 0, target: { type: "chest", id: 9 } }] } });
        const windows = new Map([["inserter:2", []], ["drill:1", []]]);
        const built = buildAsBuiltConfig(config, windows, 1920);
        expect(built.inserters.map(it => it.overrides!.enable_control)).toEqual(built.inserters.map(() => always));
        expect(built.drills!.configs[0].overrides!.enable_control).toEqual(always);
    });
});

describe("a user's enable windows on an inserter of a machine that is not needed", () => {
    const never = (window_cycle_ticks: number) => ({ mode: "CLOCKED", ranges: [], window_cycle_ticks });

    it("refuses empty windows with a window cycle, as it does on any other inserter", async () => {
        // the loader refuses `ranges: []` in a file, so the empty list is made in memory, past the loader
        const config = await configOf(science({ 6: { mode: "CLOCKED", ranges: [{ start: 1, end: 9 }], window_cycle_ticks: 1920 } }));
        config.inserters.find(it => it.id === 6)!.overrides!.enable_control = never(1920) as EnableControlOverrideConfig;
        expect(() => unclockedRun(config, { logger: quiet })).toThrow("Inserter 6 has its own enable windows, but none of them can open in the period of 1920 ticks");
    });

    it("refuses a window past its own window cycle, as it does on any other inserter", async () => {
        const config = await configOf(science({ 6: { mode: "CLOCKED", ranges: [{ start: 2000, end: 2100 }], window_cycle_ticks: 1920 } }));
        expect(() => unclockedRun(config, { logger: quiet })).toThrow("Inserter 6 has its own enable windows, but none of them can open in the period of 1920 ticks: set a window within ticks 0 to 1919");
    });
});

describe("a machine that places its results into a container", () => {
    describe("two like groups", () => {
        let shared: Kept;
        beforeAll(async () => { shared = keptOf(await generated(groups())); });

        it("groups, at its rate and on the plan that Check shows", () => {
            expectAsChecked(structuredClone(shared));
        });

        it("is planned like its twin in each of two like groups", async () => {
            const { selected: { result } } = structuredClone(shared);
            expect(result.clock_windows["inserter:2"].length).toBeGreaterThan(0);
            expect(result.clock_windows["inserter:3"]).toEqual(result.clock_windows["inserter:2"]);
            const { "inserter:2": second, "inserter:3": third } = await handsOf(groups());
            expect(third).toEqual(second);
        });
    });

    it("shares each item evenly with the inserters that supply the item", async () => {
        const alone = await handsOf(gears(true));
        const base = gears(true);
        const beside = { ...base, chests: [...base.chests, stock(4, "iron-plate")], inserters: [...base.inserters, arm(5, "chest 4", "chest 2")] };
        const shared = await handsOf(beside);
        expect(shared["inserter:1"]["iron-gear-wheel"]).toBe(alone["inserter:1"]["iron-gear-wheel"] / 2);
        expect(shared["inserter:5"]["iron-plate"]).toBe(alone["inserter:2"]["iron-plate"] / 2);
        const with_other = await handsOf({ ...beside, chests: [...beside.chests, stock(5, "copper-plate")], inserters: [...beside.inserters, arm(6, "chest 5", "chest 2")] });
        expect(with_other).toEqual(shared);
    });

    it("plans the crafts that the result in most need asks for", async () => {
        const build = make("assembling-machine-1", 0.1, [maker(1, "inserter-recycling", "recycler", 40, { result_target: { type: "chest", id: 2 } }), maker(2, "assembling-machine-1", "assembling-machine-3", 2)],
            [stock(1, "inserter"), car(2), trash(3)],
            [arm(1, "chest 1", "machine 1", { stack_size: 1 }), ...["electronic-circuit", "iron-gear-wheel", "iron-plate"].map((item, k) => arm(4 + k, "chest 2", "machine 2", { stack_size: 1, filters: [itemRef(item)] })), arm(3, "machine 2", "chest 3", { stack_size: 1 })]);
        // a craft takes 3 circuits, 5 gears and 9 plates, and a recycler gives back a quarter of each
        const hands = await handsOf(build);
        const plates = hands["inserter:6"]["iron-plate"];
        expect(hands["inserter:4"]["electronic-circuit"]).toBe(plates / 3);
        expect(hands["inserter:1"]).toEqual({ inserter: plates * 4 });
    });

    it("asks each inserter for all of the item that it alone brings into a container", async () => {
        const build = make("automation-science-pack", 0.4, [maker(1, "automation-science-pack", "assembling-machine-3", 2)],
            [stock(1, "copper-plate"), stock(2, "iron-gear-wheel"), car(3), trash(4)],
            [arm(1, "chest 1", "chest 3"), arm(2, "chest 2", "chest 3"), arm(3, "chest 3", "machine 1"), arm(4, "machine 1", "chest 4")]);
        expect(await handsOf(build)).toEqual({
            "inserter:4": { "automation-science-pack": 1 }, "inserter:3": { "copper-plate": 1, "iron-gear-wheel": 1 },
            "inserter:1": { "copper-plate": 1 }, "inserter:2": { "iron-gear-wheel": 1 },
        });
    });
});

describe("a by-product that its own machine takes in", () => {
    const expectLeavesByItsClock = async (centrifuges: number, { config, selected }: Kept) => {
        const hands = await handsOf(uranium(centrifuges));
        machinesOf(config, selected.result).forEach((machine, k) => {
            expect(selected.result.unplanned_inserter_clocks![`inserter:${10 * k + 3}`].kind).toBe("by-product");
            const held = stockSeriesOf(machine.outputs, itemRef("uranium-238"))!;
            const most = held.reduce((max, count) => Math.max(max, count), 0);
            const crafts = machine.products_finished.at(-1)!;
            expect(crafts).toBeGreaterThanOrEqual(5);
            expect(most).toBeGreaterThan(0);
            expect(most).toBeLessThan(4);
            // what the last craft made may still be on its way out
            expect(held.at(-1)).toBeLessThanOrEqual(2);
            // all 5 of a craft, which gives 41 uranium-235, come from the chest
            expect(hands[`inserter:${10 * k + 4}`]["uranium-238"]).toBeCloseTo(hands[`inserter:${10 * k + 2}`]["uranium-235"] * 5 / 41, 9);
        });
    };

    describe("one centrifuge", () => {
        let shared: Kept;
        beforeAll(async () => { shared = keptOf(await generated(uranium(1))); });

        it("uranium, at its rate and on the plan that Check shows", () => {
            expectAsChecked(structuredClone(shared));
        });

        it("leaves each of 1 centrifuges by the clock of a by-product inserter", async () => {
            await expectLeavesByItsClock(1, structuredClone(shared));
        });
    });

    it("leaves each of 2 centrifuges by the clock of a by-product inserter", async () => {
        await expectLeavesByItsClock(2, await generated(uranium(2)));
    });

    it("gets no by-product clock where a buffer chest brings it back", async () => {
        const base = uranium();
        const buffered = { ...base, chests: [...base.chests, { id: 5, type: "buffer-chest", storage_size: 48, item_filter: itemRef("uranium-238") }],
            inserters: [...base.inserters.map(it => it.id === 3 ? { ...it, sink: at("chest 5") } : it), arm(5, "chest 5", "machine 1", small)] };
        // with no windows given, only an inserter that has a clock of its own is not always enabled
        const controlOf = async (build: object) => buildAsBuiltConfig(await configOf(build), new Map(), 369_000).inserters.find(it => it.id === 3)!.overrides!.enable_control!.mode;
        expect(await controlOf(base)).toBe("CLOCKED");
        expect(await controlOf(buffered)).toBe("ALWAYS");
    });
});

describe("a drill that fills only what serves a machine that is not needed", () => {
    const furnaces = (rules: Record<number, object> = {}, extra: { inserters?: ReturnType<typeof arm>[]; chests?: { id: number }[]; machines?: { id: number }[] } = {}) => ({
        ...make("copper-plate", 0.55,
            [maker(1, "copper-plate", "electric-furnace", 2), maker(2, "copper-plate", "electric-furnace", 0.5), ...(extra.machines ?? [])],
            [stock(1, "copper-ore"), car(3), trash(2), ...(extra.chests ?? [])],
            [arm(1, "chest 1", "machine 1"), arm(2, "chest 3", "machine 2"), arm(3, "machine 1", "chest 2"), arm(4, "machine 2", "chest 2")]
                .map(it => it.id in rules ? { ...it, overrides: { enable_control: rules[it.id] } } : it).concat(extra.inserters ?? [])),
        drills: { mining_productivity_level: 0, configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: itemRef("copper-ore"),
            speed_bonus: 0, productivity: 0, target: { type: "chest", id: 3 } }] },
    });
    const FURNACE = "Machine 2 \\(.*\\) is not needed for this setpoint";

    it("keeps off the inserters of the slow furnace, when the drill fills only its car", async () => {
        // one output swing: the plan otherwise shares the work 6 to 2 and furnace 2 is in use
        const { selected } = await generated({ ...furnaces(), overrides: { terminal_swing_count: 1 } });
        expect(unusedNotes(selected)).toEqual([expect.stringMatching(new RegExp(`^${FURNACE}, so the clock keeps its inserters off\\.$`))]);
        const clocks = selected.result.unplanned_inserter_clocks ?? {};
        expect(Object.keys(clocks).filter(id => clocks[id].kind === "off").sort()).toEqual(["inserter:2", "inserter:4"]);
    });

    it("generates the drill's furnaces without a pinned swing count, and says nothing when the plan uses both", async () => {
        const { selected } = await generated(furnaces());
        expect(unusedNotes(selected)).toEqual([]);
    });

    it("keeps an inserter with a rule of the user on, and says so in the second form", async () => {
        const { selected } = await generated(furnaces({ 2: { mode: "ALWAYS" } }));
        expect(unusedNotes(selected)).toEqual([expect.stringMatching(new RegExp(`^${FURNACE}\\. Inserter 2 keeps the enable rule that you set; the clock keeps its other inserters off\\.$`))]);
        const clocks = selected.result.unplanned_inserter_clocks ?? {};
        expect(Object.keys(clocks).filter(id => clocks[id].kind === "off")).toEqual(["inserter:4"]);
    });

    it("does not refuse the car that also feeds the machine the setpoint needs: the plan runs machine 2 as well, so no note is due", async () => {
        // the car also feeds machine 1, the furnace that the setpoint needs, so the drill's ore reaches a machine in use
        const build = furnaces({}, { inserters: [arm(8, "chest 3", "machine 1", { filters: [itemRef("copper-ore")] })] });
        const { selected } = await generated(build);
        expect(unusedNotes(selected)).toEqual([]);
        expect(selected.result.serializable_transfer_plan.entities.map(entity => entity.entity_id)).toContain("inserter:2");
    });
});

describe("a splitter feed to a lane that carries no item", () => {
    /** Kovarex: the by-product inserter 3 drops onto belt 1, and inserter 4 takes from belt 2 through a splitter fed from belt 1 */
    const kovarex = (lane: 1 | 2) => ({
        ...make("uranium-235", 0.3, [maker(1, "kovarex-enrichment-process", "centrifuge", 2)],
            [stock(1, "uranium-235", 200), trash(2)],
            [arm(1, "chest 1", "machine 1", small), arm(2, "machine 1", "chest 2", { filters: [itemRef("uranium-235")] }),
                { id: 3, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, prototype: "inserter", stack_size: 1, filters: [itemRef("uranium-238")] },
                { id: 4, source: { type: "belt", id: 2, splitter_feeds: [{ inserter: 3, belt: 1, lane, item: itemRef("uranium-238") }] },
                    sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16, filters: [itemRef("uranium-238")] }]),
        belts: [
            { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: null, stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("uranium-238"), stack_size: 4 }, { ingredient: null, stack_size: 4 }] },
        ],
    });

    /** The feed names the empty lane 2 of belt 2, and belt 1 is an export belt */
    const reviewed = (lane: 1 | 2) => ({
        format: 2,
        setpoint: { item: itemRef("uranium-235"), items_per_second: 0.3, copies: 1 },
        machines: [{ id: 1, recipe: itemRef("kovarex-enrichment-process"), prototype: "centrifuge", crafting_speed: 2, productivity: 0 }],
        chests: [stock(1, "uranium-235", 100), trash(3)],
        belts: [
            { id: 1, type: "turbo-transport-belt", strategy: "export", lanes: [{ ingredient: itemRef("uranium-238"), stack_size: 1, consumption_per_second: 0.01 }, { ingredient: null, stack_size: 4 }] },
            { id: 2, type: "turbo-transport-belt", lanes: [{ ingredient: itemRef("uranium-238"), stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 4 }] },
        ],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "inserter", quality: "legendary", stack_size: 1 },
            { id: 4, source: { type: "belt", id: 2, near_lane: 1, splitter_feeds: [{ inserter: 3, belt: 1, lane, item: itemRef("uranium-238") }] },
                sink: { type: "machine", id: 1 }, prototype: "stack-inserter", quality: "legendary", stack_size: 1 },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, prototype: "inserter", quality: "legendary", stack_size: 1, filters: [itemRef("uranium-235")] },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, prototype: "inserter", quality: "legendary", stack_size: 1, filters: [itemRef("uranium-238")] },
        ],
    });

    it("accepts a feed to an empty lane and gives the by-product a clock of its own, as the core does", async () => {
        const config = await configOf(reviewed(2));
        expect(() => validateConfig(config, { logger: quiet })).not.toThrow();
        const { selected } = await generated(reviewed(2));
        expect(selected.result.unplanned_inserter_clocks!["inserter:3"].kind).toBe("by-product");
    });

    it("gives the by-product of the centrifuge a clock of its own, as the core does", async () => {
        const { selected } = await generated(kovarex(2));
        expect(selected.result.unplanned_inserter_clocks!["inserter:3"].kind).toBe("by-product");
    });

    it("keeps a feed to a lane that carries the item as a supply", async () => {
        const { selected } = await generated(reviewed(1));
        expect(selected.result.unplanned_inserter_clocks?.["inserter:3"]).toBeUndefined();
    });
});

describe("the replay of a clock whose machine has two by-product inserters, the first with windows of the user's", () => {
    /** Inserter 3 is the first by-product inserter, with windows of the user's; inserter 5 is the second, on a chest of its own */
    const uranium = (more: object = {}) => make("uranium-235", 0.3, [maker(1, "kovarex-enrichment-process", "centrifuge", 2)],
        [stock(1, "uranium-235", 200), stock(6, "uranium-238", 200), trash(2), trash(4), trash(5)],
        [arm(1, "chest 1", "machine 1", small), arm(2, "machine 1", "chest 2", { filters: [itemRef("uranium-235")] }), arm(6, "chest 6", "machine 1", { filters: [itemRef("uranium-238")] }),
            { ...arm(3, "machine 1", "chest 4", { filters: [itemRef("uranium-238")] }), prototype: "inserter", stack_size: 1, quality: "legendary", ...more },
            { ...arm(5, "machine 1", "chest 5", { filters: [itemRef("uranium-238")] }), prototype: "inserter", stack_size: 1, quality: "legendary" }]);
    /** The clock's own inserter clocks as the replay takes them from the export (record-timeline.ts) */
    const fuelOf = (result: BlueprintGenerationResult) => new Map(Object.entries(result.unplanned_inserter_clocks ?? {}).map(([id, clock]) => [id, {
        ...clock, inserter_id: EntityId.forInserter(Number(id.slice("inserter:".length))),
        window: OpenRange.from(clock.window.start, clock.window.end), windows: clock.windows?.map(window => OpenRange.from(window.start, window.end)),
    }] as const)) as ReadonlyMap<string, InserterClock>;

    it("gives the second by-product inserter the same windows in the replay as in the clock", async () => {
        const windowed = uranium({ overrides: { enable_control: { mode: "CLOCKED", ranges: [{ start: 1, end: 9 }], window_cycle_ticks: 1920 } } });
        const config = await configOf(windowed);
        const { selected } = await generated(windowed);
        const result = selected.result;
        const ticks = result.simulation_duration.ticks;
        const controlOf = (built: ReturnType<typeof buildAsBuiltConfig>, id: number) => built.inserters.find(it => it.id === id)!.overrides!.enable_control;
        const plain = buildAsBuiltConfig(withExportedWiring(config, result), windowMap(result.clock_windows), ticks);
        const replay = buildAsBuiltConfig(withExportedWiring(config, result), windowMap(result.clock_windows), ticks, fuelOf(result));
        expect(result.unplanned_inserter_clocks!["inserter:5"].kind).toBe("by-product");
        expect(controlOf(replay, 5)).toEqual(controlOf(plain, 5));
    });
});
