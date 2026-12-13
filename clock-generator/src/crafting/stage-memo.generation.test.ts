import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { ConfigPaths } from "../config/config-paths";
import { loadConfigFromFile } from "../config/loader";
import { generateQuietClockAlternatives } from "./alternatives";
import { canonicalKey, RunMemo } from "./plan/run-memo";
import { observeFills } from "./fill-report";
import { watchNativeTicks } from "../../tests/core/core-backend";

// A 216-tick derived clock whose quick trial and strict check ask for the same orbit-judged start.
// The key includes the sample config, its installed windows and the run options.
const shared_start_key = "a895bc84b48369866f0a8e042c091039644b5ab1dd72394ec063debdea31d780";

it("reuses the measured start when a strict confirmation sees the quick trial's offset", async () => {
    const configuration = await loadConfigFromFile(ConfigPaths.AUTOMATION_SCIENCE_240);
    const run = RunMemo.prototype.run;
    const generate = () => {
        const shared: { requested: number; executed: number }[] = [];
        const watch = watchNativeTicks();
        RunMemo.prototype.run = function (configuration, options, simulate) {
            const { logger, fractional_swings, ...read } = options;
            if (read.orbit_judging !== true || read.window_cycle_ticks !== 216 || read.factorio_states !== false) {
                return run.call(this, configuration, options, simulate);
            }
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
            return { result, shared, executed: watch.ticks() };
        } finally {
            RunMemo.prototype.run = run;
            watch.close();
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
    expect(fills).toBeGreaterThan(0);
    expect(unobserved.result).toEqual(observed.result);
    expect(observed.shared.map(run => run.requested)).toEqual([2376, 2376]);
    expect(unobserved.shared.map(run => run.requested)).toEqual([2376]);
    for (const run of [...observed.shared, ...unobserved.shared]) expect(run.executed).toBeGreaterThan(0);
    expect(unobserved.executed).toBeLessThan(observed.executed);
});
