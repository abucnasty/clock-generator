import { describe, expect, it } from "vitest";
import path from "path";
import zlib from "zlib";
import { encodeBlueprintFile } from "../blueprints/serde";
import { matchBuiltInserters, recordInFactorio } from "./factorio-harness";
import { assertBackpressureOpening, machineFedBy, FILL_CHECKS_FROM_TICKS, fillChecksFromTick, assertClockAttached, assertClockPriming, assertRecordableTicks, stagedBuildOrder, MAX_RECORDED_TICKS, recordedTicks } from "./factorio-harness-checks";
import { buildPartsMissingFromConfig, builtCopies, clockInserters, clockOfBlueprintString, clockWindowCycleTicks, matchBuiltCopies, matchBuiltDrills, stagedDrillPositions, missingFromConfigMessage, partCopiesOf, scheduledDrillIds, scheduledInserterIds, drillResourceOf, trialBuildJob, firstStageJob } from "./factorio-harness-blueprint";
import { factorioDataDir } from "./factorio-harness-server";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { itemRef } from "../data/item-ref";
import type { Config } from "../config/schema";

describe("factorioDataDir", () => {
    it("finds data inside the app bundle for a macOS executable", () => {
        expect(factorioDataDir(path.resolve("Factorio.app", "Contents", "MacOS", "factorio")))
            .toBe(path.resolve("Factorio.app", "Contents", "data"));
    });

    it.each(["factorio", "factorio.exe"])("finds data beside bin for a standalone %s executable", executable => {
        expect(factorioDataDir(path.resolve("factorio", "bin", "x64", executable)))
            .toBe(path.resolve("factorio", "data"));
    });
});

describe("clockOfBlueprintString", () => {
    const counting = { decider_conditions: { conditions: [{ comparator: "<", constant: 1728 }], else_outputs: [{ constant: 1 }] } };

    it("reads the inserters each combinator enables from its tags, not its description", () => {
        const blueprint = encodeBlueprintFile({
            blueprint: {
                entities: [
                    { entity_number: 1, name: "decider-combinator", player_description: "Clock for [item=iron-plate] 80/s. Period 1728 ticks", control_behavior: counting },
                    { entity_number: 2, player_description: "2 inserters, each [entity=car] → …", tags: { clock_generator: { inserters: [3, 4] } } },
                    { entity_number: 3, player_description: "Inserter 9 for [item=iron-plate]", tags: { clock_generator: { drills: [1] } } },
                    { entity_number: 4, player_description: "Part of the clock: do not wire or change." },
                ],
            },
        } as any);
        expect(clockOfBlueprintString(blueprint).schedule).toEqual({
            counted_ticks: 1728,
            inserter_combinators: [{ entity_number: 2, inserter_ids: [3, 4] }],
        });
    });

    it("reads the schedule of a clock blueprint from before the tags from the descriptions of its combinators", () => {
        const blueprint = encodeBlueprintFile({
            blueprint: {
                entities: [
                    { entity_number: 1, name: "decider-combinator", player_description: "Clock for [item=agricultural-science-pack]:\n- Cycle Count: 25 cycles", control_behavior: counting },
                    { entity_number: 2, player_description: "Inserters 3, 4, 6, 7 for [item=nutrients] into [recipe=pentapod-egg]\nSwing Counts:" },
                    { entity_number: 3, player_description: "Inserter 12 for [item=agricultural-science-pack]" },
                    { entity_number: 4, player_description: "Subtick clock, step 1 of 2" },
                    { entity_number: 5 },
                ],
            },
        } as any);
        const { schedule } = clockOfBlueprintString(blueprint);
        expect(schedule).toEqual({
            counted_ticks: 1728,
            inserter_combinators: [{ entity_number: 2, inserter_ids: [3, 4, 6, 7] }, { entity_number: 3, inserter_ids: [12] }],
        });
        expect(scheduledInserterIds(schedule)).toEqual([3, 4, 6, 7, 12]);
    });

    it("reads the drills a clock enables off the tags of their combinators, or the descriptions of a string from before the tags", () => {
        const blueprint = encodeBlueprintFile({
            blueprint: {
                entities: [
                    { entity_number: 1, player_description: "Drill 1 for [item=iron-ore] into [entity=car]\n- enabled for tick 27 of the clock" },
                    { entity_number: 2, player_description: "Drills 2, 3 for [item=stone] into [recipe=stone-brick]\nSwing Counts:" },
                    { entity_number: 3, player_description: "Inserter 1 for [item=iron-ore] into [recipe=iron-plate]" },
                ],
            },
        } as any);
        expect(scheduledDrillIds(blueprint)).toEqual([1, 2, 3]);
        // a clock with tags names them there, whatever its descriptions say
        const tagged = encodeBlueprintFile({
            blueprint: {
                entities: [
                    { entity_number: 1, player_description: "[entity=big-mining-drill] [item=iron-ore] → [entity=car] (drill 1)", tags: { clock_generator: { drills: [1] } } },
                    { entity_number: 2, player_description: "Drill 4 for [item=stone]", tags: { clock_generator: { inserters: [2] } } },
                ],
            },
        } as any);
        expect(scheduledDrillIds(tagged)).toEqual([1]);
    });

    it("refuses a blueprint without a clock the generator made", () => {
        const blueprint = encodeBlueprintFile({ blueprint: { entities: [{ entity_number: 1, player_description: "Inserter 1 for [item=iron-plate]" }] } } as any);
        expect(() => clockOfBlueprintString(blueprint)).toThrow("no clock the generator made");
    });
});

describe("matchBuiltInserters", () => {
    it("finds the unit number of each config inserter in a build the recorder numbered differently", () => {
        const config = {
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" } }, { id: 2, recipe: { name: "electronic-circuit", quality: "normal" } }],
            inserters: [
                { id: 1, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 } },
                { id: 2, source: { type: "machine", id: 2 }, sink: { type: "chest", id: 1 } },
            ],
            belts: [],
        } as any;
        // what the mod's harness_describe answers; Lua writes the empty belt list as {}
        const described = {
            config: {
                inserters: [
                    { source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 } },
                    { source: { type: "machine", id: 2 }, sink: { type: "machine", id: 1 } },
                ],
                belts: {},
            },
            machines: [
                { id: 1, unit_number: 50, name: "assembling-machine-3", recipe: "electronic-circuit" },
                { id: 2, unit_number: 51, name: "assembling-machine-3", recipe: "iron-gear-wheel" },
            ],
            inserters: [
                { id: 1, unit_number: 70, name: "inserter", source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 }, stack_size: 1 },
                { id: 2, unit_number: 71, name: "inserter", source: { type: "machine", id: 2 }, sink: { type: "machine", id: 1 }, stack_size: 1 },
            ],
        };
        expect(matchBuiltInserters(described, config)).toEqual(new Map([[1, 71], [2, 70]]));
    });
});

