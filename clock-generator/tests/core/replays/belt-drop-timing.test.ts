import path from "path";
import { describe, expect, test } from "vitest";
import { ConfigSchema } from "../../../src/config";
import { itemRef } from "../../../src/data/item-ref";
import type { Config } from "../../../src/config/schema";
import { configForSimulator } from "../../../src/crafting/plan/core-config";
import { type Drop, type Hand, summarise } from "../../game/mechanics/belt-drop-timing/analysis";
import { ALL_RUNS, type DropCase, type DropRun } from "../../game/mechanics/belt-drop-timing/cases";
import { loadRecording, type TrimmedRecording } from "../../game/mechanics/belt-drop-timing/recording";
import { askCorePart, askPartsOfConfig, handOf, type PartStep } from "../core-part";
import { CHEST, configOfCase, firstDifference, recordedCaseHands, replayedCase } from "./belt-drop-kinds";
import { GEOMETRY_EXCEPTIONS } from "./belt-drop-geometry-exceptions";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * The belt drop timing recordings of tests/game/mechanics/belt-drop-timing (a turbo line's inserter: when each hand is picked
 * up, the tick each stack lands and where) set against the core's rules: the cadence of an empty lane, the swing of each
 * inserter kind, and the core's lane traffic with the hand the core gives and the game's own stream. The checks of the
 * recordings alone stay in recordings.test.ts; this file reads no part of the TypeScript simulator.
 */
const DIR = path.resolve(__dirname, "../../game/mechanics/belt-drop-timing");
const cache = new Map<string, TrimmedRecording>();
const recording = (run: string): TrimmedRecording => {
    let loaded = cache.get(run);
    if (!loaded) { loaded = loadRecording(run); cache.set(run, loaded); }
    return loaded;
};
const run = (name: string): DropRun => ALL_RUNS.find(it => it.name === name)!;
const hands = (run_name: string, scenario: string): Hand[] => summarise(recording(run_name), scenario).hands;
const first = (run_name: string, scenario: string): Hand => hands(run_name, scenario)[0];
const offsetsOf = (hand: Hand): number[] => hand.drops.map(drop => drop.tick - hand.drops[0].tick);
const delayOf = (hand: Hand): number => hand.drops[0].tick - hand.pickup;
const LEGENDARY = "legendary-stack";
const name = (approach: string, state: string, kind = LEGENDARY, direction = "east") => `${approach}-${direction}-${kind}-${state}`;

/** The approach and lane state of a case, and the same with the phase of a stream left out (the phase a hand meets depends on the kind's swing) */
const stateOf = (spec: DropCase): string => `${spec.approach} ${spec.name.match(/-(empty|d\d+-p\d|full|queue\d)$/)![1]}`;
const placeOf = (spec: DropCase): string => stateOf(spec).replace(/-p\d$/, "");
const STATES = ["back", "left", "right"].flatMap(approach => ["d50-p0", "d50-p2", "empty", "full"].map(state => `${approach} ${state}`))
    .concat(["empty", "queue2", "queue3", "queue4"].map(state => `front ${state}`)).sort();

const INSERTER = "inserter:1";
const UNITS = 256;
/** A turbo belt's speed in 1/256 tile a tick */
const TURBO = 32;
/** The last tick the stream of a case is modelled to: past the window of a run (the chest is filled at tick 40, a run logs 150 ticks after it) */
const STREAM_UNTIL = 200;

/** An inserter of the kind dropping onto a turbo belt whose lanes hold `belt_stack` items a stack */
function beltConfig(prototype: string, quality: string | undefined, hand: number | undefined, belt_stack: number) {
    return {
        setpoint: { item: { name: "iron-gear-wheel", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: "iron-gear-wheel", quality: 'normal' as const }, crafting_speed: 1, productivity: 0 }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [{ ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: belt_stack }, { ingredient: { name: "iron-gear-wheel", quality: "normal" }, stack_size: belt_stack }] }],
        inserters: [{ id: 1, source: { type: "machine", id: 1 }, sink: { type: "belt", id: 1 }, prototype, quality, stack_size: hand, filters: [{ name: "iron-gear-wheel", quality: "normal" }] }],
    };
}

