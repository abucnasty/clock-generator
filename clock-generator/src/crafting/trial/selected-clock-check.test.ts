import fs from "fs";
import path from "path";
import zlib from "zlib";
import { describe, expect, it } from "vitest";
import { config_paths } from "../../config/config-paths";
import { loadConfigFromFile, parseConfig } from "../../config/loader";
import { ChestConfigSchema, ConfigSchema } from "../../config/schema";
import { withoutOutsideSupply } from "../../config/outside-supply";
import { withPlanningPeriod } from "../../config/planning-period";
import { itemRef } from "../../data/item-ref";
import { ChestType } from "../../common/entity-types";
import { OpenRange } from "../../data-types";
import { circuitPlantChain } from "../../../tests/game/builds/advanced-circuit-240-circuit-plant-chain";
import { readCommittedJson } from "../../../tests/committed-data.cjs";
import { fluidRateHandConfig } from "../../test-data/fluid-rate-hand-config";
import { timeStudyWindowsClock } from "../candidates/time-study-windows";
import { generateClockForConfig } from "../generate/generate-clock";
import { runAlternativeOf } from "../alternatives/alternatives-run-one";
import { runTightenSelectedTask, tightenSelectedInputOf } from "../alternatives/alternatives-tasks";
import { clocksOfTasks, quiet } from "../generate-blueprint-test-helpers";
import { markPlannedWithFractionalSwings, plannedTerminalSwingCount, setPlannedTerminalSwingCount } from "../sequence/cycle/output-cycle";
import { clockVerificationSignature, disturbanceTrialKey } from "./trial";
import { runClockOnBuild, type ClockTrialOptions } from "./trial-core";
import { disturbanceTrialOf, longRunOfFreeRunningBuild } from "./trial-long-run";
import { EVERY_START_LIMIT } from "./every-start-limit";
import { checkFinishedClock, checkSelectedClock, everyStartCheck, everyStartOf, finishedClockOf, lossFrom, lossGoesOn, startPlacesOf, type CheckedClock, type FinishedClock } from "./selected-clock-check";

interface KeptClock { build: keyof typeof config_paths; window_cycle_ticks: number; expected_output_items: number; terminal_swing_count: number; windows: Record<string, string> }

// the clocks as the search selected them before this check, kept apart from the record, whose clocks change with it
const { clocks } = JSON.parse(zlib.zstdDecompressSync(fs.readFileSync(path.resolve(__dirname,
    "../fixtures/selected-clocks-checked-longer.json.zst"))).toString()) as { clocks: Record<string, KeptClock> };

async function keptClock(name: string): Promise<CheckedClock> {
    const { build, windows, terminal_swing_count, window_cycle_ticks, expected_output_items } = clocks[name];
    const config = await loadConfigFromFile(config_paths[build]);
    return {
        config: { ...config, overrides: { ...config.overrides, terminal_swing_count } },
        windows: new Map(Object.entries(windows).map(([id, ranges]) => [id, ranges.split(",").map(range => {
            const [start, end] = range.split("-").map(Number);
            return OpenRange.from(start, end);
        })])),
        window_cycle_ticks, expected_output_items, counter: { ticks: window_cycle_ticks, scale: 1 }, swings: {},
    };
}

describe("the check of the selected clock over a longer run", () => {
    it("refuses the chest chain's clock, which falls 1% short, from the start it is judged from", async () => {
        const check = checkSelectedClock(await keptClock("chest_chain"), quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "judged", clock_tick: 0 } });
        if (check.answer !== "falls_short") return;
        // 80 of the 8,016 items of 501 window cycles
        expect(check.loss.output_items_per_window_cycle).toBeCloseTo(16 - 80 / 501, 9);
    });

    it("refuses the agricultural science clock, which holds from the start it is judged from, from a full build", async () => {
        const clock = await keptClock("agricultural_science");
        expect(lossFrom(clock, { build: "judged", place: 0 }, quiet)).toBeNull();
        const check = checkSelectedClock(clock, quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "full", clock_tick: 900 } });
        if (check.answer !== "falls_short") return;
        // 5,072 of the 90,400 items of 113 window cycles
        expect(check.loss.output_items_per_window_cycle).toBeCloseTo(800 - 5072 / 113, 9);
    });

    it("keeps an agricultural science clock that holds from every one of the starts", async () => {
        const tried: number[] = [];
        expect(checkSelectedClock(await keptClock("agricultural_science_that_holds"), quiet, done => tried.push(done))).toEqual({ answer: "holds" });
        expect(tried).toEqual(Array.from({ length: 17 }, (_, index) => index + 1));
    });

    it("keeps a clock with a dip that passes", async () => {
        const clock = await keptClock("processing_unit_with_a_passing_dip");
        const seen: string[] = [];
        expect(lossFrom(clock, { build: "full", place: 24 }, { ...quiet, log: message => seen.push(String(message)) })).toBeNull();
        // the run itself fell short, and only the second look keeps the clock
        expect(seen.filter(message => message.includes("does not go on"))).toHaveLength(1);
    });
});

