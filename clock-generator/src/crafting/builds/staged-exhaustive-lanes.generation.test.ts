import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { quiet } from "../generate-blueprint-test-helpers";
import { generateStaged, type StagedResult } from "../alternatives/staged";
import { openNativeSession } from "../../node";
import { gearsOfThree } from "../../../tests/configs/gears-of-three";
import { once } from "../../../tests/crafting/once";
import { deeperRun, expectAliasesUnassessed, expectStagedParts, inOwnSession, layerTicksOf, POLICY, stagedWith } from "../../../tests/crafting/staged-runs";
import { generatedWithMakerLog, type JobLoopLedger } from "../../../tests/game/builds/blast-log";
import { leaveOutBackwardScheduling } from "../../../tests/crafting/backward-scheduling-test-helpers";

// these tests are of the strategies that run before it
leaveOutBackwardScheduling();

describe("the exhaustive coverage where the smaller Time Study runs", () => {
    let result: StagedResult;
    const lanes: string[] = [];
    const find_lanes: string[] = [];

    beforeAll(async () => {
        const config = await gearsOfThree();
        const close = openNativeSession();
        try {
            generateStaged(config, { stages: "find", policy: POLICY, logger: quiet,
                onLaneCheck: event => { if (event.scope !== "internal") find_lanes.push(event.clock_id); } });
            result = generateStaged(config, {
                stages: "full", coverage: "exhaustive", policy: POLICY, logger: quiet,
                // Coordinated Sources also checks each clock that it composes, listed or not
                onLaneCheck: event => { if (event.scope !== "internal") lanes.push(event.clock_id); },
            });
        } finally {
            close();
        }
    }, 600_000);

    it("gives layer 2 a fresh smaller Time Study trial", () => {
        const trials = result.ledger.rows.filter(row => row.maker === "time_study_smaller");
        expect(trials[0].ticks).toBeGreaterThan(0);
        // nothing of layer 1's trial is kept: layer 2's simulates every tick again
        expect(trials).toEqual([1, 2].map(layer => ({ layer, pass: "unrestricted", maker: "time_study_smaller", ticks: trials[0].ticks })));
    });

    it("reports lane checks in both layers", () => {
        expect(lanes.slice(0, find_lanes.length)).toEqual(find_lanes);
        const following = lanes.slice(find_lanes.length);
        // each layer checks the lanes of every clock it made, once and in the order it made them
        const madeIn = (layer: 1 | 2) => result.pool.filter(entry => entry.provenance.some(it => it.layer === layer && it.kind === "made")).map(entry => entry.id);
        expect(madeIn(1)).toContain("time_study_windows_lcm_2");
        expect(madeIn(2)).toEqual(expect.arrayContaining(madeIn(1)));
        expect(following).toEqual([...madeIn(1), ...madeIn(2)]);
    });
});

describe("the exhaustive coverage run again", () => {
    let first: StagedResult;

    beforeEach(once(async () => { first = stagedWith(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), "exhaustive"); }), 600_000);

    it("gives the same result and ledger again inside the blast's job ledger, which counts every tick of both layers", async () => {
        const config = await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK);
        let work: JobLoopLedger | undefined;
        const in_job = generatedWithMakerLog({}, "/nonexistent", { key: "gears", group: "test", name: "gears" },
            () => stagedWith(config, "exhaustive"), it => { work = it; });
        expect(in_job).toStrictEqual(first);
        expect(layerTicksOf(first, 1)).toBeGreaterThan(0);
        expect(layerTicksOf(first, 2)).toBeGreaterThan(0);
        expect(work!.stepped).toBe(first.ledger.total);
    }, 600_000);
});

// Round-Robin Polling is made on larger builds only. A real alias too: here the shared enable windows of Round-Robin Polling give the clock it
// already made (staged-pool.generation.test.ts gives one)
describe("the exhaustive coverage of a build with a Round-Robin Polling clock", () => {
    const grenades = once(async () => {
        const config = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        const lanes: string[] = [];
        const result = inOwnSession(() => generateStaged(config, { stages: "full", coverage: "exhaustive", policy: POLICY, logger: quiet,
            onLaneCheck: event => { lanes.push(event.clock_id); } }));
        return { config, result, lanes };
    });

    it("checks the lanes of a Round-Robin Polling clock in both layers", async () => {
        const { result, lanes } = await grenades();
        const [clock] = result.pool.filter(entry => entry.id === "round_robin_polling");
        expect(new Set(clock.provenance.map(it => it.layer))).toEqual(new Set([1, 2]));
        // once in Find, which runs first, and once in each layer
        expect(lanes.filter(id => id === "round_robin_polling")).toHaveLength(3);
    }, 600_000);

    it("finds a clock made twice on a real build and holds it in the pool as an unassessed record, which adds no tick", async () => {
        const { config, result } = await grenades();
        const today = deeperRun(config);
        // layer 1 is the staged generation without this coverage: its rows and its clocks alone, as layer 2 adds its own to both
        const staged: StagedResult = { ...result, manifest: result.manifest.filter(row => row.layer === 1),
            pool: result.pool.map(entry => ({ ...entry, provenance: entry.provenance.filter(it => it.layer === 1) })).filter(entry => entry.provenance.length > 0) };
        expectStagedParts(staged);
        expect(staged.pool.filter(entry => !entry.assessed).length).toBeGreaterThan(0);
        expectAliasesUnassessed(staged);
        // nothing was verified for it: the run's ticks are today's
        expect(layerTicksOf(result, 1) - result.stage_ticks.find).toBe(today.ticks);
    }, 600_000);
});
