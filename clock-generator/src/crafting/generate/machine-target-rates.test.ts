import { twoRecyclers, type Recycler } from "../../../tests/configs/two-recyclers";
import { describe, expect, it } from "vitest";
import { loadConfigFromFile } from "../../config/loader";
import { computeMachineTargetRates } from "./machine-target-rates";
import { config_paths } from "../../config/config-paths";

// the exact-speed recycler cell of the ore voider benchmark (save F): 400 iron ore a second destroyed, a quarter of the
// 1600/3 crafts a second given back into its car, which two inserters empty back into the recycler
const FIXTURE = config_paths.IRON_ORE_VOIDER_400_EXACT_SPEED;

describe("the at-target rates of a machine that places its results itself", () => {
    it("are what its plan takes out of the container it places them into, against what it can make", async () => {
        const [recycler] = computeMachineTargetRates(await loadConfigFromFile(FIXTURE));
        expect(recycler.machine_id).toBe(1);
        // 1600/3 crafts a second at a quarter of an ore each
        expect(recycler.output_rate_per_second).toBeCloseTo(400 / 3, 9);
        // 540 crafts a second at crafting speed 16.875
        expect(recycler.crafting_share).toBeCloseTo(1600 / 3 / 540, 9);
    });

    const ratesOf = (recyclers: Recycler[], own_cars = false) => new Map(computeMachineTargetRates(twoRecyclers(recyclers, 4, own_cars))
        .map(({ machine_id, output_rate_per_second, crafting_share }) => [machine_id, { output_rate_per_second, crafting_share }]));

    it("are for two equal ones into one car what they are with a car each", () => {
        const equal: Recycler[] = [{ id: 1, crafting_speed: 0.5 }, { id: 2, crafting_speed: 0.5 }];
        const half = { output_rate_per_second: 1.5, crafting_share: 0.125 };
        expect(ratesOf(equal, true)).toEqual(new Map([[1, half], [2, half]]));
        expect(ratesOf(equal)).toEqual(new Map([[1, half], [2, half]]));
    });

    it("are for two unequal ones into one car each one's part of the plan, in either order", () => {
        // each is brought 2 circuits a second: 1.5 iron plates, and half as many again with 50% productivity
        const unequal: Recycler[] = [{ id: 1, crafting_speed: 1, productivity: 50 }, { id: 2, crafting_speed: 0.6 }];
        for (const recyclers of [unequal, [...unequal].reverse()]) {
            const rates = ratesOf(recyclers);
            expect(rates.get(1)!.output_rate_per_second).toBeCloseTo(2.25, 9);
            expect(rates.get(2)!.output_rate_per_second).toBeCloseTo(1.5, 9);
            // against the 36 and 14.4 plates a second they can make, the first with its productivity
            expect(rates.get(1)!.crafting_share).toBeCloseTo(2.25 / 36, 9);
            expect(rates.get(2)!.crafting_share).toBeCloseTo(1.5 / 14.4, 9);
        }
    });

    it("are for two recyclers whose feeding hands differ each one's part of the plan, in either order", () => {
        // 24 circuits a cycle of 360 ticks: 16 circuits in one hand of 16 and 8 in one of 8, so the cycle's hands are (16 + 8) / 4 a second
        const feeding_hands: Recycler[] = [{ id: 1, crafting_speed: 1, hand: 16 }, { id: 2, crafting_speed: 0.6, hand: 8 }];
        const forward = ratesOf(feeding_hands);
        const backward = ratesOf([...feeding_hands].reverse());
        expect(backward).toEqual(forward);
        expect(forward.get(1)!.output_rate_per_second).toBeCloseTo(2, 9);
        expect(forward.get(2)!.output_rate_per_second).toBeCloseTo(1, 9);
        expect(forward.get(1)!.output_rate_per_second + forward.get(2)!.output_rate_per_second).toBeCloseTo(3, 9);
    });
});