describe("every start of a clock", () => {
    it.each([1, 2, 60, 72, 1936])("has each place of a counter of %i once on each build", counter => {
        const starts = everyStartOf(counter);
        for (const build of ["full", "judged"] as const) {
            expect(starts.filter(it => it.build === build).map(it => it.place).sort((a, b) => a - b)).toEqual(Array.from({ length: counter }, (_, place) => place));
        }
    });

    // The clock comes from the circuit plant chain, a large build, since no small one was found: of 647 clocks on small gear builds that
    // pass the check of the selected clock, none falls short from another start.
    it("finds the starts that the check of the selected clock misses", async () => {
        const { falls_short, holds } = readCommittedJson<{ falls_short: FinishedClock; holds: FinishedClock["clock_windows"] }>(
            path.join(__dirname, "../fixtures/circuit-plant-chain-tightened-clocks.json.zst"));
        const config = withoutOutsideSupply(await circuitPlantChain());
        // every start on a full build that falls short. The windows were shortened at random for as long as the check of the selected clock passed
        const missed = Array.from({ length: 11 }, (_, index) => 1560 + index);
        const every = new Set(everyStartOf(falls_short.counter.ticks).filter(it => it.build === "full").map(it => it.place));
        expect(checkFinishedClock(config, falls_short, quiet)).toEqual({ answer: "holds" });
        for (const place of missed) {
            expect(every.has(place)).toBe(true);
            const start = [{ build: "full" as const, place }];
            // for good: 242 of the 7,744 items of a window cycle, on average
            expect(checkFinishedClock(config, falls_short, quiet, undefined, start)).toMatchObject({ answer: "falls_short",
                loss: { start: "full", clock_tick: place, output_items_per_window_cycle: 7744 - 242, expected_output_items: 7744 } });
            expect(checkFinishedClock(config, { ...falls_short, clock_windows: holds }, quiet, undefined, start)).toEqual({ answer: "holds" });
        }
        // its 3,872 starts are more than one generation tries
        expect(everyStartCheck(config, quiet)({ ...falls_short, clock_windows: holds })).toBe(false);
    }, 60_000);

    it("tries no more starts than the limit over all clocks", async () => {
        const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel");
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 1, productivity: 0 }],
            belts: [],
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 50 }] }, { type: "buffer-chest", id: 2, storage_size: 10, item_filter: gear }],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 2, filters: [plate] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 1 },
            ],
        }));
        const clock: FinishedClock = { clock_windows: { "inserter:1": [{ start: 12, end: 17 }], "inserter:2": [{ start: 1, end: 8 }] },
            window_cycle_ticks: 60, expected_output_items: 1, counter: { ticks: 60, scale: 1 }, swings: {}, wired_inserters: [1, 2], planned: { terminal_swing_count: 1 } };
        const holdsFromEveryStart = everyStartCheck(config, quiet);
        // a clock that falls short from its first start takes one start of the limit, and one that holds takes all of its 120
        expect(holdsFromEveryStart({ ...clock, expected_output_items: 2 })).toBe(false);
        const covered = Math.floor((EVERY_START_LIMIT - 1) / 120);
        expect(Array.from({ length: covered + 1 }, () => holdsFromEveryStart(clock))).toEqual([...Array.from({ length: covered }, () => true), false]);
    }, 60_000);

    it("comes near every place of a long counter within its first starts", () => {
        const early = everyStartOf(1936).slice(0, 32).map(it => it.place);
        for (let first = 0; first < 1936; first++) {
            expect(early.some(place => (place - first + 1936) % 1936 <= 1936 / 8)).toBe(true);
        }
    });
});

describe("the check of a clock on a build that repeats its state", () => {
    const longRunFrom = ({ config, windows, window_cycle_ticks, expected_output_items }: CheckedClock, start: ClockTrialOptions) =>
        longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, expected_output_items, quiet, 108_000, start, "hands")!;

    it("keeps a clock that makes all its items over the repeat, however uneven its window cycles are", async () => {
        // automation science with one output swing a window cycle: 32, 40, 36, ... packs in the 26 window cycles that repeat
        const config = withoutOutsideSupply(await loadConfigFromFile(config_paths.AUTOMATION_SCIENCE_240));
        const clock: CheckedClock = {
            config: { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } },
            windows: new Map([["inserter:1", [OpenRange.from(1, 20)]], ["inserter:2", [OpenRange.from(2, 21), OpenRange.from(38, 56)]]]),
            window_cycle_ticks: 72, expected_output_items: 32, counter: { ticks: 72, scale: 1 }, swings: {},
        };
        expect(longRunFrom(clock, { keep_output_buffers: true, cold_start: false, main_clock_shift: 45 })).toMatchObject({ keeps_up: false, proven: true, span_items: 0, cycle_window_cycles: 26, off_bins: 1 });
        expect(lossFrom(clock, { build: "full", place: 27 }, quiet)).toBeNull();
        expect(checkSelectedClock(clock, quiet)).toEqual({ answer: "holds" });
    });

    it("refuses a clock that is one item short over the repeat, which is less than a hand", async () => {
        const gear = itemRef("iron-gear-wheel"), plate = itemRef("iron-plate");
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second: 3, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 2, productivity: 0 }],
            belts: [],
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 50 }] }, { type: "buffer-chest", id: 2, storage_size: 10, item_filter: gear }],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 4, filters: [plate] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 2 },
            ],
        }));
        const clock: CheckedClock = {
            config: { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } },
            windows: new Map([["inserter:1", [OpenRange.from(12, 17)]], ["inserter:2", [OpenRange.from(1, 8)]]]),
            window_cycle_ticks: 60, expected_output_items: 3, counter: { ticks: 60, scale: 1 }, swings: {},
        };
        // room for the output, as the check gives it
        const roomy = { ...clock, config: { ...clock.config, chests: clock.config.chests!.map(chest => chest.id === 1 ? chest
            : { type: ChestType.INFINITY_CHEST, id: 2, item_filter: [], remove_unfiltered_items: true } as typeof chest) } };
        expect(longRunFrom(roomy, {})).toMatchObject({ keeps_up: false, proven: true, span_items: -1, off_bins: 0 });
        expect(checkSelectedClock(clock, quiet)).toMatchObject({ answer: "falls_short", loss: { start: "judged", expected_output_items: 3, output_items_per_window_cycle: 2 } });
    });
});