/** The hand and swing the core gives the inserter of a case on a belt of that stack */
function coreInserter(prototype: string, quality: string | undefined, hand: number | undefined, belt_stack: number): { hand: number; swing_ticks: number } {
    const { build } = askCorePart(beltConfig(prototype, quality, hand, belt_stack), []);
    return { hand: handOf(build, INSERTER, itemRef("iron-gear-wheel")), swing_ticks: build.inserters.find(it => it.id === INSERTER)!.swing_ticks };
}

/** Tiles of the line where a hand drops, from the start of its first slot (probe.lua APPROACHES, and the drop positions the log holds) */
function nominalSpot(approach: string): number | null {
    switch (approach) {
        case "left": case "right": return 3.5;
        case "back": return 0.7;
        case "front": return 7.3;
        default: return null;
    }
}

/** What the stream of a case puts on the line: a stack at the start of the line at each of its ticks, one movement step in */
function streamPositions(spec: DropCase, speed: number, tick0: number): number[] {
    const traffic = spec.traffic;
    if (!traffic) return [];
    const positions: number[] = [];
    for (let t = 1; t <= traffic.stop; t++) {
        if (!traffic.ticks.includes(((t - traffic.phase) % traffic.period + traffic.period) % traffic.period)) continue;
        if (t > STREAM_UNTIL) break;
        // the log's first sample of such a stack is 0.871 tiles from the end of the first slot, one step after the 1/256 tile it was asked for
        positions.push(Math.round(UNITS - 0.871 * UNITS) + (tick0 - t) * speed);
    }
    return positions;
}

/** The ticks a lone empty turbo lane of the core takes a stack at, from tick 0, for a drop spot of `spot_ticks` */
function emptyLaneTicks(spot_ticks: number, until: number): number[] {
    const steps: PartStep[] = [{ traffic: { speed: TURBO, tick: 0, positions: [] } }];
    for (let tick = 0; tick < until; tick++) steps.push({ try_place: { traffic: 0, tick, spot_ticks } });
    return askCorePart(null, steps).answers.slice(1).flatMap((landing, tick) => landing === null ? [] : [tick]);
}

interface Replay { drops: { tick: number; count: number; path: number }[] }

interface Comparison {
    ticks: boolean;
    landings: boolean;
    game: { delay: number; offsets: number[]; counts: number[]; path: number[] };
    sim: { delay: number; offsets: number[]; counts: number[]; path: number[] } | null;
}

function compareHand(hand: Hand, replay: Replay): Comparison {
    const drops: Drop[] = hand.drops;
    const game = {
        delay: drops.length ? drops[0].tick - hand.pickup : -1,
        offsets: drops.map(drop => drop.tick - drops[0].tick), counts: drops.map(drop => drop.count), path: drops.map(drop => drop.path),
    };
    const sim = {
        delay: replay.drops.length ? replay.drops[0].tick - hand.pickup : -1,
        offsets: replay.drops.map(drop => drop.tick - replay.drops[0].tick), counts: replay.drops.map(drop => drop.count),
        path: replay.drops.map(drop => drop.path),
    };
    const same_ticks = sim.delay === game.delay && sim.offsets.join() === game.offsets.join() && sim.counts.join() === game.counts.join();
    const same_landings = sim.path.length === game.path.length && sim.path.every((at, index) => Math.abs(at - game.path[index]) < 1 / 128);
    return { ticks: same_ticks, landings: same_landings, game, sim };
}

/** How long a hand is given to land: as long as the TypeScript replay gave it */
const REPLAY_TICKS = 400;

