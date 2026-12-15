import { describe, expect, test } from "vitest";
import { askPartsOfConfig, handOf, type PartDrop, type PartHand, type PartStock } from "../core-part";
import { CHEST, configOfCell, firstDifference, GEOMETRY_CAPTURE, INSERTER, recordedHands, replayedHands, type Replayed, type ReplayHand } from "./belt-drop-kinds";
import { ALL_RUNS } from "../../game/mechanics/belt-drop-timing/cases";
import { loadRecording } from "../../game/mechanics/belt-drop-timing/recording";
import { sideDropKey, sideDropLookup, sideDrops, type SideDropCell } from "../../game/mechanics/belt-drop-timing/side-drops";
import { FactorioDataService } from "../../../src/data/factorio-data-service";
import { itemRef, type ItemRef } from "../../../src/data/item-ref";
import { fullResearchHandSize } from "../../../src/entities/inserter/metadata/inserter-spec";
import type { Config } from "../../../src/config";
import { createEntityRegistryFromConfig } from "../../../src/crafting/sequence/config-registry";
import { EntityId } from "../../../src/entities/entity-id";
import { assertIsInserter } from "../../../src/entities/entity";
import { handSizeFor } from "../../../src/entities/inserter/inserter";

/**
 * An inserter of every kind and quality that drops from the side onto an empty moving lane, on the four belt tiers at
 * belt stack sizes 1 to 4 (tests/game/mechanics/belt-drop-timing/side-drops.ts), replayed through the core's tick.
 */
const { manifest, cells } = sideDrops();
const all = Object.values(cells);
const IRON = itemRef("iron-plate");
const KINDS = ["inserter", "long-handed-inserter", "fast-inserter", "bulk-inserter", "stack-inserter"];
const HANDS: Record<string, number[]> = { "inserter": [4, 1], "long-handed-inserter": [4, 1], "fast-inserter": [4, 1], "bulk-inserter": [12, 10], "stack-inserter": [16, 15, 4] };
const QUALITIES = ["normal", "uncommon", "rare", "epic", "legendary"];
const BELTS = ["transport-belt", "fast-transport-belt", "express-transport-belt", "turbo-transport-belt"];
const stackSizeOf = (item: ItemRef) => FactorioDataService.findItemOrThrow(item).stack_size;
const lookup = (config: Config, item = IRON) => sideDropLookup(config, config.inserters[0]!, item, stackSizeOf(item), fullResearchHandSize);

describe("the fixture of the side-drop cells", () => {
    test("880 cells, each key once: every kind, quality and recorded hand on every belt tier and belt stack size", () => {
        const expected = KINDS.flatMap(kind => QUALITIES.flatMap(quality => HANDS[kind]!.flatMap(hand => BELTS.flatMap(belt => [1, 2, 3, 4].map(stack => sideDropKey({ kind, quality, hand, belt, stack }))))));
        expect(expected.length).toBe(880);
        expect(Object.keys(cells).sort()).toEqual([...expected].sort());
        for (const [key, cell] of Object.entries(cells)) expect(sideDropKey(cell)).toBe(key);
    });

    test("seven whole hands a cell, each picked up in the sample after its feed and put down on lane 2 of the drop tile", () => {
        expect(manifest).toMatchObject({ factorio: "2.1.24", samples: [0, 2860], feeds: [60, 460, 860, 1260, 1660, 2060, 2460], drop: { lane: 2, slot: 3, pieces: 7 } });
        for (const cell of all) {
            expect(cell.hands.map(hand => hand.pickup), sideDropKey(cell)).toEqual(manifest.feeds.map(tick => tick + 1));
            for (const hand of cell.hands) {
                expect(hand.drops.reduce((sum, drop) => sum + drop[4], 0), sideDropKey(cell)).toBe(hand.held);
                expect(hand.drops.every(drop => drop[1] === manifest.drop.slot && drop[2] === manifest.drop.lane), sideDropKey(cell)).toBe(true);
            }
        }
    });

    test("the hand the game held: the hand asked for, but a stack inserter's cut to whole belt stacks; the chest is emptied of what such a hand left", () => {
        for (const cell of all) {
            const held = cell.kind === "stack-inserter" && cell.hand >= cell.stack ? Math.floor(cell.hand / cell.stack) * cell.stack : cell.hand;
            expect([cell.target, ...cell.hands.map(hand => hand.held)], sideDropKey(cell)).toEqual([cell.hand, ...manifest.feeds.map(() => held)]);
            expect(cell.clears, sideDropKey(cell)).toEqual(held < cell.hand ? manifest.feeds.map(tick => tick + 1) : []);
        }
    });

    test("only a stack inserter puts down more than one item a drop", () => {
        for (const cell of all) {
            const sizes = [...new Set(cell.hands.flatMap(hand => hand.drops.map(drop => drop[4])))];
            expect(sizes, sideDropKey(cell)).toEqual([cell.kind === "stack-inserter" ? Math.min(cell.stack, cell.hand) : 1]);
        }
    });
});