describe("the check of a clock that makes its target and leaves an export belt short", () => {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel"), cable = itemRef("copper-cable"), circuit = itemRef("electronic-circuit");
    // machine 1 makes a gear a window cycle, the target. Machine 2 shares nothing with it and fills an export belt with circuits
    interface Circuits { taken: number; ticks?: number; speed?: number; productivity?: number; hands?: [plates: number, cables: number, circuits: number]; windows?: [number, number][]; filler?: string }
    async function exportClock({ taken, ticks = 90, speed = 2, productivity = 0, hands = [1, 3, 1], windows = [[57, 82], [69, 84], [77, 89]], filler = "fast-inserter" }: Circuits): Promise<CheckedClock> {
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second: 60 / ticks, copies: 1 },
            machines: [
                { id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 1, productivity: 0 },
                { id: 2, recipe: { name: "electronic-circuit", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: speed, productivity },
            ],
            belts: [{ id: 1, type: "turbo-transport-belt", strategy: "export", lanes: [
                { ingredient: circuit, stack_size: 4, consumption_per_second: taken }, { ingredient: circuit, stack_size: 4 }] }],
            chests: [
                { type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 50 }] },
                { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
                { type: "infinity-chest", id: 3, item_filter: [{ item_name: cable, request_count: 50 }] },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 2, filters: [plate] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 1 },
                { id: 3, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 2 }, prototype: "fast-inserter", stack_size: hands[0], filters: [plate] },
                { id: 4, source: { type: "chest", id: 3 }, sink: { type: "machine", id: 2 }, prototype: "fast-inserter", stack_size: hands[1], filters: [cable] },
                { id: 5, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 1 }, prototype: filler, stack_size: hands[2], filters: [circuit] },
            ],
        }));
        return {
            config: { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } },
            windows: new Map([[12, 17], [1, 8], ...windows].map(([start, end], index) => [`inserter:${index + 1}`, [OpenRange.from(start, end)]])),
            window_cycle_ticks: ticks, expected_output_items: 1, counter: { ticks, scale: 1 }, swings: {},
        };
    }
    const longRunFrom = ({ config, windows, window_cycle_ticks }: CheckedClock, start: ClockTrialOptions) => longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, 1, quiet, 108_000, start, "hands")!;
    const full: ClockTrialOptions = { keep_output_buffers: true, cold_start: false };
    const short = (delivered_per_second: unknown, expected_per_second: number) => ({ belt_id: 1, item: circuit, item_label: "electronic circuit", expected_per_second, delivered_per_second, inserter_ids: [5] });

    it("refuses one that gives the belt two of its three circuits from a full build alone, in a run that repeats", async () => {
        const clock = await exportClock({ taken: 1.5, ticks: 120, speed: 0.75, hands: [1, 9, 2], windows: [[47, 66], [72, 98], [78, 90]] });
        expect(runClockOnBuild(clock.config, clock.windows, 120, quiet, {}).stability_check.holds).toBe(true);
        expect(longRunFrom(clock, {})).toMatchObject({ keeps_up: true, proven: true });
        expect(longRunFrom(clock, full)).toMatchObject({ keeps_up: false, proven: true, span_items: 0, off_bins: 0 });
        const check = checkSelectedClock(clock, quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "full", clock_tick: 0, output_items_per_window_cycle: 1, expected_output_items: 1 } });
        expect(check).toHaveProperty("loss.export_shortfalls", [short(1, 1.5)]);
    });

    it("refuses one that gives the belt two of its three circuits in every period, in a run that repeats", async () => {
        const clock = await exportClock({ taken: 2 });
        expect(longRunFrom(clock, {})).toMatchObject({ proven: true, span_items: 0, off_bins: 0 });
        const check = checkSelectedClock(clock, quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "judged", clock_tick: 0, output_items_per_window_cycle: 1, expected_output_items: 1 } });
        expect(check).toHaveProperty("loss.export_shortfalls", [short(expect.closeTo(2 * 60 / 90, 9), 2)]);
    });

    it("keeps one whose consumers take exactly the two circuits that the belt gets in every period", async () => {
        expect(checkSelectedClock(await exportClock({ taken: 2 * 60 / 90 }), quiet)).toEqual({ answer: "holds" });
    });

    it("refuses one in a run that does not repeat", async () => {
        // the productivity bar of machine 2 stands elsewhere after each window cycle
        const clock = await exportClock({ taken: 2, productivity: 0.1373 });
        expect(longRunFrom(clock, {})).toMatchObject({ keeps_up: false, proven: false, span_items: 0, off_bins: 0 });
        const check = checkSelectedClock(clock, quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "judged", clock_tick: 0, output_items_per_window_cycle: 1, expected_output_items: 1 } });
        // two circuits a window cycle; a drop on the edge of the count is not in it
        expect(check).toHaveProperty("loss.export_shortfalls", [short(expect.closeTo(2 * 60 / 90, 2), 2)]);
    });

    it.each([0, 0.1373])("gives the rate of one that makes more than its target, with a productivity of %d", async productivity => {
        // machine 1 makes two gears a window cycle where one is the target
        const { config, windows, ...clock } = await exportClock({ taken: 3, productivity });
        const twice = (...starts: [number, number][]) => starts.map(([start, end]) => ({ start, end }));
        const clock_windows = { ...Object.fromEntries([...windows].map(([id, ranges]) => [id, ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))])),
            "inserter:1": twice([12, 17], [57, 62]), "inserter:2": twice([1, 8], [46, 53]) };
        const check = checkFinishedClock(config, { ...clock, clock_windows, wired_inserters: [1, 2, 3, 4, 5], planned: { terminal_swing_count: 1 } }, quiet);
        expect(check).toMatchObject({ answer: "falls_short", loss: { start: "judged", expected_output_items: 1, output_items_per_window_cycle: expect.closeTo(2, 2),
            items_per_second: expect.closeTo(2 * 60 / 90, 2), rate_off_target: expect.closeTo(60 / 90, 2), export_shortfalls: [{ belt_id: 1 }] } });
    });

    it.each([0, 0.1373])("keeps one whose belt gets what is taken off it, with a productivity of %d", async productivity => {
        expect(checkSelectedClock(await exportClock({ taken: 2 / 3, productivity }), quiet)).toEqual({ answer: "holds" });
    });

    it("keeps one whose belt is more than a hand short in one window cycle of the repeat and gets all of it over the repeat", async () => {
        // four circuits, none and four in the 9 seconds of the repeat, by a hand of two
        const dipping = (taken: number) => exportClock({ taken, ticks: 180, speed: 1.1, hands: [4, 12, 2], windows: [[7, 15], [102, 109], [15, 25]] });
        const clock = await dipping(8 / 9);
        // the belt gets its rate, so what the long run holds against it is the period without a circuit, 8/3 short
        expect(longRunFrom(clock, full)).toMatchObject({ keeps_up: false, proven: true, span_items: 0, cycle_window_cycles: 3, export_shortfalls: [short(expect.closeTo(8 / 9, 9), 8 / 9)] });
        expect(lossFrom(clock, { build: "full", place: 0 }, quiet)).toBeNull();
        // nine taken is one more than the repeat gives
        expect(lossFrom(await dipping(1), { build: "full", place: 0 }, quiet)).toHaveProperty("export_shortfalls", [short(expect.closeTo(8 / 9, 9), 1)]);
    });

    it("counts the hand that drops on the first tick of a run that repeats from there", async () => {
        // eight circuits a window cycle in one hand, which puts them down in two stacks of four, and the consumers take eight
        const clock = await exportClock({ taken: 8 * 60 / 90, speed: 4, hands: [8, 8, 8], windows: [[2, 8], [2, 50], [70, 73]], filler: "stack-inserter" });
        const lost = Array.from({ length: 90 }, (_, place) => place).filter(place => lossFrom(clock, { build: "full", place }, quiet) !== null);
        expect(lost).toEqual([]);
    });

    it("keeps one whose belt falls short for a while in a run that does not repeat, and gets all of it later", async () => {
        const clock = await exportClock({ taken: 2, ticks: 120, speed: 1, productivity: 0.25, hands: [1, 9, 3], windows: [[95, 119], [61, 79], [9, 31]] });
        expect(longRunOfFreeRunningBuild(clock.config, clock.windows, 120, 1, quiet, 36_001, {}, "hands"))
            .toMatchObject({ keeps_up: false, proven: false, span_items: 0, export_shortfalls: [{ belt_id: 1 }] });
        expect(lossFrom(clock, { build: "judged", place: 0 }, quiet)).toBeNull();
    });
});

