import path from "path";
import { readFileSync } from "node:fs";
import { type ItemRef, itemRef } from "../../src/data/item-ref";
import { expect, test } from "vitest";
import { loadCore, openCoreJob } from "../../src/node";
import { CollectingLogger } from "../../src/common/logger";
import { InserterCoverageError } from "../../src/config/errors";
import { type Config, ConfigSchema } from "../../src/config/schema";
import { machineFuelOf } from "../../src/config/supplied-fuel";
import { requestOf, runBackendCounts } from "../../src/crafting/plan/run-backend";
import { corpusFieldValues, decodeCorpus } from "../../src/crafting/plan/run-corpus";
import { type BuildRun, type RunOptions } from "../../src/crafting/plan/unclocked-run-types";
import { runBuild } from "../../src/crafting/plan/unclocked-run-build";
import { coreAddonFile } from "./core-backend";

/**
 * A burner machine with no `fuel` burns the first of its burner's fuels, in the game data's order, that the build
 * supplies to it (config/supplied-fuel.ts in TypeScript, `fuel_reaches_machine` in the core). With no fuel supplied it takes its
 * burner's first, wood. Preflight refuses uncovered fuel before simulation, and a direct native call reports the issue.
 *
 * The expected values were captured with the TypeScript simulator, including the planning fuel series.
 */
const chestFed = (stock: readonly string[], fuel?: string): Config => ConfigSchema.parse({
    setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "iron-plate", quality: 'normal' as const }, crafting_speed: 1, productivity: 0, prototype: "stone-furnace", ...(fuel && { fuel: itemRef(fuel) }) }],
    belts: [],
    chests: [
        { type: "infinity-chest", id: 1, item_filter: stock.map(name => ({ item_name: itemRef(name), request_count: name === "iron-ore" ? 100 : 50 })) },
        { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
    ],
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter" },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
    ],
});
/** A steel furnace on iron plates: ore from one belt, coal from another, the plates out on a third (src/crafting/generate/burner-fuel.test.ts) */
const beltFed = (fuel?: string, machine = 1): Config => ConfigSchema.parse({
    setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 0.3, copies: 1 },
    machines: [{ id: machine, recipe: { name: "iron-plate", quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: "steel-furnace", ...(fuel && { fuel: itemRef(fuel) }) }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: machine }, stack_size: 1 },
        { id: 2, source: { type: "machine", id: machine }, sink: { type: "belt", id: 2 }, stack_size: 1 },
        { id: 3, source: { type: "belt", id: 3 }, sink: { type: "machine", id: machine }, stack_size: 1 },
    ],
    belts: [
        { id: 1, type: "transport-belt", lanes: [{ ingredient: { name: "iron-ore", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 1 }] },
        { id: 2, type: "transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }, { ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 1 }] },
        { id: 3, type: "transport-belt", lanes: [{ ingredient: { name: "coal", quality: "normal" }, stack_size: 1, lane_end: { kind: "infinite" } }, { ingredient: null, stack_size: 1 }] },
    ],
});
const options = (): RunOptions => ({ logger: new CollectingLogger() });
const REFUSAL = "Machine 1 (iron-plate): missing input inserter for 'wood'";

/** The core asked directly, outside the seam */
function coreAnswer(config: Config): any {
    const job = openCoreJob(loadCore(coreAddonFile()));
    try {
        return JSON.parse(job.call.run(requestOf(config, options()).text));
    } finally {
        job.close();
    }
}

/** The error a run throws, as a value: its class, message and issues */
function thrownBy(run: () => unknown) {
    try {
        run();
    } catch (error) {
        return { error, value: { name: (error as Error).name, message: (error as Error).message, issues: (error as InserterCoverageError).issues } };
    }
    throw new Error("the run threw nothing");
}

/** A run's values by the fields the seam compares runs by (run-corpus.ts): a core-mode run gives no live member */
const fieldsOf = (run: BuildRun) => corpusFieldValues(run, clocks => new Map([...clocks].map(([id, clock]) =>
    [id, { ...clock, inserter_id: { ...clock.inserter_id }, window: { ...clock.window } }] as const)));
const chest_cases = [
    { name: "inferred", config: chestFed(["iron-ore", "coal"]) },
    { name: "explicit", config: chestFed(["iron-ore", "coal"], "coal") },
] as const;

type FuelReference = Record<"inferred" | "explicit" | "high" | "supplied" | "named", ReturnType<typeof fieldsOf>> & {
    refused: Omit<ReturnType<typeof thrownBy>["value"], "issues"> & {
        issues: (Omit<InserterCoverageError["issues"][number], "recipe"> & { recipe: string })[];
    };
} & Record<"planningFuel", BuildRun["fuel_levels"]>;
const reference = decodeCorpus(readFileSync(path.join(__dirname, "burner-reference.json"), "utf8")) as FuelReference;

test("a belt-fed burner that names no fuel burns the coal its belt brings: the core answers the run, equal by value to TypeScript's", () => {
    const answer = coreAnswer(beltFed());
    expect([answer.ok, answer.refused]).toEqual([true, undefined]);
    expect(answer).toEqual(coreAnswer(beltFed("coal")));

    const cored = fieldsOf(runBuild(beltFed(), options()));
    expect(runBackendCounts()?.answered.seam).toBe(1);
    expect(reference.supplied).toEqual(reference.named);
    expect(cored).toEqual(reference.supplied);
});