describe("buildPartsMissingFromConfig", () => {
    // one machine emptied into chests; the config knows two output inserters and the inserter from the belt
    const config = {
        machines: [{ id: 1, recipe: { name: "iron-bacteria-cultivation", quality: "normal" } }],
        inserters: [
            { id: 1, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 } },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 1 } },
            { id: 9, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } },
        ],
        belts: [{ id: 1, lanes: [{ ingredient: itemRef("bioflux") }, { ingredient: itemRef("nutrients") }] }],
    } as any;
    type End = { unit_number?: number; type: string; name: string };
    const MACHINE: End = { unit_number: 50, type: "assembling-machine", name: "biochamber" };
    const CHEST: End = { unit_number: 60, type: "infinity-container", name: "infinity-chest" };
    const BELT: End = { unit_number: 61, type: "transport-belt", name: "turbo-transport-belt" };
    /** An inserter as the recorder lists it for a recording (typed ends), or null when it has no type for an end */
    const recorded = (id: number, source: [string, number], sink: [string, number]) =>
        ({ id, unit_number: 100 + id, name: "stack-inserter", source: { type: source[0], id: source[1] }, sink: { type: sink[0], id: sink[1] }, stack_size: 16 });
    const mover = (unit_number: number, pickup: End | undefined, drop: End | undefined) => ({ unit_number, name: "stack-inserter", pickup, drop });
    const described = (
        inserters: ReturnType<typeof recorded>[],
        movers: { inserters: ReturnType<typeof mover>[]; loaders?: object[] },
        machines: object[] = [{ id: 1, unit_number: 50, name: "biochamber", recipe: "iron-bacteria-cultivation" }],
        lanes = [{ ingredient: "bioflux" }, { ingredient: "nutrients" }],
    ) => ({
        config: { inserters: inserters.map(({ source, sink }) => ({ source, sink })), belts: [{ id: 1, lanes }] },
        machines,
        inserters,
        movers: { loaders: [], ...movers },
    });
    // the config's three inserters and the two that feed the scaffold's belt, as recorded and as movers
    const RECORDED = [
        recorded(1, ["chest", 1], ["belt", 1]), recorded(2, ["chest", 2], ["belt", 1]),
        recorded(3, ["machine", 1], ["chest", 3]), recorded(4, ["belt", 1], ["machine", 1]), recorded(5, ["machine", 1], ["chest", 3]),
    ];
    const MOVERS = [mover(101, CHEST, BELT), mover(102, CHEST, BELT), mover(103, MACHINE, CHEST), mover(104, BELT, MACHINE), mover(105, MACHINE, CHEST)];

    it("finds nothing missing in a build that is the config plus the inserters feeding its belt", () => {
        expect(buildPartsMissingFromConfig(described(RECORDED, { inserters: MOVERS }), config)).toEqual([]);
    });

    it("names a third output inserter the config does not have, which a clock would leave running free", () => {
        const build = described([...RECORDED, recorded(6, ["machine", 1], ["chest", 3])], { inserters: [...MOVERS, mover(106, MACHINE, CHEST)] });
        expect(buildPartsMissingFromConfig(build, config)).toEqual([
            { kind: "inserter", description: "stack-inserter machine 1 (iron-bacteria-cultivation) -> infinity-chest (unit 106)", takes_from_belt: false },
        ]);
        // the inserters of the config are still matched
        expect(matchBuiltInserters(build, config).size).toBe(3);
    });

    it("names an inserter whose other end a recording has no type for and so leaves out: a heating tower, the ground", () => {
        // the recorder does not list these two among the inserters of a recording at all
        const tower: End = { unit_number: 70, type: "reactor", name: "heating-tower" };
        const build = described(RECORDED, { inserters: [...MOVERS, mover(106, MACHINE, tower), mover(107, MACHINE, undefined)] });
        expect(buildPartsMissingFromConfig(build, config).map(it => it.description)).toEqual([
            "stack-inserter machine 1 (iron-bacteria-cultivation) -> heating-tower (unit 106)",
            "stack-inserter machine 1 (iron-bacteria-cultivation) -> nothing (the ground) (unit 107)",
        ]);
    });

    it("names a machine with a recipe of the config beyond the machines the config has, and its inserters", () => {
        const second: End = { unit_number: 51, type: "assembling-machine", name: "biochamber" };
        const build = described(
            [...RECORDED, recorded(6, ["machine", 2], ["chest", 3]), recorded(7, ["machine", 2], ["machine", 1])],
            { inserters: [...MOVERS, mover(106, second, CHEST), mover(107, second, MACHINE)] },
            [{ id: 1, unit_number: 50, name: "biochamber", recipe: "iron-bacteria-cultivation" }, { id: 2, unit_number: 51, name: "biochamber", recipe: "iron-bacteria-cultivation" }],
        );
        expect(buildPartsMissingFromConfig(build, config).map(it => `${it.kind}: ${it.description}`)).toEqual([
            "machine: biochamber making iron-bacteria-cultivation (unit 51), beyond the 1 the config has of that recipe",
            // what is known of a machine outside the config is its name and recipe, not "machine undefined"
            "inserter: stack-inserter biochamber making iron-bacteria-cultivation, which is no machine of the config -> machine 1 (iron-bacteria-cultivation) (unit 107)",
        ]);
    });

    it("leaves a machine with another recipe to the scaffold, but not its inserter into a machine of the config", () => {
        const feeder: End = { unit_number: 52, type: "assembling-machine", name: "assembling-machine-3" };
        const machines = [{ id: 1, unit_number: 50, name: "biochamber", recipe: "iron-bacteria-cultivation" }, { id: 2, unit_number: 52, name: "assembling-machine-3", recipe: "bioflux" }];
        const alone = described(RECORDED, { inserters: [...MOVERS, mover(106, feeder, CHEST)] }, machines);
        expect(buildPartsMissingFromConfig(alone, config)).toEqual([]);
        const into = described(RECORDED, { inserters: [...MOVERS, mover(106, feeder, MACHINE)] }, machines);
        expect(buildPartsMissingFromConfig(into, config).map(it => it.description)).toEqual([
            "stack-inserter assembling-machine-3 making bioflux, which is no machine of the config -> machine 1 (iron-bacteria-cultivation) (unit 106)",
        ]);
    });

    it("names a loader on a machine of the config, and leaves the loaders at the end of the scaffold's belt alone", () => {
        const loaders = [
            { unit_number: 80, name: "turbo-loader", loader_type: "output", container: MACHINE },
            { unit_number: 81, name: "turbo-loader", loader_type: "input", container: MACHINE },
            { unit_number: 82, name: "turbo-loader", loader_type: "input", container: CHEST },
            { unit_number: 83, name: "turbo-loader", loader_type: "input" },
        ];
        expect(buildPartsMissingFromConfig(described(RECORDED, { inserters: MOVERS, loaders }), config)).toEqual([
            { kind: "loader", description: "turbo-loader emptying machine 1 (iron-bacteria-cultivation) (unit 80)", takes_from_belt: false },
            { kind: "loader", description: "turbo-loader filling machine 1 (iron-bacteria-cultivation) (unit 81)", takes_from_belt: false },
        ]);
    });

    it("says that a longer warm-up may help when the inserter takes from a belt, which is matched by what lies on it", () => {
        // the nutrient lane was still empty when the build was matched: the belt is not the config's belt of two items,
        // so the inserter of the config that takes from it comes back as one the config does not have
        const build = described(RECORDED, { inserters: MOVERS }, undefined, [{ ingredient: "bioflux" }, { ingredient: "" }]);
        const missing = buildPartsMissingFromConfig(build, config);
        expect(missing).toEqual([
            { kind: "inserter", description: "stack-inserter turbo-transport-belt -> machine 1 (iron-bacteria-cultivation) (unit 104)", takes_from_belt: true },
        ]);
        expect(missingFromConfigMessage(missing)).toContain("a longer warm-up may help");
        // no such hint for an inserter that takes from a machine
        const third = described([...RECORDED, recorded(6, ["machine", 1], ["chest", 3])], { inserters: [...MOVERS, mover(106, MACHINE, CHEST)] });
        const message = missingFromConfigMessage(buildPartsMissingFromConfig(third, config));
        expect(message).toContain("1 part(s) on machines of the config that the config does not have: stack-inserter machine 1");
        expect(message).toContain("Add them to the config or take them out of the build.");
        expect(message).not.toContain("warm-up");
    });

    it("refuses an answer of a recorder mod that does not list the build's inserters and loaders", () => {
        const { movers: _movers, ...old } = described(RECORDED, { inserters: MOVERS });
        expect(() => buildPartsMissingFromConfig(old, config)).toThrow("older than this harness");
    });
});