describe("each check of a clock whose build has two products that leave on one belt", () => {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel"), cable = itemRef("copper-cable"), circuit = itemRef("electronic-circuit"), stick = itemRef("iron-stick");
    type Product = "electronic-circuit" | "iron-stick";
    // machine 1 makes a gear a window cycle, the setpoint. Machine 2 fills lane 1 of belt 1 with circuits, machine 3 lane 2 with
    // sticks. Inserters 5 and 7 drop in a window of 12 ticks once a window cycle of 90 ticks, a swing or two of 1 circuit and of
    // 2 sticks: at most 4/3 circuits and 8/3 sticks a second. The product that is short asks 3 circuits or 6 sticks a second,
    // which its machine can make, so that even the first period is more than an item short; the other asks 0.1 a second
    const pairs = [[12, 17], [1, 8], [57, 82], [69, 84], [77, 89], [57, 82], [77, 89]];
    async function twoProducts(short: Product | null): Promise<CheckedClock> {
        const rate = (name: Product) => name !== short ? 0.1 : name === "iron-stick" ? 6 : 3;
        const arm = (id: number, source: object, sink: object, stack_size: number, filters?: object[]) =>
            ({ id, source, sink, prototype: "fast-inserter", stack_size, ...(filters && { filters }) });
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second: 60 / 90, copies: 1 },
            machines: [
                { id: 1, recipe: gear, prototype: "assembling-machine-3", crafting_speed: 1, productivity: 0 },
                { id: 2, recipe: circuit, prototype: "assembling-machine-3", crafting_speed: 2, productivity: 0 },
                { id: 3, recipe: stick, prototype: "assembling-machine-3", crafting_speed: 2, productivity: 0 },
            ],
            belts: [{ id: 1, type: "turbo-transport-belt", strategy: "export", lanes: [
                { ingredient: circuit, stack_size: 4, consumption_per_second: rate("electronic-circuit") },
                { ingredient: stick, stack_size: 4, consumption_per_second: rate("iron-stick") }] }],
            chests: [
                { type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 50 }] },
                { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
                { type: "infinity-chest", id: 3, item_filter: [{ item_name: cable, request_count: 50 }] },
            ],
            inserters: [
                arm(1, { type: "chest", id: 1 }, { type: "machine", id: 1 }, 2, [plate]),
                arm(2, { type: "machine", id: 1 }, { type: "chest", id: 2 }, 1),
                arm(3, { type: "chest", id: 1 }, { type: "machine", id: 2 }, 1, [plate]),
                arm(4, { type: "chest", id: 3 }, { type: "machine", id: 2 }, 3, [cable]),
                arm(5, { type: "machine", id: 2 }, { type: "belt", id: 1 }, 1, [circuit]),
                arm(6, { type: "chest", id: 1 }, { type: "machine", id: 3 }, 1, [plate]),
                arm(7, { type: "machine", id: 3 }, { type: "belt", id: 1 }, 2, [stick]),
            ],
        }));
        return {
            config: { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } },
            windows: new Map(pairs.map(([start, end], index) => [`inserter:${index + 1}`, [OpenRange.from(start, end)]])),
            window_cycle_ticks: 90, expected_output_items: 1, counter: { ticks: 90, scale: 1 }, swings: {},
        };
    }
    const named = (shortfalls: readonly { item: { name: string } }[] | undefined) => [...new Set((shortfalls ?? []).map(it => it.item.name))];
    const serializable = Object.fromEntries(pairs.map(([start, end], index) => [`inserter:${index + 1}`, [{ start, end }]]));
    const checks: [string, (clock: CheckedClock) => string[]][] = [
        ["the first period", clock => named(runClockOnBuild(clock.config, clock.windows, 90, quiet, {}).stability_check.export_shortfalls)],
        ["the long run", clock => named(longRunOfFreeRunningBuild(clock.config, clock.windows, 90, 1, quiet, 108_000, {}, "hands")!.export_shortfalls)],
        ["the recovery after a loss", clock => {
            const report = disturbanceTrialOf(clock.config, serializable, 90, 1, quiet);
            return [...new Set([report.undisturbed, ...report.losses].flatMap(outcome => outcome.trials.flatMap(trial => named(trial.export_shortfalls))))];
        }],
        ["the last check of the selected clock", clock => {
            const check = checkSelectedClock(clock, quiet);
            return "loss" in check ? named(check.loss.export_shortfalls) : [];
        }],
    ];

    it.each(checks)("%s finds no product short where each gets its rate", async (_check, shortOf) => {
        expect(shortOf(await twoProducts(null))).toEqual([]);
    });

    it.each(checks.flatMap(([check, shortOf]) => (["electronic-circuit", "iron-stick"] as const).map(product => [check, product, shortOf] as const)))(
        "%s finds the %s short, and no other product", async (_check, product, shortOf) => {
            expect(shortOf(await twoProducts(product))).toEqual([product]);
        });
});

