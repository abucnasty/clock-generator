import { describe, expect, it } from "vitest";
import { clockOfAnotherStrategyOf } from "../../../tests/configs/recorded-clock";
import { loadConfigFromFile } from "../../config/loader";
import { config_paths } from "../../config/config-paths";
import { isNotChecked, sharedLaneCheckRead } from "../assessment";
import { checkedLanesOf } from "../shared-lanes/checked-lanes";
import { verdictWithCopies } from "../shared-lanes/copies-verdict";
import { quiet } from "../generate-blueprint-test-helpers";

// The rocket fuel sample at two copies: its nutrient inserters carry only the biochambers' fuel, on clocks of their own
// that the planner makes, and the copies share the bioflux and jellynut lanes of belt 1. The run of the copies takes
// those inserters on the planner's clocks, every copy's on the clock of its twin in the first copy.
describe("a build of copies with inserters that carry only fuel", () => {
    /** Inserters 1, 3 and 5 take from belt 1 */
    const FROM_SHARED_LANES = ["inserter:1", "inserter:3", "inserter:5"];

    it.each([
        // the clock recorded on one copy: the second copy's jellynut comes too late for its windows
        { name: "the clock of one copy", open: false, state: "short" },
        // the same clock with the three inserters that take from the shared lanes always enabled
        { name: "that clock with the takers always enabled", open: true, state: "holds" },
    ])("checks the lanes its copies share: $state under $name", async ({ open, state }) => {
        const sample = await loadConfigFromFile(config_paths.ROCKET_FUEL_60);
        const config = { ...sample, setpoint: { ...sample.setpoint, copies: 2, items_per_second: 120 } };
        const { windows: recorded, window_cycle_ticks } = clockOfAnotherStrategyOf("config-ROCKET_FUEL_60");
        const windows = open ? { ...recorded, ...Object.fromEntries(FROM_SHARED_LANES.map(id => [id, [{ start: 0, end: window_cycle_ticks - 1 }]])) } : recorded;
        const verdict = verdictWithCopies({ config, windows, window_cycle_ticks, expected_output_items: window_cycle_ticks }, () => true, true, "recorded", quiet);
        expect(verdict.lane_check.losses.filter(isNotChecked)).toEqual([]);
        expect(verdict.holds).toBe(state === "holds");
        const lanes = checkedLanesOf({ config, holds: true, judged: sharedLaneCheckRead(verdict.lane_check), window_cycle_ticks,
            copies_trial: verdict.copies_trial, judged_config: verdict.judgedConfig(), logger: quiet });
        expect(lanes?.rows.filter(row => row.belt_id === 1).map(row => row.state.kind)).toEqual([state, state]);
        // The expected 12 is the number of the same build with a filter on each of the three inserters, because each of them now takes one item only.
        if (open) expect(verdict.copies_trial).toMatchObject({ survives: true, lanes: ["1/1", "1/2"], recovered_after_window_cycles: 12 });
    });
});