describe("the cell of a config's belt drop", () => {
    test("the config of every cell finds its cell: the nominal hand, the item's cap on it and the hand the game held are three numbers", () => {
        for (const cell of all) {
            const found = lookup(configOfCell(cell))!;
            expect(found.cell, sideDropKey(cell)).toBe(cell);
            expect([found.nominal, found.capacity, found.lane], sideDropKey(cell)).toEqual([cell.hand, cell.hand, manifest.drop.lane]);
            expect(cell.hands[0]!.held, sideDropKey(cell)).toBeLessThanOrEqual(found.capacity);
        }
    });

    const base = { kind: "bulk-inserter", quality: "normal", hand: 12, belt: "turbo-transport-belt", stack: 4 };
    const changed = (change: (config: Config) => void): Config => { const config = configOfCell(base); change(config); return config; };
    type Sink = { type: "belt"; id: number; drop?: { lane: 1 | 2; position: number } };

    test("an inserter that names no kind, quality or hand is the legendary stack inserter with its research hand", () => {
        const config = changed(made => { const it = made.inserters[0]!; delete it.prototype; delete it.quality; delete it.stack_size; });
        expect(lookup(config)).toMatchObject({ key: "legendary stack-inserter hand 16, turbo-transport-belt stack 4", nominal: 16, capacity: 16 });
        expect(lookup(config)!.cell).toBe(cells["legendary stack-inserter hand 16, turbo-transport-belt stack 4"]);
    });

    test("a stack size override is the nominal hand; one that was not recorded has no cell, and the build is made all the same", () => {
        expect(lookup(changed(made => { made.inserters[0]!.stack_size = 10; }))!.cell).toBe(cells["normal bulk-inserter hand 10, turbo-transport-belt stack 4"]);
        const unrecorded = changed(made => { made.inserters[0]!.stack_size = 7; });
        expect(lookup(unrecorded)).toMatchObject({ key: "normal bulk-inserter hand 7, turbo-transport-belt stack 4", nominal: 7, capacity: 7, cell: undefined });
        expect(handOf(askPartsOfConfig(unrecorded, []).build, INSERTER, IRON)).toBeGreaterThan(0);
    });

    test("an item that stacks to less than the hand: the key keeps the nominal hand, the capacity is the item's stack size", () => {
        const barrels = changed(made => {
            made.belts[0]!.lanes[1]!.ingredient = { name: "water-barrel", quality: "normal" };
            made.inserters[0]!.filters = [{ name: "water-barrel", quality: "normal" }];
            (made.chests![0] as { item_filter: unknown }).item_filter = itemRef("water-barrel");
            made.setpoint.item = { name: "water-barrel", quality: "normal" };
        });
        expect(stackSizeOf(itemRef("water-barrel"))).toBe(10);
        expect(lookup(barrels, itemRef("water-barrel"))).toMatchObject({ key: sideDropKey(base), nominal: 12, capacity: 10, lane: 2 });
    });

    test("lanes of two belt stack sizes: the lane that carries the item gives the key, and a named drop lane goes before it", () => {
        const two = changed(made => { made.belts[0]!.lanes[0]!.stack_size = 2; });
        expect(lookup(two)).toMatchObject({ key: sideDropKey(base), lane: 2 });
        const named = changed(made => { made.belts[0]!.lanes[0]!.stack_size = 2; (made.inserters[0]!.sink as Sink).drop = { lane: 1, position: 0 }; });
        expect(lookup(named)).toMatchObject({ key: sideDropKey({ ...base, stack: 2 }), lane: 1 });
        // no lane carries the item and none is named: the first lane of the largest belt stack size
        const neither = changed(made => { made.belts[0]!.lanes[0]!.stack_size = 2; made.belts[0]!.lanes[1]!.ingredient = { name: "copper-plate", quality: "normal" }; });
        expect(lookup(neither)).toMatchObject({ key: sideDropKey(base), lane: 2 });
    });

    test("an inserter that does not drop on a belt has no cell", () => {
        const config = changed(made => { (made.inserters[0] as { sink: unknown }).sink = { type: "chest", id: 1 }; });
        expect(lookup(config)).toBeNull();
    });
});

