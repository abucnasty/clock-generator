import { describe, expect, it, vi } from "vitest";
import type { Logger } from "../common/logger";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { Config, ConfigSchema } from "../config/schema";
import { itemRef } from "../data/item-ref";
import { checkedLanesOf } from "./shared-lanes/checked-lanes";
import { sharedLanesOf, type CheckedLanes, type CheckedLanesInput } from "./shared-lanes/checked-lanes-types";
import { assumedCopySpacingInsights, droppedOntoSharedLaneInsights, onePerCopyFeedInsights } from "./explain/insights";
import { automationRow } from "../test-data/automation-row";
import { quiet as silent } from "./generate-blueprint-test-helpers";
import { judgeSharedLanes } from "./shared-lanes/shared-lane-verdict";
import { assumedCopySpacings, droppedOntoSharedLanes, type SharedLaneJudgement } from "./shared-lanes/shared-lane-verdict-types";
import { sharedLanesNotChecked } from "./assessment";

/**
 * The "copy spacing assumed" label of a lane row (`copy_spacing_assumed`), and a belt the build drops onto stated per copy
 * (FIO-7). Minimal mock configs: three copies take iron plate off lane 1 of belt 1 and drop gears onto a plain belt 2.
 */

const lane = (name: string, more: object = {}) => ({ ingredient: name ? itemRef(name) : null, stack_size: 4, ...more });
const take = (id: number, belt_id: number) => ({ id, source: { type: "belt" as const, id: belt_id }, sink: { type: "machine" as const, id: 1 } });
const put = (id: number, belt_id: number) => ({ id, source: { type: "machine" as const, id: 1 }, sink: { type: "belt" as const, id: belt_id } });

function gears(more: { copies?: number; copy_offset?: { x: number; y: number } } = {}): Config {
    const { copies = 3, copy_offset } = more;
    return ConfigSchema.parse({
        setpoint: { item: itemRef("iron-gear-wheel"), items_per_second: copies, copies, ...(copy_offset !== undefined && { copy_offset }) },
        machines: [{ id: 1, recipe: itemRef("iron-gear-wheel"), crafting_speed: 1, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [lane("iron-plate", { lane_end: { kind: "dead_end" } }), lane("")] },
            { id: 2, type: "turbo-transport-belt", lanes: [lane("iron-gear-wheel"), lane("iron-gear-wheel")] }],
        inserters: [take(1, 1), put(2, 2)],
    }) as Config;
}

/** A judgement that ran lane 1 of belt 1, its layout putting the copies `steps` tiles apart there */
function ran(steps: number[] | null): SharedLaneJudgement {
    return { losses: [], loss_facts: [], fast_check_passes: true, simulated: true, longer_run: false, lanes: ["1/1"],
        ...(steps !== null && { copy_steps: [{ belt_id: 1, lane: 1, steps_tiles: steps }] }) };
}

const quiet = (): Logger => ({ log: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() });

const checked = (input: Partial<CheckedLanesInput> & { config: Config }): CheckedLanes =>
    checkedLanesOf({ holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, judged: ran([2]), window_cycle_ticks: 60, copies_trial: null, logger: quiet(), ...input })!;

const labels = (lanes: CheckedLanes) => lanes.rows.map(row => [`${row.belt_id}/${row.lane}`, row.state.kind, row.copy_spacing_assumed ?? null]);