describe("the most ticks one run in Factorio records", () => {
    /** A clock blueprint as the generator makes it: a decider that counts while under a constant */
    const clock = (constant: number, extra: object[] = [], else_outputs?: object[]) => encodeBlueprintFile({
        blueprint: {
            entities: [
                {
                    name: "decider-combinator",
                    player_description: "Clock for [item=iron-bacteria]:\n- Target: 380",
                    control_behavior: { decider_conditions: { conditions: [{ first_signal: { name: "signal-clock", type: "virtual" }, comparator: "<", constant }], outputs: [], else_outputs } },
                },
                { name: "decider-combinator", player_description: "Inserters 1, 3 for [item=iron-bacteria]", control_behavior: { decider_conditions: { conditions: [{ comparator: "≥", constant: 1 }] } } },
                ...extra,
            ],
        },
    } as any);
    const ONE_BASED = [{ name: "constant-combinator", player_description: "Clock step: adds 1 to the count of the clock" }];

    it("is 20 minutes of game time, and a recording of that length is allowed", () => {
        expect(MAX_RECORDED_TICKS).toBe(20 * 60 * 60);
        expect(() => assertRecordableTicks(MAX_RECORDED_TICKS)).not.toThrow();
        expect(() => assertRecordableTicks(36_000)).not.toThrow();
    });

    it("refuses a request that is no whole number of ticks above 0", () => {
        for (const ticks of [NaN, 0, -600, 600.5, Infinity]) {
            expect(() => assertRecordableTicks(ticks), `${ticks} ticks`).toThrow("must be a whole number above 0");
            expect(() => assertRecordableTicks(ticks, 1728), `${ticks} ticks with a clock`).toThrow("must be a whole number above 0");
        }
    });

    it("reads the window cycle a clock blueprint counts: from 1 with something adding the 1, from 0 before that", () => {
        expect(clockWindowCycleTicks(clock(1728, ONE_BASED))).toBe(1728);
        // the game keeps the whole part of a constant: 90.947 counts 1 to 90
        expect(clockWindowCycleTicks(clock(90.94736842105263, ONE_BASED))).toBe(90);
        expect(clockWindowCycleTicks(clock(1728, [], [{ signal: { name: "signal-clock", type: "virtual" }, constant: 1 }]))).toBe(1728);
        // a clock made counts 0 to 89 while under 89.947
        expect(clockWindowCycleTicks(clock(89.94736842105263))).toBe(90);
        // a scaffold without a clock of the generator's, and something that is no blueprint
        expect(clockWindowCycleTicks(encodeBlueprintFile({ blueprint: { entities: [{ name: "decider-combinator" }] } } as any))).toBeNull();
        expect(clockWindowCycleTicks("not a blueprint")).toBeNull();
    });

    it("counts what a clocked recording holds: whole window cycles until at least the ticks asked for", () => {
        expect(recordedTicks(36_000, 1728)).toBe(36_288);
        expect(recordedTicks(36_000, 90)).toBe(36_000);
        expect(recordedTicks(600, 100_000)).toBe(100_000);
        expect(recordedTicks(600, null)).toBe(600);
        // the game tests ask for 36,000 ticks: 21 window cycles of the iron bacteria clock
        expect(() => assertRecordableTicks(36_000, 1728)).not.toThrow();
    });

    it("refuses a request whose whole window cycles pass the limit, and names the most that fits", () => {
        // 72,000 ticks on a clock of 1728 would record 42 window cycles, 72,576 ticks
        expect(() => assertRecordableTicks(72_000, 1728)).toThrow(
            "A request for 72000 ticks records 72576: whole window cycles of the clock, which counts 1728 ticks. "
            + "That is over the limit of 72000 ticks (20 minutes of game time) for one run in Factorio. The most that fits is 70848 ticks (41 window cycles).");
        expect(() => assertRecordableTicks(70_848, 1728)).not.toThrow();
        expect(() => assertRecordableTicks(70_849, 1728)).toThrow("records 72576");
        // a clock longer than the limit records one window cycle however little is asked for
        expect(() => assertRecordableTicks(600, 100_000)).toThrow("A request for 600 ticks records 100000");
        expect(() => assertRecordableTicks(600, 100_000)).toThrow("Not one window cycle of this clock fits.");
        // without a clock the request is what is recorded
        expect(() => assertRecordableTicks(72_000, null)).not.toThrow();
        expect(() => assertRecordableTicks(72_001, null)).toThrow("A recording of 72001 ticks is over the limit of 72000 ticks (20 minutes of game time)");
    });

    it("refuses up front, before anything of the game is touched", async () => {
        // no Factorio and no save at these paths: had the run got as far as looking for them, that is what it would say
        const run = (ticks: number, more: object) => recordInFactorio({
            factorio: "/nowhere/factorio",
            save: "/nowhere/save.zip",
            blueprint: "0",
            out: "/nowhere/recording.json",
            ticks,
            warmup_ticks: 300,
            settle_ticks: 100_000,
            seed: [],
            unclocked: false,
            game_speed: 1000,
            timeout_seconds: 1,
            log: () => { },
            ...more,
        });
        await expect(run(144_000, { unclocked: true })).rejects.toThrow("A recording of 144000 ticks is over the limit of 72000 ticks");
        // a clock swapped in is cut by the ticks its schedule says it counts
        const swapped = { blueprint: clock(1728, ONE_BASED), schedule: { counted_ticks: 1728, inserter_combinators: [] } };
        await expect(run(72_000, { clock: swapped, config: {} })).rejects.toThrow("The most that fits is 70848 ticks");
        // a clock the build comes with and keeps is the one the recording is cut by
        await expect(run(600, { blueprint: clock(100_000, ONE_BASED) })).rejects.toThrow("records 100000");
        // within the limit the run goes on, to where it finds no Factorio
        await expect(run(70_848, { clock: swapped, config: {} })).rejects.toThrow("Factorio not found");
    });
});

describe("the resource the harness puts under a blueprint's drills", () => {
    const drills = (...mined: string[]) => ({ drills: { configs: mined.map((mined_item_name, index) => ({
        id: index + 1, type: "big-mining-drill" as const, mined_item_name: itemRef(mined_item_name), speed_bonus: 0, productivity: 10, target: { type: "chest" as const, id: 1 } })) } });
    const config = (...mined: string[]): Config => ({ setpoint: { item: itemRef("iron-plate"), items_per_second: 1, copies: 1 }, machines: [], inserters: [], belts: [], ...drills(...mined) });

    it("is what the config's drills mine, or what is asked", () => {
        expect(drillResourceOf({ config: config("iron-ore", "iron-ore") })).toBe("iron-ore");
        expect(drillResourceOf({ config: config("iron-ore"), drill_resource: "copper-ore" })).toBe("copper-ore");
        expect(drillResourceOf({ config: config() })).toBeUndefined();
        expect(drillResourceOf({})).toBeUndefined();
    });

    it("is refused when the config's drills mine more than one", () => {
        expect(() => drillResourceOf({ config: config("iron-ore", "stone") })).toThrow("The config's drills mine iron-ore, stone");
    });
});