/**
 * Every case of a run on a straight belt set against the core's lane traffic, for the first hand: one lone traffic a case,
 * holding the case's own stream, a stack of the belt's size each tick it has room from the tick the hand first tries to
 * drop (the pickup and the wait of the same inserter on an empty lane), with the hand the core gives that inserter.
 */
function compareRun(drop_run: DropRun, recorded: TrimmedRecording): (Comparison & { name: string; sim_hand: number })[] {
    const stack_size = (drop_run.force?.belt_stack_size_bonus ?? 3) + 1;
    const cases: { spec: DropCase; hand: Hand; arrival: number; sim_hand: number }[] = [];
    const steps: PartStep[] = [];
    const hands_by_kind = new Map<string, number>();
    for (const spec of drop_run.scenarios) {
        const spot = nominalSpot(spec.approach);
        if (spot === null) continue;
        const hand = summarise(recorded, spec.name).hands[0];
        if (!hand) continue;
        const empty_name = spec.name.replace(/-(d\d+-p\d|full|queue\d)$/, "-empty");
        const empty = summarise(recorded, empty_name).hands[0];
        const arrival = hand.pickup + (empty.drops[0].tick - empty.pickup);
        const kind = `${spec.inserter}/${spec.quality}/${spec.hand}`;
        if (!hands_by_kind.has(kind)) hands_by_kind.set(kind, coreInserter(spec.inserter, spec.quality, spec.hand, stack_size).hand);
        const traffic = cases.length;
        cases.push({ spec, hand, arrival, sim_hand: hands_by_kind.get(kind)! });
        steps.push({ traffic: { speed: TURBO, tick: 0, positions: streamPositions(spec, TURBO, 0) } });
        for (let tick = arrival; tick < arrival + REPLAY_TICKS; tick++) steps.push({ try_place: { traffic, tick, spot_ticks: spot * 8 } });
    }
    const answers = askCorePart(null, steps).answers;
    return cases.map(({ spec, hand, arrival, sim_hand }, k) => {
        const landings = answers.slice(k * (REPLAY_TICKS + 1) + 1, (k + 1) * (REPLAY_TICKS + 1)) as (number | null)[];
        const drops: Replay["drops"] = [];
        let remaining = sim_hand;
        landings.forEach((landing, at) => {
            if (remaining <= 0 || landing === null) return;
            const count = Math.min(stack_size, remaining);
            remaining -= count;
            drops.push({ tick: arrival + at, count, path: landing / UNITS });
        });
        return { name: spec.name, sim_hand, ...compareHand(hand, { drops }) };
    });
}

describe("the probe reproduces the calibrated case (turbo, a side drop, an empty lane, belt stack sizes 1 to 4)", () => {
    const expectations = readCommittedJson(path.join(DIR, "../belt-drop/fixtures/turbo-stacks/speed-expectations.json.zst")) as
        Record<string, { start: number; offsets: number[]; amounts: number[] }[]>;
    const SCENARIO = name("left", "empty");

    test.each([1, 2, 3, 4])("belt stack %i: the ticks are those an empty lane of the core takes a stack at and the earlier calibration's, the stacks land at 3/8, 1/2, then 5/8 of a tile from the end", size => {
        // the hand the core gives a legendary stack inserter on this belt, cut to whole belt stacks
        const effective = coreInserter("stack-inserter", "legendary", 16, size).hand;
        // from the first drop, a stack at each tick the lane has room until the hand is empty
        const expected = emptyLaneTicks(nominalSpot("left")! * 8, 64).slice(0, Math.ceil(effective / size));
        for (const run_name of [`validation-${size}`, `stack-${size}`]) {
            const list = hands(run_name, SCENARIO);
            expect(list.length, run_name).toBeGreaterThanOrEqual(2);
            const calibrated = expectations[`turbo/${size}`];
            for (const [index, hand] of list.slice(0, 2).entries()) {
                expect(hand.held, `${run_name} hand ${index}`).toBe(effective);
                expect(offsetsOf(hand), `${run_name} hand ${index}`).toEqual(expected);
                expect(offsetsOf(hand), `${run_name} hand ${index}`).toEqual(calibrated[index].offsets);
                expect(hand.drops.map(drop => drop.count), `${run_name} hand ${index}`).toEqual(calibrated[index].amounts);
                expect(delayOf(hand), `${run_name} hand ${index}`).toBe(4);
                expect(new Set(hand.drops.map(drop => drop.lane)), `${run_name} hand ${index}`).toEqual(new Set([2]));
                expect(hand.drops.map(drop => drop.position), `${run_name} hand ${index}`)
                    .toEqual(hand.drops.map((_, at) => Math.min(5 / 8, 3 / 8 + at / 8)));
            }
            // a hand is picked up as the earlier calibration's next hand starts to drop, less the four ticks to the drop
            expect(list[1].pickup - list[0].pickup, run_name).toBe(calibrated[1].start - calibrated[0].start);
        }
    });
});

