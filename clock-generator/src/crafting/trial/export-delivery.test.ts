import { beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import type { Config } from "../../config/schema";
import { createEntityRegistryFromConfig } from "../sequence/config-registry";
import { itemRef } from "../../data/item-ref";
import { exportShortfallOfBins, exportShortfallsOfWindowCycle, exportShortfallsOfRun, exportedProductsOf, type ExportedProduct } from "./export-delivery";
import { OpenRange } from "../../data-types";
import { buildAsBuiltConfig, exportShortfallsOfStock } from "./trial-core";
import { clockFromWindows } from "../plan/unclocked-run";
import { runBuild } from "../plan/unclocked-run-build";
import { generateClockForConfig } from "../generate/generate-clock";
import { type SerializableClockWindows } from "../clock/clock";
import { quiet } from "../generate-blueprint-test-helpers";
import { withSecondStickBelt } from "../../../tests/configs/sticks-and-rails";

// Gears are the target; a second machine makes copper cable, which two inserters put on belt 2, an export belt of two
// lanes of cable that consumers outside the config take 3 a second each from
const SMALL_BUILD = JSON.stringify({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 4, copies: 1 },
    machines: [
        { id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: "assembling-machine-3" },
        { id: 2, recipe: { name: "copper-cable", quality: 'normal' as const }, productivity: 0, crafting_speed: 2, prototype: "electromagnetic-plant" },
    ],
    belts: [
        { id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }, { ingredient: { name: "copper-plate", quality: "normal" }, stack_size: 4, lane_end: { kind: "infinite" } }] },
        { id: 2, type: "turbo-transport-belt", strategy: "export", lanes: [
            { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4, consumption_per_second: 3 },
            { ingredient: { name: "copper-cable", quality: "normal" }, stack_size: 4, consumption_per_second: 3 },
        ] },
        { id: 3, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: 4 }] },
    ],
    inserters: [
        { id: 1, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 1 }, stack_size: 16, filters: [{ name: "iron-plate", quality: "normal" }] },
        { id: 2, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 3 }, stack_size: 16, filters: [{ name: "iron-gear-wheel", quality: "normal" }] },
        { id: 3, source: { type: "belt", id: 1 }, sink: { type: "machine", id: 2 }, stack_size: 16, filters: [{ name: "copper-plate", quality: "normal" }] },
        { id: 4, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] },
        { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 2 }, stack_size: 16, filters: [{ name: "copper-cable", quality: "normal" }] },
    ],
    chests: [],
});

const ranges = (pairs: [number, number][]) => pairs.map(([start, end]) => ({ start, end }));

const item = (name: string) => ({ name, quality: "normal" });
const at = (type: string, id: number) => ({ type, id });
const stick = item("iron-stick");
type Lane = { rate?: number; of?: string } | null;
const laneOf = (lane: Lane) => lane === null ? { ingredient: null, stack_size: 4 }
    : { ingredient: item(lane.of ?? "iron-stick"), stack_size: 4, ...(lane.rate !== undefined ? { consumption_per_second: lane.rate } : { lane_end: { kind: "infinite" } }) };
const beltOf = (id: number, lanes: Lane[]) => ({ id, type: "turbo-transport-belt", ...(lanes.some(lane => lane?.rate !== undefined) && { strategy: "export" }), lanes: lanes.map(laneOf) });

/**
 * Gears are the setpoint. Machine 2 makes iron sticks, which inserter 4 drops onto belt 2 and inserter 5 onto belt 3.
 * Machine 3 makes rails from sticks. Belt 4 comes after a splitter that belt 3 feeds. `arms` are added inserters.
 */