describe("the replay steps", () => {
    const cell = cells["legendary stack-inserter hand 16, turbo-transport-belt stack 4"]!;

    test("a stack is logged in the tick it leaves the hand, with its lane, its count and where it lands on the lane's traffic", () => {
        const steps = [{ watch_drops: {} }, { container_set: { container: CHEST, item: IRON, quantity: 0 } }, { container_add: { container: CHEST, item: IRON, quantity: 16 } }];
        const ticks = Array.from({ length: 12 }, () => [{ tick: {} }, { hand: { inserter: INSERTER } }, { drops: { inserter: INSERTER } }]).flat();
        const { answers } = askPartsOfConfig(configOfCell(cell), [...steps, ...ticks]);
        const rows = Array.from({ length: 12 }, (_, k) => ({ tick: answers[3 + 3 * k] as number, held: (answers[4 + 3 * k] as PartHand).quantity, drops: answers[5 + 3 * k] as PartDrop[] }));
        // the hand is picked up in the first tick and its four stacks of 4 leave it one at a time
        expect(rows[0]!.held).toBe(16);
        const first = rows.findIndex(row => row.drops.length === 1);
        expect(rows[first]!.held).toBe(12);
        expect(rows[first]!.drops[0]).toEqual([rows[first]!.tick, 2, 128 + 32, 4]);
        expect(rows.at(-1)!.drops.map(drop => drop[3])).toEqual([4, 4, 4, 4]);
        expect(rows.at(-1)!.held).toBe(0);
    });

    test("drops asked with no watch before them are refused", () => {
        expect(() => askPartsOfConfig(configOfCell(cell), [{ drops: { inserter: INSERTER } }])).toThrow("drops asked with no watch_drops before it");
    });

    test("the items a hand holds at the end are compared, and items that leave a hand without a drop are a difference", () => {
        const game: ReplayHand[] = [{ pickup: 41, held: 4, drops: [[50, 2, 0, 1], [51, 2, 0, 1]] }];
        const same: Replayed = { hands: structuredClone(game), pending: 2, unowned: 0 };
        expect(firstDifference(game, same)).toBeNull();
        // the core's hand is empty at the end although only 2 of its 4 items were put down
        expect(firstDifference(game, { ...same, pending: 0 })).toBe("hand 1: the game holds 2 at the end, the core 0");
        expect(firstDifference(game, { ...same, pending: 3 })).toBe("hand 1: the game holds 2 at the end, the core 3");
        // an earlier hand of the core that ended with items not put down
        const two: ReplayHand[] = [{ pickup: 41, held: 4, drops: [[50, 2, 0, 4]] }, { pickup: 60, held: 4, drops: [[70, 2, 0, 4]] }];
        const lost: Replayed = { hands: [{ pickup: 41, held: 4, drops: [[50, 2, 0, 4]] }, { pickup: 60, held: 4, drops: [[70, 2, 0, 4]] }], pending: 0, unowned: 0 };
        expect(firstDifference(two, lost)).toBeNull();
        lost.hands[0]!.held = 5; two[0]!.held = 5;
        expect(firstDifference(two, lost)).toBe("hand 1: 1 of the core's 5 items left the hand without a drop");
    });

    test("a hand the core holds at the end is its last hand, compared as far as it went", () => {
        const game = recordedHands(cell);
        const core = replayedHands(cell, manifest);
        expect(firstDifference(game, core)).toBeNull();
        expect(firstDifference(game.slice(0, 6), core)).toBe("the game has 6 hands, the core 7 (the next: 16 at 2461)");
        expect(firstDifference(game, { ...core, hands: core.hands.slice(0, 6) })).toBe("hand 7: the game picks up 16 at 2461, the core has no such hand");
        const late = structuredClone(game);
        late[2]!.drops[1]![0] += 1;
        expect(firstDifference(late, core)).toBe("hand 3, drop 2: the game puts down 4 at 867 on lane 2, at 0, the core 4 at 866 on lane 2, at 0");
    });
});