describe("the drop on the first tick of a count on an export belt, in a run that does not repeat", () => {
    const plate = itemRef("iron-plate"), gear = itemRef("iron-gear-wheel"), stick = itemRef("iron-stick");
    const WINDOW_CYCLES = Math.ceil(36_001 / 90), COUNTED_TICKS = WINDOW_CYCLES * 90;
    type Window = [start: number, end: number];
    interface Sticks { taken: number; speed: number; productivity: number; plates: number; feed: Window[]; fillers: { hand: number; windows: Window[] }[] }
    // machine 1 makes a gear a window cycle, the target. Machine 2 fills an export belt with iron sticks
    async function stickClock({ taken, speed, productivity, plates, feed, fillers }: Sticks, parts_of_a_tick = false): Promise<CheckedClock> {
        const counter = parts_of_a_tick ? { ticks: 181, scale: 2 } : { ticks: 90, scale: 1 }, window_cycle_ticks = counter.ticks / counter.scale;
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second: parts_of_a_tick ? { numerator: 120, denominator: 181 } : 60 / 90, copies: 1 },
            machines: [
                { id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 1, productivity: 0 },
                { id: 2, recipe: { name: "iron-stick", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: speed, productivity },
            ],
            belts: [{ id: 1, type: "turbo-transport-belt", strategy: "export", lanes: [
                { ingredient: stick, stack_size: 4, consumption_per_second: taken * 60 / window_cycle_ticks }, { ingredient: stick, stack_size: 4 }] }],
            chests: [
                { type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 100 }] },
                { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true },
            ],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 2, filters: [plate] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 1 },
                { id: 3, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 2 }, prototype: "stack-inserter", stack_size: plates, filters: [plate] },
                ...fillers.map(({ hand }, index) => ({ id: 4 + index, source: { type: "machine", id: 2 }, sink: { type: "belt", id: 1 }, prototype: "stack-inserter", stack_size: hand, filters: [stick] })),
            ],
        }));
        const windows: Window[][] = [[[12, 17]], [[1, 8]], feed, ...fillers.map(filler => filler.windows)];
        return {
            config: { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } },
            windows: new Map(windows.map((ranges, index) => [`inserter:${index + 1}`, ranges.map(([start, end]) => OpenRange.from(start, end))])),
            window_cycle_ticks, expected_output_items: 1, counter,
            swings: parts_of_a_tick ? { exact_window_cycle: { numerator: 181, denominator: 2 } } : {},
        };
    }
    /** What the fillers put down over two counts, the second twice as long, and on their first tick, in one recording from the start of the run */
    function putDown({ config, windows, window_cycle_ticks }: CheckedClock) {
        const { machine_stock } = runClockOnBuild(config, windows, window_cycle_ticks, quiet, { warmup_window_cycles: 0, simulate_window_cycles: 3 * WINDOW_CYCLES,
            factorio_states: false, record_histories: false, machine_stock: true, stock_detail: "hands" });
        const hands = machine_stock!.inserters.filter(arm => Number(arm.inserter_id.split(":")[1]) >= 4).map(arm => arm.held);
        const between = (from: number, to: number) => hands.reduce((sum, held) => {
            for (let tick = from; tick < to; tick++) sum += Math.max(0, held[tick - 1] - held[tick]);
            return sum;
        }, 0);
        return { first_tick: between(COUNTED_TICKS, COUNTED_TICKS + 1), once: between(COUNTED_TICKS, 2 * COUNTED_TICKS), twice: between(COUNTED_TICKS, 3 * COUNTED_TICKS) };
    }
    const longRunFrom = ({ config, windows }: CheckedClock) => longRunOfFreeRunningBuild(config, windows, 90, 1, quiet, 36_001, {}, "hands")!;
    // two hands of four a window cycle, and the consumers take 7 sticks more than that over the count
    const two_fillers: Sticks = { taken: 8 + 7 / WINDOW_CYCLES, speed: 8, productivity: 0.1373, plates: 12, feed: [[27, 67]],
        fillers: [{ hand: 4, windows: [[85, 88]] }, { hand: 4, windows: [[85, 88]] }] };

    it("is counted, so that it does not hide a loss that goes on", async () => {
        const clock = await stickClock(two_fillers);
        expect(putDown(clock)).toEqual({ first_tick: 8, once: 8 * WINDOW_CYCLES, twice: 16 * WINDOW_CYCLES });
        expect(longRunFrom(clock)).toMatchObject({ keeps_up: false, proven: false, span_items: 0, export_shortfalls: [{ belt_id: 1 }] });
        const loss = lossFrom(clock, { build: "judged", place: 0 }, quiet);
        expect(loss).toMatchObject({ output_items_per_window_cycle: 1, expected_output_items: 1 });
        expect(loss).toHaveProperty("export_shortfalls", [expect.objectContaining({ belt_id: 1, inserter_ids: [4, 5], delivered_per_second: expect.closeTo(8 * 60 / 90, 9) })]);
    });

    it("is counted in a clock of parts of a tick", async () => {
        // window cycles of 90.5 ticks
        const clock = await stickClock({ ...two_fillers, taken: 9 }, true);
        expect(lossFrom(clock, { build: "judged", place: 0 }, quiet)).toHaveProperty("export_shortfalls", [expect.objectContaining({ delivered_per_second: expect.closeTo(8 * 60 / 90.5, 9) })]);
    });

    it("is counted, so that a belt within a hand of what is taken off it is not refused", async () => {
        const good: Sticks = { taken: 0, speed: 2, productivity: 0.2519, plates: 8, feed: [[61, 77]], fillers: [{ hand: 8, windows: [[0, 2], [84, 89]] }] };
        const { first_tick, once, twice } = putDown(await stickClock({ ...good, taken: 1 }));
        expect(first_tick).toBe(4);
        // 5 sticks short over the count and 10 over twice as many window cycles; without the first tick, 9 and 14, more than a hand
        const clock = await stickClock({ ...good, taken: (once + 5) / WINDOW_CYCLES });
        expect(2 * (once + 5) - twice).toBe(10);
        expect(longRunFrom(clock)).toMatchObject({ keeps_up: false, proven: false, span_items: 0, export_shortfalls: [{ belt_id: 1 }] });
        expect(lossFrom(clock, { build: "judged", place: 0 }, quiet)).toBeNull();
    });
});

