import path from "path";
import { itemRef, type ItemRef } from "../../../src/data/item-ref";
import { expect, test } from "vitest";
import { askCorePart, type PartBuild, type PartHand, type PartStep, type PartStock } from "../core-part";
import { callCorePart } from "../core-backend";
import { readCommittedJson } from "../../committed-data.cjs";

/**
 * src/state/bend-pickup.test.ts asked of the core: the right-bend pickup's lane lengths and arm radius as the core builds
 * them (the part answer's `belt_pickup`), and the native hands from the observed full stock (`seed_stock`, a backpressure
 * stock with its head at the recorded offset) or the observed lane phase (`seed_phase`), each taken by `pickup`. The
 * restart of moving phases (TypeScript's own context method) stays with TypeScript.
 */
type Clip = { game_tick: number; item: string; lane: number; stock: [number, number][][];
    frames: { tick: number; held: number; hand: [number, number] }[] };
const BEND = path.join(__dirname, "../../game/mechanics/belt-bend");
const native = readCommittedJson(path.join(BEND, "right-upstream-hands.json.zst")) as { line_lengths: number[]; clips: Clip[] };
const INSERTER = "inserter:1";

function config(item: string, inside: ItemRef | null = itemRef("superconductor")) {
    return {
        setpoint: { item: { name: "supercapacitor", quality: "normal" }, items_per_second: 1, copies: 1 },
        machines: [{ id: 1, recipe: { name: "supercapacitor", quality: 'normal' as const }, crafting_speed: 89.625, productivity: 175 }],
        inserters: [{ id: 1, prototype: "stack-inserter", quality: "legendary", stack_size: 16,
            source: { type: "belt", id: 1, pickup_layout: "bend-right-upstream", pickup_lane_lines: [1, 2], near_lane: 1 },
            sink: { type: "machine", id: 1 }, filters: [itemRef(item)] }],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: [
            { ingredient: inside, stack_size: 4, lane_end: { kind: "infinite" } },
            { ingredient: itemRef("holmium-plate"), stack_size: 4, lane_end: { kind: "infinite" } }] }],
    };
}
const pickupOf = (build: PartBuild) => build.inserters.find(i => i.id === INSERTER)!.belt_pickup!;

function rawLeftOpen(pickup_lane_lines: number[]) {
    // lane 1 is empty: the holmium plate is on the outer line only
    const raw = config("holmium-plate", null);
    const source = {
        type: "belt", id: 1, pickup_layout: "bend-left-open-side", pickup_length: 1, near_lane: 1, pickup_lane_lines,
        pickup_capture: { status: "supported", model: "belt", model_version: 4, entity_type: "transport-belt" },
    };
    return JSON.parse(callCorePart(JSON.stringify({
        kind: "part", config: JSON.stringify({ ...raw, inserters: [{ ...raw.inserters[0], source }] }), options: "{}", steps: [],
    })));
}

test("the raw native config builds the outer line of a left bend in its second config lane", () => {
    const reply = rawLeftOpen([1, 2]);
    expect(reply, reply.refused ?? "native part reply").toMatchObject({ ok: true, kind: "part" });
    const { lengths, radius } = pickupOf(reply.build as PartBuild);
    expect(lengths).toEqual([106, 295]);
    expect(radius[1]).toHaveLength(295);
    expect(radius[1][0]).toBeCloseTo(Math.hypot(196, 128));
});

test.each([[2, 2], [2], [3]])("the raw native config names malformed physical lines %j", (...lines) => {
    expect(rawLeftOpen(lines)).toMatchObject({ ok: false, refused: expect.stringMatching(/physical.*line/i) });
});

type Row69Clip = {
    case: string;
    stock: number[][][];
    lengths: number[];
    grab: { tick: number; line: number; count: number; position: [number, number] };
};
const row69 = readCommittedJson(path.join(BEND, "row69-first-grabs.json.zst")) as { version: string; trials: Row69Clip[] };

/**
 * The game works out which line an inserter searches first when the inserter finds its belt itself. In the row69 recordings a
 * script gave the inserter its belt, so its first grab searched line 1, and only the later ones the bend's own first line.
 * A simulated inserter always finds its belt itself. Where the bend's own first line is line 2, line 2 is therefore empty
 * until the first grab. Where it is line 1, both ways give line 1, so both lines keep their stock and the first grab tests
 * the choice.
 */
