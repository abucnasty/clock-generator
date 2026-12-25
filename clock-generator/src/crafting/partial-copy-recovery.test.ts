import { describe, expect, it } from "vitest";
import { automationRow } from "../test-data/automation-row";
import type { Config } from "../config";
import { OpenRange } from "../data-types";
import { findClauseWithCopies, quiet } from "./generate-blueprint-test-helpers";
import { copiesLossRun } from "./plan/run-backend";
import { copiesLossSeamInput, copyMembershipAssumed } from "./shared-lanes/shared-lane-model";
import { copiesDisturbanceTrial } from "./shared-lanes/shared-lane-trial";
import { sharedLaneRunsOf } from "./shared-lanes/shared-lane-verdict";

/**
 * FIO-6: a partial copy is judged at its share of the output. Three automation science assemblers a copy at 1.5
 * copies: the partial copy holds the two takers furthest upstream on the lanes the copies share (inserters 1 and 3), the
 * machines they feed and their output inserters (2 and 4), 2 of the 3 output inserters of a full copy. The inserters have
 * ids, so that the array can be reversed with the ids and the wiring kept. The clock: each input takes in ticks 1 to 24,
 * each output swings twice a window cycle of 72 ticks, 32 items; one copy makes 96.
 */
const MACHINES = 3;
const windows: Record<string, { start: number; end: number }[]> = Object.fromEntries(Array.from({ length: MACHINES }, (_, index) => [
    [`inserter:${2 * index + 1}`, [{ start: 1, end: 24 }]],
    [`inserter:${2 * index + 2}`, [{ start: 0, end: 3 }, { start: 36, end: 39 }]],
]).flat());

function row(): Config {
    const config = automationRow({ machines: MACHINES, pitch: 9, copies: 1.5, copy_offset: { x: 27, y: 0 }, items_per_second: 120 });
    return { ...config, overrides: { terminal_swing_count: 1 }, inserters: config.inserters.map((inserter, index) => ({ id: index + 1, ...inserter })) };
}
const reversed = (config: Config): Config => ({ ...config, inserters: [...config.inserters].reverse() });
const unpositioned = (config: Config): Config => ({ ...config, inserters: config.inserters.map(({ position: _p, ...inserter }) => inserter) });
const trialOf = (config: Config) => copiesDisturbanceTrial(config, windows, 72, 96, quiet)!;