describe("a build that holds the config more than once", () => {
    // the config: a gear machine hands to a product machine, fed from belt 1 and emptied onto belt 2; the build has it twice
    const config = {
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" } }, { id: 2, recipe: { name: "inserter", quality: "normal" } }],
        inserters: [
            { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 } },
            { id: 2, source: { type: "machine", id: 1 }, sink: { type: "machine", id: 2 } },
            { id: 3, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 2 } },
        ],
        belts: [{ id: 1, lanes: [{ ingredient: itemRef("iron-plate") }, { ingredient: itemRef("iron-plate") }] }, { id: 2, lanes: [{ ingredient: itemRef("inserter") }] }],
    } as any;
    const ends = (id: number) => [
        { source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 + 2 * id } },
        { source: { type: "machine", id: 1 + 2 * id }, sink: { type: "machine", id: 2 + 2 * id } },
        { source: { type: "machine", id: 2 + 2 * id }, sink: { type: "belt", id: 2 } },
    ];
    const inserters = [0, 1].flatMap(copy => ends(copy).map((end, index) => ({ id: 3 * copy + index + 1, unit_number: 100 + 3 * copy + index, name: "inserter", stack_size: 1, ...end })));
    const machines = [0, 1].flatMap(copy => [
        { id: 1 + 2 * copy, unit_number: 50 + 2 * copy, name: "assembling-machine-3", recipe: "iron-gear-wheel" },
        { id: 2 + 2 * copy, unit_number: 51 + 2 * copy, name: "assembling-machine-3", recipe: "inserter" },
    ]);
    const mover = (inserter: typeof inserters[number]) => {
        const end = (it: { type: string; id: number }) => it.type === "machine"
            ? { unit_number: 50 + it.id - 1, type: "assembling-machine", name: "assembling-machine-3" }
            : { unit_number: 200 + it.id, type: "transport-belt", name: "transport-belt" };
        return { unit_number: inserter.unit_number, name: "inserter", pickup: end(inserter.source), drop: end(inserter.sink) };
    };
    const described = (inserter_list = inserters) => ({
        config: { inserters: inserter_list.map(({ source, sink }) => ({ source, sink })), belts: [config.belts[0], config.belts[1]] },
        machines,
        inserters: inserter_list,
        movers: { loaders: [], inserters: inserter_list.map(mover) },
    });

    it("matches each copy by itself, with its own unit numbers", () => {
        expect(matchBuiltCopies(described(), config, 2)).toEqual([
            new Map([[1, 100], [2, 101], [3, 102]]),
            new Map([[1, 103], [2, 104], [3, 105]]),
        ]);
    });

    it("finds nothing missing from the config in two copies, and a third output inserter on the second, named by the config machine it takes from", () => {
        expect(buildPartsMissingFromConfig(described(), config, 2)).toEqual([]);
        const extra = { id: 7, unit_number: 106, name: "inserter", stack_size: 1, source: { type: "machine", id: 4 }, sink: { type: "belt", id: 2 } };
        expect(buildPartsMissingFromConfig(described([...inserters, extra]), config, 2).map(it => it.description))
            .toEqual(["inserter machine 2 (inserter) -> transport-belt (unit 106)"]);
    });

    it("matches the drills of each copy to the config's, by the machine each drops into", () => {
        const drilled = {
            ...config,
            drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] },
        };
        // listed in the other order than the copies, and each with the recorder's machine id behind its target
        const build = { ...described(), drills: [
            { id: 2, unit_number: 301, name: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, target: { type: "machine", id: 3 } },
            { id: 1, unit_number: 300, name: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, target: { type: "machine", id: 1 } },
        ] };
        expect(matchBuiltDrills(build, drilled, 2)).toEqual([new Map([[1, 300]]), new Map([[1, 301]])]);
        // a drill into the machine the config's drill does not feed is left out
        const other = { ...build, drills: [{ id: 3, unit_number: 302, name: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, target: { type: "machine", id: 2 } }] };
        expect(matchBuiltDrills(other, drilled, 2)).toEqual([new Map(), new Map()]);
    });

    it("tells where the drills of each copy stand, by config drill id, from the middle of the blueprint, for a staged start that builds the blueprint again", () => {
        const drilled = {
            ...config,
            drills: { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] },
        };
        const build = {
            ...described(),
            drills: [
                { id: 2, unit_number: 301, name: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, target: { type: "machine", id: 3 } },
                { id: 1, unit_number: 300, name: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, target: { type: "machine", id: 1 } },
            ],
            movers: { ...described().movers, drills: [
                { unit_number: 301, name: "electric-mining-drill", position: { x: 110, y: 12 } },
                { unit_number: 300, name: "electric-mining-drill", position: { x: 100, y: 12 } },
            ] },
        };
        expect(stagedDrillPositions(build, drilled, [1], { x: 90, y: 10 }, 2)).toEqual({ 1: [{ x: 10, y: 2 }, { x: 20, y: 2 }] });
        // a drill that no drill of the build matches is refused in a build of several drills
        const other = { ...build, drills: [{ id: 3, unit_number: 302, name: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, target: { type: "machine", id: 2 } }] };
        expect(() => stagedDrillPositions(other, drilled, [1], { x: 90, y: 10 }, 2)).toThrow("The clock names drills 1 of the config, which match no drill of the build (2 mining drills)");
        // a build with one drill needs no match: the mod wires its one drill
        const one = { ...other, movers: { ...build.movers, drills: [build.movers.drills[0]] } };
        expect(stagedDrillPositions(one, drilled, [1], { x: 90, y: 10 }, 2)).toEqual({});
    });

    it("refuses a count that is not the one found, in either direction", () => {
        expect(() => matchBuiltCopies(described(), config, 3)).toThrow("holds the config 3 times, and the build holds it 2");
        expect(() => matchBuiltCopies(described(), config, 1)).toThrow("holds the config 1 time, and the build holds it 2");
        expect(() => buildPartsMissingFromConfig(described(), config, 3)).toThrow("the build holds it 2");
    });

    describe("machines beyond the copies", () => {
        // machine ids 5 on, unit numbers as the copies' machines have them (50 for machine 1), and inserters 7 on
        const machine = (id: number, recipe: string) => ({ id, unit_number: 49 + id, name: "assembling-machine-3", recipe });
        const inserter = (id: number, source: [string, number], sink: [string, number]) =>
            ({ id, unit_number: 99 + id, name: "inserter", stack_size: 1, source: { type: source[0], id: source[1] }, sink: { type: sink[0], id: sink[1] } });
        const build = (extra_machines: ReturnType<typeof machine>[], extra_inserters: ReturnType<typeof inserter>[]) =>
            ({ ...described([...inserters, ...extra_inserters]), machines: [...machines, ...extra_machines] });

        it("leaves to the build a group with a recipe the config does not have that no inserter joins to a machine of the config", () => {
            // a gear machine fed from the copies' belt hands to a transport belt machine, as a build's own part does
            const own = build([machine(5, "iron-gear-wheel"), machine(6, "transport-belt")],
                [inserter(7, ["belt", 1], ["machine", 5]), inserter(8, ["machine", 5], ["machine", 6])]);
            expect(buildPartsMissingFromConfig(own, config, 2)).toEqual([]);
            expect(matchBuiltCopies(own, config, 2)).toEqual(matchBuiltCopies(described(), config, 2));
        });

        it("refuses a whole copy more than the count, as it holds only recipes of the config", () => {
            const third = build([machine(5, "iron-gear-wheel"), machine(6, "inserter")],
                [inserter(7, ["belt", 1], ["machine", 5]), inserter(8, ["machine", 5], ["machine", 6]), inserter(9, ["machine", 6], ["belt", 2])]);
            expect(() => buildPartsMissingFromConfig(third, config, 2)).toThrow("the build holds it 3");
        });

        it("refuses a machine with a recipe of the config that no inserter joins to anything: it holds no recipe of its own", () => {
            const lone = build([machine(5, "iron-gear-wheel")], []);
            expect(buildPartsMissingFromConfig(lone, config, 2).map(it => `${it.kind}: ${it.description}`)).toEqual([
                "machine: assembling-machine-3 making iron-gear-wheel (unit 54), beyond the 1 in each of its 2 copies the config has of that recipe",
            ]);
        });

        it("refuses a group with a recipe the config does not have that an inserter joins to a machine of the config", () => {
            const joined = build([machine(5, "iron-gear-wheel"), machine(6, "transport-belt")],
                [inserter(7, ["belt", 1], ["machine", 5]), inserter(8, ["machine", 5], ["machine", 6]), inserter(9, ["machine", 5], ["machine", 2])]);
            expect(buildPartsMissingFromConfig(joined, config, 2).map(it => `${it.kind}: ${it.description}`)).toEqual([
                "machine: assembling-machine-3 making iron-gear-wheel (unit 54), beyond the 1 in each of its 2 copies the config has of that recipe",
                "inserter: inserter assembling-machine-3 making iron-gear-wheel, which is no machine of the config -> machine 2 (inserter) (unit 108)",
            ]);
        });
    });

    it("is matched as one copy without the count, as it was: the second copy is a machine beyond the config and refused", () => {
        // the first copy's machines match; the second copy's are machines and inserters the config does not have
        const missing = buildPartsMissingFromConfig(described(), config);
        expect(missing.length).toBeGreaterThan(0);
        expect(missing.map(it => it.description).join(" ")).toContain("beyond the 1 the config has of that recipe");
        expect(matchBuiltCopies(described(), config)).toHaveLength(1);
        expect(matchBuiltCopies(described(), config)[0].size).toBeLessThan(6);
    });
});

