import { describe, expect, test } from "vitest";
import type { Config } from "../../../src/config";
import { BELT_SPEEDS, CLOCK_TEST_SPEEDS } from "../../game/helpers/belt-speed-fixtures";
import { GameFixturePaths } from "../../game/helpers/fixture-paths";
import { inputLanesAreDeadEnds, PICKUP_GEOMETRIES, PICKUP_INGREDIENTS, readFixtureFigures, sidePickupConfig } from "../../game/helpers/fixture-mechanics";
import { frontClockConfig, frontEntranceClockCases, frontExitClockCases } from "../../game/builds/front-clock-fixtures";
import { type OverHoodClockCase, overHoodClockCases, overHoodClockConfig } from "../../game/builds/over-hood-clock-fixtures";
import { askCorePart, type PartHand, type PartStep } from "../core-part";

/**
 * The first hands of the belt pickup, front and over-the-hood clock families asked of the core (from
 * tests/game/builds/belt-pickup-clock-mechanics.test.ts, front-clock-mechanics.test.ts and over-hood-clock-mechanics.test.ts):
 * the belt-fed inserter's `pickup` each tick from tick 0 until its hand is full, its moving lanes started at each of the
 * eight lane phases the game starts a pickup tile in (`seed_phase`), a backed-up belt once. The recorded clock controls of
 * those files read the recordings alone and stay there.
 */
function firstHandPatterns(config: Config, handSize = 16): Set<string> {
    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
    const id = `inserter:${input.id}`;
    const backed = inputLanesAreDeadEnds(config);
    const lanes = askCorePart(config, []).build.inserters.find(inserter => inserter.id === id)!.belt_pickup!.lengths.length;
    const patterns = new Set<string>();
    for (let phase = 0; phase < (backed ? 1 : 8); phase++) {
        const steps: PartStep[] = backed ? [] : Array.from({ length: lanes }, (_, lane) => ({ seed_phase: { inserter: id, lane, phase } }));
        for (let tick = 0; tick < 100; tick++) steps.push({ pickup: { inserter: id, tick } });
        const hands = askCorePart(config, steps).answers.slice(steps.length - 100) as PartHand[];
        expect(hands.at(-1)!.quantity, "the hand fills").toBe(handSize);
        const grabs = hands.flatMap((hand, tick) => hand.quantity > (hands[tick - 1]?.quantity ?? 0) ? [tick] : []);
        patterns.add(grabs.map(tick => tick - grabs[0]).join(","));
    }
    return patterns;
}
const sorted = (hands: Set<string>) => [...hands].sort();

describe("belt pickup family: the core's first hand at each tier and geometry against the game's recorded hands", () => {
    const recorded = readFixtureFigures<{ patterns: string[] }>(GameFixturePaths.DIFFERENT_ITEMS, "speed-expectations.json");
    const backedFirstHand = (tier: string, geometry: string) =>
        geometry === "straight-belt" || tier === "turbo" || tier === "express" ? "0,1,2,3" : tier === "fast" ? "0,1,2,5" : "0,1,2,9";
    for (const speed of CLOCK_TEST_SPEEDS) for (const geometry of PICKUP_GEOMETRIES) for (const backed of [false, true]) {
        for (const ingredient of PICKUP_INGREDIENTS) {
            const name = `${speed.name}-${geometry}-${backed ? "backed" : "moving"}-${ingredient}`;
            test(name, async () => {
                const figures = recorded[name];
                const simulated = [...firstHandPatterns(await sidePickupConfig(speed, geometry, backed, ingredient))];
                if (backed) {
                    expect(simulated).toHaveLength(1);
                    expect(figures.patterns).toContain(simulated[0]);
                    expect(simulated[0]).toBe(ingredient === "same-item" ? "0,1,2,3" : backedFirstHand(speed.name, geometry));
                } else {
                    expect(simulated.filter(pattern => figures.patterns.includes(pattern)), "a first hand the game recorded").not.toEqual([]);
                }
            });
        }
    }

    test("a moving normal-tier underground entrance takes the same item in 4 ticks from half the lane phases and 5 from the rest", async () => {
        const normal = BELT_SPEEDS.find(speed => speed.name === "normal")!;
        expect(sorted(firstHandPatterns(await sidePickupConfig(normal, "underground-entrance", false, "same-item")))).toEqual(["0,1,2,3", "0,1,3,4"]);
    });
});

