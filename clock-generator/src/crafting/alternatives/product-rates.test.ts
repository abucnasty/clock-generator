import { describe, expect, it } from "vitest";
import { itemRef } from "../../data/item-ref";
import { ConfigSchema } from "../../config/schema";
import { product_rates, type ExportShortfall } from "../trial/export-delivery";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";
import { productsOfClock } from "./product-rates";
import { productsAfterLoss } from "./product-status";

const item = (name: string) => itemRef(name);
const gear = item("iron-gear-wheel"), stick = item("iron-stick");
const arm = (id: number, source: [string, number], sink: [string, number]) =>
    ({ id, source: { type: source[0], id: source[1] }, sink: { type: sink[0], id: sink[1] }, prototype: "stack-inserter", quality: "legendary", stack_size: 16 });

/** Gears (machine 1) and 8 sticks a second for all copies (machine 2), both onto belt 1, with copies of the build */
const config = (copies: number, sharing?: "per_copy", sticks = true) => ConfigSchema.parse({
    format: 2,
    setpoints: [{ item: gear, items_per_second: 2 * copies }, ...(sticks ? [{ item: stick, items_per_second: 4 * copies }] : [])], copies,
    machines: [1, 2].map(id => ({ id, recipe: id === 1 ? gear : stick, prototype: "assembling-machine-3", crafting_speed: 1.25, productivity: 0 })),
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: gear, stack_size: 4 }, { ingredient: stick, stack_size: 4, ...(sharing && { sharing }) }] }],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [{ item_name: item("iron-plate"), request_count: 200 }] }],
    inserters: [arm(1, ["chest", 1], ["machine", 1]), arm(2, ["machine", 1], ["belt", 1]), arm(3, ["chest", 1], ["machine", 2]), arm(4, ["machine", 2], ["belt", 1])],
});

const shortOf = (delivered_per_second: number): ExportShortfall =>
    ({ belt_id: 1, item: stick, item_label: "iron stick", expected_per_second: 4, delivered_per_second, inserter_ids: [4] });
/** A result whose long run measured `sticks` a second of one copy, short where `long_run_short`, and whose checks found `short` */
const resultOf = (sticks: number, short?: ExportShortfall, long_run_short = false) => ({
    stability_check: { as_built: { [product_rates]: [{ item: stick, delivered_per_second: sticks, ...(long_run_short && { short: true }) }], ...(short && { export_shortfalls: [short] }) } },
    serializable_transfer_history: { entities: [] }, simulation_duration: { ticks: 60 },
}) as unknown as BlueprintGenerationResult;
const first = { items_per_second: 2, ranking: { meets_target_rate: true, rate_off_target: 0 } };
const statusOf = (products: ReturnType<typeof productsOfClock>) => products?.map(({ item: { name }, made_per_second, status, not_checked }) => ({ name, made_per_second, status, not_checked }));

describe("the products of a listed clock", () => {
    it("are left out for a build of one product", () => {
        expect(productsOfClock(config(1, undefined, false), resultOf(4), first)).toBeUndefined();
    });

    it("hold at the stated rate, overproduce above it by more than the page shows, and underproduce where a check found one short", () => {
        expect(statusOf(productsOfClock(config(1), resultOf(4), first))).toEqual([
            { name: "iron-gear-wheel", made_per_second: 2, status: "holds", not_checked: undefined },
            { name: "iron-stick", made_per_second: 4, status: "holds", not_checked: undefined },
        ]);
        expect(statusOf(productsOfClock(config(1), resultOf(4.004), first))?.[1].status).toBe("holds");
        expect(statusOf(productsOfClock(config(1), resultOf(4.5), first))?.[1]).toMatchObject({ made_per_second: 4.5, status: "overproduces" });
        // at the rate of the long run, short where the first period or the long run found it so
        expect(statusOf(productsOfClock(config(1), resultOf(4, shortOf(3)), first))?.[1]).toMatchObject({ made_per_second: 4, status: "underproduces" });
        expect(statusOf(productsOfClock(config(1), resultOf(3, undefined, true), first))?.[1]).toMatchObject({ made_per_second: 3, status: "underproduces" });
    });

    it("are of all copies, and say where the copies share the output belt of a product", () => {
        expect(statusOf(productsOfClock(config(2), resultOf(4), { ...first, items_per_second: 4 }))).toEqual([
            { name: "iron-gear-wheel", made_per_second: 4, status: "holds", not_checked: undefined },
            { name: "iron-stick", made_per_second: 8, status: "holds", not_checked: "shared_output_belt" },
        ]);
        expect(statusOf(productsOfClock(config(2, "per_copy"), resultOf(4), { ...first, items_per_second: 4 }))?.[1].not_checked).toBeUndefined();
    });

    it("follow the loss of the last check of the selected clock", () => {
        const products = productsOfClock(config(2), resultOf(4), { ...first, items_per_second: 4 })!;
        // the sticks short: 3 of the 4 of a copy is three quarters of the 8 of both
        expect(statusOf(productsAfterLoss(products, { items_per_second: 4, export_shortfalls: [shortOf(3)] }))).toMatchObject([
            { name: "iron-gear-wheel", made_per_second: 4, status: "holds" }, { name: "iron-stick", made_per_second: 6, status: "underproduces" }]);
        // the output short
        expect(statusOf(productsAfterLoss(products, { items_per_second: 3.5 }))).toMatchObject([
            { name: "iron-gear-wheel", made_per_second: 3.5, status: "underproduces" }, { name: "iron-stick", made_per_second: 8, status: "holds" }]);
    });
});