describe("the copy spacing assumed label", () => {
    it("is on a shared lane the copies were run on at a spacing the config does not give, with the step of that run", () => {
        const config = gears();
        // necessary: the lane is in the one set of assumed spacings
        expect(assumedCopySpacings(config).map(it => `${it.belt_id}/${it.lane}`)).toEqual(["1/1"]);
        expect(labels(checked({ config }))).toEqual([
            ["1/1", "holds", { step_tiles: 2 }],
            ["2/1", "rate_fits", null],
            ["2/2", "rate_fits", null],
        ]);
    });

    it("carries the step its own run's layout used, not one worked out again from the config", () => {
        const config = gears();
        const [{ tiles }] = assumedCopySpacings(config);
        // a regional check runs the lane at its own step: the row says that one
        const own = tiles + 9;
        expect(checked({ config, judged: ran([own]) }).rows.find(row => row.belt_id === 1)!.copy_spacing_assumed).toEqual({ step_tiles: own });
    });

    it("is not on a row whose run carries no step of its layout", () => {
        expect(labels(checked({ config: gears(), judged: ran(null) }))[0]).toEqual(["1/1", "holds", null]);
    });

    it("is not on a build that gives copy_offset", () => {
        const config = gears({ copy_offset: { x: 4, y: 0 } });
        expect(assumedCopySpacings(config)).toEqual([]);
        expect(labels(checked({ config })).map(it => it[2])).toEqual([null, null, null]);
    });

    it("is not on a build of one copy, though two of its inserters share the lane and the run carries a step", () => {
        const config = gears({ copies: 1 });
        // two takers of the lane, a tile apart: a row of one copy
        config.inserters = [{ ...take(1, 1), position: { x: 0, y: 0 } }, { ...take(3, 1), position: { x: 1, y: 0 } }, put(2, 2)] as Config["inserters"];
        expect(assumedCopySpacings(config)).toEqual([]);
        const row = checked({ config }).rows.find(it => it.belt_id === 1 && it.lane === 1)!;
        expect(row.state.kind).toBe("holds");
        expect(row).not.toHaveProperty("copy_spacing_assumed");
    });

    it("is not on a plain output row checked by the sum of the drops", () => {
        const rows = checked({ config: gears() }).rows.filter(row => row.state.kind === "rate_fits");
        expect(rows.length).toBe(2);
        expect(rows.every(row => row.copy_spacing_assumed === undefined)).toBe(true);
    });

    it("is not on a lane not run because one copy does not hold, and that row carries no step", () => {
        const config = gears();
        expect(assumedCopySpacings(config).map(it => `${it.belt_id}/${it.lane}`)).toEqual(["1/1"]);
        const row = checked({ config, holds: false }).rows.find(it => it.belt_id === 1)!;
        expect(row.state.kind).toBe("not_run");
        expect(row).not.toHaveProperty("copy_spacing_assumed");
    });

    it("is not on a lane whose check stopped", () => {
        const row = checked({ config: gears(), judged: { stopped: sharedLanesNotChecked("stopped") } }).rows.find(it => it.belt_id === 1)!;
        expect(row.state.kind).toBe("not_checked");
        expect(row).not.toHaveProperty("copy_spacing_assumed");
    });

    it("changes no row's state when its code throws: the rows stay as they are, unlabelled, and the error is logged", () => {
        const config = gears();
        const fine = checked({ config, judged: ran(null) });
        // the fault: the step evidence of the run throws when it is read
        const faulty = ran(null);
        Object.defineProperty(faulty, "copy_steps", { get: () => { throw new Error("injected fault"); }, enumerable: true });
        const logger = quiet();
        const broken = checked({ config, judged: faulty, logger });
        expect(broken).toEqual(fine);
        expect(broken.rows.every(row => row.copy_spacing_assumed === undefined)).toBe(true);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("injected fault"));
    });

    it("is not made where the run put the copies at more than one step on the lane: logged, not picked", () => {
        const logger = quiet();
        const rows = checked({ config: gears(), judged: ran([2, 3]), logger });
        expect(rows.rows.every(row => row.copy_spacing_assumed === undefined)).toBe(true);
        expect(logger.error).toHaveBeenCalledWith(expect.stringContaining("more than one"));
    });

    it("adds no build warning: the existing one is as it was", () => {
        expect(assumedCopySpacingInsights(gears()).map(it => it.id)).toEqual(["assumed-copy-spacing"]);
    });
});

