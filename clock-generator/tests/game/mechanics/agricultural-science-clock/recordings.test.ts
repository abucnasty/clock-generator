import path from "node:path";
import {expect, test} from "vitest";
import {readCommittedJson} from "../../../committed-data.cjs";
import {type ClockControl, readControls} from "../../builds/clock-controls";
import {CLOCK_SHA256} from "./clock";
import {type KeptCopy, movedPerWindowCycle} from "./staged-start";

interface Losses {
    verdict: {per_copy: object[]};
    controls_entry: ClockControl;
}

interface StagedStart {
    clock: {clock_sha256: string; period: number};
    sample_count: number;
    packs: number[][];
    copies: KeptCopy[];
}

const recorded = <T>(name: string) => readCommittedJson(path.join(__dirname, "recordings", `${name}.json.zst`)) as T;

test("every copy makes its packs in every judged window cycle before the losses and after them", () => {
    const {verdict, controls_entry} = recorded<Losses>("losses");
    expect(verdict).toMatchObject({clock: CLOCK_SHA256, result: "holds", holds: true, copies_built: 5});
    expect(verdict.per_copy).toHaveLength(5);
    for (const copy of verdict.per_copy) expect(copy).toMatchObject({
        window_cycles_judged: 7, window_cycles_short: [], window_cycles_after_the_losses: 7, window_cycles_short_after_the_losses: [],
    });
    const {cases} = readControls("missing-recordings-clock-controls.json");
    for (const name of ["agricultural-science-250", "agricultural-science-250-backed-up"]) {
        expect(cases[name].native).toEqual(controls_entry.native);
        expect(cases[name].generation).toEqual(controls_entry.generation);
    }
});

test("from the staged start every copy makes 400 packs from the fifth window cycle on", () => {
    const {clock, sample_count, packs, copies} = recorded<StagedStart>("staged-start");
    expect(clock).toMatchObject({clock_sha256: CLOCK_SHA256, period: 480});
    expect(packs).toEqual(Array(5).fill([272, 400, 400, 336, ...Array(18).fill(400)]));
    // inserter 12 puts the packs out
    expect(copies.map(copy => movedPerWindowCycle(copy.held[12], sample_count, clock.period))).toEqual(packs);
});