describe("every side-drop cell through the core's tick: each hand's pickup and held count, and the tick, lane, landing and count of every drop", () => {
    const named = (cell: SideDropCell) => [sideDropKey(cell), cell] as const;
    describe.each(BELTS)("%s", belt => {
        test.each(all.filter(cell => cell.belt === belt).map(named))("%s", (key, cell) => {
            const difference = firstDifference(recordedHands(cell), replayedHands(cell, manifest));
            expect(difference === null ? null : `${key}: ${difference}`).toBeNull();
        });
    });
});

describe("the hand onto a belt", () => {
    const hand = (kind: string, size: number, stack: number) => handOf(askPartsOfConfig(configOfCell({ kind, quality: "normal", hand: size, belt: "turbo-transport-belt", stack }), []).build, INSERTER, IRON);

    test("a basic, long-handed, fast or bulk inserter keeps its capacity: it is not cut to whole belt stacks", () => {
        expect([10, 12].map(size => hand("bulk-inserter", size, 4))).toEqual([10, 12]);
        expect([2, 3, 4].map(stack => hand("bulk-inserter", 11, stack))).toEqual([11, 11, 11]);
        for (const kind of ["inserter", "long-handed-inserter", "fast-inserter"]) expect([2, 3].map(stack => hand(kind, 4, stack)), kind).toEqual([4, 4]);
    });

    test("a stack inserter's is cut to whole belt stacks", () => {
        expect([2, 3, 4].map(stack => [15, 16].map(size => hand("stack-inserter", size, stack)))).toEqual([[14, 16], [15, 15], [12, 16]]);
        expect(hand("stack-inserter", 3, 4)).toBe(3);
    });
});

describe("the capture schedule of the geometry cases", () => {
    test("one feed of 64 plates at sample 40, samples 38 to 190, no clears: every recorded pickup and drop of the kinds runs lies in it", () => {
        expect(GEOMETRY_CAPTURE).toEqual({
            feed: { sample: 40, amount: 64 }, samples: [38, 190], clears: [],
            order: "a sample shows the world after the tick of its number; a write at sample u is made before the tick that sample u + 1 shows",
        });
        for (const name of ["kinds-1", "kinds-3", "kinds-4"]) {
            const run = ALL_RUNS.find(it => it.name === name)!;
            expect([run.go, run.go + run.ticks]).toEqual([GEOMETRY_CAPTURE.feed.sample, GEOMETRY_CAPTURE.samples[1]]);
            const hands = Object.values(loadRecording(name).scenarios).flatMap(scenario => scenario.hands);
            expect(hands.length).toBeGreaterThan(0);
            expect(hands.every(hand => hand.pickup > GEOMETRY_CAPTURE.feed.sample && hand.pickup <= GEOMETRY_CAPTURE.samples[1])).toBe(true);
            expect(hands.flatMap(hand => hand.drops).every(drop => drop[0] > GEOMETRY_CAPTURE.feed.sample && drop[0] <= GEOMETRY_CAPTURE.samples[1])).toBe(true);
            // the pickup is in the sample after the feed, and no hand holds more than the feed
            expect(Math.min(...hands.map(hand => hand.pickup))).toBe(GEOMETRY_CAPTURE.feed.sample + 1);
            expect(Math.max(...hands.map(hand => hand.held))).toBeLessThanOrEqual(GEOMETRY_CAPTURE.feed.amount);
        }
    });
});

