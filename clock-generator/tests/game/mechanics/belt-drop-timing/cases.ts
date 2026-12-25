/** One inserter of probe.lua dropping a full hand from a chest onto a turbo line */
export interface DropCase {
    name: string;
    /** Where the inserter stands (probe.lua APPROACHES) */
    approach: Approach;
    /** The way the line runs */
    direction: "north" | "east" | "south" | "west";
    inserter: string;
    quality?: string;
    /** The hand to force, 16 for the legendary stack inserter of the calibration */
    hand?: number;
    /** Copper stacks put on both lanes at the start of the line from tick 1 to `stop`: at the ticks of `ticks` in every `period`, shifted by `phase` */
    traffic?: {ticks: number[]; period: number; phase: number; stop: number; /** How far along the line each of `ticks` is put, in 1/256 tile (default 0) */ ahead?: number[]};
    /** Copper stacks on each lane at the end of a dead-end line, put there before the chest is filled */
    queue?: number;
    /** Tick this line's chest is filled, when not the run's; its stream and its log move with it */
    go?: number;
    /** Tick the line is built, when not before the first */
    build?: number;
    /** Free slots between the underground ends (default 2) */
    tunnel?: number;
    /** Belts that lead into the line before slot 0 */
    lead?: number;
    /** A machine of three tiles whose output the inserter takes, in place of the chest */
    source?: string;
    /** Every line is filled with standing stacks when it is built */
    fill?: boolean;
    /** The sink empties the last piece only every so many ticks */
    gate?: number;
    /** Log every line of every piece */
    whole?: boolean;
    /** Log which neighbouring lines the game holds as one */
    joins?: boolean;
    /** Iron plates in the source (default 64); with 0 the hand never drops */
    items?: number;
    /** Ticks logged after the chest is filled, when not the run's */
    ticks?: number;
    /** Log only the hand, and only when it changes */
    brief?: boolean;
    /** The slot an inserter beside a straight line drops in (default 3) */
    drop_slot?: number;
    /** A side belt of four pieces onto the line from this side, or one from each */
    side?: "left" | "right" | "both";
    /** The slot the side belt runs onto (default 3) */
    side_slot?: number;
    /** The stream of the side belt, on both its lanes */
    side_traffic?: DropCase["traffic"];
    /** Log this lane of the line alone, the last piece of a side belt, and every stack of the hand */
    lane?: 1 | 2;
    /** A straight line that ends without a sink */
    dead_end?: boolean;
    /** Copper stacks standing on `lane` from the end of the line backwards, over as many pieces as they need */
    backlog?: number;
    /** From tick `first` on `counts[k]` stacks of `lane` are removed, then `gaps[k]` ticks pass: those furthest along, or the first not past `at` (1/256 tile from the line's start) */
    take?: {first: number; gaps: number[]; counts: number[]; at?: number};
    /** An inserter across the line that takes from it beside `slot`, from tick `from` on */
    consumer?: {name: string; quality?: string; hand?: number; slot: number; from: number};
    /** A second inserter of the same kind and hand on the same side, which drops on the same lane onto the belt in `slot`: `items` copper plates come into its chest at the fill and then `every` so many ticks */
    second?: {slot: number; items: number; every: number};
    /** The stream runs on `lane` only */
    one_lane?: boolean;
    /** The bend's line, after `gap` straight belts, runs from the side onto a belt (or an underground end) that runs along the line's first belts or against them */
    onto?: {way: "along" | "against"; gap?: 1; entity?: "entrance" | "exit"; /** Copper stacks put on the start of its lane next to the bend: [tick on the clock of `puts`, 1/256 tile along] */ puts?: [number, number][]};
    /** Copper stacks put on the start of the line, or of the piece named: [tick, 1/256 tile along, lane, slot]; tick 1 of this clock is 39 ticks before the fill, as for every stream */
    puts?: [tick: number, ahead: number, lane: 1 | 2, /** On the piece in this slot, not on the first one */ slot?: number][];
    /** The sink is emptied every tick before tick `free` after the fill, then only at `ticks` */
    drain?: {free: number; ticks: number[]};
    /** The belt stack size of this scenario, when not the run's */
    belt_stack?: 1 | 2 | 3 | 4;
    /** In place of an approach: a line of any pieces with several hands and side belts */
    path?: DropPath;
}

export type Approach =
    | "path"
    | "left" | "right" | "back" | "front"
    | "entrance-left" | "entrance-right" | "exit-left" | "exit-right"
    | "entrance-from-upstream" | "entrance-from-downstream" | "exit-from-upstream" | "exit-from-downstream" | BendApproach;
/** A bend in slot 3: from `beside` (upstream of the way it faces out) or `facing` (opposite the belt that feeds it), and from in `front` of one that ends the line;
 *  a long-handed inserter two slots away, `over` the way the bend faces out or `behind` the belt that feeds it, drops on the outer lane */
type BendApproach = `bend-${"left" | "right"}-${"beside" | "facing" | "end-front" | "end-beside" | "end-facing" | "over" | "behind"}`;

/** One game run: the lines built side by side, logged every tick from just before the chest is filled */
export interface DropRun {
    name: string;
    /** Tick the chest is filled; the inserter picks up in the next */
    go: number;
    /** Ticks logged after it */
    ticks: number;
    force?: {inserter_stack_size_bonus?: number; bulk_inserter_capacity_bonus?: number; belt_stack_size_bonus?: number};
    scenarios: DropCase[];
    /** The recording also keeps the lane around the drop spot, and which lines the game held as one */
    lane?: boolean;
    /** Scenarios that did not test what their name says. They are built, so that every other one stands where it was recorded, but not kept or compared */
    left_out?: string[];
}

/** Belt speed in 1/256 tile a tick */
export const STEP = 32;

export const GO = 40;
export const TICKS = 150;

/** Approaches whose line flows on to a sink, and the two that end it (the inserter faces the end) */
export const FLOWING: Approach[] = ["left", "right", "back", "entrance-left", "entrance-right", "exit-left", "exit-right",
    "entrance-from-upstream", "entrance-from-downstream", "exit-from-upstream"];
export const DEAD_ENDS: Approach[] = ["front", "exit-from-downstream"];

/** Traffic on the receiving lane, as stacks a window cycle of the belt's quarter-tile stack spacing (2 ticks on turbo) */
export const DENSITIES = {
    d25: {ticks: [0], period: 8, phases: [0, 1, 2, 3, 4, 5, 6, 7]},
    d50: {ticks: [0], period: 4, phases: [0, 1, 2, 3]},
    d75: {ticks: [0, 2, 4], period: 8, phases: [0, 1, 2, 3, 4, 5, 6, 7]},
} as const;
/** A stack every 2 ticks is the lane at full density; it stops when the hand has waited a while, so the gap's arrival is measured */
export const FULL_STOP = GO + 20;


/** The cases of one inserter kind on every approach and lane state */
function matrix(kind: Partial<DropCase> & {inserter: string; label: string}): DropCase[] {
    const cases: DropCase[] = [];
    const base = {inserter: kind.inserter, quality: kind.quality, hand: kind.hand};
    const named = (approach: Approach, direction: DropCase["direction"], state: string) =>
        `${approach}-${direction}-${kind.label}-${state}`;
    for (const approach of [...FLOWING, ...DEAD_ENDS]) cases.push({name: named(approach, "east", "empty"), approach, direction: "east", ...base});
    for (const approach of FLOWING) {
        for (const [label, density] of Object.entries(DENSITIES)) for (const phase of density.phases) {
            cases.push({name: named(approach, "east", `${label}-p${phase}`), approach, direction: "east", ...base,
                traffic: {ticks: [...density.ticks], period: density.period, phase, stop: 10_000}});
        }
        cases.push({name: named(approach, "east", "full"), approach, direction: "east", ...base,
            traffic: {ticks: [0], period: 2, phase: 0, stop: FULL_STOP}});
    }
    for (const approach of DEAD_ENDS) for (const queue of [2, 3, 4]) {
        cases.push({name: named(approach, "east", `queue${queue}`), approach, direction: "east", ...base, queue});
    }
    return cases;
}

/** The other three ways the line can run, from each side and end, empty: the lane and the ticks do not depend on it */
function orientations(kind: {inserter: string; label: string; quality?: string; hand?: number}): DropCase[] {
    const base = {inserter: kind.inserter, quality: kind.quality, hand: kind.hand};
    return (["north", "south", "west"] as const).flatMap(direction => (["left", "right", "back", "front"] as const).map((approach): DropCase =>
        ({name: `${approach}-${direction}-${kind.label}-empty`, approach, direction, ...base})));
}

const LEGENDARY_STACK = {inserter: "stack-inserter", quality: "legendary", hand: 16, label: "legendary-stack"};

/** The legendary stack inserter of the calibration at belt stack sizes 1 to 4 (the force's bonus, research unchanged) */
export const STACK_RUNS: DropRun[] = ([1, 2, 3, 4] as const).map(size => ({
    name: `stack-${size}`, go: GO, ticks: TICKS, force: {belt_stack_size_bonus: size - 1},
    scenarios: [...matrix(LEGENDARY_STACK), ...orientations(LEGENDARY_STACK)],
}));

