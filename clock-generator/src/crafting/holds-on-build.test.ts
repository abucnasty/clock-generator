import { describe, expect, it } from "vitest";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { openNativeSession } from "../node";
import { generateClockAlternatives } from "./alternatives";
import { quiet } from "./generate-blueprint-test-helpers";
import { windowMap } from "./installation";
import { currentRunBackend } from "./plan/run-backend";
import { holdsOnBuild } from "./trial-core";

describe("the margin run of a tightened clock (`holdsOnBuild`)", () => {
    /** Asks whether a clock that holds does, with the verdict of the runs of these warm-ups turned to a refusal */
    async function askedWith(refused: readonly ("short" | "whole")[]) {
        const config = await loadConfigFromFile(config_paths.LOGISTIC_SCIENCE_240);
        const generated = generateClockAlternatives(config, { logger: quiet });
        const { result } = generated.alternatives[generated.selected_index];
        const close = openNativeSession();
        const backend = currentRunBackend()!, original = backend.core;
        const warm_ups: ("short" | "whole")[] = [];
        backend.core = { run: request => {
            const warm_up = JSON.parse(JSON.parse(request).options).warm_up_to_output === undefined ? "whole" : "short";
            warm_ups.push(warm_up);
            const answer = JSON.parse(original.run(request));
            if (refused.includes(warm_up)) answer.fields.stability_check.holds = false;
            return JSON.stringify(answer);
        } };
        try {
            const holds = holdsOnBuild({ ...config, overrides: { ...config.overrides, derive_clock_windows: false } },
                windowMap(result.clock_windows), result.simulation_duration.ticks, quiet, { factorio_states: false });
            return { holds, warm_ups };
        } finally {
            backend.core = original;
            close();
        }
    }

    it("takes a clock that holds after the short warm-up, and refuses one only after the whole", async () => {
        expect(await askedWith([])).toEqual({ holds: true, warm_ups: ["short"] });
        expect(await askedWith(["short"])).toEqual({ holds: true, warm_ups: ["short", "whole"] });
        expect(await askedWith(["short", "whole"])).toEqual({ holds: false, warm_ups: ["short", "whole"] });
    }, 120_000);
});
