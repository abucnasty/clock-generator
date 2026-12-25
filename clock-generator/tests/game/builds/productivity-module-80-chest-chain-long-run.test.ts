import path from "node:path";
import {expect, test} from "vitest";
import {decompressed, readCommittedJson} from "../../committed-data.cjs";
import {ADVANCED_CIRCUIT_INSERTER, ELECTRONIC_CIRCUIT_INSERTER, HAND, LONG_RUNS, MODULE_MACHINE, OUTPUT_INSERTER, PERIOD, columnOf, cyclesOf, enableDelay, long_run_fixture, missesOf, parseLongRun,
    setupProblems, type WindowTicks} from "./productivity-module-80-chest-chain-long-run";

/**
 * The two committed recordings of the productivity module chain (README.md, "The productivity module chain over 400 window cycles"), read
 * again without the game. They hold what the game did with these two clocks from one start; no clock is generated or simulated here.
 */
function recorded(name: "selected" | "control") {
    const clock: {alternative: string; clock_sha256: string; windows: Record<string, {start_inclusive: number; end_inclusive: number}[]>} =
        readCommittedJson(path.join(long_run_fixture, `${name}-clock.json.zst`));
    const windows: WindowTicks = new Map(Object.entries(clock.windows).map(([id, ranges]) => [Number(id.split(":")[1]),
        new Set(ranges.flatMap(({start_inclusive, end_inclusive}) => Array.from({length: end_inclusive - start_inclusive + 1}, (_, i) => start_inclusive + i)))]));
    const run = parseLongRun(decompressed(path.join(long_run_fixture, `${name}-clock.jsonl.zst`)));
    return {clock, windows, run, cycles: cyclesOf(run)};
}

test.each(["selected", "control"] as const)("the build of the %s clock had power, supply and its clock's windows in every tick", name => {
    const {clock, windows, run, cycles} = recorded(name), {alternative, clock_sha256, cycles: length} = LONG_RUNS[name];
    expect([clock.alternative, clock.clock_sha256]).toEqual([alternative, clock_sha256]);
    expect(cycles).toHaveLength(length);
    expect(setupProblems(run, length * PERIOD)).toEqual([]);
    expect(enableDelay(run, windows)).toBe(3);
});

test("the selected clock puts out no hand in three of 400 window cycles", () => {
    const {run, cycles} = recorded("selected");
    expect(missesOf(cycles)).toEqual({misses: [176, 279, 382], short: 3 * HAND});
    expect(cycles.slice(10).filter(({output}) => output !== HAND).map(({cycle, output}) => [cycle, output])).toEqual([[176, 0], [279, 0], [382, 0]]);

    const column = (name: string) => columnOf(run, name);
    const clock = column("clock"), modules = column(`machine_${MODULE_MACHINE}_output`);
    const circuit_hands = [ADVANCED_CIRCUIT_INSERTER, ELECTRONIC_CIRCUIT_INSERTER].map(id => column(`hand_${id}`));
    for (const cycle of [176, 279, 382]) {
        // two cycles before, the circuit inserters are let work at window tick 26 (3 ticks after the clock reads 27) with empty hands and stay
        // empty, while the module machine holds 12 finished modules: they bring two hands each
        const before = cycles[cycle - 3], from = (cycle - 3) * PERIOD;
        expect([before.taken[ADVANCED_CIRCUIT_INSERTER], before.taken[ELECTRONIC_CIRCUIT_INSERTER]]).toEqual([2 * HAND, 2 * HAND]);
        const turn = clock.indexOf(27, from) + 3;
        expect(modules[turn]).toBe(12);
        for (const hand of circuit_hands) expect(hand.slice(turn, turn + 8)).toEqual(Array.from({length: 8}, () => 0));
        // the output inserter then finds 15 modules, holds them to its next turn and takes the one that is missing
        const missed = cycles[cycle - 1], after = cycles[cycle];
        expect([missed.modules_at_turn, missed.taken[OUTPUT_INSERTER], missed.output_hand]).toEqual([15, 15, 15]);
        expect([after.taken[OUTPUT_INSERTER], after.output]).toEqual([1, HAND]);
    }
});

test("the control clock puts out a hand in every one of 310 window cycles", () => {
    const {cycles} = recorded("control");
    expect(missesOf(cycles)).toEqual({misses: [], short: 0});
    expect(cycles.slice(10).every(({output}) => output === HAND)).toBe(true);
});