describe("the other inserter kinds", () => {
    // [hand, delay from pickup to the first drop at normal and at legendary quality, items in each drop at belt stack 1 / 3 / 4]
    const KINDS: Record<string, [number, number, number, [number, number, number]]> = {
        inserter: [4, 35, 14, [1, 1, 1]],
        "long-handed-inserter": [4, 24, 9, [1, 1, 1]],
        "fast-inserter": [4, 12, 4, [1, 1, 1]],
        "bulk-inserter": [12, 12, 4, [1, 1, 1]],
        "stack-inserter": [16, 12, 4, [1, 3, 4]],
    };
    test.each(Object.keys(KINDS))("%s", prototype => {
        const [hand, normal, legendary, items] = KINDS[prototype];
        for (const [index, size] of [1, 3, 4].entries()) for (const [quality, delay] of [["normal", normal], ["legendary", legendary]] as const) {
            const label = `${prototype}-${quality}`;
            const h = first(`kinds-${size}`, name("left", "empty", label));
            const effective = prototype === "stack-inserter" && size === 3 ? 15 : hand;
            // the hand is what the research gives the kind; only the stack inserter's is cut to whole belt stacks
            expect(h.held, `${label} ${size}`).toBe(effective);
            expect(delayOf(h), `${label} ${size}`).toBe(delay);
            // the engine's swing from a chest to a belt (the core's swing of the kind and quality, one tick to pick up) is the wait to the first drop
            expect(delay, `${label} swing`).toBe(coreInserter(prototype, quality, undefined, size).swing_ticks + 1);
            expect([...new Set(h.drops.map(drop => drop.count))], `${label} ${size}`).toEqual([items[index]]);
            expect(h.drops.length, `${label} ${size}`).toBe(effective / items[index]);
            // the cadence of the drops is the belt's, whatever the kind
            const cadence = [0, 1, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 26, 28].slice(0, h.drops.length);
            expect(offsetsOf(h), `${label} ${size}`).toEqual(cadence);
        }
    });
});