test("an ordinary machine numbered 100001 burns the coal its own inserter brings", () => {
    const config = beltFed(undefined, 100001);
    const answer = coreAnswer(config);
    expect(answer.ok).toBe(true);
    expect(answer).toEqual(coreAnswer(beltFed("coal", 100001)));
    expect(fieldsOf(runBuild(config, options()))).toEqual(reference.high);
    expect(runBackendCounts()?.answered.seam).toBe(1);
});

test("the planning run records the steel furnace fuel levels for verification", () => {
    const run = runBuild(beltFed(), { ...options(), machine_stock: true, fuel_levels: true });
    expect(run.fuel_levels).toEqual(reference.planningFuel);
    expect(runBackendCounts()?.answered.seam).toBe(1);
});

test("the chest-fed burner's direct answers agree for inferred and explicit coal", () => {
    const [inferred, explicit] = chest_cases.map(({ config }) => coreAnswer(config));
    expect([inferred.ok, explicit.ok]).toEqual([true, true]);
    expect(inferred).toEqual(explicit);
});

/** The chest-fed furnace with coal of the quality in its chest */
const coalOf = (quality: ItemRef["quality"], more: ItemRef[] = []): Config => {
    const config = ConfigSchema.parse(JSON.parse(JSON.stringify(chestFed(["iron-ore", "coal"])).replace('"name":"coal","quality":"normal"', `"name":"coal","quality":"${quality}"`)));
    const [chest] = config.chests!;
    if (chest.type === "infinity-chest") chest.item_filter = [...chest.item_filter, ...more.map(item_name => ({ item_name, request_count: 50 }))];
    return config;
};

test("a burner that only legendary coal reaches runs as one on normal coal", () => {
    const answer = coreAnswer(coalOf("legendary"));
    expect(answer.ok).toBe(true);
    expect(answer).toEqual(coreAnswer(chestFed(["iron-ore", "coal"])));
    const run = fieldsOf(runBuild(coalOf("legendary"), options()));
    expect(runBackendCounts()?.answered.seam).toBe(1);
    expect(run).toEqual(reference.inferred);
});

test("the core picks the fuel that TypeScript picks where fuels of several qualities reach the burner", () => {
    for (const config of [coalOf("legendary"), coalOf("normal", [itemRef("wood", "legendary")]), coalOf("legendary", [itemRef("solid-fuel", "uncommon")])]) {
        const fuel = machineFuelOf(config.machines[0], config);
        const named = { ...config, machines: [{ ...config.machines[0], fuel }] };
        expect(coreAnswer(config)).toMatchObject({ ok: true });
        expect(coreAnswer(config)).toEqual(coreAnswer(named));
    }
});

test.each(chest_cases)("a chest-fed burner with $name coal matches the TypeScript run on the core", ({ config, name }) => {
    const result = fieldsOf(runBuild(config, options()));
    expect(runBackendCounts()?.answered.seam).toBe(1);
    expect(result).toEqual(reference[name]);
});

test("a direct coal drill on a burner keeps the specific native placement refusal", () => {
    const config = beltFed();
    config.belts[2].lanes[0].ingredient = { name: "solid-fuel", quality: "normal" };
    config.drills = { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: { name: "coal", quality: "normal" }, speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] };
    const refused = "drill:1: a drill into a machine with a self ingredient or a fuel slot (its placement port is not ported for them)";
    expect(coreAnswer(config)).toEqual({ ok: false, refused, panic: false });
    config.machines[0].fuel = { name: "solid-fuel", quality: "normal" };
    expect(coreAnswer(config)).toEqual({ ok: false, refused, panic: false });
});

test("a generation run requires the inserted fuel even when a chest stocks it", () => {
    const config = chestFed(["iron-ore", "coal"], "coal");
    config.inserters[0].filters = [{ name: "iron-ore", quality: "normal" }];
    expect(coreAnswer(config)).toEqual({ ok: false, refused: 'Machine 1 (iron-plate): missing input inserter for Item "Coal" (normal quality)', panic: false });
});

test("a burner supplied no fuel: the core refuses it by name and TypeScript's own error is thrown", () => {
    const config = chestFed(["iron-ore"]);
    expect(coreAnswer(config)).toEqual({ ok: false, refused: 'Machine 1 (iron-plate): missing input inserter for Item "Wood" (normal quality)', panic: false });

    // Ordinary generation reports the coverage error before calling the native binding.
    const cored = thrownBy(() => runBuild(config, options()));
    expect(runBackendCounts()?.answered.seam).toBe(0);

    expect(reference.refused.issues).toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, recipe: "iron-plate", item_name: { name: "wood", quality: "normal" }, is_fuel: true }]);
    expect(reference.refused.message).toBe(`Missing inserter coverage (1 issue):\n  - ${REFUSAL}`);
    expect(cored.error).toBeInstanceOf(InserterCoverageError);
    expect(cored.value).toEqual({
        ...reference.refused,
        issues: reference.refused.issues.map(issue => ({ ...issue, recipe: { name: issue.recipe, quality: "normal" } })),
    });
});