describe("a build whose drill drops into a chest", () => {
    // the config: a belt feeds machine 1 through a wagon (chest 2) that a drill fills and an inserter empties; chest 1 is a supply
    const config = {
        machines: [{ id: 1, recipe: { name: "iron-plate", quality: "normal" } }],
        inserters: [
            { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 } },
            { id: 2, source: { type: "chest", id: 2 }, sink: { type: "machine", id: 1 } },
            { id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 } },
        ],
        belts: [],
        chests: [{ id: 1, type: "infinity-chest" }, { id: 2, type: "cargo-wagon" }],
        drills: { configs: [{ id: 1, type: "big-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "chest", id: 2 } }] },
    } as any;
    // the build numbers its chests the other way round, and holds the config once per entry of `copies`
    const wagon = (copy: number) => 2 * copy + 1, supply = (copy: number) => 2 * copy + 2;
    const build = (copies: number) => {
        const list = Array.from({ length: copies }, (_, copy) => copy);
        const inserters = list.flatMap(copy => [
            { source: { type: "chest", id: supply(copy) }, sink: { type: "machine", id: copy + 1 } },
            { source: { type: "chest", id: wagon(copy) }, sink: { type: "machine", id: copy + 1 } },
            { source: { type: "machine", id: copy + 1 }, sink: { type: "chest", id: wagon(copy) } },
        ].map((ends, index) => ({ id: 3 * copy + index + 1, unit_number: 100 + 3 * copy + index, name: "stack-inserter", stack_size: 1, ...ends })));
        return {
            config: {
                inserters: inserters.map(({ source, sink }) => ({ source, sink })),
                belts: [],
                chests: list.flatMap(copy => [{ id: wagon(copy), type: "cargo-wagon" }, { id: supply(copy), type: "infinity-chest" }]).sort((a, b) => a.id - b.id),
            },
            machines: list.map(copy => ({ id: copy + 1, unit_number: 50 + copy, name: "electric-furnace", recipe: "iron-plate" })),
            inserters,
            // listed in the other order than the copies
            drills: [...list].reverse().map(copy => ({ id: copy + 1, unit_number: 300 + copy, name: "big-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" }, target: { type: "chest", id: wagon(copy) } })),
        };
    };

    it("matches the drill to the config's by the chest it drops into, whatever the build numbers it", () => {
        expect(matchBuiltDrills(build(1), config)).toEqual([new Map([[1, 300]])]);
    });

    it("matches the drill of each copy to the config's", () => {
        expect(matchBuiltDrills(build(2), config, 2)).toEqual([new Map([[1, 300]]), new Map([[1, 301]])]);
    });

    it("leaves out a drill into a chest of another type than the config's drill feeds, or that no matched inserter moves items of", () => {
        const into = (id: number) => ({ ...build(1), drills: [{ id: 1, unit_number: 302, name: "big-mining-drill", mined_item_name: { name: "iron-ore", quality: "normal" }, target: { type: "chest", id } }] });
        expect(matchBuiltDrills(into(supply(0)), config)).toEqual([new Map()]);
        expect(matchBuiltDrills(into(9), config)).toEqual([new Map()]);
    });

    it("leaves out a drill when the config has two chests of the type it drops into, which the inserters' match cannot tell apart", () => {
        const two_wagons = {
            ...config,
            chests: [...config.chests, { id: 3, type: "cargo-wagon" }],
            drills: { configs: [...config.drills.configs, { ...config.drills.configs[0], id: 2, target: { type: "chest", id: 3 } }] },
        };
        expect(matchBuiltDrills(build(1), two_wagons)).toEqual([new Map()]);
    });
});

describe("a clock the build came with", () => {
    const run = (more: object, blueprint = "0") => recordInFactorio({
        factorio: "/nowhere/factorio", save: "/nowhere/save.zip", blueprint, out: "/nowhere/recording.json",
        ticks: 600, warmup_ticks: 300, seed: [], unclocked: false, game_speed: 1000, timeout_seconds: 1, log: () => { }, ...more,
    });
    const counter = (constant: number) => encodeBlueprintFile({ blueprint: { entities: [{
        entity_number: 5, name: "decider-combinator",
        control_behavior: { decider_conditions: { conditions: [{ first_signal: { name: "signal-clock" }, constant }], outputs: [{ signal: { name: "signal-clock" } }] } },
    }] } } as any);

    it("is cut by the window cycle it is named with, which the limit on a recording is checked against", async () => {
        await expect(run({ built_clock: { counter: 5, window_cycle_ticks: 100_000, first_value: 0 } }, counter(99_999))).rejects.toThrow("records 100000");
        await expect(run({ built_clock: { counter: 5, window_cycle_ticks: 216, first_value: 0 } }, counter(215))).rejects.toThrow("Factorio not found");
    });

    it("is told the copies of the config only with a clock to wire to them", async () => {
        const swapped = { blueprint: "0", schedule: { counted_ticks: 100, inserter_combinators: [] } };
        await expect(run({ copies: 3 })).rejects.toThrow("it needs a clock");
        await expect(run({ copies: 0, clock: swapped, config: {} })).rejects.toThrow("at least one copy");
        await expect(run({ copies: 3, clock: swapped, config: {} })).rejects.toThrow("Factorio not found");
        // a staged start builds the inserters of every copy
        await expect(run({ copies: 2, clock: swapped, config: {}, staged_start: { build_order: "ascending" } })).rejects.toThrow("Factorio not found");
    });

    it("is refused with an unclocked run, a staged start, or a blueprint it does not fit", async () => {
        const built_clock = { counter: 5, window_cycle_ticks: 216, first_value: 0 as const };
        await expect(run({ built_clock, unclocked: true }, counter(215))).rejects.toThrow("kept or replaced");
        await expect(run({ built_clock, staged_start: { build_order: "ascending" } }, counter(215))).rejects.toThrow("kept or replaced");
        await expect(run({ built_clock }, counter(100))).rejects.toThrow("not the 216 asked for");
    });

    it("is replaced by the clock of a staged start, which names it in the blueprint first", async () => {
        const built_clock = { counter: 5, window_cycle_ticks: 216, first_value: 0 as const };
        const swapped = { blueprint: "0", schedule: { counted_ticks: 100, inserter_combinators: [] } };
        await expect(run({ built_clock, clock: swapped, config: {}, staged_start: { build_order: "ascending" } }, counter(215))).rejects.toThrow("Factorio not found");
        await expect(run({ built_clock, clock: swapped, config: {}, staged_start: { build_order: "ascending" } }, counter(100))).rejects.toThrow("not the 216 asked for");
    });

    describe("in a staged start's trial build and first stage", () => {
        const built_clock = { counter: 5, window_cycle_ticks: 216, first_value: 0 as const };
        const swapped = { blueprint: "0", schedule: { counted_ticks: 100, inserter_combinators: [] } };
        const staged = (more: object) => ({
            factorio: "/nowhere/factorio", save: "/nowhere/save.zip", blueprint: counter(215), out: "/nowhere/recording.json",
            ticks: 600, warmup_ticks: 0, seed: [], unclocked: false, game_speed: 1000, timeout_seconds: 1, log: () => { },
            config: {}, staged_start: { build_order: "ascending" as const }, ...more,
        }) as unknown as Parameters<typeof trialBuildJob>[0];
        const named = (blueprint: string) => JSON.parse(zlib.inflateSync(Buffer.from(blueprint.slice(1), "base64")).toString("utf-8")).blueprint.entities[0].player_description;

        it("frees the inserters the hand-made clock held, as the warm-up path leaves them", () => {
            const options = staged({ built_clock, clock: swapped });
            expect(trialBuildJob(options).free_warmup).toBe(true);
            expect(firstStageJob(options, { x: 3, y: 4 }).free_warmup).toBe(true);
            expect(firstStageJob(options, { x: 3, y: 4 }).position).toEqual({ x: 3, y: 4 });
        });

        it("names the clock the build came with in both, so the game removes it", () => {
            const options = staged({ built_clock, clock: swapped });
            expect(named(trialBuildJob(options).blueprint)).toMatch(/^Clock for /);
            expect(named(firstStageJob(options, undefined).blueprint)).toMatch(/^Clock for /);
            expect(trialBuildJob(options).clock).toBe("remove");
            expect(firstStageJob(options, undefined).clock).toBe("remove");
        });

        it("leaves a staged start without a named clock as it was: the blueprint as given, no inserter freed", () => {
            const options = staged({ clock: swapped });
            expect(trialBuildJob(options).free_warmup).toBe(false);
            expect(firstStageJob(options, undefined).free_warmup).toBe(false);
            expect(trialBuildJob(options).blueprint).toBe(options.blueprint);
            expect(firstStageJob(options, undefined).blueprint).toBe(options.blueprint);
        });

        it("holds the drill the clock gives a window to still from its build in the backpressure start, and no drill in another staged start", () => {
            // production science 120: the drill drops stone into the rail assembler, and the clock has a window for it
            const drills = { "1": [{ x: 12.5, y: -3.5 }] };
            const backpressure = staged({ clock: swapped, staged_start: { build_order: "ascending" as const, backpressure: {} } });
            expect((firstStageJob(backpressure, undefined, drills) as any).hold_drills).toEqual(drills);
            expect(firstStageJob(backpressure, undefined) as object).not.toHaveProperty("hold_drills");
            expect(firstStageJob(staged({ clock: swapped }), undefined, drills) as object).not.toHaveProperty("hold_drills");
        });
    });
});