describe("the core's lane rule against the game (the core's lane traffic, with the hand the core gives and the game's own stream)", () => {
    // [cases on a straight line, those the core reproduces: the ticks and the landings of the first hand]
    const COUNTS: Record<string, [number, number]> = {
        "stack-1": [82, 68], "stack-2": [82, 68], "stack-3": [82, 68], "stack-4": [82, 72],
    };
    test.each(Object.keys(COUNTS))("%s", run_name => {
        const results = compareRun(run(run_name), recording(run_name));
        expect([results.length, results.filter(result => result.ticks && result.landings).length]).toEqual(COUNTS[run_name]);
    });

    test("an empty lane beside the line or behind its first tile: the core agrees at every stack size and from every direction", () => {
        for (const run_name of ["stack-1", "stack-2", "stack-3", "stack-4"]) {
            const results = compareRun(run(run_name), recording(run_name));
            for (const result of results.filter(it => /^(left|right|back)-\w+-legendary-stack-empty$/.test(it.name))) {
                expect(result.ticks && result.landings, `${run_name} ${result.name}`).toBe(true);
            }
        }
    });

    test("a full lane and a lane with a stack in two: the core agrees (50%: 16 of 16 and 75%: 31 of 32 first hands on each side, per stack size)", () => {
        for (const run_name of ["stack-1", "stack-2", "stack-3", "stack-4"]) {
            const results = compareRun(run(run_name), recording(run_name));
            const of = (pattern: RegExp) => results.filter(it => pattern.test(it.name));
            expect(of(/^(left|right|back)-east-legendary-stack-(d50|full)/).every(it => it.ticks && it.landings), run_name).toBe(true);
            expect(of(/^(left|right)-east-legendary-stack-d75/).every(it => it.ticks && it.landings), run_name).toBe(true);
        }
    });

    test("a lane with a stack in four: the core disagrees in the phases where a stack of the stream is within a tile of the drop position when the second stack lands", () => {
        const results = compareRun(run("stack-1"), recording("stack-1"));
        const wrong = results.filter(it => /-d25-/.test(it.name) && !(it.ticks && it.landings)).map(it => it.name.replace("-east-legendary-stack", ""));
        expect(wrong).toEqual(["left-d25-p4", "left-d25-p6", "right-d25-p4", "right-d25-p6", "back-d25-p2", "back-d25-p4"]);
        const left = results.find(it => it.name === name("left", "d25-p4"))!;
        expect(left.game.offsets.slice(0, 4)).toEqual([0, 1, 4, 6]);
        expect(left.sim!.offsets.slice(0, 4)).toEqual([0, 2, 4, 6]);
    });

    test("a line that ends at the inserter: the core lets the whole hand land, the game stops after the last tile is full", () => {
        const results = compareRun(run("stack-1"), recording("stack-1"));
        const front = results.find(it => it.name === name("front", "empty"))!;
        expect(front.game.counts.length).toBe(4);
        expect(front.sim!.counts.length).toBe(16);
    });
});

/**
 * The geometry cases of the kinds runs (turbo, normal and legendary: 16 cases for each of the 10 kind and quality pairs a
 * run) through the core's tick: the config of the case, the line seeded with the probe's stream and queue, the chest
 * filled at the run's tick. Every pickup, held count and drop to the end of the run is compared. A case either matches or
 * is listed in belt-drop-geometry-exceptions.ts with the first thing that differs.
 */