const productBuild = (belt_2: Lane[], belt_3: Lane[] | null, arms: object[] = [], belt_1: Lane[] = [{ of: "iron-gear-wheel" }, null]) => JSON.stringify({
    setpoint: { item: item("iron-gear-wheel"), items_per_second: 2, copies: 1 },
    machines: [
        { id: 1, recipe: item("iron-gear-wheel"), productivity: 0, crafting_speed: 1.25, prototype: "assembling-machine-3" },
        { id: 2, recipe: item("iron-stick"), productivity: 0, crafting_speed: 1.25, prototype: "assembling-machine-3" },
        { id: 3, recipe: item("rail"), productivity: 0, crafting_speed: 1.25, prototype: "assembling-machine-3" },
    ],
    belts: [beltOf(1, belt_1), beltOf(2, belt_2), ...(belt_3 === null ? [] : [beltOf(3, belt_3)]), beltOf(4, [{}, null])],
    chests: [{ id: 1, type: "infinity-chest", item_filter: [item("iron-plate"), item("stone"), item("steel-plate")].map(it => ({ item_name: it, request_count: 200 })) }],
    inserters: [
        { id: 1, source: at("chest", 1), sink: at("machine", 1), stack_size: 16, filters: [item("iron-plate")] },
        { id: 2, source: at("machine", 1), sink: at("belt", 1), stack_size: 16, filters: [item("iron-gear-wheel")] },
        { id: 3, source: at("chest", 1), sink: at("machine", 2), stack_size: 16, filters: [item("iron-plate")] },
        { id: 4, source: at("machine", 2), sink: at("belt", 2), stack_size: 16, filters: [stick] },
        ...(belt_3 === null ? [] : [{ id: 5, source: at("machine", 2), sink: at("belt", 3), stack_size: 16, filters: [stick] }]),
        ...arms,
    ],
});
/** Inserter 6 takes sticks off belt 2 into the rail machine */
const taker = { id: 6, source: at("belt", 2), sink: at("machine", 3), stack_size: 16, filters: [stick] };