describe("the order a staged start builds the inserters of the cell in", () => {
    const one = [new Map([[2, { x: 1, y: 0 }], [1, { x: 0, y: 0 }], [3, { x: 2, y: 0 }]])];
    const two = [one[0], new Map([[1, { x: 13, y: 0 }], [3, { x: 15, y: 0 }], [2, { x: 14, y: 0 }]])];
    const ids = (order: { config_id: number; copy: number }[]) => order.map(it => `${it.config_id}.${it.copy}`);

    it("is the config ids up or down, or the ones named first, in a build of one copy", () => {
        expect(stagedBuildOrder(one, "ascending")).toEqual([
            { config_id: 1, copy: 0, x: 0, y: 0 }, { config_id: 2, copy: 0, x: 1, y: 0 }, { config_id: 3, copy: 0, x: 2, y: 0 }]);
        expect(ids(stagedBuildOrder(one, undefined))).toEqual(["1.0", "2.0", "3.0"]);
        expect(ids(stagedBuildOrder(one, "descending"))).toEqual(["3.0", "2.0", "1.0"]);
        expect(ids(stagedBuildOrder(one, [3]))).toEqual(["3.0", "1.0", "2.0"]);
    });

    it("builds each config id in every copy, the copies in their order, and reverses exactly that for descending", () => {
        const ascending = stagedBuildOrder(two, "ascending");
        expect(ids(ascending)).toEqual(["1.0", "1.1", "2.0", "2.1", "3.0", "3.1"]);
        expect(ascending[1]).toEqual({ config_id: 1, copy: 1, x: 13, y: 0 });
        expect(stagedBuildOrder(two, "descending")).toEqual([...ascending].reverse());
        expect(ids(stagedBuildOrder(two, [2, 3]))).toEqual(["2.0", "2.1", "3.0", "3.1", "1.0", "1.1"]);
    });

    it("refuses a named config id that matches no inserter of a copy", () => {
        expect(() => stagedBuildOrder(one, [4])).toThrow("names config inserter 4, which matches no inserter of the build (matched: 1, 2, 3)");
        const short = [two[0], new Map([[1, { x: 13, y: 0 }]])];
        expect(() => stagedBuildOrder(short, [2])).toThrow("matches no inserter of the build in copy 2 of 2 (matched: 1)");
    });
});

describe("a clock placed first in a staged start", () => {
    const readings = (from: number, counters: number[]) => counters.map((counter, index) => ({ tick: from + index, counter }));
    const to13 = readings(500, [0, ...Array.from({ length: 13 }, (_, index) => index + 1)]);

    it("is read after every tick from its placement until its counter first reads the phase", () => {
        expect(() => assertClockPriming(to13, 13, 40)).not.toThrow();
        // phase 0: the inserters are wired in the tick it is placed in, before it has counted
        expect(() => assertClockPriming(readings(500, [0]), 0, 40)).not.toThrow();
        // a counter that wraps reads the phase in its second window cycle
        expect(() => assertClockPriming(readings(500, [0, 38, 39, 40, 1, 2]), 2, 40)).not.toThrow();
    });

    it("is refused when a tick was not read, the phase was read before, never read, or read too late", () => {
        expect(() => assertClockPriming([], 0, 40)).toThrow("never read");
        expect(() => assertClockPriming([{ tick: 500, counter: 0 }, { tick: 502, counter: 2 }], 2, 40)).toThrow("read at tick 500 and next at tick 502");
        expect(() => assertClockPriming(readings(500, [0, 1, 2, 3]), 2, 40)).toThrow("read 2 at tick 502, before its last reading");
        expect(() => assertClockPriming(readings(500, [0, 1, 1, 1]), 7, 40)).toThrow("never read 7: it read 0, 1, 1, 1");
        const slow = readings(500, [...Array.from({ length: 83 }, () => 1), 5]);
        expect(() => assertClockPriming(slow, 5, 40)).toThrow("took 83 ticks to read 5, over two window cycles of 40 ticks and two");
    });

    const placed = { tick: 500, counter: 0, main_unit: 900, combinators: [900, 901, 902], cell_ghosts: 20,
        stock: [{ type: "assembling-machine", name: "electromagnetic-plant", unit_number: 7, input: 0, output: 0 }] };
    const attach = { ...placed, tick: 513, counter: 13, placed_tick: 500,
        stock: [{ type: "assembling-machine", name: "electromagnetic-plant", unit_number: 7, input: 0, output: 0 }, { type: "container", name: "steel-chest", unit_number: 8 }] };
    const priming = { target: 13, placed, trace: to13 };

    it("has its inserters wired to the same clock, in the tick of its last reading, with the counter at the phase and the machines empty", () => {
        expect(() => assertClockAttached(priming, attach)).not.toThrow();
        // the game writes a list of one as an object of its keys
        expect(() => assertClockAttached(priming, { ...attach, combinators: { 1: 900, 2: 901, 3: 902 } })).not.toThrow();
    });

    it("is refused when the inserters were wired in another tick, at another counter, to another clock, or after some were built", () => {
        expect(() => assertClockAttached(priming, undefined)).toThrow("did not report");
        expect(() => assertClockAttached(priming, { ...attach, tick: 514 })).toThrow("wired at tick 514 to a clock placed at tick 500, not at tick 513");
        expect(() => assertClockAttached(priming, { ...attach, counter: 14 })).toThrow("read 14 when the inserters were wired, not 13");
        expect(() => assertClockAttached(priming, { ...attach, combinators: [900, 901, 903] })).toThrow("not the one placed first");
        expect(() => assertClockAttached(priming, { ...attach, main_unit: 901 })).toThrow("not the one placed first");
        expect(() => assertClockAttached(priming, { ...attach, cell_ghosts: 18 })).toThrow("2 inserters of the cell were built while the clock ran alone");
        const filled = { ...attach, stock: [{ type: "furnace", name: "recycler", unit_number: 9, input: 3, output: 0 }] };
        expect(() => assertClockAttached(priming, filled)).toThrow("recycler (unit 9): 3 in, 0 out");
    });

    it("is asked for with a generated clock and a phase its counter reads", async () => {
        const run = (more: object) => recordInFactorio({
            factorio: "/nowhere/factorio", save: "/nowhere/save.zip", blueprint: "0", out: "/nowhere/recording.json",
            ticks: 600, warmup_ticks: 300, seed: [], unclocked: false, game_speed: 1000, timeout_seconds: 1, log: () => { }, ...more,
        });
        const swapped = { blueprint: "0", schedule: { counted_ticks: 40, inserter_combinators: [] } };
        await expect(run({ config: {}, staged_start: { build_order: "descending", clock_phase: 13 } })).rejects.toThrow("only with a generated clock");
        await expect(run({ clock: swapped, config: {}, unclocked: true, staged_start: { clock_phase: 13 } })).rejects.toThrow("only with a generated clock");
        for (const phase of [-1, 41, 1.5]) {
            await expect(run({ clock: swapped, config: {}, staged_start: { clock_phase: phase } })).rejects.toThrow(`from 0 to its window cycle of 40 ticks, not ${phase}`);
        }
        await expect(run({ clock: swapped, config: {}, copies: 2, staged_start: { build_order: "descending", clock_phase: 13 } })).rejects.toThrow("Factorio not found");
        await expect(run({ clock: swapped, config: {}, staged_start: { clock_phase: 0 } })).rejects.toThrow("Factorio not found");
    });
});

