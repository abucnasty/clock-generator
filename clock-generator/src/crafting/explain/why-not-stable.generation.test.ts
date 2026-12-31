import path from "node:path";
import { describe, expect, it } from "vitest";
import { generateClockAlternatives } from "../alternatives/alternatives";
import { loadConfigFromFile } from "../../config/loader";
import { quiet } from "../generate-blueprint-test-helpers";
import { withPlanningPeriod } from "../../config/planning-period";
import { isOfAnotherStrategy } from "../../../tests/crafting/backward-scheduling-test-helpers";

describe("why the selected clock does not meet goal 1, as a generation says it", () => {
    it("is the output chest filling up on issue #100's config, whose buffer chest nothing empties", async () => {
        // the config's former `type` on its machines is read with the game data, which the loader has from the samples above.
        // Planned on the 121 output cycles (9,680 ticks) it had while it left its three products out of the period; the period it
        // computes now is 3,025 (242,000 ticks). A period set this way only changes the metered takers' reason below.
        const generated = generateClockAlternatives(withPlanningPeriod(await loadConfigFromFile(path.join(__dirname, "../../../tests/configs/issue-100-electromagnetic-science-buffer-chest.json")), 121),
            { logger: quiet });
        expect(generated.alternatives.every(it => it.verdict === "unstable" && it.assessment.items_per_second === 0)).toBe(true);
        // every inserter is always enabled on them: only the clocks of Backward Scheduling have enable windows
        expect(generated.alternatives.filter(isOfAnotherStrategy).every(it => it.ranking.no_enable_windows === true)).toBe(true);
        expect(generated.alternatives[generated.selected_index].result.stability_check.as_built?.full_output_chests).toEqual([{
            chest_id: 1, chest_type: "buffer-chest", name: "Chest 1", item: { name: "electromagnetic-science-pack", quality: "normal" }, item_label: "electromagnetic science pack",
            held: 9600, capacity: 9600, inserter_ids: [1, 2],
        }]);
        expect(generated.why_not_stable).toEqual({
            cause: "output chest full",
            message: "No clock holds the setpoint of 48 a second: The buffer chest that holds electromagnetic science pack fills up. Nothing takes any "
                + "electromagnetic science pack out of it, so it holds 9,600 of 9,600 and the inserters (1 and 2) that drop electromagnetic science pack into a chest "
                + "have nowhere to drop. The closest clock with enable windows, Backward Scheduling: 1 output swing in a row, "
                + "moves 0 a second, 48 under the target. Use an infinity chest, or add an inserter that takes the items out, and "
                + "generate again. Not made: Time-Study Windows (The primary clock's 9,680-tick period exceeds the 2,400-tick limit); "
                + "Moved Output Swing (The primary clock's 9,680-tick period exceeds the 2,400-tick limit); Time-Division Windows (only "
                + "made where every inserter takes from a machine or a chest; inserter 5 takes from a belt); Phase-Shifted Batch (no Phase-Shifted Batch passes the clock-only check); "
                + "Round-Robin Polling, metered takers (metered takers cannot use the requested swing count AUTO on a period of 121 parts); "
                + "Coordinated Sources (no source has another choice than the recommended clock's); "
                + "Takt Batches with timed outputs (A target output inserter is set to Always on).",
        });
    });

});
