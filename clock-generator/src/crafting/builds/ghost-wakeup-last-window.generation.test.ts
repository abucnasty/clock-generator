import { describe, expect, it } from "vitest";
import path from "node:path";
import { loadConfigFromFile } from "../../config/loader";
import { generateClockWithSwingBackoff } from "../generate/generate-clock";
import { quiet } from "../generate-blueprint-test-helpers";

// The agricultural science sample with its egg biochambers at speed 80 and the feeders' hands at 8. In a planned clock of
// 5 output swings (480 ticks), a ghost wakeup comes after every window of inserters 1 and 2, which take bioflux and
// nutrients off the belt. Shaped, neither would keep a window. An inserter with no window is not under the clock and runs
// all the time, so the router cannot make the clock from those windows.
const CONFIG = path.join(__dirname, "..", "fixtures", "agricultural-science-250-egg-biochambers-at-80.json");

describe("ghost-wakeup shaping on a build where it would leave an inserter no window", async () => {
    const config = await loadConfigFromFile(CONFIG);
    const messages: string[] = [];
    const logger = { log: (m: string) => messages.push(m), info() { }, warn() { }, error() { }, debug() { } };
    const unclocked = { ...config, overrides: { ...config.overrides, derive_clock_windows: false } };
    // without the room for one more hand: inserters 1 and 2 would get it, and shaping leaves windows with the room as they are;
    // without the windows of the egg loop, which change the clock this case was found on
    const result = generateClockWithSwingBackoff(unclocked, { verify_as_built: true, lane_hand_room: "never", loop_windows: false, logger: quiet });
    // the shaping happens at 1 output swing a cycle, which the backoff no longer checks as built where it tries it (its planning
    // run does not hold, and no clock made from it can): the count is forced, so that it is checked whole
    const at_one = generateClockWithSwingBackoff({ ...unclocked, overrides: { ...unclocked.overrides, terminal_swing_count: 1 } },
        { verify_as_built: true, lane_hand_room: "never", loop_windows: false, logger: logger as never });

    it("leaves every window of inserters 1 and 2 as planned", () => {
        expect(messages.some(it => it.includes("inserter:1: shaping would leave it no enable window"))).toBe(true);
        expect(messages.some(it => it.includes("inserter:2: shaping would leave it no enable window"))).toBe(true);
        const shaped = (at_one.ghost_wakeup_windows ?? []).map(it => it.inserter_id);
        expect(shaped).not.toContain("inserter:1");
        expect(shaped).not.toContain("inserter:2");
    });

    it("on the default options, makes the clock and leaves every clocked inserter an enable window", () => {
        const made = generateClockWithSwingBackoff(unclocked, { verify_as_built: true, logger: quiet });
        const windows = Object.entries(made.clock_windows);
        expect(windows.length).toBeGreaterThan(0);
        for (const [id, ranges] of windows) {
            expect(ranges.length, id).toBeGreaterThan(0);
        }
    });

    it("gives every inserter that swings an enable window", () => {
        for (const id of ["inserter:1", "inserter:2"]) {
            expect(result.clock_windows[id]?.length ?? 0, id).toBeGreaterThan(0);
        }
    });
});
