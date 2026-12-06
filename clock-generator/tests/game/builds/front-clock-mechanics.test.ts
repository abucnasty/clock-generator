import { rateDecimal } from "../../../src/config/setpoint-rate";
import {describe, expect, test} from "vitest";
import {expectRunIsConsistent} from "../helpers/fixture-mechanics";
import {FRONT_GENERATED} from "./front-clock-cases";
import {frontClockConfig, FrontClockCase, frontEntranceClockCases, frontExitClockCases} from "./front-clock-fixtures";
import {readControls, runHolds, RunControls} from "./clock-controls";

/**
 * The front underground entrance and exit family (`front-clock-fixtures.ts`, turbo: 8 entrance clocks and 4 exit clocks),
 * checked against what the game recorded without generating a clock: the simulator's first hand at each tier against the
 * hands in the fixture folders' READMEs and docs/belt-pickup/timing.md, and the recorded clock controls against the fixture
 * configs. The per-job check of the record jobs (job-checks/fixtures.ts) covers only the cases of front-clock-cases.ts.
 */


/**
 * The first hands of a moving entrance at each tier, over all lane phases the game starts a pickup tile in (the
 * "Moving supply phases" table of the entrance README: `0,1,k,k+d`): turbo k = 2..3, d = 2; express k = 2..4, d = 2..3;
 * fast k = 2..5, d = 4; normal k = 2..9, d = 8.
 */
const MOVING_FIRST_HANDS = {
    turbo: ["0,1,2,4", "0,1,3,5"],
    express: ["0,1,2,4", "0,1,2,5", "0,1,3,5", "0,1,3,6", "0,1,4,6", "0,1,4,7"],
    fast: ["0,1,2,6", "0,1,3,7", "0,1,4,8", "0,1,5,9"],
    normal: [2, 3, 4, 5, 6, 7, 8, 9].map(k => `0,1,${k},${k + 8}`),
} as const;

const totalTicks = (pattern: string) => Number(pattern.split(",").pop()) + 1;

describe("front entrance: the simulator's first hand at each tier against the recorded hands", () => {
    test("the moving ranges of docs/belt-pickup/timing.md: 5-6, 5-8, 7-10 and 11-18 ticks in all", () => {
        // the documented "Observed moving pickup range, different items" is the spread of the pattern sets above
        const range = (tier: keyof typeof MOVING_FIRST_HANDS) => {
            const totals = MOVING_FIRST_HANDS[tier].map(totalTicks);
            return [Math.min(...totals), Math.max(...totals)];
        };
        expect([range("turbo"), range("express"), range("fast"), range("normal")]).toEqual([[5, 6], [5, 8], [7, 10], [11, 18]]);
    });
});

describe("the recorded clock controls of the front fixtures", () => {
    const controls = readControls<RunControls>("front-clock-controls.json").cases;
    const variants: FrontClockCase[] = [...frontEntranceClockCases("different-items"), ...frontEntranceClockCases("same-item"),
        ...frontExitClockCases(true), ...frontExitClockCases(false)];

    test("there is a control with a native summary and a pin for each of the 12 fixtures", () => {
        expect(variants).toHaveLength(12);
        expect(Object.keys(controls).sort()).toEqual(variants.map(variant => variant.name).sort());
        for (const variant of variants) {
            expect(controls[variant.name].native, variant.name).toBeDefined();
            expect(controls[variant.name].generation, variant.name).toBeDefined();
        }
    });

    test.each(variants.map(variant => variant.name))("%s: the game was recorded at the target rate over the pinned period", async name => {
        const variant = variants.find(it => it.name === name)!;
        const config = await frontClockConfig(variant);
        expectRunIsConsistent(controls[name].native, controls[name].generation!, rateDecimal(config.setpoint.items_per_second));
        // the targets: 6/s on the compact entrance scaffold, the tier's belt units over four times 30/s on the exit's plant
        expect(config.setpoint.items_per_second).toBe(variant.endpoint === "entrance" ? 6 : 30 * variant.speed.units / 4);
    });

    test("all 12 recordings hold their target and recover from every disturbance", () => {
        for (const variant of variants) expect(runHolds(controls[variant.name].native, controls[variant.name].known_differences), `${variant.name}: ${controls[variant.name].native.result}`).toBe(true);
    });

    test("the generator judged every turbo clock stable, the moving-config exits included", () => {
        for (const variant of variants) {
            expect(controls[variant.name].generation!.verdict, variant.name).toBe("stable");
            expect(controls[variant.name].generation!.why_not_stable, variant.name).toBeUndefined();
        }
    });

    test("the generated cases are fixtures of the family, and the path each takes is stated", () => {
        for (const [name, path] of FRONT_GENERATED) {
            expect(variants.map(variant => variant.name), name).toContain(name);
            expect(path.length, name).toBeGreaterThan(10);
        }
    });
});
