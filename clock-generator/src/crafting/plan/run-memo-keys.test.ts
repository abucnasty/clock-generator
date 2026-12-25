import { describe, expect, it } from "vitest";
import type { Config } from "../../config";
import { withOutputSwingPass, type OutputSwingPass } from "../generate/output-swing-pass";
import { RunMemo } from "./run-memo";
import type { BuildRun, RunOptions } from "./unclocked-run-types";

const MIN = 100, MAX = 200;

const runOf = (ticks_simulated: number) => ({ ticks_simulated, stability_check: { holds: true } }) as BuildRun;

const other = { machines: [] } as unknown as Config;

/** A config that counts how often a key is made of it */
function counted() {
    const reads = { count: 0 };
    const config = Object.defineProperty({}, "belts", { enumerable: true, get: () => { reads.count++; return []; } }) as Config;
    return { reads, config };
}

describe("the key of a run in the memo", () => {
    it.each([[MIN - 1, false], [MIN, true], [MAX, true], [MAX + 1, false]])("is made for the first run, of %i ticks, only where it is kept: %s", (ticks, kept) => {
        const memo = new RunMemo(MIN, MAX);
        const { reads, config } = counted();
        let made = 0;
        const simulate = () => { made++; return runOf(ticks); };
        memo.run(config, {}, simulate);
        expect([memo.size, reads.count]).toEqual(kept ? [1, 1] : [0, 0]);
        expect(memo.run(config, {}, simulate).ticks_simulated).toBe(ticks);
        expect([made, memo.hits]).toEqual(kept ? [1, 1] : [2, 0]);
    });

    it("is looked for once a run is kept, and a run too short to be kept is still made each time", () => {
        const memo = new RunMemo(MIN, MAX);
        const { reads, config } = counted();
        memo.run(other, {}, () => runOf(MIN));
        let made = 0;
        for (let times = 1; times <= 2; times++) {
            memo.run(config, {}, () => { made++; return runOf(MIN - 1); });
            expect([made, reads.count, memo.size, memo.hits]).toEqual([times, times, 1, 0]);
        }
    });

    it("tells two runs apart, also where the first one got its key after it was made", () => {
        const memo = new RunMemo(MIN, MAX);
        memo.run(other, {}, () => runOf(MIN));
        expect(memo.run(other, { simulate_window_cycles: 2 }, () => runOf(MIN - 1)).ticks_simulated).toBe(MIN - 1);
        expect(memo.run(other, { fractional_swings: true }, () => runOf(MIN - 2)).ticks_simulated).toBe(MIN - 2);
        expect(memo.run(other, {}, () => runOf(MIN - 3)).ticks_simulated).toBe(MIN);
        expect(memo.hits).toBe(1);
    });

    it.each([
        ["a number that is not finite", { simulate_window_cycles: NaN }],
        ["a function", { go: () => 1 }],
    ])("is missing with %s, and such a run is never kept and never handed out", (_, options) => {
        const memo = new RunMemo(MIN, MAX);
        let made = 0;
        const ask = () => {
            const run = runOf(MIN);
            expect(memo.run(other, options as RunOptions, () => { made++; return run; })).toBe(run);
        };
        ask();
        ask();
        expect([made, memo.size, memo.hits]).toEqual([2, 0, 0]);
        // nor where another run is kept
        memo.run(other, {}, () => runOf(MIN));
        ask();
        ask();
        expect([made, memo.size, memo.hits]).toEqual([4, 1, 0]);
    });

    it.each<[string, RunOptions, number]>([
        ["tells the runs of two output wait passes apart", {}, 2],
        ["is one for all output wait passes from a cold start, which plans by none", { cold_start: true }, 1],
        ["is one for all output wait passes with fractional swings, which are planned by none", { fractional_swings: true }, 1],
    ])("%s", (_, options, runs) => {
        const memo = new RunMemo(MIN, MAX);
        const config = { output_lines: {} } as Config;
        let made = 0;
        for (const wait of [0, 8, 0, 8]) {
            withOutputSwingPass(config, { wait } as OutputSwingPass, () => memo.run(config, options, () => { made++; return runOf(MIN); }));
        }
        expect([made, memo.hits]).toEqual([runs, 4 - runs]);
    });
});