describe("the drop of an inserter that is not a stack inserter", () => {
    test("a bulk inserter's hand of 12 on a lane of belt stack 4 goes down as 12 stacks of one item, each landing on the lane's traffic; a stack inserter's as 3 of 4", () => {
        const drops = (kind: string) => replayedHands(cells[sideDropKey({ kind, quality: "normal", hand: 12, belt: "turbo-transport-belt", stack: 4 })]
            ?? { ...cells["normal bulk-inserter hand 12, turbo-transport-belt stack 4"]!, kind }, manifest).hands[0]!.drops;
        const bulk = drops("bulk-inserter");
        expect(bulk.map(drop => drop[3])).toEqual(Array(12).fill(1));
        expect(new Set(bulk.map(drop => drop[0])).size).toBe(12);
        expect(bulk.every(drop => drop[1] === 2 && Number.isFinite(drop[2]))).toBe(true);
        expect(drops("stack-inserter").map(drop => drop[3])).toEqual([4, 4, 4]);
    });
});

describe("the config's lane stack size keeps its other uses", () => {
    test("a belt pickup downstream of a bulk inserter's drop lane reads the lane's stack size of the config as its stock", () => {
        const stockOf = (kind: string) => {
            const config = configOfCell({ kind, quality: "legendary", hand: 12, belt: "turbo-transport-belt", stack: 4 });
            config.belts[0]!.lanes.forEach(lane => { lane.lane_end = { kind: "dead_end" }; });
            config.chests!.push({ ...config.chests![0]!, id: 2 });
            config.inserters.push({ ...config.inserters[0]!, id: 2, prototype: "stack-inserter", quality: "legendary", stack_size: 16, source: { type: "belt", id: 1 }, sink: { type: "chest", id: 2 } });
            return askPartsOfConfig(config, [{ pickup_stock: { inserter: "inserter:2", lane: 0, tick: 0 } }]).answers[0] as PartStock;
        };
        const stock = stockOf("bulk-inserter");
        expect(stock.stacks.length).toBeGreaterThan(0);
        expect([...new Set(stock.stacks.map(([, count]) => count))]).toEqual([4]);
        expect(stock).toEqual(stockOf("stack-inserter"));
    });
});

