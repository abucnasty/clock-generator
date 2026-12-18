import { itemRef as fixtureItem } from '../../../src/data/item-ref';
import { readFileSync } from "node:fs";
import path from "node:path";
import { zstdDecompressSync } from "node:zlib";
import { expect, it } from "vitest";
import { ConfigSchema } from "../../../src/config/schema";
import { encodeCorpus } from "../../../src/crafting/plan/run-corpus";
import { containerMechanicCases } from "../../game/mechanics/containers/container-cases";
import { callCorePart } from "../core-backend";
import { askCorePart, type PartHand, type PartStep } from "../core-part";

const inserter = "inserter:7";
const container = "chest:3";
const plate = "iron-plate";
const fuel = "rocket-fuel";
const configOf = (item: string, recipe_quality: string, filters = [item], second?: string) => ConfigSchema.parse({
    setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
    machines: [],
    belts: [{ id: 1, type: "turbo-transport-belt", lanes: [item, second ?? ""]
        .map(name => name ? { ingredient: fixtureItem(name), stack_size: 4, lane_end: { kind: "dead_end" } } : { ingredient: null, stack_size: 4 }) }],
    inserters: [{ id: 7, source: { type: "belt", id: 1, near_lane: 1, pickup_length: 1, pickup_layout: "side-straight" },
        sink: { type: "chest", id: 3 }, prototype: "stack-inserter", quality: "legendary", stack_size: 16, filters: filters.map(name => fixtureItem(name)),
        overrides: { enable_control: { mode: "ALWAYS" } } }],
    chests: [{ id: 3, type: "rocket-silo", recipe_quality }],
});

const options = { configured_controls: true };
function native(config: ReturnType<typeof configOf>, steps: PartStep[] = []) {
    return JSON.parse(callCorePart(JSON.stringify({ kind: "part", config: encodeCorpus(config).text, options: JSON.stringify(options), steps }))) as
        { ok: boolean; refused?: string; build?: { inserters: unknown[] }; answers?: unknown[] };
}

it.each([{ filters: [plate] }, { filters: [plate, fuel] }])("builds and deposits only reachable cargo with whitelist $filters", ({ filters }) => {
    const steps = Array.from({ length: 12 }, (): PartStep => ({ tick: {} }));
    steps.push({ container: { container, item: fixtureItem(plate) } });
    const result = native(configOf(plate, "normal", filters), steps);
    expect(result, result.refused).toMatchObject({ ok: true, build: { inserters: [{ id: inserter, hands: [{ item: fixtureItem(plate), hand: 16 }] }] } });
    expect(result.answers?.at(-1)).toBe(16);
});

it("refuses matching fuel on a reachable lane before stepping", () => {
    expect(native(configOf(plate, "normal", [plate, fuel], fuel))).toMatchObject({
        ok: false, refused: expect.stringContaining("chest:3: Item \"Rocket fuel\" (normal quality) into a rocket silo's input slots"),
    });
});

it.each([
    { second: plate, filters: [plate] },
    { second: fuel, filters: [plate, fuel] },
    { second: fuel, filters: [plate] },
])("refuses cargo on both lanes with $second on the second lane and whitelist $filters", ({ second, filters }) => {
    expect(native(configOf(plate, "rare", filters, second))).toMatchObject({
        ok: false, refused: "inserter:7: This belt pickup into rocket cargo is not supported.",
    });
});

it("keeps the chest-fed rare-recipe silo loading normal rocket fuel", () => {
    const scenario = containerMechanicCases().find(candidate => candidate.name === "silo-sink-rare")!;
    const config = ConfigSchema.parse(scenario.config);
    const controlled = { ...config, inserters: config.inserters.map(arm => ({
        ...arm, overrides: { enable_control: { mode: "ALWAYS" } },
    })) };
    const steps = Array.from({ length: 12 }, (): PartStep => ({ tick: {} }));
    steps.push({ container: { container: "chest:1", item: fixtureItem(fuel) } });
    expect(askCorePart(controlled, steps, options).answers.at(-1)).toBeGreaterThan(0);
});

interface Trace {
    name: string;
    item: string;
    recipe_quality: string;
    pickup_stock: number[];
    rows: { held: number; picked: number; dropped: number; cargo: number }[];
    departures: number[];
    arrivals: number[];
}

