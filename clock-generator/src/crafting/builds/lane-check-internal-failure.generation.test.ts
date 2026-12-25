import { createRequire } from "module";
import path from "path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateClockAlternatives } from "../alternatives/alternatives";
import type { Config } from "../../config/schema";
import type { SerializableClockWindows } from "../clock/clock";
import type { WindowCycle } from "../../common/subtick-window-cycle";
import type { Logger } from "../../common/logger";
import { quiet, withSearches } from "../generate-blueprint-test-helpers";
import { twoFoundries } from "../../../tests/configs/foundry-takers";
import type { LaneCheckEvent } from "../shared-lanes/lane-check-observer";
import type { ClockOnCopies, CopiesChecks } from "../shared-lanes/copies-verdict";
import type { SharedLaneJudgement, SharedLaneLoss } from "../shared-lanes/shared-lane-verdict-types";

// the generation tests run the engine from dist/ (vitest.config.ts): the checks are changed on the modules the engine calls
const crafting = (...file: string[]) => createRequire(__filename)(path.join(__dirname, "..", "..", "..", "dist", "crafting", ...file));
const copies = crafting("shared-lanes", "copies-verdict.js");
const lanes = crafting("shared-lanes", "shared-lane-verdict.js");
const trials = crafting("shared-lanes", "shared-lane-trial.js");
const { windowKey } = crafting("installation", "index.js");

/** The check of the shared lanes as the generator makes it */
const judged = (config: Config, windows: SerializableClockWindows, cycle: WindowCycle, logger: Logger, options?: { for_log?: boolean }): SharedLaneJudgement =>
    lanes.judgeSharedLanes(config, windows, cycle, logger, { for_log: options?.for_log === true, feeders: copies.buildFeeders() });

/** That check, with a loss of copy 2's first taker on the first lane it ran, where it found none: the copies fail on a shared lane */
const WITH_A_LOSS: CopiesChecks = {
    sharedLanes(config, windows, cycle, logger, options) {
        const judgement = judged(config, windows, cycle, logger, options);
        const layout = judgement.provenance?.row_layouts[judgement.lanes[0]]?.[0];
        if (judgement.losses.length > 0 || layout === undefined || layout.members.length < 2) return judgement;
        const [belt_id, lane] = judgement.lanes[0].split("/").map(Number);
        const item = config.belts.find(belt => belt.id === belt_id)!.lanes[lane - 1].ingredient!;
        const loss: SharedLaneLoss = { belt_id, lane, lane_end: layout.run_as, run_as: layout.run_as, item, copies: layout.copies, copy: 2,
            inserter_id: Number(layout.members[1].takers[0].split(":")[1]), items: 40, alone_items: 48, swings: 10, alone_swings: 12, short_swings: 0,
            window_cycles: 12, flow: layout.flow, text: "Copy 2 misses 2 of its 12 swings in this test." };
        return { ...judgement, losses: [loss], loss_facts: [{ hand: 4, step_tiles: layout.step_tiles, travel_ticks: 32 }],
            provenance: { ...judgement.provenance!, loss_runs: [0] } };
    },
    trials: (...args) => trials.copiesDisturbanceTrial(...args, copies.buildFeeders()),
};

/** The check as the generator makes it, and a trial of the copies that they do not get back after */
const TRIAL_FAILS: CopiesChecks = {
    sharedLanes: judged,
    trials: (_config, _windows, _cycle, expected_output_items) => ({ survives: false, lanes: ["1/1"], expected_output_items, recovered_after_window_cycles: null,
        broken_by: "a loss in this test" }),
};

// two copies of two groups of a foundry and two assemblers with Search deeper (its region clocks): Coordinated Sources' own check of its candidates (internal) finds a loss
// on a shared lane, and the lift of the group's clock onto the whole build (region_lift) finds a trial of the copies that fails
describe("a check of the copies that fails inside a maker", () => {
    const events: LaneCheckEvent[] = [];
    const sites: { label: string; clock_id: string }[] = [];
    beforeAll(async () => {
        const build = await twoFoundries({ copies: 2 });
        const verdict = copies.verdictWithCopies;
        const checks = vi.spyOn(copies, "verdictWithCopies").mockImplementation((...args: unknown[]) => {
            const [clock, oneCopySurvives, trials_on_copies, label, logger] = args as [ClockOnCopies, () => boolean, boolean, string, Logger];
            if (label !== "Coordinated Sources" && label !== "Repeated groups") return verdict(...args);
            sites.push({ label, clock_id: windowKey(clock.windows, clock.window_cycle_ticks) });
            if (label === "Repeated groups") return verdict(clock, () => true, true, label, logger, TRIAL_FAILS);
            // the first check of Coordinated Sources only: the others hold, so that the group's clock is made and lifted
            return sites.filter(site => site.label === label).length === 1 ? verdict(clock, oneCopySurvives, trials_on_copies, label, logger, WITH_A_LOSS) : verdict(...args);
        });
        try {
            generateClockAlternatives(withSearches(build), { logger: quiet, onLaneCheck: event => { events.push(event); } });
        } finally {
            checks.mockRestore();
        }
    });

    it("gives the failing rows at Coordinated Sources' own check, with the cause a loss on a shared lane", () => {
        const internal = events.filter(event => event.scope === "internal" && event.maker === "Coordinated Sources");
        const made = sites.filter(site => site.label === "Coordinated Sources");
        expect(made.length).toBeGreaterThan(0);
        expect(internal.length).toBe(made.length);
        const failed = internal.filter(event => event.copies_failure_cause !== undefined);
        expect(failed.length).toBe(1);
        for (const event of failed) {
            expect([event.outcome, event.copies_failure_cause, event.null_reason]).toEqual(["rows", "shared_lane_loss", undefined]);
            expect(event.rows.some(row => row.status === "failed")).toBe(true);
            for (const row of event.rows) expect(row.judged_config_sha256).toBe(event.judged_config_sha256);
        }
    });

    it("gives the rows at the lift of the group's clock, with the cause a trial of the copies that failed", () => {
        const lifted = events.filter(event => event.scope === "region_lift" && event.maker === "Repeated groups");
        const made = sites.filter(site => site.label === "Repeated groups");
        expect(made.length).toBeGreaterThan(0);
        const failed = lifted.filter(event => event.copies_failure_cause !== undefined);
        expect(failed.length).toBe(made.length);
        for (const event of failed) {
            expect([event.outcome, event.copies_failure_cause, event.null_reason]).toEqual(["rows", "copies_trial_failed", undefined]);
            expect(event.rows.length).toBeGreaterThan(0);
            expect(event.rows.some(row => row.status === "holds" && row.state.kind === "holds" && row.state.steady_run_only)).toBe(true);
        }
    });

    it("never gives an empty event that one copy does not hold where the check of the copies ran", () => {
        const ran = new Set(sites.map(site => `${site.label}|${site.clock_id}`));
        const makers: Record<string, string> = { "Coordinated Sources": "Coordinated Sources", "Repeated groups": "Repeated groups" };
        const empty = events.filter(event => event.null_reason === "one_copy_does_not_hold" && makers[event.maker] !== undefined
            && ran.has(`${makers[event.maker]}|${event.clock_id}`));
        expect(empty).toEqual([]);
    });
});