describe("the check of a clock whose output goes into a container that nothing empties", () => {
    // a gear a second: the chest is full after 1,000 of the 1,800 seconds of the longer run, the others, with one slot or one rocket, sooner
    const gear = itemRef("iron-gear-wheel"), plate = itemRef("iron-plate");
    const blocked = (slots: number) => Array.from({ length: slots }, (_, index) => ({ slot: index + 1, blocked: true }));
    const containers = {
        "buffer chest": { type: "buffer-chest", id: 2, storage_size: 10, item_filter: gear },
        car: { type: "car", id: 2, slot_filters: blocked(79) },
        tank: { type: "tank", id: 2, slot_filters: blocked(79) },
        "cargo wagon": { type: "cargo-wagon", id: 2, slot_filters: blocked(39) },
        "rocket silo": { type: "rocket-silo", id: 2 },
    };
    async function gearClock(container: keyof typeof containers, expected_output_items: number): Promise<CheckedClock> {
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second: 1, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 1, productivity: 0 }],
            belts: [],
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 50 }] }, containers[container]],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 2, filters: [plate] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 1 },
            ],
        }));
        return {
            config: { ...config, overrides: { ...config.overrides, terminal_swing_count: 1 } },
            windows: new Map([["inserter:1", [OpenRange.from(12, 17)]], ["inserter:2", [OpenRange.from(1, 8)]]]),
            window_cycle_ticks: 60, expected_output_items, counter: { ticks: 60, scale: 1 }, swings: {},
        };
    }
    const names = Object.keys(containers) as (keyof typeof containers)[];

    it.each(names)("keeps a clock that holds, though the %s would be full before the run ends", async container => {
        const clock = await gearClock(container, 1);
        const run = longRunOfFreeRunningBuild(clock.config, clock.windows, 60, 1, quiet, 108_000, {}, "hands")!;
        expect(run.keeps_up).toBe(false);
        expect(run.full_output_chests).toHaveLength(1);
        expect(checkSelectedClock(clock, quiet)).toEqual({ answer: "holds" });
    });

    it.each(names)("refuses a clock that falls short before the %s is full", async container => {
        expect(checkSelectedClock(await gearClock(container, 2), quiet)).toMatchObject({ answer: "falls_short", loss: { start: "judged", output_items_per_window_cycle: 1 } });
    });
});

describe("the check of a clock whose output container chooses its items", () => {
    // a recycler fed 8 circuits a window cycle makes 6 cables and 2 plates. The inserter into the container has no filter, so it moves
    // the plates too where the container takes them, before the inserter that is there for the plates does
    const circuit = itemRef("electronic-circuit"), cable = itemRef("copper-cable"), plate = itemRef("iron-plate");
    const slots = (count: number, content: (slot: number) => object, from = 1) =>
        Array.from({ length: count }, (_, index) => ({ slot: from + index, ...content(from + index) }));
    const cables = () => ({ item: cable }), blocked = () => ({ blocked: true });
    const twoQualities = (slot: number) => ({ item: itemRef("copper-cable", slot % 2 === 0 ? "rare" : "normal") });
    const one_slot_of_cable = { type: "car", slot_filters: [{ slot: 1, item: cable }, ...slots(79, blocked, 2)] };
    async function check(container: object, expected_output_items: number, asWritten: (chest: object) => object = chest => ChestConfigSchema.parse(chest),
        plates_have_an_inserter = true) {
        const config = await parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: cable, items_per_second: expected_output_items, copies: 1 },
            machines: [{ id: 1, recipe: { name: "electronic-circuit-recycling", quality: "normal" }, prototype: "recycler", crafting_speed: 1, productivity: 0 }],
            belts: [],
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: circuit, request_count: 200 }] },
                ...[2, 3].map(id => ({ type: "infinity-chest", id, item_filter: [], remove_unfiltered_items: true }))],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: 8, filters: [circuit] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: 4 },
                ...(plates_have_an_inserter ? [{ id: 3, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 3 }, prototype: "fast-inserter", stack_size: 8, filters: [plate] }] : []),
            ],
        }));
        const chests = config.chests!.map(chest => chest.id === 2 ? asWritten({ ...container, id: 2 }) as typeof chest : chest);
        return checkFinishedClock({ ...config, chests }, {
            clock_windows: { "inserter:1": [{ start: 1, end: 4 }], "inserter:2": [{ start: 1, end: 57 }] },
            window_cycle_ticks: 60, expected_output_items, counter: { ticks: 60, scale: 1 }, swings: {}, wired_inserters: config.inserters.map((_, index) => index + 1), planned: { terminal_swing_count: 1 },
        }, quiet);
    }

    it.each([
        ["a car with the item in every slot", { type: "car", slot_filters: slots(80, cables) }],
        ["a car with one slot of the item and the others blocked", one_slot_of_cable],
        ["a tank with the item in two qualities", { type: "tank", slot_filters: slots(80, twoQualities) }],
        ["a car with filters without a quality", { type: "car", slot_filters: slots(80, () => ({ item: { name: "copper-cable" } })) }],
        ["a cargo wagon of the usual quality", { type: "cargo-wagon", slot_filters: slots(40, cables) }],
        ["a legendary cargo wagon", { type: "cargo-wagon", quality: "legendary", slot_filters: slots(100, cables) }],
        ["a buffer chest", { type: "buffer-chest", storage_size: 48, item_filter: cable }],
    ])("counts no item that the container does not take: %s", async (_, container) => {
        expect(await check(container, 8)).toMatchObject({ answer: "falls_short", loss: { start: "judged", output_items_per_window_cycle: 6 } });
    });

    it("reads a filter without a quality as the normal one in a config that was not parsed", async () => {
        const container = { type: "car", slot_filters: slots(80, slot => ({ item: slot === 1 ? cable : { name: "copper-cable" } })) };
        expect(await check(container, 8, chest => chest)).toMatchObject({ answer: "falls_short", loss: { output_items_per_window_cycle: 6 } });
    });

    it.each([
        ["a car with a free slot", { type: "car", slot_filters: slots(79, cables) }],
        ["a legendary cargo wagon with a free slot", { type: "cargo-wagon", quality: "legendary", slot_filters: slots(99, cables) }],
        ["a car that names one slot 80 times", { type: "car", slot_filters: slots(80, cables).map(filter => ({ ...filter, slot: 1 })) }],
        ["a car with all slots blocked", { type: "car", slot_filters: slots(80, blocked) }],
        ["a tank without filters", { type: "tank" }],
        ["a rocket silo", { type: "rocket-silo" }],
    ])("still lets the container take everything: %s", async (_, container) => {
        // the plates are no output; with no inserter of their own, the clock holds only where the container takes them
        expect(await check(container, 6, undefined, false)).toEqual({ answer: "holds" });
        expect(await check(container, 8, undefined, false)).toMatchObject({ answer: "falls_short", loss: { output_items_per_window_cycle: 6 } });
    });

    it("has endless room for the chosen item", async () => {
        // one slot holds 200 cables, and the longer run from a full build makes 10,800
        expect(await check(one_slot_of_cable, 6)).toEqual({ answer: "holds" });
    });
});

