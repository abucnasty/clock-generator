import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { openNativeSession } from "../core-node";
import { config_paths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateQuietClockAlternatives } from "./alternatives";
import { RunMemo } from "./plan/run-memo";
import { canonicalKey } from "./plan/canonical-key";
import { observeFills } from "./fill-report";
import { watchNativeTicks } from "../../tests/core/core-backend";

// A derived clock with a window cycle time of 216 ticks: the quick and strict checks both ask from offset 18.
// The key holds the sample's text, so it moves when the sample does (the automation example states the direction of its output inserter).
const shared_start_key = "52f6c811ac695f4cf9eac53b0adae2ad0e68810c830a59655dd8397e01e7105c";

it("reuses the measured start when a strict confirmation sees the quick trial's offset", async () => {
    const configuration = await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240);
    const run = RunMemo.prototype.run;
    const generate = () => {
        const shared: { requested: number; executed: number }[] = [];
        const close = openNativeSession();
        const watch = watchNativeTicks();
        RunMemo.prototype.run = function (configuration, options, simulate) {
            // Match the same start in both generations even when the requested diagnostics differ.
            const { logger, fractional_swings, without_output_lines: _unread, ...read } = options;
            if (read.window_cycle_ticks !== 216 || read.factorio_states !== false) return run.call(this, configuration, options, simulate);
            const key = canonicalKey([configuration, read, fractional_swings === true]);
            if (key === null || createHash("sha256").update(key).digest("hex") !== shared_start_key) {
                return run.call(this, configuration, options, simulate);
            }
            return run.call(this, configuration, options, () => {
                const before = watch.ticks();
                const measured = simulate();
                shared.push({ requested: measured.ticks_simulated, executed: watch.ticks() - before });
                return measured;
            });
        };
        try {
            const result = generateQuietClockAlternatives(configuration);
            return { result, shared };
        } finally {
            RunMemo.prototype.run = run;
            watch.close();
            close();
        }
    };

    let fills = 0;
    const stopObserving = observeFills(() => { fills++; });
    let observed: ReturnType<typeof generate>;
    try {
        observed = generate();
    } finally {
        stopObserving();
    }
    const unobserved = generate();
    const shared_run = { requested: 2376, executed: 2162 };
    expect(fills).toBeGreaterThan(0);
    expect(unobserved.result).toEqual(observed.result);
    // The second simulator request can reuse the native answer even with the generator's sampled-start memo off.
    expect(observed.shared).toEqual([shared_run, { ...shared_run, executed: 0 }]);
    expect(unobserved.shared).toEqual([shared_run]);
});