describe("a partial copy on the lanes the copies share", () => {
    it("is judged at the share of the output its arms carry, and recovers: no copy is left unjudged", () => {
        const verdict = trialOf(row());
        expect(verdict.survives).toBe(true);
        expect(verdict.copies_not_judged).toBeUndefined();
        expect(verdict.copy_membership_assumed).toBeUndefined();
        expect(verdict.partial_copies).toEqual([{
            copy: 2,
            members: [{ lane: "1/1", takers: ["inserter:1", "inserter:3"] }, { lane: "1/2", takers: ["inserter:1", "inserter:3"] }],
            judged_at: { outputs: ["inserter:2", "inserter:4"], expected_per_bin: 64,
                shares: [{ branch: "output", sink: "belt:2", product: "automation-science-pack", arms: ["inserter:2", "inserter:4"], share: 2 / 3, per_bin: 64 }] },
            recovers: true,
            evidence: { copies_run: 1, loss: "output:automation-science-pack", plan_index: 15, proven: true },
        }]);
        // Find (`findFailedClause`) reads `copies_not_judged`: with it empty and the copies back, the partial copy holds no clock back
        expect(findClauseWithCopies(row(), verdict, 72)).toBeUndefined();
    });

    it("has the same members and the same verdict with the inserter array reversed, the ids and the wiring kept", () => {
        expect(trialOf(reversed(row()))).toEqual(trialOf(row()));
    });

    it("is not judged where its takers have no positions: the verdict says copy membership assumed", () => {
        const config = unpositioned(row());
        const { readings } = sharedLaneRunsOf(config);
        expect(copyMembershipAssumed(config, readings[0].layouts[0])).toBe(true);
        expect(copyMembershipAssumed(row(), sharedLaneRunsOf(row()).readings[0].layouts[0])).toBe(false);
        const verdict = trialOf(config);
        expect(verdict.copy_membership_assumed).toBe(true);
        expect(verdict.copies_not_judged).toEqual([2]);
        expect(verdict.copies_not_judged_reasons).toEqual([{ copy: 2, reason: "membership_unknown" }]);
        expect(verdict.partial_copies).toBeUndefined();
        expect(findClauseWithCopies(config, verdict, 72)).toBe("copies_recovery");
    });

    it("is not judged where two takers stand at one place along the flow, one in the partial copy and one not", () => {
        // inserter 5 picks from the tile inserter 3 picks from, from the other side of the belt: which of them is upstream is the
        // array's order
        const at = (config: Config, id: number) => config.inserters.find(inserter => inserter.id === id)!.position!;
        const tied = (config: Config, id: number): Config => ({ ...config, inserters: config.inserters.map(inserter => inserter.id === id
            ? { ...inserter, position: { x: at(config, 3).x, y: at(config, 3).y - 2 } } : inserter) });
        const straddles = tied(row(), 5);
        const { readings } = sharedLaneRunsOf(straddles);
        expect(copyMembershipAssumed(straddles, readings[0].layouts[0])).toBe(true);
        // the core is told so, and leaves the partial copy unjudged (membership_unknown)
        const ranges = new Map(Object.entries(windows).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))] as const));
        const input = copiesLossSeamInput(readings[0].under, ranges, 72, readings[0].layouts[0], 1, quiet,
            { loss: { kind: "none" }, window_cycle_ticks: 72, expected_output_items: 96 });
        expect(input.options.disturbance_trial!.copies!.membership_assumed).toBe(true);
        // the two inserters on one tile take from each other, so the copies are short with nothing cut; the label stands
        const verdict = trialOf(straddles);
        expect(verdict.copy_membership_assumed).toBe(true);
        expect(verdict.partial_copies).toBeUndefined();
        // a tie inside the partial copy leaves its members known
        const inside = tied(row(), 1);
        expect(copyMembershipAssumed(inside, sharedLaneRunsOf(inside).readings[0].layouts[0])).toBe(false);
    });

    it("leaves the full copy's verdict as it is, by value, beside it", () => {
        const config = row();
        const { readings } = sharedLaneRunsOf(config);
        const { under, layouts } = readings[0];
        const ranges = new Map(Object.entries(windows).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))] as const));
        for (const loss of [{ kind: "supply", item: { name: "copper-plate", quality: "normal" } }, { kind: "output", item: { name: "automation-science-pack", quality: "normal" } }] as const) {
            const input = copiesLossSeamInput(under, ranges, 72, layouts[0], 1, quiet, { loss, window_cycle_ticks: 72, expected_output_items: 96 });
            const copies = input.options.disturbance_trial!.copies!;
            // the same run with the partial copy left out, as the core left it before
            const left_out = copiesLossRun({ ...input, options: { ...input.options,
                disturbance_trial: { ...input.options.disturbance_trial!, copies: { ...copies, membership_assumed: true } } } });
            const judged = copiesLossRun(input);
            expect(judged.trials.length).toBe(left_out.trials.length);
            judged.trials.forEach((trial, index) => {
                expect(trial.copies!.filter(copy => copy.part === undefined)).toEqual(left_out.trials[index].copies);
                expect(trial.copies!.find(copy => copy.copy === 2)?.part).toBeDefined();
                expect(left_out.trials[index].copies_not_judged).toEqual([2]);
            });
        }
    });

    it("holds stack inserters and bulk inserters, each by its own hand rules: copper from the belt, gears from a chest by a bulk inserter", () => {
        const config = row();
        const copper = [{ name: "copper-plate", quality: "normal" as const }];
        const chests = config.machines.map(machine => ({ type: "infinity-chest" as const, id: machine.id,
            item_filter: [{ item_name: { name: "iron-gear-wheel", quality: "normal" as const }, request_count: 100 }],
            remove_unfiltered_items: false, position: { x: machine.position!.x + 2, y: -1.5 } }));
        const bulk = config.machines.map(machine => ({ id: 2 * MACHINES + machine.id, source: { type: "chest" as const, id: machine.id },
            sink: { type: "machine" as const, id: machine.id }, prototype: "bulk-inserter", quality: "legendary" as const, stack_size: 12,
            position: { x: machine.position!.x + 2, y: -0.5 } }));
        const mixed = { ...config, chests, inserters: [...config.inserters.map(inserter => inserter.id! % 2 === 1 ? { ...inserter, filters: copper } : inserter), ...bulk] } as Config;
        const fed = { ...windows, ...Object.fromEntries(bulk.map(inserter => [`inserter:${inserter.id}`, [{ start: 1, end: 24 }]])) };
        const verdict = copiesDisturbanceTrial(mixed, fed, 72, 96, quiet)!;
        expect(verdict.survives).toBe(true);
        expect(verdict.copies_not_judged).toBeUndefined();
        expect(verdict.partial_copies?.map(it => [it.copy, it.recovers, it.judged_at.outputs])).toEqual([[2, true, ["inserter:2", "inserter:4"]]]);
        expect(verdict.partial_copies?.[0].members).toEqual([{ lane: "1/2", takers: ["inserter:1", "inserter:3"] }]);
    });
});