describe.each(["kinds-1", "kinds-3", "kinds-4"])("the geometry cases of %s through the core's tick", run_name => {
    const drop_run = run(run_name);
    const belt_stack = (drop_run.force?.belt_stack_size_bonus ?? 3) + 1;
    const difference = (spec: DropCase): string | null =>
        firstDifference(recordedCaseHands(recording(run_name).scenarios[spec.name]!.hands), replayedCase(spec, belt_stack, drop_run.go, drop_run.ticks));
    const others = drop_run.scenarios.filter(spec => spec.inserter !== "stack-inserter");
    const controls = drop_run.scenarios.filter(spec => spec.inserter === "stack-inserter");
    const fullFront = (spec: DropCase) => spec.approach === "front" && spec.queue === 4;

    test("128 cases of the four other kinds and 32 of the stack inserter, 16 for each kind and quality", () => {
        expect([others.length, controls.length]).toEqual([128, 32]);
        const pairs = new Map<string, string[]>();
        for (const spec of drop_run.scenarios) pairs.set(`${spec.inserter} ${spec.quality}`, [...pairs.get(`${spec.inserter} ${spec.quality}`) ?? [], stateOf(spec)]);
        expect(pairs.size).toBe(10);
        for (const states of pairs.values()) expect(states.sort()).toEqual(STATES);
    });

    test.each(drop_run.scenarios.filter(fullFront).map(spec => [spec.name, spec] as const))("a full front queue retains the hand in %s", (_, spec) => {
        const game = recordedCaseHands(recording(run_name).scenarios[spec.name]!.hands);
        expect(game).toHaveLength(1);
        const first = game[0]!;
        expect(first.pickup).toBeGreaterThan(40);
        expect(first.held).toBeGreaterThan(0);
        expect(first.drops).toEqual([]);

        const core = replayedCase(spec, belt_stack, drop_run.go, drop_run.ticks);
        expect(firstDifference(game, core)).toBeNull();
        expect(core.hands).toEqual([first]);
        expect(core.pending).toBe(first.held);
    });

    test.each(others.filter(spec => !fullFront(spec)).map(spec => [spec.name, spec] as const))("%s", (_, spec) => {
        expect(difference(spec)).toBe(GEOMETRY_EXCEPTIONS[`${run_name} ${spec.name}`] ?? null);
    });

    test.each(controls.filter(spec => !fullFront(spec)).map(spec => [spec.name, spec] as const))("the control %s", (_, spec) => {
        expect(difference(spec)).toBe(GEOMETRY_EXCEPTIONS[`${run_name} ${spec.name}`] ?? null);
    });

    test("a listed case of another kind is on an approach and a lane state on which the legendary stack inserter's is listed", () => {
        const listed = (spec: DropCase) => `${run_name} ${spec.name}` in GEOMETRY_EXCEPTIONS;
        const of_controls = new Set(controls.filter(spec => spec.quality === "legendary").filter(listed).map(placeOf));
        expect(others.filter(listed).filter(spec => !of_controls.has(placeOf(spec))).map(spec => spec.name)).toEqual([]);
    });
});

test("every listed geometry exception names a case of the kinds runs", () => {
    const names = new Set(["kinds-1", "kinds-3", "kinds-4"].flatMap(run_name => run(run_name).scenarios.map(spec => `${run_name} ${spec.name}`)));
    expect(Object.keys(GEOMETRY_EXCEPTIONS).filter(key => !names.has(key))).toEqual([]);
});

describe.each([1, 2, 3, 4])("front calibration with belt stack %i through the core's tick", belt_stack => {
    const drop_run = run(`stack-${belt_stack}`);
    test.each(drop_run.scenarios.filter(spec => spec.approach === "front").map(spec => [spec.name, spec] as const))("%s", (_, spec) => {
        const game = recordedCaseHands(recording(drop_run.name).scenarios[spec.name]!.hands);
        expect(game[0]?.held).toBeGreaterThan(0);
        expect(firstDifference(game, replayedCase(spec, belt_stack, drop_run.go, drop_run.ticks))).toBeNull();
    });
});

function fullFrontConfig() {
    const spec = run("kinds-4").scenarios.find(spec => spec.name === name("front", "queue4", "stack-inserter-legendary"))!;
    return configOfCase(spec, 4);
}

