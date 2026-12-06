import path from "path";
import { beforeAll, expect, test } from "vitest";
import { loadCore, openCoreJob } from "../../scripts/blast/blast.core";
import { quiet } from "../../scripts/blast/corpus-dump";
import { InserterCoverageError } from "../../src/config/errors";
import { type Config, ConfigSchema } from "../../src/config/schema";
import { requestOf, runBackendCounts } from "../../src/crafting/plan/run-backend";
import { corpusFieldValues } from "../../src/crafting/plan/run-corpus";
import { type BuildRun, runBuild, type RunOptions } from "../../src/crafting/plan/unclocked-run";
import { coreAddonFile } from "./core-backend";

/**
 * A burner machine with no `fuel` burns the first of its burner's fuels, in the game data's order, that the build
 * supplies to it (config/supplied-fuel.ts in TypeScript, `fuel_reaches_machine` in the core). With no fuel supplied it takes its
 * burner's first, wood, which no inserter brings: TypeScript's run refuses the config (its coverage error), in core mode
 * before the core is asked, and the core asked directly refuses it with the issue's line.
 *
 * TypeScript's own runs are made before the tests (beforeAll), with no backend installed: the setup counts each test's
 * ticks of TypeScript from its start, and a test on the core makes none.
 */
const chestFed = (stock: readonly string[], fuel?: string): Config => ConfigSchema.parse({
    setpoint: { item: "iron-plate", items_per_second: 0.1, copies: 1 },
    machines: [{ id: 1, recipe: "iron-plate", crafting_speed: 1, productivity: 0, prototype: "stone-furnace", ...(fuel && { fuel }) }],
    belts: [],
    chests: [
        { type: "infinity-chest", id: 1, item_filter: stock.map(item_name => ({ item_name, request_count: item_name === "iron-ore" ? 100 : 50 })) },
        { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
    ],
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter" },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
    ],
});
/** A steel furnace on iron plates: ore from one belt, coal from another, the plates out on a third (src/crafting/burner-fuel.test.ts) */
const beltFed = (fuel?: string, machine = 1): Config => ConfigSchema.parse({
    setpoint: { item: "iron-plate", items_per_second: 0.3, copies: 1 },
    machines: [{ id: machine, recipe: "iron-plate", productivity: 0, crafting_speed: 2, prototype: "steel-furnace", ...(fuel && { fuel }) }],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: machine }, stack_size: 1 },
        { id: 2, source: { type: "machine", id: machine }, sink: { type: "belt", id: 2 }, stack_size: 1 },
        { id: 3, source: { type: "belt", id: 3 }, sink: { type: "machine", id: machine }, stack_size: 1 },
    ],
    belts: [
        { id: 1, type: "transport-belt", lanes: [{ ingredient: "iron-ore", stack_size: 1, lane_end: { kind: "infinite" } }] },
        { id: 2, type: "transport-belt", lanes: [{ ingredient: "iron-plate", stack_size: 1 }] },
        { id: 3, type: "transport-belt", lanes: [{ ingredient: "coal", stack_size: 1, lane_end: { kind: "infinite" } }] },
    ],
});
const options = (): RunOptions => ({ logger: quiet });
const REFUSAL = "Machine 1 (iron-plate): missing input inserter for 'wood'";

