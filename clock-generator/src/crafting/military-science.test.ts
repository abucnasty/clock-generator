import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { generateClockAlternatives } from "./alternatives";
import { type ClockAlternativesResult } from "./alternatives-types";
import { quiet, selectedAlternativeOf } from "./generate-blueprint-test-helpers";
import { loadConfigFromFile } from "../config/loader";
import { config_paths } from "../config/config-paths";
import type { Config } from "../config/schema";
import { laneFactsOfConfig } from "../entities/traits/build-traits";
import { OutputBeltSchema, outputBeltProblems } from "../config/output-belt";
import { withTickLedger, type TickLedgerRow } from "./tick-ledger";

// abucnasty's military science build: five copies 9 tiles apart, each a mirrored pair (a military science assembler and a
// grenade assembler above a foundry, and the same below it) that makes 48 a second, 240 in all.
describe("the military science sample", () => {
    let config: Config;
    beforeAll(async () => {
        config = await loadConfigFromFile(config_paths.MILITARY_SCIENCE_240);
    });

    it("is five copies of a mirrored pair, 9 tiles apart, at 240 a second", () => {
        expect(config.setpoint).toMatchObject({ item: { name: "military-science-pack", quality: "normal" }, items_per_second: 240, copies: 5, copy_offset: { x: 9, y: 0 } });
        expect(config.machines.map(machine => machine.recipe.name))
            .toEqual(["military-science-pack", "military-science-pack", "grenade", "grenade", "casting-iron"]);
        // one coal inserter for each grenade assembler, as built
        expect(config.inserters.filter(inserter => inserter.source.type === "belt" && [5, 6].includes(inserter.source.id))).toHaveLength(2);
    });

    it("states the lanes of its build", () => {
        const facts = laneFactsOfConfig(config);
        const of = (belt_id: number, lane: 1 | 2) => {
            const lane_facts = facts.of(belt_id, lane);
            return [lane_facts.lane_end.kind, lane_facts.sharing, lane_facts.flow_direction];
        };
        const east = { x: 1, y: 0 };
        // the walls and rounds belts end after the last copy's pickup, and the copies share them
        for (const belt_id of [3, 4]) {
            expect([of(belt_id, 1), of(belt_id, 2)]).toEqual([["dead_end", "shared", east], ["dead_end", "shared", east]]);
        }
        // each copy has coal lanes of its own, which end at its pickup
        for (const belt_id of [5, 6]) {
            expect([of(belt_id, 1), of(belt_id, 2)]).toEqual([["dead_end", "per_copy", east], ["dead_end", "per_copy", east]]);
        }
        // the packs lanes go on to a loader: the config states the infinite end, not only the default
        for (const belt_id of [1, 2]) {
            expect(config.belts.find(belt => belt.id === belt_id)!.lanes[0].lane_end).toEqual({ kind: "infinite" });
            expect(of(belt_id, 1)[0]).toBe("infinite");
        }
        // the near lane of each belt pickup: the top half's lane 1, the bottom half's lane 2
        expect(config.inserters.flatMap(inserter => inserter.source.type === "belt" ? [[inserter.source.id, inserter.source.near_lane]] : []))
            .toEqual([[3, 1], [4, 2], [5, 1], [6, 2]]);
    });

    // Any clock check can be first under a name filter. The loader checks need no generation.
    const slow = { timeout: 400_000 };
    let generated: ClockAlternativesResult | undefined;
    let rows: TickLedgerRow[] = [];
    function clocks() {
        generated ??= withTickLedger(count => { rows = count.rows; }, () => generateClockAlternatives(config, { logger: quiet }));
        return { generated, rows };
    }

    it("generates, and its selected clock is stable at 240 a second", slow, () => {
        const { generated } = clocks();
        const selected = selectedAlternativeOf(generated);
        expect(selected.verdict).toBe("stable");
        expect(selected.assessment.items_per_second).toBeCloseTo(240, 6);
        // the per-branch clock on a window cycle of 80 ticks: machine 3's one coal inserter brings five hands of 16 a cycle, 60 a second
        expect([selected.id, selected.result.simulation_duration.ticks]).toEqual(["coordinated_sources", 80]);
        expect(generated.why_not_stable).toBeNull();
    });

    describe("its output belt", () => {
        it("states both lines with no problem: two output inserters a copy, one on each line", () => {
            expect(config.inserters.filter(inserter => inserter.source.type === "machine" && inserter.sink.type === "belt")).toHaveLength(2);
            const sample = JSON.parse(readFileSync(config_paths.MILITARY_SCIENCE_240, "utf8"));
            expect(config.output_belt).toEqual(OutputBeltSchema.parse(sample.output_belt));
            expect(outputBeltProblems(config.output_belt!, config.setpoint.copy_offset, 2)).toEqual([]);
        });

        // Recorded in the game: the selected clock makes 64 packs a copy in each of 134 window cycles of 80 ticks, on
        // both lines. Time-Study Windows (480 ticks) makes 384 a copy in each of 22 window cycles on copies 1 to 4, and 352 (13
        // window cycles) or 368 (9) on copy 5: its output inserter on the lower line makes 160 or 176 of its 192.
        it("keeps the clock that holds in the game stable, and finds the clock that falls short in the game on the output belt, at copy 5", slow, () => {
            const { generated } = clocks();
            const selected = selectedAlternativeOf(generated);
            expect([selected.id, selected.verdict]).toEqual(["coordinated_sources", "stable"]);
            const short = generated.alternatives.find(alternative => alternative.id === "time_study_windows")!;
            expect(short.verdict).toBe("unstable");
            expect(short.shared_lane_loss_note).toMatch(/^It is not stable on its output belt\. The side belt of copy 5 from the entry is full at its join onto the output belt\./);
        });

        it("runs no count of fewer copies for the clock that falls short, and names the other clock that has no full join", slow, () => {
            const { generated, rows } = clocks();
            expect(rows.filter(row => String(row.purpose) === "fewer_copies")).toEqual([]);
            const cause = generated.alternatives.find(alternative => alternative.id === "time_study_windows")!.checked_lanes!.cause!;
            expect(cause.alone.text).toBe("The same inserter makes all 3,672 swings. The clock is right for one copy.");
            expect(cause.changes).toEqual({
                text: "Another clock of this build has no full join: Coordinated Sources, window cycle 80 ticks.",
                data: { fewer_copies: null, other_clock: { id: "coordinated_sources", label: "Coordinated Sources: 2 output swings each output cycle", window_cycle_ticks: 80 } },
            });
        });

        // the rate judge of the clock that falls short goes on to four times the long run (36,000 ticks): one run of the copies
        // to there, the run of one copy alone and the run without the output belt, each of 144,000 ticks
        it("counts the two shorter ladder attempts and the three full runs of the copies", slow, () => {
            const judged = clocks().rows.filter(row => row.maker === "derived" && row.purpose === "shared_lane_check" && row.loop === "simulate_step");
            expect({ runs: judged.reduce((sum, row) => sum + row.runs, 0), ticks: judged.reduce((sum, row) => sum + row.ticks, 0) })
                .toEqual({ runs: 5, ticks: 540_000 });
        });
    });
});