describe("what a product that leaves on belts receives", () => {
    const productsOf = async (raw: string) => {
        const config = await parseConfig(raw);
        return exportedProductsOf(config, createEntityRegistryFromConfig(config));
    };
    // 60 ticks: a second
    const inOnePeriod = (products: ExportedProduct[], moved: Record<string, number>) =>
        exportShortfallsOfWindowCycle(products, id => moved[id] ?? 0, 60, 1);

    it("sums the lanes of the product on one belt, in either order, as one entry", async () => {
        for (const lanes of [[{ rate: 1 }, null], [{ rate: 1 }, { rate: 6 }], [{ rate: 6 }, { rate: 1 }]] as Lane[][]) {
            const rate = lanes.reduce((sum, lane) => sum + (lane?.rate ?? 0), 0);
            const products = await productsOf(productBuild(lanes, null));
            expect(products).toMatchObject([{ item: stick, items_per_second: rate, belt_numbers: [2], filler_numbers: [4], taker_numbers: [] }]);
            expect(inOnePeriod(products, { "inserter:4": rate - 2 })).toMatchObject([{ belt_id: 2, expected_per_second: rate, delivered_per_second: rate - 2 }]);
            expect(inOnePeriod(products, { "inserter:4": rate })).toEqual([]);
            expect(inOnePeriod(products, { "inserter:4": rate + 5 })).toEqual([]);
        }
    });

    it("sums a rate of 10/3 on each of two lanes exactly", async () => {
        const [product] = await productsOf(productBuild([{ rate: 10 / 3 }, { rate: 10 / 3 }], null));
        expect(product.items_per_second).toBe(20 / 3);
    });

    it("holds a product that leaves on two belts to the sum, however the belts share it", async () => {
        const products = await productsOf(productBuild([{ rate: 3 }, { rate: 3 }], [{ rate: 2 }, null]));
        expect(products).toHaveLength(1);
        expect(products[0]).toMatchObject({ items_per_second: 8, belt_numbers: [2, 3], filler_numbers: [4, 5], taker_numbers: [] });
        // as planned, all on one belt, none on the other, and one item short of the 8 with the tolerance of one item
        expect(inOnePeriod(products, { "inserter:4": 6, "inserter:5": 2 })).toEqual([]);
        expect(inOnePeriod(products, { "inserter:4": 8 })).toEqual([]);
        expect(inOnePeriod(products, { "inserter:5": 8 })).toEqual([]);
        expect(inOnePeriod(products, { "inserter:4": 4, "inserter:5": 1.5 })).toMatchObject([{ belt_id: 2, belt_ids: [2, 3], expected_per_second: 8, delivered_per_second: 5.5, inserter_ids: [4, 5] }]);
    });

    it("takes off what the build takes back, also where one inserter carries two items", async () => {
        for (const arm of [taker, { ...taker, filters: [stick, item("stone")] }]) {
            const products = await productsOf(productBuild([{ rate: 3 }, { rate: 3 }], null, [arm]));
            expect(products).toMatchObject([{ items_per_second: 6, filler_numbers: [4], taker_numbers: [6] }]);
            // 6 net: 10 dropped and 4 taken back
            expect(inOnePeriod(products, { "inserter:4": 10, "inserter:6": 4 })).toEqual([]);
            // the 6 dropped, of which 3 are taken back
            expect(inOnePeriod(products, { "inserter:4": 6, "inserter:6": 3 })).toMatchObject([{ belt_id: 2, expected_per_second: 6, delivered_per_second: 3, inserter_ids: [4], taker_ids: [6] }]);
        }
    });

    it("takes off what the build takes from a belt that a splitter feeds from an output belt", async () => {
        const through = { id: 7, source: { ...at("belt", 4), splitter_feeds: [{ inserter: 5, belt: 3, lane: 1, item: stick }] }, sink: at("machine", 3), stack_size: 16, filters: [stick] };
        const products = await productsOf(productBuild([{ rate: 3 }, { rate: 3 }], [{ rate: 2 }, null], [through]));
        expect(products).toMatchObject([{ belt_numbers: [2, 3], filler_numbers: [4, 5], taker_numbers: [7] }]);
        expect(inOnePeriod(products, { "inserter:4": 6, "inserter:5": 4, "inserter:7": 2 })).toEqual([]);
        expect(inOnePeriod(products, { "inserter:4": 6, "inserter:5": 2, "inserter:7": 2 })).toHaveLength(1);
    });

    it("counts nothing that the build moves from one output belt of the product to another", async () => {
        // an inserter cannot go from belt to belt: inserter 8 takes sticks off belt 3 into chest 2, inserter 9 drops them onto belt 2
        const raw = JSON.parse(productBuild([{ rate: 3 }, { rate: 3 }], [{ rate: 2 }, null], [
            { id: 8, source: at("belt", 3), sink: at("chest", 2), stack_size: 16, filters: [stick] },
            { id: 9, source: at("chest", 2), sink: at("belt", 2), stack_size: 16, filters: [stick] }])) as { chests: object[] };
        const products = await productsOf(JSON.stringify({ ...raw, chests: [...raw.chests, { id: 2, type: "buffer-chest", storage_size: 16, item_filter: stick }] }));
        expect(products).toMatchObject([{ filler_numbers: [4, 5, 9], taker_numbers: [8] }]);
        expect(inOnePeriod(products, { "inserter:4": 6, "inserter:5": 2, "inserter:8": 16, "inserter:9": 16 })).toEqual([]);
        expect(inOnePeriod(products, { "inserter:4": 4, "inserter:5": 2, "inserter:8": 16, "inserter:9": 16 })).toHaveLength(1);
    });

    it("judges no product without a rate, and no rate on a lane of the setpoint's item", async () => {
        expect(await productsOf(productBuild([{}, null], null))).toEqual([]);
        expect(await productsOf(productBuild([{}, null], null, [], [{ of: "iron-gear-wheel", rate: 2 }, null]))).toEqual([]);
    });

    it("leaves out a rated belt that nothing in the build fills", async () => {
        // belt 3 states a rate and has no filler: the sticks leave on belt 2 alone
        const raw = JSON.parse(productBuild([{ rate: 3 }, null], [{ rate: 2 }, null])) as { inserters: { id: number }[] };
        const products = await productsOf(JSON.stringify({ ...raw, inserters: raw.inserters.filter(it => it.id !== 5) }));
        expect(products).toMatchObject([{ items_per_second: 3, belt_numbers: [2], filler_numbers: [4] }]);
    });

    it("holds sticks that leave on a belt that the build takes from, where its lane states an infinite end, and on a belt of their own", async () => {
        const products = await productsOf(JSON.stringify(withSecondStickBelt()));
        expect(products).toMatchObject([{ item: stick, items_per_second: 2, belt_numbers: [1, 2], filler_numbers: [2, 6], taker_numbers: [3] }]);
        // over 480 ticks: 24 dropped onto belt 1, of which 8 are taken back, and none onto belt 2, 2 a second
        expect(exportShortfallsOfWindowCycle(products, id => ({ "inserter:2": 24, "inserter:3": 8 } as Record<string, number>)[id] ?? 0, 480, 1)).toEqual([]);
    });

    describe("over bins from what the hands held", () => {
        // a drop is a fall of what a hand holds, a pickup a rise; 3 bins of 60 ticks from tick 60
        type Move = [tick: number, items: number];
        const filled = (moves: Move[], kind: "drop" | "pickup") => {
            const series = new Array<number>(240).fill(0);
            for (const [tick, items] of moves) {
                if (kind === "drop") series.fill(items, tick - 8, tick);
                else series.fill(items, tick, tick + 8);
            }
            return series;
        };
        const judged = (products: ExportedProduct[], held: Record<string, number[]>, proven: boolean) =>
            exportShortfallsOfRun(products, new Map(Object.entries(held)), { first_tick: 60, bin_ticks: 60, ticks: 240, count: 3, proven });

        it("holds two belts to their sum where one of them is empty in a bin, sampled and proven", async () => {
            const products = await productsOf(productBuild([{ rate: 3 }, { rate: 3 }], [{ rate: 2 }, null]));
            // 8 a bin: all of it on belt 2 in the first bin, on belt 3 in the others
            const belt_2 = filled([[100, 8]], "drop"), belt_3 = filled([[160, 8], [220, 8]], "drop");
            for (const proven of [false, true]) {
                expect(judged(products, { "inserter:4": belt_2, "inserter:5": belt_3 }, proven)).toEqual([]);
            }
            // one item short over the repeat: a sampled run may be, a proven one may not
            const short = filled([[160, 8], [220, 7]], "drop");
            expect(judged(products, { "inserter:4": belt_2, "inserter:5": short }, false)).toEqual([]);
            expect(judged(products, { "inserter:4": belt_2, "inserter:5": short }, true)).toMatchObject([{ belt_id: 2, belt_ids: [2, 3], delivered_per_second: 23 / 3 }]);
        });

        it("takes off what a taker picks up, also on the first and on the last tick", async () => {
            const products = await productsOf(productBuild([{ rate: 3 }, { rate: 3 }], null, [taker]));
            // 10 dropped a bin
            const dropped = filled([[100, 10], [160, 10], [220, 10]], "drop");
            for (const picked of [[[90, 4], [150, 4], [210, 4]], [[60, 4], [150, 4], [239, 4]]] as Move[][]) {
                const rises = filled(picked, "pickup");
                expect(judged(products, { "inserter:4": dropped, "inserter:6": rises }, true)).toEqual([]);
            }
            const more = filled([[60, 4], [150, 5], [239, 4]], "pickup");
            expect(judged(products, { "inserter:4": dropped, "inserter:6": more }, true)).toMatchObject([{ taker_ids: [6], delivered_per_second: 17 / 3 }]);
            // the drops are exactly 6 a bin, of which the taker takes 4 back
            expect(judged(products, { "inserter:4": filled([[100, 6], [160, 6], [220, 6]], "drop"), "inserter:6": filled([[90, 4], [150, 4], [210, 4]], "pickup") }, true)).toHaveLength(1);
        });

        it("holds sticks that leave on a belt that the build takes from, where its lane states an infinite end, over a proven repeat", async () => {
            const products = await productsOf(JSON.stringify(withSecondStickBelt()));
            // 3 bins of 60 ticks: 3 dropped onto belt 1 and 1 taken back in each, 2 a second; none onto belt 2
            const dropped = filled([[100, 3], [160, 3], [220, 3]], "drop"), taken = filled([[90, 1], [150, 1], [210, 1]], "pickup");
            expect(judged(products, { "inserter:2": dropped, "inserter:3": taken, "inserter:6": new Array<number>(240).fill(0) }, true)).toEqual([]);
        });

        it("counts a drop and a pickup on tick 0 of a repeat that begins there, from what the hands held on its last tick", async () => {
            const products = await productsOf(productBuild([{ rate: 3 }, { rate: 3 }], null, [taker]));
            // a repeat of 3 bins of 60 ticks from tick 0: 8 dropped and 2 picked up at the start of each bin, 6 a bin in all
            const hand = (inserter_id: string, held: number[]) => ({ inserter_id, held, held_item: held.map(items => items > 0 ? itemRef("iron-stick") : null), status: [], factorio_state: [] });
            const stock = (picked: number) => {
                const dropping = new Array<number>(180).fill(0), picking = new Array<number>(180).fill(0);
                for (const start of [0, 60, 120]) {
                    // the drop empties the hand on the bin's first tick; the pickup fills it there
                    dropping.fill(8, (start + 172) % 180, (start + 172) % 180 + 8);
                    picking.fill(start === 0 ? picked : 2, start, start + 4);
                }
                return { ticks: 180, machines: [], inserters: [hand("inserter:4", dropping), hand("inserter:6", picking)] };
            };
            // the last tick comes first, so tick 0 of the repeat is tick 1 of the series (as the long run judges it)
            const bins = { first_tick: 1, bin_ticks: 60, ticks: 181, count: 3, proven: true };
            expect(exportShortfallsOfStock(products, stock(2), bins, true)).toEqual([]);
            expect(exportShortfallsOfStock(products, stock(3), bins, true)).toMatchObject([{ taker_ids: [6], delivered_per_second: 17 / 3 }]);
        });
    });
});