describe("a backpressure start in a staged start", () => {
    const run = (more: object) => recordInFactorio({
        factorio: "/nowhere/factorio", save: "/nowhere/save.zip", blueprint: "0", out: "/nowhere/recording.json",
        ticks: 600, warmup_ticks: 0, seed: [], unclocked: false, game_speed: 1000, timeout_seconds: 1, log: () => { }, ...more,
    });
    const virtual = (name: string) => ({ name, type: "virtual" });
    const clockBlueprint = (lock: boolean) => encodeBlueprintFile({ blueprint: { entities: [
        { entity_number: 1, name: "decider-combinator", player_description: "Clock for chemical science",
            control_behavior: { decider_conditions: { conditions: [{ first_signal: virtual("signal-clock"), comparator: "<", constant: 352 }], outputs: [] } } },
        { entity_number: 2, name: "constant-combinator", control_behavior: { is_on: false, sections: { sections: [{ index: 1,
            filters: [{ index: 1, ...virtual(lock ? "signal-lock" : "signal-A"), quality: "normal", comparator: "=", count: 1 }] }] } } },
    ] } } as any);
    const locked = { blueprint: clockBlueprint(true), schedule: { counted_ticks: 352, inserter_combinators: [] } };
    const unlocked = { blueprint: clockBlueprint(false), schedule: { counted_ticks: 352, inserter_combinators: [] } };

    it("is asked for with a generated clock that has a Clock lock, and default or whole window and cap ticks", async () => {
        await expect(run({ clock: locked, config: {}, staged_start: { backpressure: {} } })).rejects.toThrow("Factorio not found");
        await expect(run({ clock: locked, config: {}, staged_start: { build_order: "descending", backpressure: { window_ticks: 600, cap_ticks: 1200 } } }))
            .rejects.toThrow("Factorio not found");
        await expect(run({ clock: locked, config: {}, copies: 2, staged_start: { backpressure: { window_ticks: 3600 } } })).rejects.toThrow("Factorio not found");
    });

    it("is refused without a generated clock, unclocked, with a clock placed first, or with a clock that has no Clock lock", async () => {
        await expect(run({ config: {}, staged_start: { build_order: [1], backpressure: {} } })).rejects.toThrow("holds the windowed inserters off with the lock of a generated clock");
        await expect(run({ clock: locked, config: {}, unclocked: true, staged_start: { backpressure: {} } })).rejects.toThrow("holds the windowed inserters off with the lock of a generated clock");
        await expect(run({ clock: locked, config: {}, staged_start: { clock_phase: 0, backpressure: {} } })).rejects.toThrow("starts the clock at its first tick: it takes no clock_phase");
        await expect(run({ clock: unlocked, config: {}, staged_start: { backpressure: {} } })).rejects.toThrow("has no Clock lock");
        await expect(run({ clock: { ...locked, blueprint: "0" }, config: {}, staged_start: { backpressure: {} } })).rejects.toThrow("has no Clock lock");
    });

    it("is refused with a window or cap that is no whole number of ticks, or a cap shorter than two windows", async () => {
        for (const window_ticks of [0, -60, 1.5]) {
            await expect(run({ clock: locked, config: {}, staged_start: { backpressure: { window_ticks } } }))
                .rejects.toThrow(`The window of the backpressure fill's steady test is a whole number of ticks above 0, not ${window_ticks}`);
        }
        await expect(run({ clock: locked, config: {}, staged_start: { backpressure: { window_ticks: 600, cap_ticks: 1199 } } }))
            .rejects.toThrow("The cap of the backpressure fill is a whole number of ticks of at least two windows (1200), not 1199");
        await expect(run({ clock: locked, config: {}, staged_start: { backpressure: { cap_ticks: 7200.5 } } }))
            .rejects.toThrow("of at least two windows (7200), not 7200.5");
    });

    const opening = {
        tick: 9000, started_tick: 1800, ended: "steady" as const, window_ticks: 3600, counter: 1, leaks: { ticks: 0, units: [] },
        machines: [
            { unit_number: 7, name: "foundry", recipe: "pipe", fed_by: "unclocked" as const, input: 40, output: 12, products_finished: 900, windows: [450, 450] },
            { unit_number: 8, name: "assembling-machine-3", recipe: "chemical-science-pack", fed_by: "windowed" as const, input: 0, output: 0, products_finished: 0, windows: [0, 0] },
        ],
        inserters: [
            { unit_number: 20, config_id: 1, windowed: true, held: 0 },
            { unit_number: 21, config_id: 2, windowed: false, held: 4, first_held_tick: 1800, last_held_tick: 1900 },
        ],
    };

    it("opens with the windowed inserters and the machines only they fill empty, after a fill with no windowed inserter enabled", () => {
        expect(() => assertBackpressureOpening(opening)).not.toThrow();
        // a fill that reached its cap is reported, not refused; the game writes a list of one as an object of its keys
        expect(() => assertBackpressureOpening({ ...opening, ended: "cap", machines: { 1: { ...opening.machines[0], windows: [449, 450, 449] } } })).not.toThrow();
    });

    it("counts the hand of a windowed inserter from the same tick as the check of its circuit", () => {
        const from = opening.started_tick + FILL_CHECKS_FROM_TICKS;
        expect(fillChecksFromTick(opening.started_tick)).toBe(from);
        const held = (first_held_tick: number, last_held_tick: number) => ({ ...opening, inserters: [{ ...opening.inserters[0], first_held_tick, last_held_tick }] });
        // an item in the hand in the tick the inserter was built, before its circuit disables it, is no move
        expect(() => assertBackpressureOpening(held(opening.started_tick, opening.started_tick))).not.toThrow();
        // a hand in any later tick of the fill still is one, from the first tick the circuit is checked, and so is one that began in the build tick and lasts
        for (const tick of [from, from + 1, opening.tick - 1]) {
            expect(() => assertBackpressureOpening(held(tick, tick))).toThrow("Windowed inserters held items during the fill with the lock on: unit 20 (config id 1)");
        }
        expect(() => assertBackpressureOpening(held(opening.started_tick, from))).toThrow("held items during the fill");
        expect(() => assertBackpressureOpening(held(opening.started_tick, from - 1))).not.toThrow();
        // an inserter with no window is not asked to hold nothing
        expect(() => assertBackpressureOpening({ ...opening, inserters: [{ ...opening.inserters[1], first_held_tick: from, last_held_tick: from }] })).not.toThrow();
    });

    it("is refused when the game did not report it, a windowed inserter was enabled or holds items, a machine only they fill holds items, or a steady fill is not steady", () => {
        expect(() => assertBackpressureOpening(undefined)).toThrow("did not report the opening of the backpressure fill");
        expect(() => assertBackpressureOpening({ ...opening, leaks: { ticks: 2, first_tick: 1801, units: [20] } }))
            .toThrow("Windowed inserters were enabled for 2 ticks of the fill with the lock on, first at tick 1801: units 20");
        expect(() => assertBackpressureOpening({ ...opening, inserters: [{ ...opening.inserters[0], held: 3 }] }))
            .toThrow("Windowed inserters hold items at the opening: unit 20 (config id 1) holds 3");
        expect(() => assertBackpressureOpening({ ...opening, inserters: [{ ...opening.inserters[0], first_held_tick: 1802, last_held_tick: 1802 }] }))
            .toThrow("Windowed inserters held items during the fill with the lock on: unit 20 (config id 1)");
        const filled = { ...opening.machines[1], input: 5, products_finished: 1 };
        expect(() => assertBackpressureOpening({ ...opening, machines: [opening.machines[0], filled] }))
            .toThrow("Machines that only windowed inserters fill hold items at the opening: assembling-machine-3 (unit 8): 5 in, 0 out, 1 made");
        const moving = { ...opening.machines[0], windows: [449, 450] };
        expect(() => assertBackpressureOpening({ ...opening, machines: [moving] }))
            .toThrow("The fill ended as steady, and foundry (unit 7) made 449, then 450 in its last two windows");
    });
});