const line1Only = (clip: { case: string; stock: number[][][] }, line: number) =>
    line === 1 || !clip.stock[0].length || firstLine(clip.case) === 1 ? clip.stock[line - 1] : [];

/** The bend's own first line: the outer one, and the inner one where the belt ends. Line 1 is the outer line of a right bend. */
const firstLine = (name: string) => name.startsWith("right-") === !name.includes("-south-") ? 1 : 2;

test.each(row69.trials)("replays the first grab in $case", clip => {
    const positioned = clip.case.includes("positioned");
    // both lines are configured lanes; a line the trial leaves without stock is an empty lane
    const physical = [1, 2];
    const lengths = physical.map(line => clip.lengths[line - 1]);
    const layout = clip.case.startsWith("left-") ? "bend-left-open-side" : "bend-right-open-side";
    const config = {
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 4, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: physical.map(line => ({
            ingredient: clip.stock[line - 1].length ? itemRef("iron-plate") : null, stack_size: 4, lane_end: { kind: "infinite" },
        })) }],
        inserters: [{ id: 1, prototype: "stack-inserter", quality: "legendary", stack_size: 16,
            source: { type: "belt", id: 1, pickup_layout: layout, pickup_lane_lines: physical, near_lane: 1 },
            sink: { type: "chest", id: 1 },
        }],
        chests: [{ id: 1, type: "buffer-chest", prototype: "steel-chest", storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" } }],
    };
    const steps: PartStep[] = physical.map((line, lane) => ({
        seed_fed: { inserter: INSERTER, lane, stacks: line1Only(clip, line), dead_end: false },
    }));
    const parts = clip.grab.tick;
    const wanted = physical.indexOf(clip.grab.line);
    for (let tick = 1; tick <= parts; tick++) {
        // The positioned trial resets stock after each row, before the next update.
        if (positioned && tick > 1) {
            steps.push(...physical.map((line, lane) => ({
                seed_fed: { inserter: INSERTER, lane, stacks: clip.stock[line - 1], dead_end: false },
            } as const)));
        }
        steps.push({ probe_tick: { tick, inserters: false } });
        const readers = physical.map((_, lane) => ({ line: { inserter: INSERTER, lane } }));
        if (tick === parts) steps.push(...readers);
        steps.push({ pickup: { inserter: INSERTER, tick } });
        if (tick === parts) steps.push(...readers);
    }
    const reply = JSON.parse(callCorePart(JSON.stringify({
        kind: "part", config: JSON.stringify(config), options: "{}", steps,
    })));
    expect(reply, reply.refused ?? "native part reply").toMatchObject({ ok: true, kind: "part" });
    const { lengths: built, radius } = pickupOf(reply.build as PartBuild);
    expect(built).toEqual(lengths);
    const observations = reply.answers.filter((answer: unknown) => answer && typeof answer === "object" && "quantity" in answer) as PartHand[];
    expect(observations.map(hand => hand.quantity)).toEqual([...Array(parts - 1).fill(0), clip.grab.count]);
    const before = reply.answers.slice(-2 * physical.length - 1, -physical.length - 1) as number[][][];
    const after = reply.answers.slice(-physical.length) as number[][][];
    const departed = before.map((stock, lane) => stock.filter(([position]) => !after[lane].some(stack => stack[0] === position)));
    expect(departed).toEqual(physical.map((_, lane) => lane === wanted ? [[expect.any(Number), clip.grab.count]] : []));
    const [[position]] = departed[wanted];
    expect(position).toBeGreaterThanOrEqual(clip.grab.position[0]);
    expect(position).toBeLessThanOrEqual(clip.grab.position[1]);
    expect(radius[wanted][position]).toEqual(expect.any(Number));
});

type BendTrial = {
    case: string;
    lengths: number[];
    stock: number[][][];
    feed: Record<number, [number, number, number][]>;
    grabs: [number, number, number, [number, number]][];
};
const full = readCommittedJson(path.join(BEND, "row69-grabs.json.zst")) as { version: string; ticks: number; trials: BendTrial[] };

/** The inserter finds its belt itself: legendary stack inserters released on the stock of the moving-matched trials */
const found = readCommittedJson(path.join(BEND, "found-target-grabs.json.zst")) as typeof full;