describe("the step evidence of the check of the shared lanes", () => {
    // nine copies of one assembler, with no copy_offset: the check lays the copies out at a step it assumes
    const copies = automationRow({ machines: 1, pitch: 9, copies: 9 });

    it.each([false, true])("is the step each lane's layout used where the run assumed it (rate judge %s)", by_rate => {
        const spacings = assumedCopySpacings(copies);
        expect(spacings.length).toBeGreaterThan(0);
        const judged = judgeSharedLanes(copies, {}, 72, silent, { by_rate });
        expect(judged.copy_steps).toEqual(spacings.map(it => ({ belt_id: it.belt_id, lane: it.lane, steps_tiles: [it.tiles] })));
        const rows = checkedLanesOf({ config: copies, holds: true, judged_config: { judged_config_sha256: "0".repeat(64) }, judged, window_cycle_ticks: 72, copies_trial: null, logger: quiet() })!.rows;
        for (const { belt_id, lane, tiles } of spacings) {
            const row = rows.find(it => it.belt_id === belt_id && it.lane === lane)!;
            if (row.state.kind === "holds" || row.state.kind === "short" || row.state.kind === "takes_less") expect(row.copy_spacing_assumed).toEqual({ step_tiles: tiles });
            else expect(row).not.toHaveProperty("copy_spacing_assumed");
        }
    });

    it("is none where the config gives copy_offset", () => {
        const offset = automationRow({ machines: 1, pitch: 9, copies: 9, copy_offset: { x: 9, y: 0 } });
        expect(judgeSharedLanes(offset, {}, 72, silent, { by_rate: false })).not.toHaveProperty("copy_steps");
    });
});

describe("a belt the build drops onto, stated per copy", () => {
    // the build drops iron plate onto belt 1, which three copies take from
    const dropped = (sharing?: "per_copy") => {
        const config = gears();
        config.belts[0].lanes[0] = { ...config.belts[0].lanes[0], ...(sharing !== undefined && { sharing }) } as typeof config.belts[0]["lanes"][0];
        config.machines.push({ id: 2, recipe: itemRef("iron-plate"), crafting_speed: 1, productivity: 0 } as Config["machines"][number]);
        config.inserters.push({ id: 3, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 1 } } as Config["inserters"][number]);
        return ConfigSchema.parse(config) as Config;
    };

    it("is shared by default: a row, in the dropped set, with its warning", () => {
        const config = dropped();
        expect(sharedLanesOf(config).map(it => `${it.belt_id}/${it.lane}`)).toContain("1/1");
        expect(droppedOntoSharedLanes(config)).toEqual([{ belt_id: 1, lane: 1 }]);
        expect(droppedOntoSharedLaneInsights(config).map(it => it.id)).toEqual(["shared-lane-not-checked-1-1"]);
        expect(onePerCopyFeedInsights(config).map(it => it.id)).toEqual([]);
    });

    it("per copy, leaves the rows and the dropped set; its warning goes and its per-copy feed insight comes", () => {
        const config = dropped("per_copy");
        expect(sharedLanesOf(config).map(it => `${it.belt_id}/${it.lane}`)).not.toContain("1/1");
        expect(droppedOntoSharedLanes(config)).toEqual([]);
        expect(droppedOntoSharedLaneInsights(config)).toEqual([]);
        expect(onePerCopyFeedInsights(config).map(it => it.id)).toEqual(["one-per-copy-feed-1-1"]);
    });
});

describe("Automation 120 foundries", () => {
    it("states belt 1 per copy: no shared row or warning for it, and a per-copy feed insight for each lane", async () => {
        const config = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_120_FOUNDRIES_FEED_BELT_TO_ASSEMBLER);
        expect(config.belts.find(belt => belt.id === 1)!.lanes.map(it => it.sharing)).toEqual(["per_copy", "per_copy"]);
        expect(sharedLanesOf(config).filter(it => it.belt_id === 1)).toEqual([]);
        expect(droppedOntoSharedLanes(config)).toEqual([]);
        expect(droppedOntoSharedLaneInsights(config)).toEqual([]);
        expect(onePerCopyFeedInsights(config).map(it => it.id).filter(id => id.startsWith("one-per-copy-feed-1-"))).not.toEqual([]);
        expect(assumedCopySpacings(config)).toEqual([]);
    });
});
