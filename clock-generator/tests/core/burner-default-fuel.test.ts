import path from "path";
import { expect, test } from "vitest";
import { loadCore, openCoreJob } from "../../scripts/blast/blast.core";
import { quiet } from "../../scripts/blast/corpus-dump";
import { InserterCoverageError } from "../../src/config/errors";
import { type Config, ConfigSchema } from "../../src/config/schema";
import { installRunBackend, requestOf, runBackendCounts } from "../../src/crafting/plan/run-backend";
import { runBuild, type RunOptions } from "../../src/crafting/plan/unclocked-run";
import { coreAddonFile } from "./core-backend";

/**
 * A burner machine with no `fuel` burns its burner's first fuel of the game data (wood for a stone furnace). Where no
 * entity of the build names that fuel, no inserter brings it, and TypeScript's run throws its coverage error before the
 * world is built. The core refuses the same build with the issue's line (it panicked before), and core mode then throws
 * TypeScript's own error: equal by value to the one TypeScript's run throws alone.
 */
const config: Config = ConfigSchema.parse({
    setpoint: { item: "iron-plate", items_per_second: 0.1, copies: 1 },
    machines: [{ id: 1, recipe: "iron-plate", crafting_speed: 1, productivity: 0, prototype: "stone-furnace" }],
    belts: [],
    chests: [
        { type: "infinity-chest", id: 1, item_filter: [{ item_name: "iron-ore", request_count: 100 }, { item_name: "coal", request_count: 50 }] },
        { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
    ],
    inserters: [
        { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter" },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter" },
    ],
});
const options = (): RunOptions => ({ logger: quiet });
const REFUSAL = "Machine 1 (iron-plate): missing input inserter for 'wood'";

/** The error a run throws, as a value: its class, message and issues */
function thrownBy(run: () => unknown) {
    try {
        run();
    } catch (error) {
        return { error, value: { name: (error as Error).name, message: (error as Error).message, issues: (error as InserterCoverageError).issues } };
    }
    throw new Error("the run threw nothing");
}

test("a burner whose default fuel no entity names: the core refuses it by name and TypeScript's own error is thrown", () => {
    // the core asked directly: a refusal with the issue's line, not a panic
    const job = openCoreJob(loadCore(coreAddonFile()), path.resolve(__dirname, "../../../clock-generator-core/data/pickup-radius.json"));
    let answer: any;
    try {
        answer = JSON.parse(job.call.run(requestOf(config, options()).text));
    } finally {
        job.close();
    }
    expect(answer).toEqual({ ok: false, refused: REFUSAL, panic: false });

    // core mode (the setup's backend, installed for this test): TypeScript makes the run the core refused, and throws
    const cored = thrownBy(() => runBuild(config, options()));
    const counts = runBackendCounts()!;
    // TypeScript alone: no backend. The setup's strict check then reads no counts; this test asserts its own above and below
    installRunBackend(undefined);
    const alone = thrownBy(() => runBuild(config, options()));

    expect(alone.error).toBeInstanceOf(InserterCoverageError);
    expect(alone.value.issues).toMatchObject([{ kind: "missing_input_inserter", machine_id: 1, recipe: "iron-plate", item_name: "wood" }]);
    expect(alone.value.message).toBe(`Missing inserter coverage (1 issue):\n  - ${REFUSAL}`);
    expect(cored.error).toBeInstanceOf(InserterCoverageError);
    expect(cored.value).toEqual(alone.value);
    expect([counts.runs, counts.core_mode.answered, counts.core_mode.panics, counts.core_mode.fallback])
        .toEqual([1, 0, 0, { [`core refused: ${REFUSAL}`]: 1 }]);
});
