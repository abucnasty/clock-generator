import {describe, expect, test} from "vitest";
import {LANE_RUNS} from "./cases";
import {LaneRecording, LaneScenarioInfo, loadRecording, rowsOf} from "./recording";

/**
 * The retained recordings of the belt drop lane runs (lane.game.test.ts, probe.lua), read offline: which lane of a straight
 * belt an inserter drops on, from each side of the belt and from each end of it, in each of the four ways the belt can
 * run, with a basic and a stack inserter, and the two lane choices the simulator makes where a belt's drop has no
 * named spot. See README.md.
 */
const RUNS = ["default", "plain"] as const;
const recordings: Record<string, LaneRecording> = Object.fromEntries(RUNS.map(run => [run, loadRecording(run)]));

/** The lane of the belt, by the game's index in the direction of travel: 1 the left lane, 2 the right lane, by the side the inserter is on */
const GAME_LANE = {left: 2, right: 1, back: 2, front: 2} as const;
/** The belt stack size the force has in each run (the save's research is 3, a stack of 4) */
const BELT_STACK = {default: 4, plain: 1} as const;

/** The lanes the items ever stood on, the left (1) and the right (2) lane of the belt, and the sizes of the groups of items that appeared at once */
function observed(recording: LaneRecording, scenario: LaneScenarioInfo) {
    const rows = rowsOf(recording, scenario.name);
    const lanes = new Set<number>();
    const groups = new Set<number>();
    let left = rows[0]?.left ?? 0;
    let right = rows[0]?.right ?? 0;
    for (let k = 1; k < rows.length; k++) {
        const prev = rows[k - 1];
        const curr = rows[k];
        if (curr.left > prev.left) { lanes.add(1); groups.add(curr.left - prev.left); }
        if (curr.right > prev.right) { lanes.add(2); groups.add(curr.right - prev.right); }
        if (curr.left > left) left = curr.left;
        if (curr.right > right) right = curr.right;
    }
    return {lanes: [...lanes], groups: [...groups].sort((a, b) => a - b), left, right};
}

describe.each(RUNS)("%s run", run => {
    const recording = recordings[run];
    const scenarios = recording.info.scenarios;

    test("recorded every expected direction, side, inserter, and item combination", () => {
        const expected = LANE_RUNS.find(it => it.name === run)!.scenarios;
        const actual = scenarios.map(({ name, direction, side, inserter, item }) => ({ name, direction, side, inserter, item }));
        const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
        expect(actual.sort(byName)).toEqual([...expected].sort(byName));
    });

    test.each(scenarios)("$name: position, lane and group size of the drop", scenario => {
        const { name } = scenario;
        expect.soft(scenario.pickup, `${name}: pickup`).toBe("steel-chest");
        expect.soft(scenario.drop_target, `${name}: drop_target`).toBe("transport-belt");
        expect.soft(scenario.allow_custom_vectors, `${name}: allow_custom_vectors`).toBe(false);

        const {u, v} = scenario.drop;
        if (scenario.side === "left" || scenario.side === "right") {
            expect.soft([u, v], `${name}: drop position`).toEqual([3, scenario.side === "left" ? 0.2 : -0.2].map(value => expect.closeTo(value, 2)));
        } else {
            // along the belt: on the middle line, a fifth of a tile past the inserter's own tile edge
            expect.soft(v, `${name}: drop v`).toBeCloseTo(0, 6);
            expect.soft(u, `${name}: drop u`).toBeCloseTo(scenario.side === "back" ? 0.2 : 4.8, 2);
        }

        const seen = observed(recording, scenario);
        expect.soft(seen.lanes, `${name}: lanes used`).toEqual([GAME_LANE[scenario.side]]);
        expect.soft(seen.left === 0 || seen.right === 0, `${name}: only one lane occupied (left=${seen.left}, right=${seen.right})`).toBe(true);
        expect.soft(seen.groups, `${name}: drop group sizes`).toEqual(scenario.inserter === "stack-inserter" ? [BELT_STACK[run]] : [1]);
    });
});