/** The calibrated case alone (turbo, the side the scaffold has, east, an empty lane) for the check that the probe agrees with it */
export const VALIDATION_RUNS: DropRun[] = ([1, 2, 3, 4] as const).map(size => ({
    name: `validation-${size}`, go: GO, ticks: TICKS, force: {belt_stack_size_bonus: size - 1},
    scenarios: [{name: "left-east-legendary-stack-empty", approach: "left", direction: "east", inserter: "stack-inserter", quality: "legendary", hand: 16}],
}));

/**
 * The other inserter kinds, with the save's research (hands of 4, 12 and 16) and no forced hand: the four electric prototypes
 * beside the stack inserter, at normal and legendary quality (the burner inserter needs fuel and is refused), on the straight
 * line from each side and end, in four lane states, at belt stack sizes 1, 3 and 4 (3 is the one a hand of 4 does not divide). The long-handed inserter stands two slots away.
 */
const KIND_PROTOTYPES = ["inserter", "long-handed-inserter", "fast-inserter", "bulk-inserter", "stack-inserter"] as const;
const KIND_QUALITIES = ["normal", "legendary"] as const;
function kindCases(): DropCase[] {
    const cases: DropCase[] = [];
    for (const inserter of KIND_PROTOTYPES) for (const quality of KIND_QUALITIES) {
        const base = {inserter, quality};
        const named = (approach: Approach, state: string) => `${approach}-east-${inserter}-${quality}-${state}`;
        for (const approach of ["left", "right", "back"] as const) {
            cases.push({name: named(approach, "empty"), approach, direction: "east", ...base});
            for (const phase of [0, 2]) cases.push({name: named(approach, `d50-p${phase}`), approach, direction: "east", ...base,
                traffic: {ticks: [0], period: 4, phase, stop: 10_000}});
            cases.push({name: named(approach, "full"), approach, direction: "east", ...base, traffic: {ticks: [0], period: 2, phase: 0, stop: FULL_STOP}});
        }
        cases.push({name: named("front", "empty"), approach: "front", direction: "east", ...base});
        for (const queue of [2, 3, 4]) cases.push({name: named("front", `queue${queue}`), approach: "front", direction: "east", ...base, queue});
    }
    return cases;
}
export const KIND_RUNS: DropRun[] = ([1, 3, 4] as const).map(size => ({
    name: `kinds-${size}`, go: GO, ticks: TICKS, force: {belt_stack_size_bonus: size - 1}, scenarios: kindCases(),
}));

/** The room a stack takes on a lane, in 1/256 tile */
export const SPACING = 64;
/** A stream with a stack in one of every `places` places of the lane */
const everyPlaces = (places: number) => ({ticks: [0], ahead: [0], period: places * SPACING / STEP});

/**
 * Streams for a test of the landing rule, made only when DROP_TIMING_RUNS names the run. Every stack is asked for once, by the place it
 * reaches in one tick: the tick a hand first tries to drop, a place being in 1/256 tile along the line. The places are drawn by a seeded generator, so the cases are the same in every run.
 */
const FIRST_TRY = 5;
const SPOTS = {left: 896, right: 896, back: 179} as const;
type Side = keyof typeof SPOTS;
/** The tick the second hand first tries to drop when the lane was empty for the first */
const SECOND_TRY = 81;