describe("front family: the core's first hand at each tier against the recorded hands", () => {
    const BACKED_FIRST_HAND = { turbo: "0,1,2,3", express: "0,1,2,3", fast: "0,1,2,5", normal: "0,1,2,9" } as const;
    const MOVING_FIRST_HANDS = {
        turbo: ["0,1,2,4", "0,1,3,5"],
        express: ["0,1,2,4", "0,1,2,5", "0,1,3,5", "0,1,3,6", "0,1,4,6", "0,1,4,7"],
        fast: ["0,1,2,6", "0,1,3,7", "0,1,4,8", "0,1,5,9"],
        normal: [2, 3, 4, 5, 6, 7, 8, 9].map(k => `0,1,${k},${k + 8}`),
    } as const;
    for (const speed of CLOCK_TEST_SPEEDS) for (const mirrored of [false, true]) {
        const side = mirrored ? "mirrored" : "unmirrored";
        const entrance = (family: "different-items" | "same-item", backed: boolean) => frontEntranceClockCases(family)
            .find(it => it.speed.name === speed.name && it.mirrored === mirrored && it.backed === backed)!;
        const exit = (backed: boolean) => frontExitClockCases(backed).find(it => it.speed.name === speed.name && it.mirrored === mirrored)!;

        test(`entrance ${speed.name} ${side}, different items, moving: every lane phase's hand is the recorded set`, async () => {
            expect(sorted(firstHandPatterns(await frontClockConfig(entrance("different-items", false))))).toEqual([...MOVING_FIRST_HANDS[speed.name]].sort());
        });
        test(`entrance ${speed.name} ${side}, different items, backed up: the saturated hand`, async () => {
            expect(sorted(firstHandPatterns(await frontClockConfig(entrance("different-items", true))))).toEqual([BACKED_FIRST_HAND[speed.name]]);
        });
        test(`entrance ${speed.name} ${side}, the same item on both lanes: four consecutive grabs, moving or backed up`, async () => {
            for (const backed of [false, true]) {
                expect(sorted(firstHandPatterns(await frontClockConfig(entrance("same-item", backed)))), `backed=${backed}`).toEqual(["0,1,2,3"]);
            }
        });
        test(`exit ${speed.name} ${side}, different items: the backed-up hand`, async () => {
            expect(sorted(firstHandPatterns(await frontClockConfig(exit(true))))).toEqual([BACKED_FIRST_HAND[speed.name]]);
        });
        test(`exit ${speed.name} ${side}, the same item on both lanes: the other lane fills the fourth grab`, async () => {
            const config = await frontClockConfig(exit(true));
            for (const lane of config.belts.find(belt => belt.id === 2)!.lanes) lane.ingredient = "accumulator";
            expect(sorted(firstHandPatterns(config))).toEqual(["0,1,2,3"]);
        });
        test(`exit ${speed.name} ${side}, a moving config: the moving entrance's lane phases`, async () => {
            expect(sorted(firstHandPatterns(await frontClockConfig(exit(false))))).toEqual([...MOVING_FIRST_HANDS[speed.name]].sort());
        });
    }
});

describe("over-the-hood family: the core's first hand against the game's recorded first hands", () => {
    const recorded = readFixtureFigures<{ offsets: number[] }>(GameFixturePaths.OVER_THE_HOOD_UNDERGROUND_EXIT, "expectations.json");
    const cases = (["different-items", "same-item"] as const).flatMap(family => overHoodClockCases(family));
    const caseNamed = (name: string) => cases.find(variant => variant.name === name)!;
    const figureOf = (variant: OverHoodClockCase) =>
        `${variant.speed.name}-compact-${variant.mirrored ? "mirrored" : "unmirrored"}-${variant.backed ? "backed" : "moving"}-${variant.family === "same-item" ? "same-item" : "original"}`;

    test.each(cases.map(variant => variant.name))("%s", name => {
        const variant = caseNamed(name);
        const simulated = [...firstHandPatterns(overHoodClockConfig(variant))];
        const recordedHand = recorded[figureOf(variant)].offsets.join(",");
        if (variant.backed) expect(simulated).toEqual([recordedHand]);
        else expect(simulated, "a first hand the game recorded").toContain(recordedHand);
    });

    test("turbo: moving different items take 0,1,k,k+d over the lane phases (k 2 or 3, d 2, 5 to 6 ticks)", () => {
        for (const mirrored of [false, true]) {
            const hands = [...firstHandPatterns(overHoodClockConfig(caseNamed(`over-hood-turbo-${mirrored ? "mirrored" : "unmirrored"}-moving-different-items`)))]
                .map(pattern => pattern.split(",").map(Number));
            for (const [first, second, k, last] of hands) {
                expect([first, second]).toEqual([0, 1]);
                expect([2, 3]).toContain(k);
                expect(last - k).toBe(2);
                expect(last + 1).toBeGreaterThanOrEqual(5);
                expect(last + 1).toBeLessThanOrEqual(6);
            }
            expect(new Set(hands.map(hand => hand[2]))).toEqual(new Set([2, 3]));
        }
    });

    test("the same item on both lanes takes 0,1,2,3 at every tier, mirroring and supply", () => {
        for (const variant of cases.filter(it => it.family === "same-item")) {
            expect([...firstHandPatterns(overHoodClockConfig(variant))], variant.name).toEqual(["0,1,2,3"]);
        }
    });
});
