import {expect, test} from "vitest";
import {type ClockSample, type InputSample, judgeShortClock} from "./lpd-short-period-judgement";

const pickup = {x: 1.5, y: 3.5};
const at_limit: InputSample = {enabled: true, hand: 0, position: pickup, source: 16, output: 12, ingredient: 26};
const makeRule = (held_back_per_repeat: number) => ({pickup, ingredient_limit: 26, output_block: 13, held_back_per_repeat});
const rule = {
    period: 4, windows_per_repeat: 2, drops_per_window: 16,
    inputs: {1: makeRule(2), 4: makeRule(1), 7: makeRule(1)},
};

function series(): ClockSample[] {
    // Two full repeats and the start of a third. The first repeat drops 0 then 32.
    // Its total equals the target, but each window of the second repeat drops exactly 16.
    const hands = [16, 16, 16, 16, 16, 0, 16, 16, 0, 16, 16, 16, 0, 16, 16, 16, 0, 16, 0];
    const trace = hands.map((terminal_hand, index) => ({
        tick: 801 + index, phase: index % rule.period + 1, terminalHand: terminal_hand,
        inputs: {1: {...at_limit, enabled: false}, 4: {...at_limit, enabled: false}, 7: {...at_limit, enabled: false}},
    }));
    for (const start of [0, 8]) {
        trace[start + 1].inputs[1] = at_limit;
        trace[start + 2].inputs[1] = at_limit;
        trace[start + 3].inputs[1] = {...at_limit, ingredient: 25};
        trace[start + 1].inputs[4] = {...at_limit, output: 13};
        trace[start + 2].inputs[4] = {...at_limit, source: 0};
        trace[start + 3].inputs[4] = {...at_limit, ingredient: 29};
        trace[start].inputs[7] = at_limit;
        trace[start + 4].inputs[7] = {...at_limit, hand: 16};
        trace[start + 5].inputs[7] = {...at_limit, position: {x: 1.5, y: 3.75}};
        trace[start + 6].inputs[7] = at_limit;
        trace[start + 7].inputs[7] = {...at_limit, hand: 16};
    }
    return trace;
}

test("short-period judge requires drops and holds in the same complete repeat", () => {
    const trace = series();
    const verdict = judgeShortClock(trace, rule);
    expect(verdict.windows.map(window => window.drops)).toEqual([0, 32, 16, 16]);
    expect(verdict.repeats.map(repeat => repeat.held_back)).toEqual([{1: 2, 4: 1, 7: 1}, {1: 2, 4: 1, 7: 1}]);
    expect(verdict.repeats.map(repeat => repeat.matches)).toEqual([false, true]);
    expect(verdict.passes).toBe(true);
    expect(judgeShortClock(trace.slice(0, 16), rule).passes).toBe(false);

    trace[9].inputs[1] = {...at_limit, source: 0};
    expect(judgeShortClock(trace, rule).passes).toBe(false);
});

test("short-period judge rejects a gap or a shifted clock reading", () => {
    const trace = series();
    expect(() => judgeShortClock(trace.slice(1), rule)).toThrow(/clock wrap/);
    expect(() => judgeShortClock(trace.filter(row => row.tick !== 809), rule)).toThrow(/Missing tick/);
    trace[8].phase = 2;
    expect(() => judgeShortClock(trace, rule)).toThrow(/unexpected clock phase/);
});