describe("the rounding of a fluid's output", () => {
    // 22,500 of the fluid in the 3 window cycles that are counted again, and 45,000 in twice as many: nothing is lost
    const window_cycle_ticks = 18_000, made = 7500;
    const config = ConfigSchema.parse(fluidRateHandConfig("iron"));
    const windows = new Map([1, 2, 3].map(id => [`inserter:${id}`, [OpenRange.from(0, window_cycle_ticks - 1)]]));
    const lossOver = (error: number) => lossFrom({ config, windows, window_cycle_ticks, expected_output_items: made + error / 3,
        counter: { ticks: window_cycle_ticks, scale: 1 }, swings: {} }, { build: "judged", place: 0 }, quiet);

    it("is on a run that does not repeat, whose output is off by the error alone", () => {
        expect(longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, made, quiet, 36_001, {}, "hands")).toMatchObject({ proven: false, keeps_up: false });
        for (const cycles of [3, 6]) {
            expect(runClockOnBuild(config, windows, window_cycle_ticks, quiet, { warmup_window_cycles: 3, simulate_window_cycles: cycles, factorio_states: false,
                record_histories: false }).stability_check.actual_output_items).toBe(made * cycles);
        }
    });

    it.each([3e-9, 9e-7])("keeps a clock that is %d short over the whole sum", error => {
        expect(lossOver(error)).toBeNull();
    });

    it("refuses a clock with a loss above it that goes on, however many window cycles the sum is over", () => {
        expect(lossOver(1.2e-6)).toMatchObject({ start: "judged", expected_output_items: made + 4e-7 });
    });
});

describe("a listed clock as the check takes it", () => {
    type Listed = Parameters<typeof finishedClockOf>[0];
    const schedule = (...inserter_ids: number[]) => ({ inserter_combinators: [{ inserter_ids }] });
    const result = { clock_windows: { "inserter:1": [{ start: 0, end: 4 }] }, schedule: schedule(1), used_terminal_swing_count: 2,
        output_cycle_plan: { production_rate: {} }, stability_check: { expected_output_items: 24 } };
    const listed = (more: object, rounded?: object) => ({ result: { ...result, ...more }, rounded }) as unknown as Listed;

    it("starts a clock of whole ticks at its ticks", () => {
        expect(finishedClockOf(listed({ simulation_duration: { ticks: 960 } }))).toMatchObject({ window_cycle_ticks: 960,
            counter: { ticks: 960, scale: 1 }, wired_inserters: [1], planned: { terminal_swing_count: 2 }, expected_output_items: 24 });
    });

    it("starts a subtick clock at the parts of its counter, with the inserters its own blueprint wires", () => {
        const exact_ticks = { numerator: 1000, denominator: 3 };
        const clock = finishedClockOf(listed({ simulation_duration: { ticks: 1000 / 3, exact_ticks },
            subtick: { clock: { window_cycle_ticks: 1000, scale: 3 }, schedule: schedule(1, 2) } }));
        expect(clock).toMatchObject({ window_cycle_ticks: 1000 / 3, counter: { ticks: 1000, scale: 3 }, wired_inserters: [1, 2],
            swings: { exact_window_cycle: exact_ticks } });
        // over the whole counter, which is three window cycles
        expect(startPlacesOf(clock!.counter.ticks)).toHaveLength(16);
        expect(Math.max(...startPlacesOf(clock!.counter.ticks))).toBe(938);
    });

    it("starts a clock rounded down at the ticks it counts, and leaves out one that was not tried on them", () => {
        const fractional = { simulation_duration: { ticks: 2888.666, exact_ticks: { numerator: 8666, denominator: 3 } } };
        const clock = finishedClockOf(listed(fractional, { window_cycle_ticks: 2888, tried_on_its_window_cycle: true }));
        expect(clock).toMatchObject({ window_cycle_ticks: 2888, counter: { ticks: 2888, scale: 1 } });
        expect(clock!.swings.exact_window_cycle).toBeUndefined();
        expect(finishedClockOf(listed(fractional, { window_cycle_ticks: 2888, tried_on_its_window_cycle: false }))).toBeUndefined();
    });
});