describe("the TypeScript registry gives an inserter the hand and the drop ticks the core gives it", () => {
    const both = (kind: string, size: number, belt: string, stack: number) => {
        const config = configOfCell({ kind, quality: "normal", hand: size, belt, stack });
        const built = askPartsOfConfig(config, []).build;
        const entity = createEntityRegistryFromConfig(config).getEntityByIdOrThrow(EntityId.forInserter(1));
        assertIsInserter(entity);
        return {
            registry: [handSizeFor(entity, IRON), entity.metadata.animation.drop_duration.ticks],
            core: [handOf(built, INSERTER, IRON), built.inserters.find(it => it.id === INSERTER)!.plan_drop_ticks],
        };
    };

    test.each([["bulk-inserter", [10, 12]], ["inserter", [1, 4]], ["long-handed-inserter", [1, 4]], ["fast-inserter", [1, 4]], ["stack-inserter", [4, 15, 16]]] as const)("%s", (kind, sizes) => {
        for (const belt of BELTS) for (const stack of [1, 2, 3, 4]) for (const size of sizes) {
            const { registry, core } = both(kind, size, belt, stack);
            expect(registry, `${kind} hand ${size}, ${belt} stack ${stack}`).toEqual(core);
        }
    });

    test("an item that stacks to 10 caps the hand on both sides: a bulk inserter's hand of 12 is 10, a stack inserter's of 16 is 8 on belt stack 4", () => {
        const hands = (kind: string, size: number) => {
            const config = configOfCell({ kind, quality: "normal", hand: size, belt: "turbo-transport-belt", stack: 4 });
            config.belts[0]!.lanes[1]!.ingredient = { name: "water-barrel", quality: "normal" };
            config.inserters[0]!.filters = [{ name: "water-barrel", quality: "normal" }];
            (config.chests![0] as { item_filter: unknown }).item_filter = itemRef("water-barrel");
            config.setpoint.item = { name: "water-barrel", quality: "normal" };
            const built = askPartsOfConfig(config, []).build;
            const entity = createEntityRegistryFromConfig(config).getEntityByIdOrThrow(EntityId.forInserter(1));
            assertIsInserter(entity);
            return {
                registry: [handSizeFor(entity, { name: "water-barrel", quality: "normal" }), entity.metadata.animation.drop_duration.ticks],
                core: [handOf(built, INSERTER, { name: "water-barrel", quality: "normal" }), built.inserters.find(it => it.id === INSERTER)!.plan_drop_ticks],
            };
        };
        expect(FactorioDataService.findItemOrThrow({ name: "water-barrel", quality: "normal" }).stack_size).toBe(10);
        // 10 single items on a turbo lane: 17 ticks, as the table of the planner's ticks gives a hand of 10
        expect(hands("bulk-inserter", 12)).toEqual({ registry: [10, 17], core: [10, 17] });
        expect(hands("stack-inserter", 16)).toEqual({ registry: [8, 2], core: [8, 2] });
    });

    test("the registry's bulk hand of 12 on a turbo lane of belt stack 4 is 12, dropped in 21 ticks; a stack inserter's of 15 is 12, in 3", () => {
        expect(both("bulk-inserter", 12, "turbo-transport-belt", 4).registry).toEqual([12, 21]);
        expect(both("stack-inserter", 15, "turbo-transport-belt", 4).registry).toEqual([12, 3]);
    });
});

describe("the planner's ticks to drop a hand onto a belt, read from the plan's build", () => {
    const ticks = (kind: string, size: number, belt: string, stack = 4) =>
        askPartsOfConfig(configOfCell({ kind, quality: "normal", hand: size, belt, stack }), []).build.inserters.find(it => it.id === INSERTER)!.plan_drop_ticks;

    test("a bulk inserter with a hand of 12 onto a turbo lane of belt stack 4 takes 21 ticks: 12 single items", () => {
        expect(ticks("bulk-inserter", 12, "turbo-transport-belt")).toBe(21);
    });

    test.each([
        ["turbo-transport-belt", [1, 5, 17, 21]], ["express-transport-belt", [1, 6, 22, 27]], ["fast-transport-belt", [1, 9, 33, 41]], ["transport-belt", [1, 17, 65, 81]],
    ] as const)("%s: hands of 1, 4, 10 and 12 take %j ticks, first drop to last counted with both", (belt, expected) => {
        expect([ticks("inserter", 1, belt), ticks("inserter", 4, belt), ticks("bulk-inserter", 10, belt), ticks("bulk-inserter", 12, belt)]).toEqual(expected);
        // the game's ticks from a hand's first drop to its last, plus one
        for (const [kind, size, at] of [["inserter", 4, 1], ["bulk-inserter", 10, 2], ["bulk-inserter", 12, 3]] as const) {
            const drops = cells[sideDropKey({ kind, quality: "normal", hand: size, belt, stack: 4 })]!.hands[0]!.drops;
            expect(drops.at(-1)![0] - drops[0]![0] + 1, `${kind} ${size}`).toBe(expected[at]);
        }
    });

    test("the control: a stack inserter with a hand of 16 onto a turbo lane of belt stack 4 takes 5 ticks", () => {
        expect(ticks("stack-inserter", 16, "turbo-transport-belt")).toBe(5);
        const drops = cells["normal stack-inserter hand 16, turbo-transport-belt stack 4"]!.hands[0]!.drops;
        expect(drops.at(-1)![0] - drops[0]![0] + 1).toBe(5);
    });
});