/** How far a stack moves on a turbo belt in a tick, in 1/256 tile */
const TURBO_STEP = 32;

function replayGrabs(clip: BendTrial, ticks: number, script_gave_target: boolean) {
    const positioned = clip.case.includes("positioned");
    const dead_end = clip.case.includes("backed") || clip.case.includes("-south-");
    // both lines are configured lanes; a line the trial leaves without stock is an empty lane
    const physical = [1, 2];
    const turn = clip.case.startsWith("left-") ? "left" : "right";
    const approach = clip.case.includes("-north-") ? "upstream" : clip.case.includes("-south-") ? "terminal" : "open-side";
    const config = {
        setpoint: { item: { name: "iron-plate", quality: "normal" }, items_per_second: 4, copies: 1 },
        machines: [],
        belts: [{ id: 1, type: "turbo-transport-belt", lanes: physical.map(line => ({
            ingredient: clip.stock[line - 1].length ? itemRef("iron-plate") : null, stack_size: 4, lane_end: { kind: dead_end ? "dead_end" : "infinite" },
        })) }],
        inserters: [{ id: 1, prototype: "stack-inserter", quality: "legendary", stack_size: 16,
            source: { type: "belt", id: 1, pickup_layout: `bend-${turn}-${approach}`, pickup_lane_lines: physical, near_lane: 1 },
            sink: { type: "chest", id: 1 },
        }],
        chests: [{ id: 1, type: "buffer-chest", prototype: "steel-chest", storage_size: 48, item_filter: { name: "iron-plate", quality: "normal" } }],
    };
    const seedsOf = (stocks: number[][][]): PartStep[] => stocks.map((stacks, lane) => ({ seed_fed: { inserter: INSERTER, lane, stacks, dead_end } }));
    const seeds = seedsOf(clip.stock);
    const waits = script_gave_target && !positioned && firstLine(clip.case) === 2 && clip.stock.every(stacks => stacks.length > 0);
    const first_grab = clip.grabs[0][0];
    const steps = waits ? seedsOf([clip.stock[0], []]) : [...seeds];
    const reads: number[] = [];
    const lines = physical.map((_, lane) => ({ line: { inserter: INSERTER, lane } }));
    for (let tick = 1; tick <= ticks; tick++) {
        if (positioned && tick > 1) steps.push(...seeds);
        steps.push({ probe_tick: { tick, inserters: false } });
        for (const [line, position, count] of clip.feed[tick] ?? []) {
            const lane = physical.indexOf(line + 1);
            if (lane >= 0) steps.push({ feed: { inserter: INSERTER, lane, position, count } });
        }
        reads.push(steps.length);
        steps.push(...lines, { update: { inserter: INSERTER } }, ...lines);
        if (waits && tick === first_grab) {
            const moved = clip.stock[1].map(([position, count]) => [position - TURBO_STEP * tick, count]);
            steps.push({ seed_fed: { inserter: INSERTER, lane: 1, stacks: moved, dead_end } });
        }
    }
    const { answers, build } = askCorePart(config, steps);
    expect(pickupOf(build).lengths).toEqual(physical.map(line => clip.lengths[line - 1]));
    const grabs = reads.flatMap((index, tick) => lines.flatMap((_, lane) => {
        const before = answers[index + lane] as number[][];
        const after = answers[index + lane + physical.length + 1] as number[][];
        return before.flatMap(([position, count]) => {
            const remaining = after.find(stack => stack[0] === position)?.[1] ?? 0;
            return count > remaining ? [{ tick: tick + 1, line: physical[lane], count: count - remaining, position }] : [];
        });
    }));
    const counts = physical.map(line => grabs.filter(grab => grab.line === line).length);
    for (const [index, [tick, line, count, [low, high]]] of clip.grabs.entries()) {
        const observed = grabs[index];
        const at = `grab ${index + 1}, expected at tick ${tick}; simulated line counts ${counts.join("/")}`;
        expect(observed, at).toMatchObject({ tick, line, count });
        expect(observed.position, at).toBeGreaterThanOrEqual(low);
        expect(observed.position, at).toBeLessThanOrEqual(high);
    }
    expect(grabs).toHaveLength(clip.grabs.length);
}