function random(seed: number): (from: number, to: number) => number {
    let state = seed;
    return (from, to) => {
        state = (state + 0x6d2b79f5) | 0;
        let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
        return from + Math.floor(((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296 * (to - from + 1));
    };
}
/** Stacks that stand at `places` in tick `at` if nothing holds them up */
function streamAt(at: number, places: number[]): NonNullable<DropCase["traffic"]> {
    const ticks: number[] = [], ahead: number[] = [];
    for (const place of [...places].sort((a, b) => b - a)) {
        const steps = Math.floor((place - 1 - STEP) / STEP);
        if (at - steps < 1) throw new Error(`a stack cannot reach ${place} by tick ${at}`);
        ticks.push(at - steps);
        ahead.push(place - 1 - STEP - steps * STEP);
    }
    return {ticks, ahead, period: 1_000_000, phase: 0, stop: 10_000};
}

function landingCases(): DropCase[] {
    const at = GO + FIRST_TRY, draw = random(7001);
    const {label, ...base} = LEGENDARY_STACK;
    const cases: DropCase[] = [];
    const add = (approach: Side, state: string, places?: number[], tick = at) =>
        cases.push({name: `${approach}-east-${label}-${state}`, approach, direction: "east", ...base, ...(places && {traffic: streamAt(tick, places)})});
    const sides = ["left", "right", "back"] as const;
    for (const side of sides) add(side, "empty");
    // a lone stack on the drop spot, just behind it and just before it, for the first hand and for the second
    for (const side of sides) for (const off of [-2, -1, 0, 1, 2]) add(side, `lone${off}`, [SPOTS[side] + off]);
    for (const side of sides) for (const off of [-1, 0, 1]) add(side, `second${off}`, [SPOTS[side] + off], SECOND_TRY);
    // a stack on the spot behind another one
    for (const side of ["left", "back"] as const) for (const gap of new Set([64, 65, 72, 64 + STEP / 2, 63 + STEP, 64 + STEP, 65 + STEP, 96 + STEP]))
        add(side, `spot-behind${gap}`, [SPOTS[side] + gap, SPOTS[side]]);
    // two stacks near the spot, their gap up to a step wider than a stack, and a third far behind
    for (const [side, count] of [["left", 30], ["right", 10], ["back", 10]] as const) for (let k = 0; k < count; k++) {
        const lead = SPOTS[side] + draw(0, STEP + 64), next = lead - 64 - draw(1, STEP + 12);
        add(side, `pair${k}`, [lead, next, next - draw(200, 500)]);
    }
    // long streams with uneven gaps, at every place between the steps
    const last = SPOTS.left + 300;
    for (const [side, count] of [["left", 24], ["right", 12], ["back", 24]] as const) for (let k = 0; k < count; k++) {
        const places: number[] = [];
        for (let place = last - draw(0, 255); place > 1 + STEP - (TICKS + GO - at) * STEP;) {
            places.push(place);
            const kind = draw(0, 3);
            place -= 64 + (k % 3 === 2 ? draw(0, 400) : kind === 0 ? 0 : kind === 1 ? draw(1, STEP + 8) : draw(0, k % 3 === 0 ? 128 : 224));
        }
        add(side, `uneven${k}`, places);
    }
    // even streams that stand at other places between the steps than one past a multiple of eight
    for (const side of ["left", "back"] as const) for (const [state, gaps] of [["d25", [256]], ["d50", [128]], ["d75", [64, 64, 128]]] as const) for (let k = 0; k < 4; k++) {
        const places: number[] = [], start = last - 8 * draw(0, 31) + [2, 3, 4, 7][k]! - 4;
        for (let place = start, n = 0; place > 1 + STEP - (TICKS + GO - at) * STEP; place -= gaps[n++ % gaps.length]!) places.push(place);
        add(side, `${state}-other${k}`, places);
    }
    // from behind, a lone stack around the start of the next piece; one state repeated in other cells, alone, behind another and before another
    const border = 256;
    for (let place = border - 1; place <= SPOTS.back + STEP + 65; place++) add("back", `border${place}`, [place]);
    for (let k = 0; k < 14; k++) add("back", `border257-again${k}`, [257]);
    for (let k = 0; k < 7; k++) add("back", `border257-led${k}`, [321, 257]);
    for (let k = 0; k < 7; k++) add("back", `border257-followed${k}`, [257, 129]);
    return cases;
}
const LANDING_RUN: DropRun = {name: "landing-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 0}, lane: true, scenarios: landingCases()};

/**
 * Underground ends on lines of different age, made only when DROP_TIMING_RUNS names the run. Every state is built three ways: `early`, the chest is
 * filled 40 ticks after the line was built, as in the stack runs; `late`, on a line 640 ticks old; and `fresh`, at the tick of `late` on a line that
 * is then 40 ticks old. Cells of one state differ in that alone; cells of one age differ from the empty cell in what their name says.
 */
const LATE = 640;
const AGES = {early: {}, late: {go: LATE}, fresh: {go: LATE, build: LATE - GO}} as const;
type Age = keyof typeof AGES;
const ENDS: Approach[] = ["entrance-left", "entrance-right", "entrance-from-upstream", "entrance-from-downstream", "exit-left", "exit-right", "exit-from-upstream", "exit-from-downstream"];
function ageCases(): DropCase[] {
    const {label, ...base} = LEGENDARY_STACK, cases: DropCase[] = [];
    const add = (approach: Approach, state: string, ages: readonly Age[], more: Partial<DropCase> = {}) => {
        for (const age of ages) cases.push({name: `${approach}-east-${label}-${state}-${age}`, approach, direction: "east", ...base, whole: true, joins: true, ...AGES[age], ...more});
    };
    const all = ["early", "late", "fresh"] as const, two = ["early", "late"] as const;
    for (let copy = 0; copy < 3; copy++) for (const approach of ENDS) add(approach, `empty${copy}`, all);
    for (const approach of ["left", "back", "front"] as const) add(approach, "empty", all);
    // from behind on a straight line: a lone stack just over the start of the next piece
    for (let copy = 0; copy < 10; copy++) add("back", `border${copy}`, all, {traffic: streamAt(GO + FIRST_TRY, [257])});
    // what the inserter takes from
    for (const approach of ["exit-left", "entrance-left"] as const) add(approach, "furnace", two, {source: "electric-furnace"});
    add("exit-from-upstream", "tunnel4-chest", two, {tunnel: 4});
    add("exit-from-upstream", "tunnel4-furnace", two, {tunnel: 4, source: "electric-furnace"});
    // the length of the tunnel
    for (const approach of ["exit-left", "entrance-left"] as const) for (const tunnel of [0, 1, 6]) add(approach, `tunnel${tunnel}`, two, {tunnel});
    add("exit-from-upstream", "tunnel6", two, {tunnel: 6});
    // belts that lead into the entrance (an inserter behind it leaves no room for them)
    for (const approach of ENDS) if (approach !== "entrance-from-upstream") add(approach, "lead3", two, {lead: 3});
    // a line that stands full and moves on every 16 or 32 ticks
    for (const approach of ["exit-left", "entrance-left", "exit-from-upstream", "entrance-from-downstream"] as const) for (const gate of [16, 32]) add(approach, `standing${gate}`, two, {fill: true, gate});
    // the streams of the stack runs, late
    for (const approach of ENDS) if (approach !== "exit-from-downstream") {
        for (const [state, density] of Object.entries(DENSITIES)) if (state !== "d75") for (const phase of density.phases)
            add(approach, `${state}-p${phase}`, ["late"], {traffic: {ticks: [...density.ticks], period: density.period, phase, stop: 10_000}});
        add(approach, "full", ["late"], {traffic: {ticks: [0], period: 2, phase: 0, stop: FULL_STOP}});
    }
    for (const queue of [2, 3, 4]) add("exit-from-downstream", `queue${queue}`, ["late"], {queue});
    return cases;
}
const AGE_RUN: DropRun = {name: "age-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 0}, lane: true, scenarios: ageCases(),
    // the sink had emptied the filled line before these hands started
    left_out: ageCases().map(it => it.name).filter(name => /-standing\d+-late$/.test(name))};

/**
 * New streams onto underground ends, made only when DROP_TIMING_RUNS names the run: every stream on a line built just before its first stack (`young`,
 * the game has seldom joined its pieces yet) and on one built long before (`late`). The places are drawn as in the landing runs.
 */
const END_SPOTS = {"entrance-left": 128, "entrance-right": 128, "entrance-from-upstream": 128, "entrance-from-downstream": 77, "exit-left": 897, "exit-right": 897, "exit-from-upstream": 947} as const;
function endCases(): DropCase[] {
    const at = GO + FIRST_TRY, draw = random(9101), {label, ...base} = LEGENDARY_STACK, cases: DropCase[] = [];
    const add = (approach: Approach, state: string, places?: number[]) => {
        const traffic = places && streamAt(at, places), first = Math.min(GO, ...(traffic?.ticks ?? []));
        for (const [age, build] of [["young", LATE - GO + first - 1], ["late", undefined]] as const) cases.push({name: `${approach}-east-${label}-${state}-${age}`, approach,
            direction: "east", ...base, whole: true, joins: true, go: LATE, ...(build !== undefined && {build}), ...(traffic && {traffic})});
    };
    add("exit-from-downstream", "empty");
    for (const [approach, spot] of Object.entries(END_SPOTS) as [Approach, number][]) {
        add(approach, "empty");
        for (const off of [-STEP - 1, -1, 0, 1, STEP, 63]) if (spot + off > 1) add(approach, `lone${off}`, [spot + off]);
        for (let k = 0; k < 8; k++) {
            const lead = spot + draw(0, STEP + 64), next = lead - 64 - draw(0, STEP + 12);
            add(approach, `pair${k}`, [lead, next, next - draw(64, 300)]);
        }
        for (let k = 0; k < 9; k++) {
            const places: number[] = [];
            for (let place = spot + 100 - draw(0, 127); place > 1 + STEP - (TICKS + GO - at) * STEP;) {
                places.push(place);
                place -= 64 + (draw(0, 3) === 0 ? 0 : draw(1, k % 2 ? 128 : 300));
            }
            add(approach, `uneven${k}`, places);
        }
        for (let k = 0; k < 4; k++) cases.push({name: `${approach}-east-${label}-long${k}`, approach, direction: "east", ...base, joins: true, whole: true, brief: true, items: 4800, ticks: 5000,
            ...(k % 2 === 1 && approach !== "entrance-from-upstream" && {lead: 3})});
    }
    return cases;
}
const END_RUN: DropRun = {name: "ends-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 0}, lane: true, scenarios: endCases()};

/**
 * Drops onto a bend and around a tile that a belt loads from the side, made only when DROP_TIMING_RUNS names the run. As in the ends run every state is on a
 * line built just before its first stack (`young`) and on one built long before (`late`); the two differ in that alone. The streams aim at BEND_AIM, places near
 * the drop spot that were worked out before the game showed it; they are no measurement of it.
 */
const BEND_AIM = {beside: 838, facing: 804} as const;
/** The first tick probe.lua puts a stack of a stream on: its period runs from before tick 1 */
const firstTick = (stream: DropCase["traffic"]) => stream ? Math.min(...stream.ticks.map(it => ((it + stream.phase - 1) % stream.period + stream.period) % stream.period + 1)) : Infinity;
/** Start ticks that bring a lane without gaps to the spot in every place it can have */
const FULL_STARTS = [0, 1];
function bendCases(): DropCase[] {
    const at = GO + FIRST_TRY, draw = random(3301), cases: DropCase[] = [];
    const {label: _, ...base} = LEGENDARY_STACK;
    type Stream = DropCase["traffic"];
    const add = (name: string, approach: Approach, lane: 1 | 2, more: Partial<DropCase> = {}, ages: readonly string[] = ["young", "late"]) => {
        const first = Math.min(GO, firstTick(more.traffic), firstTick(more.side_traffic));
        for (const age of ages) cases.push({name: `${name}-${age}`, approach, direction: "east", ...base, whole: true, joins: true, lane, go: LATE,
            ...(age === "young" && {build: LATE - GO + first - 1}), ...more});
    };
    const long = (name: string, approach: Approach, lane: 1 | 2, more: Partial<DropCase> = {}) =>
        cases.push({name: `${name}-long`, approach, direction: "east", ...base, whole: true, joins: true, lane, brief: true, items: 4800, ticks: 5000, ...more});
    const full = (phase: number): Stream => ({...everyPlaces(1), phase, stop: FULL_STOP});
    const even = (places: number, phase: number): Stream => ({...everyPlaces(places), phase, stop: 10_000});
    const uneven = (last: number, gap: number): Stream => {
        const places: number[] = [];
        for (let place = last - draw(0, 127); place > 1 + STEP - (TICKS + GO - at) * STEP;) {
            places.push(place);
            place -= 64 + (draw(0, 3) === 0 ? 0 : draw(1, gap));
        }
        return streamAt(at, places);
    };

    for (const turn of ["right", "left"] as const) {
        const inner = turn === "right" ? 2 : 1, outer = 3 - inner as 1 | 2;
        for (const from of ["beside", "facing"] as const) {
            const approach = `bend-${turn}-${from}` as const, spot = BEND_AIM[from];
            const stream = (state: string, traffic?: Stream) => add(`${approach}-${state}`, approach, inner, {...(traffic && {traffic})});
            stream("empty");
            for (const phase of [0, 1, 2, 3]) stream(`d25p${phase}`, even(4, phase));
            for (const phase of [0, 1]) stream(`d50p${phase}`, even(2, phase));
            for (const phase of FULL_STARTS) stream(`full${phase}`, full(phase));
            for (const off of [-STEP - 1, -1, 0, 1, STEP, 63]) stream(`lone${off}`, streamAt(at, [spot + off]));
            for (let k = 0; k < 6; k++) {
                const lead = spot + draw(0, STEP + 64), next = lead - 64 - draw(0, STEP + 12);
                stream(`pair${k}`, streamAt(at, [lead, next, next - draw(64, 300)]));
            }
            for (let k = 0; k < 6; k++) stream(`uneven${k}`, uneven(spot + 100, k % 2 ? 128 : 300));
            long(approach, approach, inner);
            long(`${approach}-d50`, approach, inner, {traffic: even(2, 0)});
        }
        for (const from of ["end-front", "end-beside", "end-facing"] as const) {
            const approach = `bend-${turn}-${from}` as const, lane = from === "end-front" ? outer : inner;
            add(`${approach}-empty`, approach, lane);
            for (const queue of from === "end-front" ? [1, 2, 3] : [1]) add(`${approach}-queue${queue}`, approach, lane, {queue});
            if (from === "end-front") add(`${approach}-d25p0`, approach, lane, {traffic: even(4, 0)});
        }
    }

    // a straight line: `at` the slot a side belt runs onto, one before it and one after it; `loaded` when that belt loads the lane the hand drops on
    const place = {before: 2, at: 3, after: 4} as const, spotAt = (where: keyof typeof place) => place[where] * 256 + 128;
    type Side = {side?: DropCase["side"]; side_slot?: number; side_traffic?: Stream};
    const line = (name: string, approach: Approach, lane: 1 | 2, drop_slot: number | undefined, side: Side, mains: [string, Stream][], sides: [string, Stream][]) => {
        for (const [main, traffic] of mains) for (const [load, side_traffic] of sides)
            add(`${name}-${main}-by-${load}`, approach, lane, {...(drop_slot !== undefined && {drop_slot}), ...side, ...(traffic && {traffic}), ...(side_traffic && {side_traffic})});
    };
    const empty: [string, Stream] = ["empty", undefined], d50: [string, Stream] = ["d50", even(2, 0)], d25: [string, Stream] = ["d25", even(4, 1)];
    const fulls = FULL_STARTS.map((phase): [string, Stream] => [`full${phase}`, full(phase)]), full0 = fulls[0]!;
    const streams = (count: number, last: number): [string, Stream][] => Array.from({length: count}, (_, k): [string, Stream] => [`uneven${k}`, uneven(last, k % 2 ? 128 : 300)]);
    const main = [empty, d25, d50, ...streams(4, spotAt("at") + 100)], load = [empty, d25, d50, full0, ...streams(3, 1100)];
    line("at-loaded-left", "left", 2, 3, {side: "right"}, main, load);
    line("at-loaded-left", "left", 2, 3, {side: "right"}, fulls, [empty, d50]);
    // the same line and streams without a side belt
    line("at-none-left", "left", 2, 3, {}, [...main, ...fulls], [empty]);
    line("at-loaded-right", "right", 1, 3, {side: "left"}, [empty, d50, full0], [empty, d50, full0]);
    for (const where of ["before", "after"] as const) {
        const mains = [empty, d50, ...streams(3, spotAt(where) + 100)], loads = [empty, d50, full0, ...streams(1, 1100)];
        line(`${where}-loaded-left`, "left", 2, place[where], {side: "right"}, mains, loads);
        line(`${where}-loaded-left`, "left", 2, place[where], {side: "right"}, [full0], [empty, d50]);
        // the other lane: the same inserter, line and streams, the side belt from its own side
        line(`${where}-other-left`, "left", 2, place[where], {side: "left"}, [empty, d50, full0], [empty, d50, full0]);
    }
    // in line: from behind a tile with a belt from each side, and from in front of the line's last tile
    line("at-loaded-back", "back", 2, undefined, {side: "both", side_slot: 0}, [empty], [empty, d25, d50, full0, ...streams(3, 1100)]);
    line("at-loaded-front", "front", 2, undefined, {side: "right", side_slot: 7}, [empty], [empty, d25]);
    line("at-other-front", "front", 2, undefined, {side: "left", side_slot: 7}, [empty], [empty, d25, full0]);
    for (const queue of [2, 3]) for (const [name, side] of [["loaded", "right"], ["other", "left"]] as const) add(`at-${name}-front-queue${queue}-by-empty`, "front", 2, {side, side_slot: 7, queue});
    long("at-loaded-left-empty-by-empty", "left", 2, {side: "right"});
    long("at-loaded-left-empty-by-d25", "left", 2, {side: "right", side_traffic: even(4, 1)});
    long("at-none-left-empty-by-empty", "left", 2);
    long("at-loaded-left-d25-by-d25", "left", 2, {side: "right", traffic: even(4, 0), side_traffic: even(4, 1)});
    long("at-loaded-right-empty-by-empty", "right", 1, {side: "left"});
    long("at-loaded-back-empty-by-empty", "back", 2, {side: "both", side_slot: 0});
    for (const where of ["before", "after"] as const) for (const side of ["right", "left"] as const)
        long(`${where}-${side === "right" ? "loaded" : "other"}-left-empty-by-d25`, "left", 2, {drop_slot: place[where], side, side_traffic: even(4, 1)});
    return cases;
}
const BEND_RUN: DropRun = {name: "bends-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 0}, lane: true, scenarios: bendCases()};

/**
 * The other inserter kinds and qualities on an occupied lane, a lane that stands full up to the drop spot and moves on only when a stack is taken downstream, and the
 * outer lane of a bend that flows on. Made only when DROP_TIMING_RUNS names the run. Every line is built 600 ticks before its chest is filled, but for the `young` bends.
 * Each of the five electric kinds comes in two qualities and each quality twice; every one meets the same lane: its stream is timed to its own first try.
 */
export const FIRST_TRIES = {"inserter": {normal: 35, epic: 18}, "long-handed-inserter": {uncommon: 19, legendary: 9}, "fast-inserter": {normal: 12, rare: 7},
    "bulk-inserter": {uncommon: 9, epic: 6}, "stack-inserter": {rare: 7, legendary: 4}} as const;
interface Arm {inserter: string; quality: string; wait: number}
const ARMS: Arm[] = Object.entries(FIRST_TRIES).flatMap(([inserter, qualities]) => Object.entries(qualities).map(([quality, wait]) => ({inserter, quality, wait})));
const REFERENCE = ARMS.at(-1)!;
/** Which of the drawn streams are used: those on which two rules for the landing part within the first four stacks, so that the game decides between them */
const KEPT_STREAMS: Record<Side, {pair: number[]; uneven: number[]}> = {
    left: {pair: [0, 1, 2], uneven: [0, 2, 3, 4]}, right: {pair: [0, 1], uneven: [1, 2]}, back: {pair: [0, 1, 2], uneven: [1, 3, 4]},
};
const LANES_SEED = 5501;
/** The streams of a side, DRAWN of each sort, drawn by a seeded generator */
const DRAWN = 60;
function drawnStreams(): Record<Side, {pair: number[][]; uneven: number[][]}> {
    const draw = random(LANES_SEED);
    const of = (side: Side) => ({
        pair: Array.from({length: DRAWN}, () => {
            const lead = SPOTS[side] + draw(0, STEP + 64), next = lead - 64 - draw(1, STEP + 12);
            return [lead, next, next - draw(200, 500)];
        }),
        uneven: Array.from({length: DRAWN}, (_, k) => {
            const places: number[] = [];
            for (let place = SPOTS[side] + 150 - draw(0, 127); place > 1 + STEP - (TICKS + GO) * STEP;) {
                places.push(place);
                place -= 64 + (draw(0, 3) === 0 ? 0 : draw(1, k % 2 ? 128 : 300));
            }
            return places;
        }),
    });
    return {left: of("left"), right: of("right"), back: of("back")};
}
function kindLaneCases(): DropCase[] {
    const cases: DropCase[] = [], streams = drawnStreams(), sides = ["left", "right", "back"] as const;
    const laneOf = (side: Approach) => side === "right" ? 1 : 2;
    const add = (name: string, approach: Approach, arm: Arm, more: Partial<DropCase>) =>
        cases.push({name, approach, direction: "east", inserter: arm.inserter, quality: arm.quality, items: 480, whole: true, joins: true, lane: laneOf(approach), go: LATE, ...more});
    const full = (phase: number, wait: number): DropCase["traffic"] => ({...everyPlaces(1), phase: phase + wait, stop: FULL_STOP + wait});

    // a moving lane: the same streams for every kind and quality
    for (const arm of ARMS) for (const side of sides) {
        const at = GO + 1 + arm.wait, stream = (state: string, traffic?: DropCase["traffic"]) => add(`${side}-${arm.inserter}-${arm.quality}-${state}`, side, arm, {...(traffic && {traffic})});
        for (const off of side === "left" ? [-1, 0, 1] : [0]) stream(`lone${off}`, streamAt(at, [SPOTS[side] + off]));
        for (const sort of ["pair", "uneven"] as const) for (const k of KEPT_STREAMS[side][sort]) stream(`${sort}${k}`, streamAt(at, streams[side][sort][k]!));
        for (const phase of side === "left" ? FULL_STARTS : [0]) stream(`full${phase}`, full(phase, arm.wait));
    }

    // a lane that stands full to a place near the spot; `taken` ticks are counted from the hand's first try
    const draw = random(LANES_SEED + 500);
    const standing = (name: string, approach: Approach, arm: Arm, backlog: number, more: Partial<DropCase>) =>
        add(`standing-${approach}-${arm.inserter}-${arm.quality}-${backlog}-${name}`, approach, arm, {dead_end: true, one_lane: true, backlog, ...more});
    const even = (arm: Arm, after: number, gap: number, count = 1, at?: number): DropCase["take"] => {
        const times = Math.floor((TICKS - after - 10) / gap);
        return {first: GO + 1 + arm.wait + after, gaps: Array(times).fill(gap) as number[], counts: Array(times).fill(count) as number[], ...(at !== undefined && {at})};
    };
    const irregular = Array.from({length: 6}, (_, k) => {
        const gaps = Array.from({length: 40}, () => draw(1, k % 2 ? 6 : 12));
        return {gaps, counts: gaps.map(() => k < 3 ? 1 : draw(1, 3))};
    });
    const taken = (arm: Arm, k: number, at?: number): DropCase["take"] => ({first: GO + 1 + arm.wait + 6, ...irregular[k]!, ...(at !== undefined && {at})});
    // one stack at a time, far apart, in every start tick; the queue ends 3 stacks past the spot to 3 before it, or at the start of the line
    const gap = 9;
    for (const backlog of [16, 17, 18, 19, 20, 21, 22, 32]) for (const phase of FULL_STARTS) standing(`one${phase}`, "left", REFERENCE, backlog, {take: even(REFERENCE, 6 + phase, gap)});
    // nothing is taken: the hand has to wait for good
    for (const backlog of [16, 19, 20]) standing("none", "left", REFERENCE, backlog, {});
    // several stacks at once, taken so fast that the lane never stands, or from the middle of the queue
    for (const backlog of [19, 20, 32]) {
        for (const count of [2, 4]) standing(`by${count}`, "left", REFERENCE, backlog, {take: even(REFERENCE, 6, gap * 2, count)});
        for (const quick of [1, 2]) standing(`every${quick}`, "left", REFERENCE, backlog, {take: even(REFERENCE, 6, quick)});
        for (const at of [SPOTS.left + 63, SPOTS.left + 128, 1400]) standing(`at${at}`, "left", REFERENCE, backlog, {take: even(REFERENCE, 6, gap, 1, at)});
        for (let k = 0; k < 6; k++) standing(`uneven${k}`, "left", REFERENCE, backlog, {take: taken(REFERENCE, k)});
    }
    // stacks of a stream run onto the queue while it stands and moves
    for (const backlog of [15, 17, 19]) for (let k = 0; k < 6; k++) {
        // so few that the queue does not reach the start of the line
        const places = streams.left.uneven[k]!.slice(0, 10).map(it => it - 160);
        standing(`fed${k}`, "left", REFERENCE, backlog, {traffic: streamAt(GO + 1 + REFERENCE.wait, places), take: taken(REFERENCE, k)});
    }
    // from the other side, from behind and from in front
    for (const [approach, backlogs] of [["right", [19, 20]], ["back", [28, 29, 30, 31, 32]], ["front", [1, 2, 3, 4, 8]]] as const) for (const backlog of backlogs) {
        standing("one0", approach, REFERENCE, backlog, {take: even(REFERENCE, 6, gap)});
        for (const k of [1, 4]) standing(`uneven${k}`, approach, REFERENCE, backlog, {take: taken(REFERENCE, k)});
    }
    // the other kinds, one quality each
    for (const arm of ARMS.filter((_, k) => k % 2 === 1 && k < 8)) {
        for (const backlog of [18, 19, 20]) standing("one0", "left", arm, backlog, {take: even(arm, 6, gap)});
        for (const backlog of [19, 32]) for (const k of [1, 4]) standing(`uneven${k}`, "left", arm, backlog, {take: taken(arm, k)});
        standing("uneven1", "back", arm, 30, {take: taken(arm, 1)});
    }
    // an inserter takes the stacks, one a swing
    for (const backlog of [18, 19, 20, 32]) for (const [name, quality, from] of [["fast-inserter", "normal", 6], ["fast-inserter", "normal", 7], ["stack-inserter", "legendary", 6]] as const)
        standing(`by-${name}-${from}`, "left", REFERENCE, backlog, {consumer: {name, quality, hand: 1, slot: 7, from: GO + 1 + REFERENCE.wait + from}});

    // the outer lane of a bend that flows on, only in reach of the long-handed inserter
    const long = ARMS.filter(it => it.inserter === "long-handed-inserter").at(-1)!, bend = {over: 916, behind: 766} as const;
    for (const turn of ["right", "left"] as const) for (const from of ["over", "behind"] as const) {
        const approach = `bend-${turn}-${from}` as const, spot = bend[from], lane = turn === "right" ? 1 : 2, at = GO + 1 + long.wait, bends = random(LANES_SEED + 900);
        const stream = (state: string, traffic?: DropCase["traffic"], ages: readonly string[] = ["young", "late"]) => {
            const first = Math.min(GO, firstTick(traffic));
            for (const age of ages) add(`${approach}-${state}-${age}`, approach, long, {lane, ...(traffic && {traffic}), ...(age === "young" && {build: LATE - GO + first - 1})});
        };
        stream("empty");
        for (const off of [-1, 0, 1]) stream(`lone${off}`, streamAt(at, [spot + off]), ["late"]);
        for (const phase of [0, 1]) stream(`d50p${phase}`, {...everyPlaces(2), phase: phase + long.wait, stop: 10_000});
        for (const phase of from === "over" ? FULL_STARTS : [0]) stream(`full${phase}`, full(phase, long.wait), ["late"]);
        for (let k = 0; k < 3; k++) {
            const lead = spot + bends(0, STEP + 64), next = lead - 64 - bends(1, STEP + 12);
            stream(`pair${k}`, streamAt(at, [lead, next, next - bends(64, 300)]), ["late"]);
        }
        for (let k = 0; k < 4; k++) {
            const places: number[] = [];
            for (let place = spot + 140 - bends(0, 127); place > 1 + STEP - (TICKS + GO) * STEP;) {
                places.push(place);
                place -= 64 + (bends(0, 3) === 0 ? 0 : bends(1, k % 2 ? 128 : 300));
            }
            stream(`uneven${k}`, streamAt(at, places));
        }
    }
    return cases;
}
const LANE_RUN: DropRun = {name: "lanes-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 0}, lane: true, scenarios: kindLaneCases(),
    // the inserter was built one tick before its chest was filled and picked up a tick late, so all its drops are a tick late
    left_out: kindLaneCases().map(it => it.name).filter(name => /^bend-.*-empty-young$/.test(name))};

/**
 * The parts of a scenario at a join: the receiving lane empty, then with gaps, then backed up to the join and past it, to `end`. The stacks a script puts on
 * (`puts`, `gaps`) run on the probe's clock for streams, which starts GO ticks before the fill: what is listed for tick 90 stands on the lane 50 ticks after
 * the fill. The sink (`drain`, `full`) and `end` count from the fill.
 */
export const JOIN_PARTS = {gaps: 90, full: 240, end: 550} as const;
const JOINS_SEED = 6101;
type Lines = "none" | "own" | "other" | "both";
type Back = "stops" | "stops-fed" | "dense";
/** Draws scenarios at a join from `seed`; `add` puts one more into `cases` */
function joinBuilder(seed: number) {
    const draw = random(seed), cases: DropCase[] = [];
    const {label: _, ...stack} = LEGENDARY_STACK, long = {inserter: "long-handed-inserter", quality: "legendary"};
    const {gaps, full, end} = JOIN_PARTS;
    /** Stacks from tick `from` to `to`, two ticks (a stack's room) and up to `gap` more apart, each at a place between two steps of the belt */
    const drawn = (from: number, to: number, gap: number): [number, number][] => {
        const puts: [number, number][] = [];
        for (let tick = from + draw(0, gap); tick < to; tick += 3 + draw(0, gap)) puts.push([tick, draw(0, STEP - 1)]);
        return puts;
    };
    /** The sink opens for one tick now and then, once after a long stop */
    const rare = (last: number) => {
        const ticks: number[] = [], stop = full + draw(60, 120);
        for (let tick = full + draw(8, 20); tick < last; tick += tick < stop && tick + 45 > stop ? 90 : draw(6, 28)) ticks.push(tick);
        return {free: full, ticks};
    };
    /** Stacks without a gap for a while, then a short gap, again and again: the receiving lane moves but has little room */
    const dense = (last: number) => {
        const puts: [number, number][] = [];
        for (let tick = full; tick < last;) {
            const ahead = draw(0, STEP - 1);
            for (const stop = tick + 2 * draw(4, 16); tick < stop && tick < last; tick += 2) puts.push([tick, ahead]);
            tick += draw(4, 20);
        }
        return puts;
    };
    const add = (approach: BendApproach, way: "along" | "against", lines: Lines, back: Back, more: Partial<DropCase> & {gap?: 1; entity?: "entrance" | "exit"; name?: string} = {}) => {
        const {gap, entity, name, ...rest} = more, last = rest.ticks ?? end;
        const outer = /-(over|behind)$/.test(approach), lane = (approach.startsWith("bend-right") === outer ? 1 : 2) as 1 | 2, other = 3 - lane as 1 | 2;
        const puts = [...(lines === "own" || lines === "both" ? drawn(1, last - 40, 16).map(([tick, ahead]): [number, number, 1 | 2] => [tick, ahead, lane]) : []),
            ...(lines === "other" || lines === "both" ? drawn(1, last - 40, 16).map(([tick, ahead]): [number, number, 1 | 2] => [tick, ahead, other]) : [])];
        const receiving = [...drawn(gaps, full, 9), ...(back === "dense" ? dense(last - 24) : back === "stops-fed" ? drawn(full, last - 24, 24) : [])];
        cases.push({name: name ?? `${approach}-onto-${way}${entity ? `-${entity}` : ""}${gap ? "-later" : ""}-${lines}-${back}`, approach, direction: "east", ...(outer ? long : stack),
            whole: true, joins: true, lane, go: LATE, ticks: end, items: 3200, onto: {way, ...(gap && {gap}), ...(entity && {entity}), puts: receiving},
            ...(puts.length && {puts}), ...(back !== "dense" && {drain: rare(last)}), ...rest});
    };
    return {cases, add, draw, drawn, dense};
}
/**
 * A hand that drops on a bend whose line runs from the side onto another belt right after it (or one straight belt later), at belt stack 4. The chest never runs
 * empty, so hands follow each other as fast as the arm turns, on lines built 640 ticks before. Every scenario meets the three states of the receiving lane in turn.
 */
function joinCases(): DropCase[] {
    const {cases, add, draw, drawn} = joinBuilder(JOINS_SEED), {label: _, ...stack} = LEGENDARY_STACK;
    const LINES: Lines[] = ["none", "own", "other", "both"], BACKS: Back[] = ["stops", "stops-fed", "dense"];
    let turn_at = 0, line_at = 0, back_at = 0;
    const turned = (from: "beside" | "facing" | "over" | "behind"): BendApproach => `bend-${turn_at++ % 2 ? "left" : "right"}-${from}`;
    // each side an inserter reaches, both ways of the receiving belt, four times; the turn, the streams on the bend and the full state change from one to the next
    for (let round = 0; round < 3; round++) {
        for (const from of ["beside", "over", "facing", "behind"] as const) for (const way of ["along", "against"] as const)
            add(turned(from), way, LINES[(line_at++ + round) % 4]!, BACKS[back_at++ % 3]!);
        turn_at++;
    }
    // one straight belt between the bend and the join
    for (const [from, way, lines, back] of [["beside", "along", "none", "stops"], ["facing", "against", "own", "dense"], ["behind", "along", "own", "stops-fed"], ["behind", "against", "none", "dense"]] as const)
        add(turned(from), way, lines, back, {gap: 1});
    // onto an underground end, on the lane its hood lets pass: an entrance takes the lane from upstream, an exit the one from downstream
    add("bend-right-beside", "along", "own", "stops", {entity: "entrance"});
    add("bend-left-over", "against", "none", "stops-fed", {entity: "entrance"});
    add("bend-right-over", "along", "own", "stops", {entity: "exit"});
    add("bend-left-beside", "against", "none", "dense", {entity: "exit"});
    // the inner lane with streams of its own once more: there a stack just behind the spot is near the end of the bend's line
    add("bend-right-facing", "along", "own", "stops", {name: "bend-right-facing-onto-along-own-again"});
    add("bend-right-beside", "against", "own", "stops-fed", {name: "bend-right-beside-onto-against-own-again"});
    add("bend-left-beside", "along", "own", "stops", {name: "bend-left-beside-onto-along-own-again"});
    // belt stack 1, as the older runs at bends
    add("bend-right-beside", "along", "own", "stops-fed", {belt_stack: 1, name: "bend-right-beside-onto-along-stack-1"});
    add("bend-left-over", "against", "own", "dense", {belt_stack: 1, name: "bend-left-over-onto-against-stack-1"});
    // lines that run another way, and another kind
    add("bend-left-facing", "along", "own", "dense", {direction: "south", name: "bend-left-facing-onto-along-south"});
    add("bend-right-over", "along", "own", "stops-fed", {direction: "west", name: "bend-right-over-onto-along-west"});
    add("bend-left-beside", "against", "own", "stops", {direction: "north", inserter: "bulk-inserter", hand: undefined, name: "bend-left-beside-onto-against-north-bulk"});
    // long enough for every change the game makes to the lines after the first side load
    add("bend-right-beside", "along", "own", "stops-fed", {ticks: 1200, name: "bend-right-beside-onto-along-long"});
    // in line onto a straight belt: from upstream on a line that flows and stops, from downstream onto the last belt of a line
    const straight = {direction: "east", ...stack, whole: true, joins: true, lane: 2, ticks: 300, items: 3200} as const;
    const onLane = (puts: [number, number][]) => puts.map(([tick, ahead]): [number, number, 1 | 2] => [tick, ahead, 2]);
    const often = (from: number) => { const ticks: number[] = []; for (let tick = from; tick < 300; tick += draw(7, 30)) ticks.push(tick); return ticks; };
    cases.push({name: "back-line-stops", approach: "back", ...straight, drain: {free: 100, ticks: often(110)}});
    cases.push({name: "back-line-stops-later", approach: "back", ...straight, drain: {free: 160, ticks: often(170)}});
    for (const k of [1, 2]) cases.push({name: `front-line-stops-${k}`, approach: "front", ...straight, puts: onLane(drawn(1, 270, 24)), drain: {free: 1, ticks: often(9)}});
    return cases;
}
/** Scenarios of the older runs, built again in this one: they are the same as in the recording of the run named */
const JOIN_CONTROLS: [run: DropRun, scenario: string][] = [
    [VALIDATION_RUNS[3]!, "left-east-legendary-stack-empty"], [STACK_RUNS[3]!, "back-east-legendary-stack-d25-p3"], [KIND_RUNS[2]!, "left-east-long-handed-inserter-legendary-d50-p2"],
    [BEND_RUN, "bend-right-beside-uneven0-late"], [LANE_RUN, "bend-left-over-uneven1-late"],
];
const controls = JOIN_CONTROLS.map(([run, name]): DropCase => ({...run.scenarios.find(it => it.name === name)!, ...(run.force?.belt_stack_size_bonus === 0 && {belt_stack: 1})}));
/** Named in DROP_TIMING_RUNS alone, as the other runs that keep the lane; its first scenarios are controls, compared with the recordings they come from */
const JOIN_RUN: DropRun = {name: "joins-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 3}, lane: true, scenarios: [...controls, ...joinCases()], left_out: controls.map(it => it.name)};

/** Ticks from the fill to the first drop of a hand of one stack, and from one to the next while nothing holds it up */
const ONE_STACK_HAND = {first: 5, period: 8};
/** The length of a bend's inner lane, and of the lane from the start of the line to the join */
const INNER = 106, TO_JOIN = 3 * 256 + INNER;
const CLOSE_SEED = 6203;
/** The stack of `front-line-stops-2` of `joins-turbo` that stood 42 behind the one before it on a lane at rest */
const PUSHED_BACK: [tick: number, ahead: number] = [215, 746];
/**
 * Stacks closer than a stack's room on the inner lane of a bend that runs onto another belt from the side, and on a straight line that stops and starts, at belt
 * stack 4, 2 and 3. A distance in these names and lists counts from the join, the downstream end of the lane. The drop spot is 53 from it.
 */
function closeCases(): DropCase[] {
    const {cases, add, draw, drawn} = joinBuilder(CLOSE_SEED), {label: _, ...stack} = LEGENDARY_STACK;
    const {end} = JOIN_PARTS, APPROACH = ["bend-right-beside", "bend-left-facing", "bend-left-beside", "bend-right-facing"] as const;
    const laneOf = (approach: string) => (approach.startsWith("bend-right") ? 2 : 1) as 1 | 2;
    /** The put on the start of the line whose stack is `place` from the join in tick `tick` after the fill, when nothing holds it up */
    const passing = (tick: number, place: number, lane: 1 | 2): [number, number, 1 | 2] => {
        const way = TO_JOIN - 1 - STEP - place;
        return [tick + GO - Math.floor(way / STEP), way % STEP, lane];
    };
    /** The put on the bend itself whose stack lands `place` from the join */
    const onBend = (tick: number, place: number, lane: 1 | 2): [number, number, 1 | 2, number] => [tick + GO, INNER - 1 - STEP - place, lane, 3];
    const bend = (name: string, approach: BendApproach, more: Partial<DropCase>) => cases.push({name, approach, direction: "east", ...stack, whole: true, joins: true, lane: laneOf(approach),
        go: LATE, ticks: end, onto: {way: "along"}, items: 3200, ...more});

    // a hand of one stack drops every 8 ticks; in that tick a stack stands 0 to 31 behind the spot, 1 to 12 most often, and none ahead
    APPROACH.forEach((approach, index) => {
        const puts: [number, number, 1 | 2][] = [];
        for (let k = 0, tick = ONE_STACK_HAND.first; tick < end; k++, tick += ONE_STACK_HAND.period)
            puts.push(passing(tick, 53 + (k % 5 === 4 ? 13 + (k * 3 + index * 5) % 19 : 1 + (k + index * 3) % 12), laneOf(approach)));
        bend(`${approach}-behind-the-spot`, approach, {hand: 4, puts, onto: {way: index % 2 ? "against" : "along"}});
    });
    // no hand: a script puts a stack on the bend 0 to 31 from the join with the next one 33 to 63 behind it. The receiving belt is empty, or passes with stacks and short gaps
    for (const [index, approach] of APPROACH.entries()) {
        const refuses = index >= 2, every = refuses ? 16 : 8, lane = laneOf(approach), puts: DropCase["puts"] = [];
        for (let k = 0, tick = 10; tick < end; k++, tick += every) {
            const first = (k * 11 + index * 7) % STEP, gap = 33 + (k * 7 + index * 3) % 31;
            puts.push(passing(tick, first + gap, lane), onBend(tick, first, lane));
        }
        bend(`${approach}-two-close${refuses ? "-refused" : ""}`, approach, {puts, items: 0, onto: {way: index % 2 ? "against" : "along", ...(refuses && {puts: bursts()})}});
    }
    // three close stacks: both gaps have to widen
    for (const [index, approach] of APPROACH.entries()) {
        const refuses = index >= 2, every = refuses ? 20 : 10, lane = laneOf(approach), puts: DropCase["puts"] = [];
        for (let k = 0, tick = 10; tick < end; k++, tick += every) {
            const first = (k * 11 + index * 5) % STEP, second = Math.min(first + 33 + (k * 5 + index) % 20, INNER - 1 - STEP), third = second + 33 + (k * 7 + index * 2) % 28;
            puts.push(passing(tick, third, lane), onBend(tick, second, lane), onBend(tick, first, lane));
        }
        bend(`${approach}-three-close${refuses ? "-refused" : ""}`, approach, {puts, items: 0, onto: {way: index % 2 ? "against" : "along", ...(refuses && {puts: bursts()})}});
    }
    function bursts() {
        const puts: [number, number][] = [];
        for (let tick = 1; tick < end + 20;) {
            const ahead = draw(0, STEP - 1);
            for (const stop = tick + 2 * draw(2, 5); tick < stop; tick += 2) puts.push([tick, ahead]);
            tick += draw(3, 9);
        }
        return puts;
    }
    // full hands with a stream on the lane, as in joins-turbo, with other draws
    for (const back of ["stops", "stops-fed", "dense"] as const) for (const approach of APPROACH) add(approach, cases.length % 2 ? "along" : "against", "own", back, {name: `${approach}-stream-${back}`});
    add("bend-right-beside", "along", "own", "dense", {gap: 1, name: "bend-right-beside-later-stream-dense"});
    for (const size of [2, 3] as const) for (const [k, approach] of APPROACH.slice(0, 3).entries())
        add(approach, k % 2 ? "along" : "against", "own", (["stops", "dense", "stops-fed"] as const)[k]!, {belt_stack: size, name: `${approach}-stack-${size}`});

    // in line from in front, on a line that stops and starts: one scenario of joins-turbo and what could have made its late drop
    const late = JOIN_RUN.scenarios.find(it => it.name === "front-line-stops-2")!, lane = {...late, go: LATE};
    cases.push({...lane, name: "front-line-stops-old-line"});
    const {drain, ...open} = lane, opens = [...drain!.ticks];
    cases.push({...open, name: "front-line-stops-taken", dead_end: true, take: {first: opens[0]! + GO, gaps: opens.map((tick, k) => (opens[k + 1] ?? 10_000) - tick), counts: opens.map(() => 4)}});
    const at = ([tick, ahead]: readonly [number, number, ...unknown[]]) => 8 * 256 - 1 - STEP - ahead - STEP * (PUSHED_BACK[0] - (tick - GO));
    cases.push({...lane, name: "front-line-stops-without-it", puts: late.puts!.filter(put => at(put) !== PUSHED_BACK[1])});
    for (const [k, gap] of [[1, 14], [2, 12], [3, 14]] as const) {
        const ticks: number[] = [];
        for (let tick = 9; tick < 450; tick += draw(7, 30)) ticks.push(tick);
        cases.push({...lane, name: `front-line-stops-new-${k}`, ticks: 450, puts: drawn(1, 430, gap).map(([tick, ahead]) => [tick, ahead, 2]), drain: {free: 1, ticks}});
    }
    // a hand and a side belt two tiles before it: the side belt's first stack arrives after the hand's first drop, or long before it (SIDE_BELTS_UPSTREAM)
    for (const [name, from] of [["later", 100], ["earlier", 1]] as const) cases.push({name: `right-side-belt-upstream-${name}`, approach: "right", direction: "east", ...stack, whole: true, joins: true, lane: 2, go: LATE,
        ticks: 200, items: 3200, side: "right", side_slot: 1, side_traffic: {ticks: Array.from({length: 12}, (_, k) => from + 13 * k), period: 1_000_000, phase: 0, stop: 10_000}});
    return cases;
}
/**
 * Drops onto an underground entrance by the length of its tunnel, made only when DROP_TIMING_RUNS names the run: from which length on does the game end up holding the
 * entrance and its tunnel as two lines? The chest is filled 640 ticks after the line was built, when its pieces are joined, and the hands go on for 1,258 ticks, twice as
 * long as a split has taken. From beside, one copy stands left of the line and one right of it, all behind the same number of belts. In the `second` cells
 * another inserter drops onto the lane on the first to the fourth belt before the entrance: a hand every SECOND_EVERY ticks, so that most hands at the entrance still meet an empty lane.
 */
const TUNNEL_LEAD = 5, SECOND_EVERY = 300;
function tunnelCases(): DropCase[] {
    const {label, ...base} = LEGENDARY_STACK, cases: DropCase[] = [];
    const add = (approach: Approach, tunnel: number, state: string, more: Partial<DropCase> = {}) => cases.push({name: `${approach}-east-${label}-tunnel${tunnel}-${state}`,
        approach, direction: "east", ...base, whole: true, joins: true, go: LATE, items: 1600, tunnel, ...more});
    const beside = ["entrance-left", "entrance-right"] as const;
    const alone = (tunnel: number) => {
        for (const approach of beside) add(approach, tunnel, "alone", {lead: TUNNEL_LEAD});
        for (const copy of [0, 1]) add("entrance-from-upstream", tunnel, `alone${copy}`);
    };
    const withSecond = (before: number) => {
        for (const approach of beside) add(approach, 1, `second${before}`, {lead: TUNNEL_LEAD, second: {slot: -before, items: 16, every: SECOND_EVERY}});
    };
    for (const tunnel of [0, 1, 3, 4]) alone(tunnel);
    for (const before of [1, 2]) withSecond(before);
    alone(2);
    for (const before of [3, 4]) withSecond(before);
    return cases;
}
const TUNNEL_RUN: DropRun = {name: "tunnels-turbo", go: GO, ticks: 1258, force: {belt_stack_size_bonus: 0}, lane: true, scenarios: tunnelCases()};

/** Scenarios of joins-turbo, built again as controls */
const CLOSE_CONTROLS = ["front-line-stops-2", "bend-left-facing-onto-against-own-dense", "bend-left-facing-onto-along-own-stops"];
/** Built and not kept: the side belt feeds the lane nearer to the inserter, and the hand drops on the other one */
const SIDE_BELTS_UPSTREAM = ["right-side-belt-upstream-later", "right-side-belt-upstream-earlier"];
/** Named in DROP_TIMING_RUNS alone. Only this run holds stacks closer than a stack's room by design */
const CLOSE_RUN: DropRun = {name: "close-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 3}, lane: true, left_out: [...CLOSE_CONTROLS, ...SIDE_BELTS_UPSTREAM],
    scenarios: [...JOIN_RUN.scenarios.filter(it => CLOSE_CONTROLS.includes(it.name)), ...closeCases()]};
/** A line of any pieces with several hands and side belts (probe.lua `path`) */
export interface DropPath {
    /** Along the travel: b a belt, L and R a turn, i<n> an underground entrance with n free tiles behind it, o an exit */
    pieces: string[];
    ends: "loader" | "onto" | "onto-entrance" | "splitter-left" | "splitter-right" | "sink";
    touches: PathTouch[];
}
export interface PathTouch {
    kind: "drop" | "side";
    /** The piece it lands on, from 1 */
    piece: number;
    lane: 1 | 2;
    /** The first tick after `go` the chest is filled or the side belt is given a stack, and the ticks from one to the next */
    at: number;
    every: number;
    /** The hand stands in the tunnel beside the underground end, not beside the line */
    inline?: true;
}
/** Every touch goes on to the end at this period */
const TOUCH_PERIOD = 128;
/** A line is this old when it is first touched: older than the latest join of a line just built */
const PATH_GO = 640;
/** The touches of the second moment begin this long after those of the first: longer than any split was seen after the drop or side load that made it (595 ticks) */
const SECOND_MOMENT = 704;
/** Watched after the last touch has begun: one and a half times those 595 ticks */
const WATCHED = 900;
/** The most ticks from a moment until each of its touches has landed once */
const ALL_BEGUN = TOUCH_PERIOD + 32;

/**
 * A line and its touches from two texts, one a lane, of the same pieces. A piece may end in what touches it on that lane: d a hand beside the line, D a hand in the
 * tunnel, s a side belt; with a 2 behind it (d2, s2) the touch belongs to the second moment.
 * The stacks of one lane never meet: each touch has its own share of the period in a frame that moves with the belt.
 */
function pathCase(name: string, ends: DropPath["ends"], lane1: string, lane2: string): DropCase {
    const {label: _, ...stack} = LEGENDARY_STACK;
    const touches: PathTouch[] = [];
    let pieces: string[] = [], second = false;
    for (const [index, text] of [lane1, lane2].entries()) {
        const words = text.split(" ").map(word => /^([bLRo]|i\d+)(?:([dDs])(2?))?$/.exec(word)!), lane = (index + 1) as 1 | 2;
        const named = words.map(word => word[1]!);
        if (index && named.join() !== pieces.join()) throw new Error(`the lanes of ${name} are not of the same pieces`);
        pieces = named;
        const count = words.filter(word => word[2]).length;
        let way = 0, share = 0;
        words.forEach(([, piece, touch, later], k) => {
            const half = /^[io]/.test(piece!) ? 128 : 256;
            if (touch) {
                const moment = later ? SECOND_MOMENT : 0, travel = touch === "s" ? 24 : 5;
                const passes = Math.round((way + half / 2) / STEP + share++ * TOUCH_PERIOD / count) - travel - moment;
                second ||= !!later;
                touches.push({kind: touch === "s" ? "side" : "drop", piece: k + 1, lane, at: moment + ((passes % TOUCH_PERIOD) + TOUCH_PERIOD) % TOUCH_PERIOD, every: TOUCH_PERIOD, ...(touch === "D" && {inline: true})});
            }
            // the outer lane of a turn is longer: lane 1 of one to the right
            way += piece === "L" || piece === "R" ? ((piece === "R") === (lane === 1) ? 295 : INNER) : half + (piece![0] === "i" ? (Number(piece!.slice(1)) + 1) * 256 : 0);
        });
    }
    return {name, approach: "path", direction: "east", ...stack, hand: 4, whole: true, joins: true, go: PATH_GO, ticks: (second ? SECOND_MOMENT : 0) + ALL_BEGUN + WATCHED, path: {pieces, ends, touches}};
}
/** Lines as in the scaffolds they are named after, then pairs of drops and shapes that no other recording has. The order says what matters most */
function pathCases(): DropCase[] {
    const belts = (count: number) => Array.from({length: count}, () => "b").join(" ");
    const pair = (apart: number): DropCase => {
        const line = (up: string, down: string) => ["b b", up, ...(apart > 1 ? [belts(apart - 1)] : []), down, belts(6)].join(" ");
        return pathCase(`two-drops-${apart}-apart`, "loader", line("bd", "bd2"), line("bd2", "bd"));
    };
    return [
        pathCase("electromagnetic-out", "loader", "b b R L i4 os i7 os i7 os i7 os i2 o b b b b b", "b bs R L i4 o i7 o i7 o i7 o i2 o b b b b b"),
        pathCase("electromagnetic-across", "onto", "os i7 os i7 os i7 os b L", "os i7 os i7 os i7 os b L"),
        pathCase("automation-across", "onto-entrance", "o i7 o i7 o i7 o R", "os i7 os i7 os i7 os R"),
        pathCase("military-out", "loader", "o i7s o i7s o i7s o i7s o i7s o b", "o i7s o i7s o i7s o i7s o i7s o b"),
        pathCase("utility-out", "loader", "o bs i6 o bs i6 o bs i6 o bs i6 o bs i6 o bs i6 o bs i10 o b", "o b i6 o b i6 o b i6 o b i6 o b i6 o b i6 o b i10 o b"),
        pathCase("flying-robot-out", "loader", "o bd i3 o bd i3 od L R i10 o i4 o bs R L b b b b b", "o bd i3 o bd i3 od L R i10 o i4 o bs R L b b b b b"),
        pathCase("flying-robot-feed", "onto", "bd i3 od b i3 od b L", "bd i3 od b i3 od b L"),
        pathCase("lithium-feed", "onto-entrance", "i9 o i1 o b b R b b b b b b b", "i9D oD i1 o bs b R b b b b b b b"),
        pathCase("logistic-left-feed", "onto", "bd b b b b b bd b b b b b bd L R i10s o R", "bd b b b b b bd b b b b b bd L R i10s o R"),
        pathCase("logistic-right-feed", "onto", "b b b b b b bd b b b b b bd b b b L", "bd b b b b b bd b b b b b bd b b b L"),
        pathCase("logistic-out", "loader", "b bs b b b L R i10 o i4 o i10 o i6 o i1s o b b b", "b b b b b L R i10 o i4 os i10 os i6 os i1 o b b b"),
        pathCase("automation-out", "splitter-left", "i4s o b b L R i7 o i7 o i7 o i8 o i3 o", "i4 o b bd L R i7 os i7 os i7 os i8 o i3 o"),
        pathCase("lithium-out", "loader", "i3s o b", "i3s o b"),
        pathCase("automation-left-input", "splitter-left", "bd b R b b R i6 o R L", "bd b R b b R i6 o R L"),
        pathCase("iron-plate-feed", "loader", "i8 od b b b R b b b b b b", "i8D o b b b R b b b b b b"),
        ...[1, 2, 3, 5, 6].map(pair),
        pathCase("three-touches", "loader", "b bd bd bs2 b b b b b b b b b", "b b bd b bd2 b bd b b b b b b"),
        pathCase("side-loads-on-underground-ends", "loader", "b i2s o b b b b b", "b i2 os b b b b b"),
        pathCase("side-loads-on-close-underground-ends", "loader", "b i0s o b b b b b", "b i0 os b b b b b"),
        pathCase("long-stretches", "loader", `b bd ${belts(55)}`, `b b ${belts(34)} bd ${belts(20)}`),
        pathCase("short-before-splitter", "splitter-left", "b b b bs b", "b b bd b b"),
        pathCase("short-before-loader", "loader", "b b b bs b", "b b bd b b"),
        pathCase("short-before-sink", "sink", "b b b bs b", "b b bd b b"),
    ];
}
/** Controls: scenarios of older runs whose hands and lanes the recordings keep */
const PATH_CONTROLS: [run: DropRun, scenario: string][] = [
    [JOIN_RUN, "front-line-stops-2"], [BEND_RUN, "bend-right-beside-uneven0-late"], [LANE_RUN, "bend-left-over-uneven1-late"], [VALIDATION_RUNS[3]!, "left-east-legendary-stack-empty"],
];
/** Named in DROP_TIMING_RUNS alone: where the game splits lanes with several touches, turns and undergrounds */
const PATH_RUN: DropRun = {name: "paths-turbo", go: GO, ticks: TICKS, force: {belt_stack_size_bonus: 3}, lane: true, left_out: PATH_CONTROLS.map(([, name]) => name),
    scenarios: [...PATH_CONTROLS.map(([run, name]): DropCase => ({...run.scenarios.find(it => it.name === name)!, ...(run.force?.belt_stack_size_bonus === 0 && {belt_stack: 1})})), ...pathCases()]};
/** The scenarios a run builds again from older runs: their hands and lanes are those of the recording named */
export const CONTROLS_OF: Record<string, [run: DropRun, scenario: string][]> = {[JOIN_RUN.name]: JOIN_CONTROLS, [CLOSE_RUN.name]: CLOSE_CONTROLS.map(name => [JOIN_RUN, name]), [PATH_RUN.name]: PATH_CONTROLS};

/** The runs of every game test pass */
export const ALL_RUNS: DropRun[] = [...VALIDATION_RUNS, ...STACK_RUNS, ...KIND_RUNS];
/** The runs made only when DROP_TIMING_RUNS names them */
export const NAMED_RUNS: DropRun[] = [LANDING_RUN, AGE_RUN, END_RUN, BEND_RUN, LANE_RUN, JOIN_RUN, CLOSE_RUN, TUNNEL_RUN];
/** Runs of lines of any pieces, made only when DROP_TIMING_RUNS names them. recordings/ keeps of them what path-splits.ts says */
export const PATH_RUNS: DropRun[] = [PATH_RUN];
/** The scenarios a run's recording keeps */
export const keptScenarios = (run: DropRun): DropCase[] => run.scenarios.filter(it => !run.left_out?.includes(it.name));
/** Ticks the probe logs of a scenario: from two before the chest is filled, or from when the line is built */
export function loggedTicks(run: DropRun, scenario: DropCase): number {
    const go = scenario.go ?? run.go;
    return go + (scenario.ticks ?? run.ticks) + 1 - Math.max(go - 2, scenario.build ?? 0);
}
