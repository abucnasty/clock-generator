import { beforeAll, describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { quiet } from "./generate-blueprint-test-helpers";
import { generateStaged, type StagedResult } from "./staged";
import { openNativeSession } from "../node";
import { gearsOfThree } from "../../tests/configs/gears-of-three";
import { layerTicksOf, POLICY, stagedWith } from "../../tests/crafting/staged-runs";
import { generatedWithMakerLog, type JobLoopLedger } from "../../tests/game/builds/blast-log";

describe("the exhaustive coverage where the smaller Time Study runs", () => {
    let result: StagedResult;
    const lanes: string[] = [];
    const find_lanes: string[] = [];

    beforeAll(async () => {
        const config = await gearsOfThree();
        const close = openNativeSession();
        try {
            generateStaged(config, { stages: "find", policy: POLICY, logger: quiet,
                onLaneCheck: event => { find_lanes.push(event.clock_id); } });
            result = generateStaged(config, {
                stages: "full", coverage: "exhaustive", policy: POLICY, logger: quiet,
                onLaneCheck: event => { lanes.push(event.clock_id); },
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
        // each layer checks the lanes of every clock it made, once: the pool lists the clocks that only layer 2 made after the others
        const madeIn = (layer: 1 | 2) => result.pool.filter(entry => entry.provenance.some(it => it.layer === layer && it.kind === "made")).map(entry => entry.id);
        expect(madeIn(1)).toContain("time_study_windows_lcm_2");
        expect(madeIn(2)).toEqual(expect.arrayContaining(madeIn(1)));
        // layer 1 stops at a clock that a stable one beats; layer 2 checks each to its end
        expect(madeIn(1)).not.toContain("time_study_windows");
        expect(madeIn(2)).toContain("time_study_windows");
        expect(following.slice(0, madeIn(1).length)).toEqual(madeIn(1));
        expect(following.slice(madeIn(1).length).sort()).toEqual(madeIn(2).sort());
    });
});

describe("the exhaustive coverage run again", () => {
    let first: StagedResult;

    beforeAll(async () => { first = stagedWith(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), "exhaustive"); }, 600_000);

    it("gives the same result twice", async () => {
        expect(stagedWith(await loadConfigFromFile(config_paths.IRON_GEAR_WHEEL_BULK), "exhaustive")).toStrictEqual(first);
    }, 600_000);

    it("gives the same result and ledger inside the blast's job ledger, which counts every tick of both layers", async () => {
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

// Round-Robin Polling is made on larger builds only
it("checks the lanes of a Round-Robin Polling clock in both layers", async () => {
    const lanes: string[] = [];
    const close = openNativeSession();
    try {
        const config = await loadConfigFromFile(config_paths.GRENADE_240_FILLS_BELT_EXACTLY);
        const result = generateStaged(config, { stages: "full", coverage: "exhaustive", policy: POLICY, logger: quiet, onLaneCheck: event => { lanes.push(event.clock_id); } });
        const [clock] = result.pool.filter(entry => entry.id === "round_robin_polling");
        expect(new Set(clock.provenance.map(it => it.layer))).toEqual(new Set([1, 2]));
        // once in Find, which runs first, and once in each layer
        expect(lanes.filter(id => id === "round_robin_polling")).toHaveLength(3);
    } finally {
        close();
    }
}, 600_000);