describe("the opening of a backpressure start, with a mining drill that drops into a machine", () => {
    // the production science build of the backpressure start: a big mining drill drops stone straight into the rail assembler, which two
    // windowed stack inserters also fill. The drill has no window, so it is full at the opening like every entity no clock holds
    const rail_assembler = { unit_number: 376, name: "assembling-machine-3", recipe: "rail", fed_by: "windowed" as const, input: 164, output: 0, products_finished: 0, windows: [0, 0] };
    const opening = {
        tick: 9000, started_tick: 1800, ended: "steady" as const, window_ticks: 3600, counter: 1, leaks: { ticks: 0, units: [] },
        machines: [rail_assembler],
        inserters: [{ unit_number: 20, config_id: 1, windowed: true, held: 0, moved: false }],
    };

    it("takes a rail assembler that holds stone from a drill with no window, with windowed stack inserters beside it", () => {
        const filled = { ...opening, machines: [{ ...rail_assembler, drill_fed_by: "unclocked" as const }] };
        expect(machineFedBy(filled.machines[0])).toBe("unclocked");
        expect(() => assertBackpressureOpening(filled)).not.toThrow();
    });

    it("still refuses a machine that only windowed inserters, or only a drill with a window, fill and that holds items", () => {
        const message = "Machines that only windowed inserters fill hold items at the opening: assembling-machine-3 (unit 376): 164 in, 0 out, 0 made";
        expect(() => assertBackpressureOpening(opening)).toThrow(message);
        expect(() => assertBackpressureOpening({ ...opening, machines: [{ ...rail_assembler, drill_fed_by: "none" as const }] })).toThrow(message);
        expect(() => assertBackpressureOpening({ ...opening, machines: [{ ...rail_assembler, drill_fed_by: "windowed" as const }] })).toThrow(message);
        const drill_only = { ...rail_assembler, fed_by: "none" as const, drill_fed_by: "windowed" as const };
        expect(machineFedBy(drill_only)).toBe("windowed");
        expect(() => assertBackpressureOpening({ ...opening, machines: [drill_only] })).toThrow(message);
    });
});

describe("a build that holds the config a fraction of times: whole copies and one part copy", async () => {
    // the chemical science sample, 5.5 copies of a block of four science machines (1-4), four engine machines (5-8) and a
    // pipe foundry (9); its part copy, as the generator lays it out on the shared lanes, is the upstream taker of each lane
    // with what it needs: machines 1, 3, 5, 7 and 9 and inserters 1, 3, 5, 7, 9, 11, 13, 15, 17 and 19
    // the sample is one copy at 480/11 a second; this block keeps the build it was before: 240 a second from 5.5 copies, 18 tiles apart
    const sample = await loadConfigFromFile(config_paths.CHEMICAL_SCIENCE_240_SHARED_FOUNDRY);
    const config = { ...sample, setpoint: { ...sample.setpoint, items_per_second: 240, copies: 5.5, copy_offset: { x: 18, y: 0 } } };
    const PART_MACHINES = [1, 3, 5, 7, 9];
    const PART_INSERTERS = [1, 3, 5, 7, 9, 11, 13, 15, 17, 19];
    const ids = (machines: number[]) => ({
        machines,
        inserters: config.inserters.flatMap((inserter, index) => {
            const at = (end: { type: string; id: number }) => end.type !== "machine" || machines.includes(end.id);
            return at(inserter.source) && at(inserter.sink) ? [index + 1] : [];
        }),
    });
    /** Blocks of the config, each the machines and inserters given (by config id), numbered one after the other as a recorder would */
    const described = (blocks: { machines: number[]; inserters: number[] }[]) => {
        const machines: { id: number; unit_number: number; name: string; recipe: string }[] = [];
        const inserters: { id: number; unit_number: number; name: string; stack_size: number; source: object; sink: object }[] = [];
        blocks.forEach((block, b) => {
            const machineId = (config_id: number) => 100 * b + config_id;
            for (const id of block.machines) {
                const configured = config.machines.find(machine => machine.id === id)!;
                machines.push({ id: machineId(id), unit_number: 1000 + machineId(id), name: configured.recipe.name === "casting-pipe" ? "foundry" : "assembling-machine-3", recipe: configured.recipe.name });
            }
            for (const id of block.inserters) {
                const configured = config.inserters[id - 1];
                const end = (it: { type: string; id: number }) => it.type === "machine" ? { type: "machine", id: machineId(it.id) } : { ...it };
                inserters.push({ id: 100 * b + id, unit_number: 5000 + 100 * b + id, name: "stack-inserter", stack_size: 16, source: end(configured.source), sink: end(configured.sink) });
            }
        });
        const unit = new Map(machines.map(machine => [machine.id, machine.unit_number]));
        const mover = (end: { type: string; id: number }) => end.type === "machine"
            ? { unit_number: unit.get(end.id), type: "assembling-machine", name: "assembling-machine-3" } : { unit_number: 9000 + end.id, type: "transport-belt", name: "turbo-transport-belt" };
        return {
            config: { inserters: inserters.map(({ source, sink }) => ({ source, sink })), belts: config.belts.map(belt => ({
                ...belt, lanes: belt.lanes.map(({ ingredient, ...lane }) => ({ ...lane, ...(ingredient !== null && { ingredient }) })),
            })) },
            machines, inserters,
            movers: { loaders: [], inserters: inserters.map(it => ({ unit_number: it.unit_number, name: it.name, pickup: mover(it.source as never), drop: mover(it.sink as never) })) },
        };
    };
    const whole = ids(config.machines.map(machine => machine.id));
    const half = ids(PART_MACHINES);
    const five_and_a_half = described([whole, whole, whole, whole, whole, half]);

    it("is the generator's part copy: the upstream taker of each shared lane and what it needs, half of the output", () => {
        const parts = partCopiesOf(config);
        expect(parts).toHaveLength(1);
        expect(half.inserters).toEqual(PART_INSERTERS);
        expect([...parts[0].ids].filter(id => id.startsWith("machine:")).sort()).toEqual(PART_MACHINES.map(id => `machine:${id}`).sort());
        expect([...parts[0].ids].filter(id => id.startsWith("inserter:")).sort()).toEqual(PART_INSERTERS.map(id => `inserter:${id}`).sort());
        // two of the copy's four science machines, each held to its whole target (its one output inserter is in the part copy)
        expect(parts[0].share).toBe(0.5);
    });

    it("takes five whole copies and the part copy, and wires the clock to the part copy's inserters as to the same inserters of a whole copy", () => {
        const found = builtCopies(five_and_a_half, config, 5.5);
        expect(found.inserters).toHaveLength(6);
        expect(found.inserters.slice(0, 5).map(copy => copy.size)).toEqual([20, 20, 20, 20, 20]);
        expect([...found.inserters[5].keys()].sort((a, b) => a - b)).toEqual(PART_INSERTERS);
        expect(found.part).toMatchObject({ index: 5, share: 0.5 });
        expect(buildPartsMissingFromConfig(five_and_a_half, config, 5.5)).toEqual([]);
        // the mod is told each config inserter's built inserters: six for an inserter of the part copy, five for the rest
        const wired = clockInserters(found.inserters);
        expect((wired["5"] as number[])).toEqual([5005, 5105, 5205, 5305, 5405, 5505]);
        expect((wired["6"] as number[])).toEqual([5006, 5106, 5206, 5306, 5406]);
        expect(matchBuiltCopies(five_and_a_half, config, 5.5)).toEqual(found.inserters);
    });

    it("refuses a group that is neither a whole copy nor the part copy, and says what it found", () => {
        // the half block without its second engine machine (7) and the inserters on it
        const short = described([whole, whole, whole, whole, whole, ids([1, 3, 5, 9])]);
        // without it the half block is two groups: the foundry, one engine machine and the science machine it feeds; the other science machine
        expect(() => builtCopies(short, config, 5.5)).toThrow("The test says the build holds the config 5.5 times: 5 whole copies and one part copy "
            + "(machines 1, 3, 5, 7, 9; inserters 1, 3, 5, 7, 9, 11, 13, 15, 17, 19). It found 5 whole copies and no part copy, and 2 groups of the config's "
            + "recipes that are neither: 3 machines: casting-pipe, chemical-science-pack, engine-unit; 1 machines: chemical-science-pack");
        expect(() => buildPartsMissingFromConfig(short, config, 5.5)).toThrow("no part copy");
    });

    it("refuses a part copy where the test says a whole number of copies", () => {
        const missing = buildPartsMissingFromConfig(five_and_a_half, config, 5);
        expect(missing.map(it => it.description).join(" ")).toContain("beyond the 4 in each of its 5 copies the config has of that recipe");
        expect(() => builtCopies(five_and_a_half, config, 6)).toThrow("holds the config 6 times, and the build holds it 5");
    });

    it("refuses two part copies", () => {
        const two = described([whole, whole, whole, whole, half, half]);
        expect(() => builtCopies(two, config, 4.5)).toThrow(/found 4 whole copies and 2 part copies/);
    });

    it("refuses a fraction that is not the config's", () => {
        expect(() => builtCopies(five_and_a_half, config, 5.25)).toThrow("the config's copies are 5.5");
    });
});