test("a saved front drop keeps its queue while the same position on the flowing lane takes a stack", () => {
    const config = fullFrontConfig();
    const front = config.inserters[0]!;
    config.inserters.push(
        { ...front, id: 2, sink: { type: "belt", id: 1, drop: { lane: 1, position: 7.3 } } },
        { ...front, id: 3, sink: { type: "belt", id: 1, drop: { lane: 2, position: 3.5 } } },
    );
    config.belts[0]!.lanes[0].lane_end = { kind: "infinite" };
    config.belts[0]!.lanes[1]!.lane_end = { kind: "dead_end" };
    const saved = JSON.parse(JSON.stringify(config));
    const loaded = ConfigSchema.parse(saved);
    expect(loaded.inserters[0]!.sink).toMatchObject({ drop: { lane: 2, position: 7.3, front_end_position: 8 } });
    const queue = [2048, 1984, 1920, 1856];
    const tick = 20;
    const startup: PartStep[] = [
        { container_set: { container: CHEST, item: { name: "iron-plate", quality: "normal" }, quantity: 0 } },
        ...["inserter:1", "inserter:2"].map(inserter => ({ seed_drop: { inserter, tick: 0, positions: queue, spot_ticks: 7.3 * 8 } })),
        ...Array.from({ length: tick }, (): PartStep => ({ tick: {} })),
    ];
    const drops = ["inserter:1", "inserter:2", "inserter:3"].flatMap((inserter): PartStep[] => [
        { hold: { inserter, item: { name: "iron-plate", quality: "normal" }, quantity: 16 } },
        { drop_room: { inserter } },
        { drop: { inserter, tick } },
        { hand: { inserter } },
    ]);
    const { answers } = askPartsOfConfig(configForSimulator(loaded), [
        ...startup, { watch_drops: {} }, ...drops,
        { drop_traffic: { inserter: "inserter:1", tick } },
        { drop_traffic: { inserter: "inserter:2", tick } },
        { drops: { inserter: "inserter:1" } },
        { drops: { inserter: "inserter:2" } },
        { drops: { inserter: "inserter:3" } },
    ]);
    expect(answers.slice(startup.length + 1)).toEqual([
        null, false, 16, { item: itemRef("iron-plate"), quantity: 16, picked: 0, dropped: 0 },
        null, true, 12, { item: itemRef("iron-plate"), quantity: 12, picked: 0, dropped: 4 },
        null, true, 12, { item: itemRef("iron-plate"), quantity: 12, picked: 0, dropped: 4 },
        [...queue, 928], [1901], [], [[tick, 1, 1901, 4]], [[tick, 2, 928, 4]],
    ]);
});

function frontConfigAt(position: number, front_end_position: number, type: Config["belts"][number]["type"] = "turbo-transport-belt") {
    const config = fullFrontConfig();
    config.belts[0]!.type = type;
    config.inserters[0]!.sink = { type: "belt", id: 1, drop: { lane: 2, position, front_end_position } };
    return config;
}

const front_admission = {
    "TS config parser": (config: Config) => ConfigSchema.parse(config),
    "direct Rust build": (config: Config) => askPartsOfConfig(config, []),
};

describe.each(Object.entries(front_admission))("front end declarations through %s", (_, admit) => {
    test.each([7.0, 7.125, 7.25, 7.5])("refuse an unrecorded position %s", position => {
        expect(() => admit(frontConfigAt(position, 8))).toThrow(
            new RegExp(`sink\\.drop\\.front_end_position.*position ${String(position).replace(".", "\\.")}\\b.*179/256`, "i"),
        );
    });

    test.each([[7.3, 8], [7.30078125, 8], [-0.697265625, 0]])("accept position %s with end %s", (position, end) => {
        expect(() => admit(frontConfigAt(position, end))).not.toThrow();
    });

    test("refuse the off-tile position first", () => {
        expect(() => admit(frontConfigAt(6.5, 8))).toThrow(/last tile/i);
    });

    test.each(["transport-belt", "fast-transport-belt", "express-transport-belt"] as const)("refuse a front declaration on a %s", type => {
        expect(() => admit(frontConfigAt(7.3, 8, type))).toThrow(/sink\.drop\.front_end_position.*turbo/i);
    });

    test("refuse conflicting ends with two individually supported positions", () => {
        const config = frontConfigAt(7.3, 8);
        expect(() => admit(frontConfigAt(7.55, 8.25))).not.toThrow();
        config.inserters.push({
            ...config.inserters[0]!, id: 2,
            sink: { type: "belt", id: 1, drop: { lane: 2, position: 7.55, front_end_position: 8.25 } },
        });
        expect(() => admit(config)).toThrow(/conflicting front end positions/i);
    });
});