test.each(full.trials)("replays all grabs in $case", clip => replayGrabs(clip, full.ticks, true));

test.each(found.trials)("replays the first grabs of an inserter that finds its belt itself in $case", clip => replayGrabs(clip, found.ticks, false));

test("the core's right-bend lane lengths and arm radius match the two recorded native arcs", () => {
    const { build } = askCorePart(config("superconductor"), []);
    const { lengths, radius } = pickupOf(build);
    expect(lengths.map(length => length / 256)).toEqual(native.line_lengths);
    expect(radius[0][0]).toBeCloseTo(Math.hypot(60, 384));
    // the inner lane runs 67.84 units from the corner, cut off to 67
    expect(radius[1][0]).toBeCloseTo(Math.hypot(-61, 384));
});

/** A clip's frames on the core after the seed steps: the hand each frame, checking the arm's radius where it grabbed */
function replay(clip: Clip, seed: PartStep[], label: string) {
    const steps: PartStep[] = [...seed];
    for (const frame of clip.frames) {
        if (frame.tick > 0) {
            steps.push({ pickup_stock: { inserter: INSERTER, lane: clip.lane - 1, tick: frame.tick } });
            steps.push({ pickup: { inserter: INSERTER, tick: frame.tick } });
        } else steps.push({ hand: { inserter: INSERTER } });
    }
    const { build, answers } = askCorePart(config(clip.item), steps);
    const radius = pickupOf(build).radius;
    let k = seed.length, before = 0;
    for (const frame of clip.frames) {
        let hand: PartHand;
        if (frame.tick > 0) {
            const stack = (answers[k++] as PartStock).peek;
            hand = answers[k++] as PartHand;
            if (hand.quantity > before) {
                // the recording cuts the hand's place off to whole units on each axis: the hand is less than one unit further out
                const [side, ahead] = [Math.abs(frame.hand[0]), frame.hand[1] + 256], rounding = 1e-3;
                const modeled_radius = radius[clip.lane - 1][stack![0]], at = `native hand radius at ${clip.game_tick}/${frame.tick}`;
                expect(modeled_radius, at).toBeGreaterThan(Math.hypot(side, ahead) - rounding);
                expect(modeled_radius, at).toBeLessThan(Math.hypot(side + 1, ahead + 1) + rounding);
            }
        } else hand = answers[k++] as PartHand;
        expect(hand.quantity, `${label}${clip.item} at native ${clip.game_tick}, collection tick ${frame.tick}`).toBe(frame.held);
        before = hand.quantity;
    }
}

test("the core's curved pickup matches all 170 native hands from observed full stock and first arm arrival", () => {
    expect(native.clips).toHaveLength(170);
    const durations: Record<string, number[]> = {};
    for (const clip of native.clips) {
        replay(clip, clip.stock.map((stock, lane) => ({ seed_stock: { inserter: INSERTER, lane, head_offset: stock[0][0] } })), "");
        (durations[clip.item] ??= []).push(clip.frames.at(-1)!.tick);
    }
    expect(new Set(durations.superconductor)).toEqual(new Set([4]));
    expect(new Set(durations["holmium-plate"])).toEqual(new Set([5]));
});

test("the core's curved pickup matches 1,039 full-moving native hands with their observed initial phases", () => {
    const moving = readCommittedJson(path.join(BEND, "right-upstream-moving-hands.json.zst")) as {
        clips: (Clip & { occurrences: number })[]; motion: Record<string, { moving_stack_ticks: number; stationary_stack_ticks: number }>;
    };
    expect(moving.clips.reduce((count, clip) => count + clip.occurrences, 0)).toBe(1039);
    expect(Object.values(moving.motion).every(value => value.moving_stack_ticks > 0 && value.stationary_stack_ticks === 0)).toBe(true);
    const durations: Record<string, number[]> = {};
    for (const clip of moving.clips) {
        replay(clip, clip.stock.map((stock, lane) => ({ seed_phase: { inserter: INSERTER, lane, phase: (stock[0][0] % 64) / 8 } })), "moving ");
        (durations[clip.item] ??= []).push(clip.frames.at(-1)!.tick);
    }
    expect(new Set(durations.superconductor)).toEqual(new Set([4]));
    expect(new Set(durations["holmium-plate"])).toEqual(new Set([7]));
});