describe("the check of a finished clock on its config", () => {
    it("says what the build makes a second, and gives no answer where the clock cannot be run", async () => {
        const { config, counter, window_cycle_ticks, expected_output_items } = await keptClock("chest_chain");
        const windows = clocks.chest_chain.windows;
        const clock = { counter, window_cycle_ticks, expected_output_items, swings: {}, planned: {},
            clock_windows: Object.fromEntries(Object.entries(windows).map(([id, ranges]) => [id, ranges.split(",").map(range => {
                const [start, end] = range.split("-").map(Number);
                return { start, end };
            })])),
            wired_inserters: Object.keys(windows).filter(id => id.startsWith("inserter:")).map(id => Number(id.slice(9))) };
        const check = checkFinishedClock(config, clock, quiet);
        if (check.answer !== "falls_short") throw Error(check.answer);
        const { items_per_second, output_items_per_window_cycle, rate_off_target } = check.loss;
        expect(items_per_second).toBeCloseTo(output_items_per_window_cycle * 60 / 72 * (config.setpoint.copies ?? 1), 9);
        expect(rate_off_target / (items_per_second - rate_off_target)).toBeCloseTo(-80 / 8016, 6);
        expect(checkFinishedClock({ ...config, machines: [] }, clock, quiet)).toEqual({ answer: "none" });
    });

    const gearMachine = (items_per_second: number, hand_in: number, hand_out: number) => {
        const gear = itemRef("iron-gear-wheel"), plate = itemRef("iron-plate");
        return parseConfig(JSON.stringify({
            format: 2,
            setpoint: { item: gear, items_per_second, copies: 1 },
            machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: "normal" }, prototype: "assembling-machine-3", crafting_speed: 2, productivity: 0 }],
            belts: [],
            chests: [{ type: "infinity-chest", id: 1, item_filter: [{ item_name: plate, request_count: 50 }] },
                { type: "infinity-chest", id: 2, item_filter: [], remove_unfiltered_items: true }],
            inserters: [
                { id: 1, source: { type: "chest", id: 1 }, sink: { type: "machine", id: 1 }, prototype: "fast-inserter", stack_size: hand_in, filters: [plate] },
                { id: 2, source: { type: "machine", id: 1 }, sink: { type: "chest", id: 2 }, prototype: "fast-inserter", stack_size: hand_out },
            ],
        }));
    };

    it("runs a clock on the output cycles it was made on, where the plan has fewer", async () => {
        const config = await gearMachine(0.7, 2, 1);
        const result = timeStudyWindowsClock(withPlanningPeriod(config, 2), { logger: quiet }, "always");
        expect(result).toMatchObject({ used_lcm: 2, computed_lcm: 1, stability_check: { expected_output_items: 24 } });
        // 2057.14 ticks: a window cycle of whole ticks is told to the run, whatever the plan's cycles are
        expect(result.simulation_duration.ticks).toBeCloseTo(24 * 60 / 0.7, 6);
        expect(checkFinishedClock(config, finishedClockOf({ result })!, quiet)).toEqual({ answer: "holds" });
    });

    it("runs a clock of Euclidean Swings on the output swings it was planned with, which need not be whole", async () => {
        const config = await gearMachine(1.1, 1, 3);
        const result = generateClockForConfig(config, { logger: quiet, fractional_swings: true });
        expect(plannedTerminalSwingCount(result.output_cycle_plan)).toBeCloseTo(7 / 3, 9);
        expect(checkFinishedClock(config, finishedClockOf({ result })!, quiet)).toEqual({ answer: "holds" });
    });

    it("lists a clock of Euclidean Swings rounded down to whole ticks as stable, and one that loses items as unstable", async () => {
        // 7/4 output swings planned, reported as 2, on 1526.86 ticks, which no subtick clock counts
        const config = await gearMachine(1.1003, 1, 4);
        const clock = clocksOfTasks(config, ["fractional"]).find(it => it.id === "euclidean_swings")!;
        expect(plannedTerminalSwingCount(clock.result.output_cycle_plan)).toBe(7 / 4);
        expect(clock).toMatchObject({ rounded: { window_cycle_ticks: 1526, tried_on_its_window_cycle: true }, result: { used_terminal_swing_count: 2 },
            verdict: "stable", assessment: { disturbance_trial: { survives: true } } });
        const starved = { ...clock.result, clock_windows: { ...clock.result.clock_windows, "inserter:1": [{ start: 1, end: 700 }] } };
        const listed = runAlternativeOf({ id: "starved", label: "", description: "", strategy: "euclidean_swings", run: () => starved }, config, quiet)!;
        expect(listed.alternatives.map(it => [it.rounded?.tried_on_its_window_cycle, it.verdict])).toEqual([[true, "unstable"]]);
    });

    it("tightens the enable windows of a clock of Euclidean Swings", async () => {
        // the gear machine with its plates on a belt, 11/3 output swings planned on 1980 ticks
        const chest_fed = await gearMachine(1, 2, 3), ingredient = itemRef("iron-plate");
        const lane = { ingredient, stack_size: 1, lane_end: { kind: "infinite" } };
        const config = await parseConfig(JSON.stringify({ ...chest_fed, format: 2, belts: [{ id: 1, type: "transport-belt", lanes: [lane, lane] }],
            chests: chest_fed.chests!.slice(1), inserters: chest_fed.inserters.map(it => it.source.type === "chest" ? { ...it, source: { type: "belt", id: 1 } } : it) }));
        const clock = clocksOfTasks(config, ["fractional"]).find(it => it.id === "euclidean_swings")!;
        expect(plannedTerminalSwingCount(clock.result.output_cycle_plan)).toBeCloseTo(11 / 3, 9);
        const tightened = runTightenSelectedTask(config, tightenSelectedInputOf(clock)!, { logger: quiet })?.alternatives[0];
        expect(tightened?.verdict).toBe("stable");
        expect(tightened!.assessment.wake_ups_per_minute).toBeLessThan(clock.assessment.wake_ups_per_minute!);
    });

    it("keeps the checks of two clocks apart that differ only in the output swings they were planned with", async () => {
        const config = await gearMachine(1.1, 1, 3);
        const result = generateClockForConfig(config, { logger: quiet, fractional_swings: true });
        const plannedWith = (count: number) => {
            const output_cycle_plan = { ...result.output_cycle_plan };
            setPlannedTerminalSwingCount(output_cycle_plan, count);
            markPlannedWithFractionalSwings(output_cycle_plan);
            return { ...result, output_cycle_plan };
        };
        for (const keyOf of [clockVerificationSignature, disturbanceTrialKey]) {
            expect(keyOf(config, plannedWith(7 / 3))).toBe(keyOf(config, result));
            expect(keyOf(config, plannedWith(9 / 4))).not.toBe(keyOf(config, result));
        }
    });
});

describe("a loss that goes on", () => {
    const hand = 16;
    it.each([
        ["more than a hand, and as much again after it", 40, 80, true],
        ["a hand or less", 16, 32, false],
        ["a dip that has passed: nothing more is missing after it", 40, 40, false],
        ["a dip that is partly made up", 40, 24, false],
        ["more than the setpoint", -40, -80, false],
        ["half as much again, which a slow dip can still make up", 40, 60, false],
    ])("%s", (_, missing, missing_in_twice, goes_on) => {
        expect(lossGoesOn(missing, missing_in_twice, hand)).toBe(goes_on);
    });
});

describe("the places the clock starts at", () => {
    it("are 16, evenly over the window cycle", () => {
        expect(startPlacesOf(960)).toEqual(Array.from({ length: 16 }, (_, index) => index * 60));
        // no gap is more than a tick wider than another
        const places = startPlacesOf(1000);
        const gaps = places.map((place, index) => (places[index + 1] ?? 1000) - place);
        expect(Math.max(...gaps) - Math.min(...gaps)).toBeLessThanOrEqual(1);
    });
    it("are every tick of a window cycle of fewer than 16", () => {
        expect(startPlacesOf(12)).toEqual(Array.from({ length: 12 }, (_, index) => index));
    });
});