const traces = JSON.parse(zstdDecompressSync(readFileSync(path.join(__dirname, "silo-cargo-row61.json.zst"))).toString("utf8")) as Trace[];

function replay(item: string, quality: string, ticks: number, seed = 0) {
    const gate = (enabled: boolean): PartStep => ({ control: { inserter, enabled, looks_ahead: false, game_clock: false } });
    const steps: PartStep[] = [gate(false)];
    if (seed > 0) steps.push({ container_add: { container, item: fixtureItem(item), quantity: seed } });
    steps.push({ pickup_stock: { inserter, lane: 0, tick: 0 } });
    const stock_step = steps.length - 1;
    const samples: number[] = [];
    for (let at = 0; at <= ticks; at++) {
        if (at === 1) steps.push(gate(true));
        if (at > 0) steps.push({ tick: {} });
        samples.push(steps.length);
        steps.push({ hand: { inserter, swing: true } }, { container: { container, item: fixtureItem(item) } });
    }
    let result: ReturnType<typeof askCorePart> | undefined;
    expect(() => { result = askCorePart(configOf(item, quality), steps, options); }).not.toThrow();
    const answers = result!.answers;
    return { stock: answers[stock_step], rows: samples.map(i => {
        const hand = answers[i] as PartHand;
        return { held: hand.quantity, picked: hand.picked, dropped: hand.dropped, cargo: answers[i + 1], swing: hand.swing_entered };
    }) };
}

it.each(traces)("replays the first two cargo cycles of $name", trace => {
    const { stock, rows } = replay(trace.item, trace.recipe_quality, trace.rows.length - 1);
    expect(stock).toMatchObject({ kind: "backpressure", stacks: trace.pickup_stock.map(count => [expect.any(Number), count]) });
    expect(rows.map(({ held, picked, dropped, cargo }) => ({ held, picked, dropped, cargo }))).toEqual(trace.rows);
    expect(rows.flatMap((row, index) => row.swing != null && rows[index - 1]?.swing !== row.swing ? [index] : [])).toEqual(trace.departures);
    expect(rows.flatMap((row, index) => index > 0 && row.cargo !== rows[index - 1].cargo ? [index] : [])).toEqual(trace.arrivals);
});

it("keeps the undelivered part of an earned hand once the cargo reaches its weight limit", () => {
    const { rows } = replay(plate, "normal", 32, 992);
    expect(rows[4]).toMatchObject({ held: 16, picked: 16, dropped: 0, cargo: 992 });
    expect(rows.slice(8)).toEqual(rows.slice(8).map(row => ({ ...row, held: 8, picked: 16, dropped: 8, cargo: 1000 })));
});

it("shares silo weight between chest-fed plates and fuel from a single belt lane", () => {
    const config = configOf(fuel, "rare");
    const plate_feeder = "inserter:8";
    const build = ConfigSchema.parse({
        ...config,
        chests: [...(config.chests ?? []), { id: 4, type: "infinity-chest", item_filter: [{ item_name: fixtureItem(plate), request_count: 100 }] }],
        inserters: [...config.inserters, {
            id: 8, source: { type: "chest", id: 4 }, sink: { type: "chest", id: 3 },
            prototype: "stack-inserter", quality: "legendary", stack_size: 16,
            overrides: { enable_control: { mode: "ALWAYS" } },
        }],
    });
    const steps: PartStep[] = [
        { control: { inserter: plate_feeder, enabled: false, looks_ahead: false, game_clock: false } },
        { container_add: { container, item: fixtureItem(plate), quantity: 950 } },
        ...Array.from({ length: 32 }, (): PartStep => ({ tick: {} })),
        { container: { container, item: fixtureItem(plate) } },
        { container: { container, item: fixtureItem(fuel) } },
        { hand: { inserter } },
    ];
    // 950 plates leave 50,000 weight, enough for five rocket fuel.
    expect(askCorePart(build, steps, options).answers.slice(-3)).toEqual([
        950, 5, expect.objectContaining({ item: fixtureItem(fuel), quantity: 11, picked: 16, dropped: 5 }),
    ]);
});
