import { beforeAll, describe, expect, it } from "vitest";
import { automationRow } from "../../test-data/automation-row";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { type ClockAlternativesResult } from "../alternatives/alternatives-types";
import { quiet } from "../generate-blueprint-test-helpers";
import { ConfigSchema, type Config } from "../../config/schema";

/** The clock windows with each inserter renumbered by `shift` */
function renumbered(windows: Record<string, unknown>, shift: number): Record<string, unknown> {
    return Object.fromEntries(Object.entries(windows).map(([id, ranges]) => {
        const match = /^inserter:(\d+)$/.exec(id);
        return [match === null ? id : `inserter:${Number(match[1]) + shift}`, ranges];
    }));
}

const summary = (result: ClockAlternativesResult, shift: number) => ({
    selected: result.alternatives[result.selected_index]?.id,
    clocks: result.alternatives.map(alternative => ({
        id: alternative.id, verdict: alternative.verdict, holds: alternative.assessment.holds,
        window_cycle_ticks: alternative.result.simulation_duration.ticks,
        windows: renumbered(alternative.result.clock_windows, shift),
        checked_lanes: alternative.checked_lanes?.rows.map(row => `${row.belt_id}/${row.lane} ${row.state}`) ?? null,
    })),
});

// one assembler of the automation science sample, 2 copies 9 tiles apart, with four inserters that put gears and copper onto
// its input belt from infinity chests: supply from outside the build, which the run of the build as given does not clock
describe("outside supply in a build as given", () => {
    let fed: ClockAlternativesResult;
    let bare: ClockAlternativesResult;

    beforeAll(() => {
        const row = { machines: 1, pitch: 9, copies: 2, copy_offset: { x: 9, y: 0 }, items_per_second: 2 * 240 / 9 };
        fed = generateClockAlternatives(automationRow({ ...row, feeders: true }), { logger: quiet });
        bare = generateClockAlternatives(automationRow(row), { logger: quiet });
    });

    it("gives the clocks of the same build without it, with its inserters numbered as given", () => {
        expect(summary(fed, 0)).toEqual(summary(bare, 4));
    });

    it("gets no enable window and no combinator: in the blueprint it stays as built, always enabled", () => {
        for (const alternative of fed.alternatives) {
            const switched = alternative.result.schedule.inserter_combinators.flatMap(combinator => combinator.inserter_ids);
            expect(Object.keys(alternative.result.clock_windows).filter(id => ["inserter:1", "inserter:2", "inserter:3", "inserter:4"].includes(id))).toEqual([]);
            expect(switched.filter(id => id <= 4)).toEqual([]);
            expect(new Set(switched)).toEqual(new Set([5, 6]));
        }
    });

    it("leaves the input lanes in the check of the lanes the copies share", () => {
        const recommended = fed.alternatives[fed.selected_index];
        expect(recommended.checked_lanes?.rows.filter(row => row.belt_id === 1).map(row => row.lane)).toEqual([1, 2]);
    });
});

// two copies of two assemblers on one belt, which four inserters supply, two on each lane: at 100 packs a second each lane has to
// bring 50 items a second, and single items on one lane of a turbo belt bring 30 at most
describe("a shared lane that inserters from outside the build supply", () => {
    /** The clocks of the build: whether each is called stable, and the lanes of belt 1 on which its copies lose swings */
    function clocksOf(feeder: { prototype: string; stack_size: number }, items_per_second: number, lane_stack_size = 4) {
        const row = automationRow({ machines: 2, pitch: 9, feeders: true, copies: 2, copy_offset: { x: 18, y: 0 }, items_per_second });
        const config = ConfigSchema.parse({ ...row,
            belts: row.belts.map(belt => belt.id !== 1 ? belt
                : { ...belt, lanes: belt.lanes.map(lane => ({ ...lane, supply_tiles: 9, stack_size: lane_stack_size })) }),
            inserters: row.inserters.map((inserter, k) => k >= 4 ? inserter : { ...inserter, ...feeder, quality: "legendary",
                sink: { ...inserter.sink, drop: { lane: k < 2 ? 1 : 2, position: -2 + (k % 2) * 2 } } }),
        }) as Config;
        const { alternatives, selected_index } = generateClockAlternatives(config, { logger: quiet });
        return { selected: alternatives[selected_index].verdict, verdicts: alternatives.map(it => it.verdict),
            short_lanes: [...new Set(alternatives.flatMap(it => it.assessment.shared_lane_losses ?? [])
                .map(it => "belt_id" in it ? `${it.belt_id}/${it.lane}` : it.kind))].sort() };
    }

    it("has no stable clock where bulk inserters bring it single items and it needs more of them than it can carry", () => {
        const { verdicts, short_lanes } = clocksOf({ prototype: "bulk-inserter", stack_size: 12 }, 100);
        expect(short_lanes).toEqual(["1/1", "1/2"]);
        expect(verdicts).not.toContain("stable");
    });

    it("keeps its stable clock with stack inserters", () => {
        expect(clocksOf({ prototype: "stack-inserter", stack_size: 16 }, 100)).toMatchObject({ selected: "stable", short_lanes: [] });
    });

    it("keeps its stable clock with bulk inserters where single items are enough", () => {
        expect(clocksOf({ prototype: "bulk-inserter", stack_size: 12 }, 50, 1)).toMatchObject({ selected: "stable", short_lanes: [] });
    });
});