/** The core asked directly, outside the seam */
function coreAnswer(config: Config): any {
    const job = openCoreJob(loadCore(coreAddonFile()), path.resolve(__dirname, "../../../clock-generator-core/data/pickup-radius.json"));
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
const fieldsOf = (run: BuildRun) => corpusFieldValues(run, clocks => clocks);
const chestCases = [
    { name: "inferred", config: chestFed(["iron-ore", "coal"]) },
    { name: "explicit", config: chestFed(["iron-ore", "coal"], "coal") },
] as const;

/** What a test reads of the seam's counts: runs, answered by the core, panics, runs given to TypeScript by reason */
const countsRead = () => {
    const counts = runBackendCounts()!;
    return [counts.runs, counts.core_mode.answered, counts.core_mode.panics, counts.core_mode.fallback];
};

/** TypeScript's runs alone: no backend is installed before the setup's first test */
let alone: { high: ReturnType<typeof fieldsOf>; supplied: ReturnType<typeof fieldsOf>; named: ReturnType<typeof fieldsOf>; refused: ReturnType<typeof thrownBy> };
const chestReferences = new Map<Config, ReturnType<typeof fieldsOf>>();
beforeAll(() => {
    for (const { config } of chestCases) chestReferences.set(config, fieldsOf(runBuild(config, options())));
    alone = {
        high: fieldsOf(runBuild(beltFed("coal", 100001), options())),
        supplied: fieldsOf(runBuild(beltFed(), options())),
        named: fieldsOf(runBuild(beltFed("coal"), options())),
        refused: thrownBy(() => runBuild(chestFed(["iron-ore"]), options())),
    };
});

test("a belt-fed burner that names no fuel burns the coal its belt brings: the core answers the run, equal by value to TypeScript's", () => {
    const answer = coreAnswer(beltFed());
    expect([answer.ok, answer.refused]).toEqual([true, undefined]);
    expect(answer).toEqual(coreAnswer(beltFed("coal")));

    // core mode: the setup's backend
    const cored = fieldsOf(runBuild(beltFed(), options()));
    expect(countsRead()).toEqual([1, 1, 0, {}]);
    expect(alone.supplied).toEqual(alone.named);
    expect(cored).toEqual(alone.supplied);
});

test("an ordinary machine numbered 100001 burns the coal its own inserter brings", () => {
    const config = beltFed(undefined, 100001);
    const answer = coreAnswer(config);
    expect(answer.ok).toBe(true);
    expect(answer).toEqual(coreAnswer(beltFed("coal", 100001)));
    expect(fieldsOf(runBuild(config, options()))).toEqual(alone.high);
    expect(countsRead()).toEqual([1, 1, 0, {}]);
});

test("the chest-fed burner's direct answers agree for inferred and explicit coal", () => {
    const [inferred, explicit] = chestCases.map(({ config }) => coreAnswer(config));
    expect([inferred.ok, explicit.ok]).toEqual([true, true]);
    expect(inferred).toEqual(explicit);
});

test.each(chestCases)("a chest-fed burner with $name coal matches the TypeScript run on the core", ({ config }) => {
    const result = fieldsOf(runBuild(config, options()));
    expect(countsRead()).toEqual([1, 1, 0, {}]);
    expect(result).toEqual(chestReferences.get(config));
});

test("a direct coal drill on a burner keeps the specific native placement refusal", () => {
    const config = beltFed();
    config.belts[2].lanes[0].ingredient = "solid-fuel";
    config.drills = { configs: [{ id: 1, type: "electric-mining-drill", mined_item_name: "coal", speed_bonus: 0, productivity: 0, target: { type: "machine", id: 1 } }] };
    const refused = "drill:1: a drill into a machine with a self ingredient or a fuel slot (its placement port is not ported for them)";
    expect(coreAnswer(config)).toEqual({ ok: false, refused, panic: false });
    config.machines[0].fuel = "solid-fuel";
    expect(coreAnswer(config)).toEqual({ ok: false, refused, panic: false });
});

test("a generation run requires the inserted fuel even when a chest stocks it", () => {
    const config = chestFed(["iron-ore", "coal"], "coal");
    config.inserters[0].filters = ["iron-ore"];
    expect(coreAnswer(config)).toEqual({ ok: false, refused: "Machine 1 (iron-plate): missing input inserter for 'coal'", panic: false });
});

test("a burner supplied no fuel: the core refuses it by name and TypeScript's own error is thrown", () => {
    const config = chestFed(["iron-ore"]);
    expect(coreAnswer(config)).toEqual({ ok: false, refused: REFUSAL, panic: false });

    // core mode: TypeScript's checks of the run refuse the config before the core is asked (unclocked-run.ts)
    const cored = thrownBy(() => runBuild(config, options()));
    expect(countsRead()).toEqual([0, 0, 0, {}]);

    expect(alone.refused.error).toBeInstanceOf(InserterCoverageError);
    expect(alone.refused.value.issues).toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, recipe: "iron-plate", item_name: "wood", is_fuel: true }]);
    expect(alone.refused.value.message).toBe(`Missing inserter coverage (1 issue):\n  - ${REFUSAL}`);
    expect(cored.error).toBeInstanceOf(InserterCoverageError);
    expect(cored.value).toEqual(alone.refused.value);
});
