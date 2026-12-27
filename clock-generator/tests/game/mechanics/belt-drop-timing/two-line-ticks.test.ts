import fs from "fs";
import path from "path";
import {expect, test} from "vitest";
import {FIRST_TRIES, keptScenarios, NAMED_RUNS} from "./cases";
import {lineState, readyTicks, spotOf} from "./lane";
import {loadRecording} from "./recording";

/**
 * The core's test (output_belt_tunnel_tests.rs) sets the simulator's rule at an underground entrance apart from its tunnel against these
 * ticks. Equal ticks are one row: how many there are, 1 when the hand's stack landed, the other stacks as their distance behind the drop
 * spot, and the first of the ticks. Nothing is left out. Write the file again:
 *
 *   TWO_LINE_TICKS_WRITE=1 npm test -- tests/game/mechanics/belt-drop-timing/two-line-ticks.test.ts
 */
test("the core's file has every tick in which a hand from beside or from upstream was ready at an entrance apart from its tunnel, and each stack landed on the drop spot", () => {
    const rows = new Map<string, {times: number; first: string}>(), ticks_of: Record<string, number> = {};
    for (const name of ["tunnels-turbo", "ends-turbo", "age-turbo"]) {
        const run = NAMED_RUNS.find(it => it.name === name)!, recording = loadRecording(name);
        for (const scenario of keptScenarios(run).filter(it => !it.brief && /^entrance-(left|right|from-upstream)$/.test(it.approach))) {
            expect([scenario.inserter, scenario.quality]).toEqual(["stack-inserter", "legendary"]);
            const lane = recording.scenarios[scenario.name].lane!, spot = spotOf(scenario.approach);
            const last = (scenario.go ?? run.go) + (scenario.ticks ?? run.ticks);
            for (const {tick, landed, places} of readyTicks(recording, scenario.name, FIRST_TRIES["stack-inserter"].legendary, last)) {
                if (lineState(lane, scenario.approach, tick) !== "two") continue;
                if (landed !== null) expect(landed, `${scenario.name} tick ${tick}`).toBe(spot);
                const key = JSON.stringify([landed === null ? 0 : 1, places.map(place => spot - place).sort((a, b) => a - b)]);
                const row = rows.get(key) ?? {times: 0, first: `${name} ${scenario.name} tick ${tick}`};
                row.times++;
                rows.set(key, row);
                ticks_of[name] = (ticks_of[name] ?? 0) + 1;
            }
        }
    }
    expect(ticks_of).toEqual({"tunnels-turbo": 11_902, "ends-turbo": 10_296, "age-turbo": 2_504});
    const text = `[\n${[...rows].map(([key, {times, first}]) => JSON.stringify([times, ...JSON.parse(key) as unknown[], first])).join(",\n")}\n]\n`;
    const file = path.join(__dirname, "two-line-ticks.json");
    if (process.env.TWO_LINE_TICKS_WRITE === "1") fs.writeFileSync(file, text);
    expect(fs.readFileSync(file, "utf8") === text, "run this file with TWO_LINE_TICKS_WRITE=1").toBe(true);
});
