import { expect, it, vi } from "vitest";
import { openNativeSession } from "../../node";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile } from "../../config/loader";
import { generateQuietClockAlternatives } from "../alternatives/alternatives";
import { RunMemo } from "../plan/run-memo";
import { SampledStartMemo } from "../plan/sampled-start-memo";
import { canonicalKey } from "../plan/canonical-key";
import { observeFills } from "../generate/fill-report";
import { watchNativeTicks } from "../../../tests/core/core-backend";

/** A run that the simulator was asked for: the ticks its answer covers and the ticks that it executed for it */
interface Asked { requested: number; executed: number }

// The sampled starts of a clock are asked for by the quick trial, by the strict confirmation and, on this build, by the parts of the
// Coordinated Sources clock.
it("reuses the measured start when a strict confirmation sees the quick trial's offset", async () => {
    const configuration = await loadConfigFromFile(config_paths.ELECTRONIC_CIRCUIT_2_FRONT_STRAIGHT_END);
    const run = RunMemo.prototype.run;
    const generate = () => {
        const starts = new Map<string, Asked[]>();
        const close = openNativeSession();
        const watch = watchNativeTicks();
        const kept = vi.spyOn(SampledStartMemo.prototype, "get");
        RunMemo.prototype.run = function (configuration, options, simulate) {
            // Match the same start in both generations even when the requested diagnostics differ.
            const { logger, fractional_swings, without_output_lines: _unread, ...read } = options;
            const key = read.fill_start === undefined || read.factorio_states !== false ? null
                : canonicalKey([configuration, read, fractional_swings === true]);
            if (key === null) return run.call(this, configuration, options, simulate);
            return run.call(this, configuration, options, () => {
                const before = watch.ticks();
                const measured = simulate();
                const asked = starts.get(key) ?? [];
                asked.push({ requested: measured.ticks_simulated, executed: watch.ticks() - before });
                starts.set(key, asked);
                return measured;
            });
        };
        try {
            const result = generateQuietClockAlternatives(configuration);
            return { result, starts, handed_out: kept.mock.results.filter(it => it.value !== undefined).length };
        } finally {
            kept.mockRestore();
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
    expect(fills).toBeGreaterThan(0);
    expect(unobserved.result).toEqual(observed.result);
    expect([...unobserved.starts.keys()].sort()).toEqual([...observed.starts.keys()].sort());

    // the strict confirmation of a clock gets the starts that the quick trial measured, where both ask from the same offset
    expect(unobserved.handed_out).toBeGreaterThan(0);
    expect(observed.handed_out).toBe(0);

    // With an observer of the fills the generator's memos of starts are off, so a start is asked for again. The simulator then
    // gives the answer that it has and executes no tick.
    const askedAgain = (starts: ReadonlyMap<string, Asked[]>) => [...starts].filter(([, asked]) => asked.length > 1);
    for (const { starts } of [observed, unobserved]) {
        for (const [, [first, ...again]] of askedAgain(starts)) {
            expect(first.executed).toBeGreaterThan(0);
            for (const asked of again) expect(asked).toEqual({ requested: first.requested, executed: 0 });
        }
    }
    // With the memos on, most starts are asked for once. A start that a memo does not keep can be asked for again by another clock.
    const reused = askedAgain(observed.starts).filter(([key]) => unobserved.starts.get(key)!.length === 1);
    expect(reused.length).toBeGreaterThan(0);
    for (const [key, [first]] of reused) expect(unobserved.starts.get(key)).toEqual([first]);
    for (const [key, asked] of unobserved.starts) expect(asked.length).toBeLessThanOrEqual(observed.starts.get(key)!.length);
}, 60_000);