describe("what a belt with a consumption rate receives", () => {
    let config: Config;

    beforeAll(async () => {
        config = await parseConfig(SMALL_BUILD);
    });

    const productsOf = (build: Config) => exportedProductsOf(build, createEntityRegistryFromConfig(build));

    describe("exportedProductsOf", () => {
        it("takes the two lanes of cable on belt 2 as one demand of 6 a second, filled by inserters 4 and 5", () => {
            const exported = productsOf(config);
            expect(exported).toHaveLength(1);
            expect(exported[0]).toMatchObject({ belt_numbers: [2], item: { name: "copper-cable", quality: "normal" }, items_per_second: 6, filler_numbers: [4, 5], hand: 16 });
        });

        it("leaves out the setpoint's item, and no other item", () => {
            const exportedBeside = (target: string) => productsOf({ ...config, setpoint: { ...config.setpoint, item: itemRef(target) } });
            expect(exportedBeside("copper-cable")).toEqual([]);
            expect(exportedBeside("iron-gear-wheel")).toMatchObject([{ belt_numbers: [2], items_per_second: 6, filler_numbers: [4, 5] }]);
        });
    });

    describe("in one period", () => {
        const exported = () => productsOf(config);

        it("is short when both inserters together move less than both lanes take, though more than one lane takes", () => {
            // 6 a second over 1920 ticks is 192 items; 128 are 4 a second, which is above one lane's 3
            const short = exportShortfallsOfWindowCycle(exported(), (id) => (id === "inserter:4" || id === "inserter:5" ? 64 : 0), 1920, 1);
            expect(short).toEqual([{ belt_id: 2, item: { name: "copper-cable", quality: "normal" }, item_label: "copper cable", expected_per_second: 6, delivered_per_second: 4, inserter_ids: [4, 5] }]);
        });

        it("is not short when the lanes get their rate, or more", () => {
            expect(exportShortfallsOfWindowCycle(exported(), () => 96, 1920, 1)).toEqual([]);
            expect(exportShortfallsOfWindowCycle(exported(), () => 200, 1920, 1)).toEqual([]);
        });
    });

    describe("over the judged part of a long run", () => {
        // a hand of 16 is held for 8 ticks and dropped at the end of them, every `every` ticks from tick 2
        const held = (every: number, skipped_from = Infinity, skipped_to = Infinity) => Array.from({ length: 4800 }, (_, t) =>
            (t >= 2 && (t - 2) % every < 8 && !(t >= skipped_from && t < skipped_to) ? 16 : 0));
        // 20 bins of 160 ticks from tick 1600; the lanes take 6 a second together: 16 items a bin
        const run = (inserter_4: number[], inserter_5: number[], proven: boolean) => exportShortfallsOfRun(
            productsOf(config),
            new Map([["inserter:4", inserter_4], ["inserter:5", inserter_5]]),
            { first_tick: 1600, bin_ticks: 160, ticks: 4800, count: 20, proven });
        const none = new Array<number>(4800).fill(0);

        it("is short when a bin lacks more than the hand holds of an item that stacks low, though less than the inserter's stack size", () => {
            const lane = { ingredient: itemRef("barrel"), stack_size: 4 as const };
            const [exported] = productsOf({ ...config,
                chests: [{ type: "infinity-chest", id: 9, item_filter: [{ item_name: itemRef("barrel"), request_count: 100 }] }],
                belts: config.belts.map(belt => belt.id === 2 ? { ...belt, lanes: [{ ...lane, consumption_per_second: 4.5 }, lane] } : belt),
                inserters: [...config.inserters.filter(it => it.id! < 4), { ...config.inserters[3], source: { type: "chest", id: 9 }, prototype: "stack-inserter", filters: [itemRef("barrel")] }],
            } as Config);
            // the lane takes 12 a bin and gets three hands of 8 in every second one
            const in_hand = Array.from({ length: 4800 }, (_, t) => (t % 320 < 60 && t % 20 >= 10 ? 8 : 0));
            const short = exportShortfallsOfRun([exported], new Map([["inserter:4", in_hand]]), { first_tick: 1600, bin_ticks: 160, ticks: 4800, count: 20, proven: true });
            expect(short).toMatchObject([{ belt_id: 2, item_label: "barrel", inserter_ids: [4] }]);
        });

        it("is not short when each bin gets its 16", () => {
            expect(run(held(160), none, true)).toEqual([]);
            expect(run(held(160), held(160), true)).toEqual([]);
        });

        it("is short when the inserters deliver every other bin only: a bin may be a hand short, the run may not", () => {
            // 8 items a bin over the run is 3 a second of the 6
            const short = run(held(320), none, false);
            expect(short).toHaveLength(1);
            expect(short[0].delivered_per_second).toBeCloseTo(3, 5);
        });

        it("counts a cycle that repeats for ever to the item", () => {
            // one hand short over the whole run: within a hand for a sampled run, not for a proven cycle
            const one_hand_short = held(160, 3000, 3100);
            expect(run(one_hand_short, none, false)).toEqual([]);
            expect(run(one_hand_short, none, true)).toHaveLength(1);
        });
    });

    describe("over a proven repeat that two inserters fill the belt in", () => {
        // three bins of 160 ticks from tick 160, in each of which the lanes take 16
        type Drop = [tick: number, items: number];
        const held = (drops: Drop[]) => {
            const series = new Array<number>(640).fill(0);
            for (const [tick, items] of drops) series.fill(items, tick - 8, tick);
            return series;
        };
        const shortfalls = (inserter_4: Drop[], inserter_5: Drop[], proven = true) => exportShortfallsOfRun(
            productsOf(config),
            new Map([["inserter:4", held(inserter_4)], ["inserter:5", held(inserter_5)]]),
            { first_tick: 160, bin_ticks: 160, ticks: 640, count: 3, proven });
        const eights: Drop[] = [[200, 8], [360, 8], [520, 8]];

        it("is short by one item, which a run that is not proven to repeat may be", () => {
            const one_less: Drop[] = [[200, 8], [360, 7], [520, 8]];
            // 47 of the 48 items in 8 seconds
            expect(shortfalls(eights, one_less)).toMatchObject([{ belt_id: 2, expected_per_second: 6, delivered_per_second: 47 / 8 }]);
            expect(shortfalls(eights, one_less, false)).toEqual([]);
        });

        it("is not short when it gets what is taken, also where a later bin makes good the hand that one lacks", () => {
            expect(shortfalls(eights, eights)).toEqual([]);
            expect(shortfalls([[200, 16], [520, 16]], [[540, 16]])).toEqual([]);
        });

        it("counts a drop on the first and on the last tick of the repeat", () => {
            expect(shortfalls([[160, 8], [360, 8], [520, 8]], eights)).toEqual([]);
            expect(shortfalls(eights, [[200, 8], [360, 8], [639, 8]])).toEqual([]);
        });

        it("is not short by the rounding of a rate that is no whole number of items", () => {
            // 16/7 a second is 16 items in 420 ticks. 25/11 a second is 25 in 660, and its product comes out just over 25.
            const [exported] = productsOf(config);
            expect(exportShortfallOfBins({ ...exported, items_per_second: 16 / 7 }, [6, 5, 5], 140, true)).toBeNull();
            expect(exportShortfallOfBins({ ...exported, items_per_second: 25 / 11 }, [13, 12], 330, true)).toBeNull();
        });
    });

    describe("in the bins a build ends in after a loss", () => {
        const exported = () => productsOf(config)[0];

        it("bins of a cycle: a hand short in one bin is a shortfall of the cycle only when it repeats for ever", () => {
            expect(exportShortfallOfBins(exported(), [16, 16, 0, 16], 160, false)).toBeNull();
            expect(exportShortfallOfBins(exported(), [16, 16, 0, 16], 160, true)).not.toBeNull();
        });
    });

    describe("the clock check", () => {
        // the windows the generator makes for this build with observed windows (window cycle 1920); inserters 4 and 5 are the exports
        const derived: SerializableClockWindows = {
    "inserter:1": ranges([[1, 17], [40, 55], [241, 257], [280, 295], [481, 497], [520, 535], [721, 737], [760, 775], [961, 977], [1000, 1015], [1201, 1217], [1240, 1255], [1441, 1457], [1480, 1495], [1681, 1697], [1720, 1735]]),
    "inserter:2": ranges([[1, 13], [241, 253], [481, 493], [721, 733], [961, 973], [1201, 1213], [1441, 1453], [1681, 1693]]),
    "inserter:3": ranges([[157, 172], [397, 412], [637, 652], [877, 892], [1117, 1132], [1357, 1372], [1597, 1612], [1837, 1852]]),
    "inserter:4": ranges([[0, 168], [186, 393], [411, 618], [636, 843], [861, 1068], [1086, 1293], [1311, 1518], [1536, 1743], [1761, 1919]]),
    "inserter:5": ranges([[0, 78], [96, 333], [351, 588], [621, 858], [876, 1113], [1131, 1368], [1386, 1623], [1641, 1878], [1896, 1919]]),
        };

        it("holds the clock whose export windows give both lanes their 3 a second", () => {
            const result = clockFromWindows(config, derived, 1920, quiet);
            expect(result.stability_check.as_built).toMatchObject({ holds: true });
            expect(result.stability_check.as_built?.export_shortfalls).toBeUndefined();
        });

        it("does not hold the clock whose export windows stop after four of nine, and says what the belt got", () => {
            const thinned = { ...derived, "inserter:4": derived["inserter:4"].slice(0, 4), "inserter:5": derived["inserter:5"].slice(0, 4) };
            const result = clockFromWindows(config, thinned, 1920, quiet);
            const as_built = result.stability_check.as_built!;
            // the gears are all there: the cable machine makes more than it is asked for
            expect(as_built.actual_output_items).toBe(result.stability_check.expected_output_items);
            expect(as_built.holds).toBe(false);
            expect(as_built.export_shortfalls).toEqual([expect.objectContaining({ belt_id: 2, item: { name: "copper-cable", quality: "normal" }, expected_per_second: 6, inserter_ids: [4, 5] })]);
            expect(as_built.export_shortfalls![0].delivered_per_second).toBeCloseTo(4, 1);
        });

        it("does not hold a plan whose exports come up short in the period it measures", () => {
            const result = generateClockForConfig(config, { logger: quiet });
            expect(result.stability_check.holds).toBe(false);
            expect(result.stability_check.export_shortfalls).toEqual([expect.objectContaining({ belt_id: 2, expected_per_second: 6, delivered_per_second: 4 })]);
        });

        it("keeps export shortfall judgements identical when record_histories is false", () => {
            const asWindows = (raw: SerializableClockWindows) =>
                new Map(Object.entries(raw).map(([id, list]) => [id, list.map(range => OpenRange.from(range.start, range.end))]));
            const thinned = { ...derived, "inserter:4": derived["inserter:4"].slice(0, 4), "inserter:5": derived["inserter:5"].slice(0, 4) };
            for (const windows of [derived, thinned]) {
                const built = buildAsBuiltConfig(config, asWindows(windows), 1920);
                const base = { logger: quiet, cold_start: true, window_cycle_ticks: 1920, warmup_window_cycles: 5, factorio_states: false };
                const with_histories = runBuild(built, { ...base, record_histories: true });
                const without_histories = runBuild(built, { ...base, record_histories: false });
                expect(without_histories.stability_check).toEqual(with_histories.stability_check);

                const combined_on = runBuild(built, { ...base, simulate_window_cycles: 2, first_cycle_stability: true, record_histories: true });
                const combined_off = runBuild(built, { ...base, simulate_window_cycles: 2, first_cycle_stability: true, record_histories: false });
                expect(combined_off.first_cycle_stability).toEqual(combined_on.first_cycle_stability);
            }
        });
    });
});
