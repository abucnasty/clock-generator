import { OpenRange } from "../../data-types";
import { timeStudyWindowsClock } from "./time-study-windows";
import { rebuildWindowBlueprints } from "../plan/unclocked-run";
import { itemRef, sameItem } from "../../data/item-ref";
import { describe, it, expect } from "vitest";
import { generateClockForConfig } from "../generate/generate-clock";
import { parseConfig } from "../../config/loader";
import { quiet } from "../generate-blueprint-test-helpers";

const lane = (name: string, infinite: boolean) => ({ ingredient: name ? itemRef(name) : null, stack_size: 4, ...(infinite ? { lane_end: { kind: "infinite" } } : {}) });
const inserter = (id: number, source: object, sink: object, extra: object = {}) => ({ id, source, sink, stack_size: 16, ...extra });

/**
 * One biochamber on jellynut-processing, whose jelly is the setpoint. Inserter 4 takes the jellynut seed (a by-product no
 * machine of the build uses) out to a belt of its own: the plan leaves it out, and it runs on its own clock.
 */
const build = (seed_inserter_extra: object = {}) => JSON.stringify({
    setpoint: { item: { name: "jelly", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [{ id: 1, recipe: { name: "jellynut-processing", quality: 'normal' as const }, prototype: "biochamber", crafting_speed: 2, productivity: 0 }],
    belts: [
        { id: 1, type: "turbo-transport-belt", lanes: [lane("jellynut", true), lane("jellynut", true)] },
        { id: 2, type: "turbo-transport-belt", lanes: [lane("nutrients", true), lane("nutrients", true)] },
        { id: 3, type: "turbo-transport-belt", lanes: [lane("jelly", false), lane("jelly", false)] },
        { id: 4, type: "turbo-transport-belt", lanes: [lane("jellynut-seed", false), lane("jellynut-seed", false)] },
    ],
    inserters: [
        inserter(1, { type: "belt", id: 1, near_lane: 1 }, { type: "machine", id: 1 }),
        inserter(2, { type: "belt", id: 2, near_lane: 1 }, { type: "machine", id: 1 }),
        inserter(3, { type: "machine", id: 1 }, { type: "belt", id: 3 }, { filters: [itemRef("jelly")] }),
        inserter(4, { type: "machine", id: 1 }, { type: "belt", id: 4 }, { filters: [itemRef("jellynut-seed")], ...seed_inserter_extra }),
    ],
    chests: [],
});

const generate = async (seed_inserter_extra?: object) =>
    generateClockForConfig(await parseConfig(build(seed_inserter_extra)), { logger: quiet });

// An inserter taking a by-product out of the machine that makes the setpoint's item is no part of the plan; the input inserters'
// windows must not ask the plan for its transfers
describe("an inserter taking a by-product off the setpoint's machine", () => {
    it("generates, with the seed inserter on a by-product clock and out of the transfer plan", async () => {
        const result = await generate();
        const clock = result.unplanned_inserter_clocks?.["inserter:4"];
        expect(clock?.kind).toBe("by-product");
        expect(result.simulation_duration.ticks % clock!.modulus).toBe(0);
        expect(clock!.window.end).toBeLessThan(clock!.modulus);
        expect(result.serializable_transfer_plan.entities.some(entity => entity.item_transfers.some(it => sameItem(it.item_name, itemRef("jellynut-seed"))))).toBe(false);
        // a stable selection: the seed inserter's clock ran in the simulation without stalling the machine
        expect(result.stability_check.as_built?.holds ?? result.stability_check.holds).toBe(true);
    });

    it("generates when the config leaves the seed inserter always enabled, and gives it no clock", async () => {
        const result = await generate({ overrides: { enable_control: { mode: "ALWAYS" } } });
        expect(result.unplanned_inserter_clocks?.["inserter:4"]).toBeUndefined();
        expect(Object.keys(result.clock_windows)).not.toContain("inserter:4");
    });
});

it("rebuilds observed windows when the main clock supplies the by-product inserter's windows", async () => {
    const machine = { type: "machine", id: 1 };
    const config = await parseConfig(JSON.stringify({
        setpoint: { item: itemRef("spoilage"), items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: "iron-bacteria", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 }],
        belts: ["jelly", "spoilage", "iron-bacteria"].map((name, index) => ({
            id: index + 1, type: "turbo-transport-belt", lanes: [lane(name, index === 0), lane(name, index === 0)],
        })),
        inserters: [
            inserter(1, { type: "belt", id: 1, near_lane: 1 }, machine),
            inserter(2, machine, { type: "belt", id: 2 }, { filters: [itemRef("spoilage")] }),
            inserter(3, machine, { type: "belt", id: 3 }, { filters: [itemRef("iron-bacteria")], stack_size: 1 }),
        ],
        chests: [],
    }));
    const result = timeStudyWindowsClock(config, { logger: quiet }, "always");
    expect(result.derived_clock_windows).toMatchObject({ succeeded: true, kept_planned_windows: false });
    expect(result.unplanned_inserter_clocks?.["inserter:3"]).toMatchObject({ kind: "by-product", own_clock: false });
    const edited = new Map(Object.entries(result.clock_windows)
        .map(([id, ranges]) => [id, ranges.map(({ start, end }) => OpenRange.from(start, end))]));
    edited.delete("inserter:3");
    expect(rebuildWindowBlueprints(result, edited)?.blueprint).toEqual(result.blueprint);
});
