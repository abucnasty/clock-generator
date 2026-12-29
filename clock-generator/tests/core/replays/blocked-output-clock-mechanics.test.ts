import {describe, expect, test} from "vitest";
import {SerializableClockWindows} from "../../../src/crafting/clock/clock";
import { disturbanceTrialOf } from "../../../src/crafting/trial/trial-long-run";
import {game_fixture_paths} from "../../game/helpers/fixture-paths";
import {readFixtureFigures} from "../../game/helpers/fixture-mechanics";
import {BlockedOutputClockCase, blockedOutputClockCases, blockedOutputClockConfig} from "../../game/builds/blocked-output-clock-fixtures";

/**
 * The blocked-output family (`blocked-output-clock-fixtures.ts`) on the simulator: a plain clock built from the recorded drop
 * figures holds the target and is back at it after the output stops being taken (block and release). The drop figures
 * and the recorded controls are checked in tests/game/builds/blocked-output-clock-mechanics.test.ts.
 */

const cases = blockedOutputClockCases();

interface RecordedHand {start: number; offsets: number[]; amounts: number[]}
const drops = readFixtureFigures<RecordedHand[]>(game_fixture_paths.TURBO_BELT_DROP, "speed-expectations.json.zst");
const firstHandOf = (variant: BlockedOutputClockCase) => drops[`${variant.speed.name}/${variant.stackSize}`][0];

/** Gears a window cycle makes: one hand of 16 a window cycle (192 ticks), or 120 gears a window cycle of 1,440 where the hand is 15 */
const windowCycleOf = (variant: BlockedOutputClockCase) => variant.stackSize === 3 ? {ticks: 1440, expected: 120} : {ticks: 192, expected: 16};

/**
 * A clock made from the recorded drop alone, with no search: the output inserter is enabled for the span of its first
 * hand (the swing to the belt, then the last drop's offset), the chest-fed input inserter for a swing at evenly spaced
 * places (two a window cycle of 192 for 16 gears, fifteen in 1,440 ticks for 120). The input window is one swing (6 ticks)
 * where the hand is 16; at stack size 3 one swing does not hold the target and two swings (13 ticks) do.
 */
function plainClock(variant: BlockedOutputClockCase): SerializableClockWindows {
    const hand = firstHandOf(variant);
    const span = hand.start + hand.offsets.at(-1)!;
    if (variant.stackSize !== 3) {
        return {"inserter:1": [{start: 0, end: span}], "inserter:2": [{start: 0, end: 6}, {start: 96, end: 102}]};
    }
    return {
        "inserter:1": Array.from({length: 8}, (_, hands) => ({start: hands * 180, end: hands * 180 + span})),
        "inserter:2": Array.from({length: 15}, (_, hands) => ({start: hands * 96, end: hands * 96 + 13})),
    };
}

describe("the simulator holds the target and recovers when the output is blocked and released, on a plain clock of each case", () => {
    test.each(cases.map(variant => variant.name))("%s", name => {
        const variant = cases.find(it => it.name === name)!;
        const {ticks, expected} = windowCycleOf(variant);
        const report = disturbanceTrialOf(blockedOutputClockConfig(variant), plainClock(variant), ticks, expected, {log() {}, warn() {}, error() {}, debug() {}});
        expect(report.undisturbed.recovers, "the plain clock makes the expected output every period undisturbed").toBe(true);
        expect(report.undisturbed.recovered_after_bins).toBe(0);
        expect(report.not_tried, "the supply of plates and the gears' belt are the only losses").toEqual([]);
        expect(report.losses.map(loss => loss.loss)).toEqual([{kind: "supply", item: { name: "iron-plate", quality: "normal" }}, {kind: "output", item: { name: "iron-gear-wheel", quality: "normal" }}]);
        expect(report.survives, `survives ${report.broken_by.join(", ")}`).toBe(true);
        // the game judges its recovery from the 6th window cycle after the release (docs/simulator.md: the simulator is back
        // within 1 to 6 window cycles of it, the game within 0 to 5)
        const blocked = report.losses.find(loss => loss.loss.kind === "output")!;
        expect(blocked.recovered_after_bins).toBeLessThanOrEqual(6);
    });
});
