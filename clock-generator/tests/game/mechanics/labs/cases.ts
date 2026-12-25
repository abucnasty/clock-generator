/** What the probe does to a force in a tick, after it read that tick */
export interface ForceEvent {
    t: number;
    op: "queue" | "resume" | "add" | "cancel" | "clear" | "progress";
    /** queue: the whole research queue, the first is the current research; resume: the same, only when nothing is researched */
    technologies?: string[];
    /** add: a technology for the end of the queue */
    technology?: string;
    /** progress: of the current research, 0 to 1 */
    value?: number;
}

/** One force researches one thing at a time, so labs with another research belong to another force */
export interface LabForce {
    name: string;
    /** The research queue at the start; without it the force never researched anything */
    research?: string[];
    /** The level a technology stands at, which decides how long the level takes */
    levels?: Record<string, number>;
    /** Technologies set back to not researched */
    unresearched?: string[];
    /** The bonus of the force for lab speed; 2.5 (+250%) without it, all bonuses of the game */
    speed?: number;
    events?: ForceEvent[];
}

/** One legendary biolab with its beacons, an inserter and a source of one kind of pack (probe.lua) */
export interface LabCell {
    name: string;
    force: string;
    /** Legendary beacons with two legendary speed modules 3 each */
    beacons: 16 | 14 | 0;
    /** Legendary modules in the biolab */
    modules?: {name: string; count: number};
    hand: number;
    source: "chest" | "belt" | "moving" | "none";
    /** The quality of the pack under test */
    quality?: "normal" | "legendary";
    /** Packs of the tested kind at the start */
    count?: number;
    /** What is left of the started pack at the start */
    bar?: number;
    /** Packs of every other kind at the start, all legendary, enough for the whole run */
    others?: number;
    /** run: the lab uses its packs; arm and set: trials at chosen counts, see probe.lua */
    mode: "run" | "arm" | "set";
    trials_from?: number;
    events?: {t: number; op: "insert" | "count" | "bar"; count?: number; quality?: string; bar?: number}[];
}

/** One game: every cell stands beside the others for the same ticks */
export interface LabRun {
    name: string;
    ticks: number;
    columns: number;
    /** The counts of the trials */
    stocks: number[];
    /** Packs in the lab between two trials, over every limit */
    hold: number;
    trial_ticks: number;
    rest_ticks: number;
    forces: LabForce[];
    cells: LabCell[];
}

/** An infinite research of 60 seconds a unit with 4 kinds of packs: 1,000 units more a level, 1,000 at level 3 */
export const SIXTY = "mining-productivity-3";
/** The only research of 120 seconds a unit, with 12 kinds of packs */
export const HUNDRED_TWENTY = "research-productivity";
/** A research of 60 seconds a unit that is done after its one level of 2,000 units; nothing follows from it */
export const FINITE = "foundation";

const PRODUCTIVITY = {name: "productivity-module-3", count: 4};
const OTHERS = 200;
/** A level so high that it does not end in the run */
const LONG = {[SIXTY]: 200, [HUNDRED_TWENTY]: 40};

/** The cells of a force whose research goes on for the whole run */
const steady = (force: string): LabCell[] => {
    const cell = (name: string, more: Partial<LabCell>): LabCell => ({name: `${force}-${name}`, force, beacons: 16, modules: PRODUCTIVITY,
        hand: 16, source: "chest", count: 20, others: OTHERS, mode: "run", ...more});
    return [
        cell("b16-chest-16", {}),
        cell("b16-chest-4", {hand: 4, count: 14}),
        cell("b16-chest-1", {hand: 1, count: 14}),
        cell("b16-belt-16", {source: "belt"}),
        cell("b16-moving-16", {source: "moving"}),
        cell("b16-chest-16-legendary", {quality: "legendary", count: 12}),
        cell("b14-chest-16", {beacons: 14}),
        cell("b14-chest-1", {beacons: 14, hand: 1, count: 14}),
        // slow: the started pack is almost used up, so the count falls soon after the start
        cell("b0-chest-16", {beacons: 0, count: 3, bar: 0.05}),
        cell("b0-chest-1", {beacons: 0, hand: 1, count: 3, bar: 0.05}),
    ];
};

/** The cells of a force without a research: trials over the counts, with the chest filled last and with the count set last */
const idle = (force: string, trials_from: number, all: boolean): LabCell[] => {
    const cell = (name: string, more: Partial<LabCell>): LabCell => ({name: `${force}-${name}`, force, beacons: 16, modules: PRODUCTIVITY,
        hand: 16, source: "chest", count: 30, mode: "arm", trials_from, ...(trials_from > 100 && {others: OTHERS}), ...more});
    return [
        cell("b16-arm-16", {}),
        cell("b14-arm-16", {beacons: 14}),
        cell("b0-arm-16", {beacons: 0}),
        ...(all ? [cell("b16-set-16", {mode: "set"}), cell("b16-set-4", {mode: "set", hand: 4}), cell("b16-set-1", {mode: "set", hand: 1}),
            cell("b16-set-belt-16", {mode: "set", source: "belt"})] : []),
    ];
};

/** Units a tick of a biolab with 16 beacons: speed 444.5, +100% productivity, 60 seconds a unit */
const UNITS_A_TICK = 444.5 * 2 / 3600;
/** The progress from which a level of so many units ends about 100 ticks later */
const nearly = (units: number) => 1 - 100 * UNITS_A_TICK / units;

const LEVEL_END: LabCell["events"] = [1085, 2585, 4085].map(t => ({t, op: "count" as const, count: 15}));
const ending = (name: string): LabCell => ({name: `${name}-b16-chest-16`, force: name, beacons: 16, modules: PRODUCTIVITY, hand: 16, source: "chest",
    count: 20, others: OTHERS, mode: "run", events: LEVEL_END});

export const LAB_RUNS: LabRun[] = [{
    name: "limit-and-pack",
    ticks: 6000,
    columns: 8,
    stocks: Array.from({length: 25}, (_, count) => count),
    hold: 60,
    trial_ticks: 40,
    rest_ticks: 5,
    forces: [
        {name: "s60", research: [SIXTY], levels: LONG},
        {name: "s120", research: [HUNDRED_TWENTY], levels: LONG},
        {name: "never"},
        {name: "after60", research: [SIXTY], levels: LONG, events: [{t: 600, op: "clear"}]},
        {name: "after120", research: [HUNDRED_TWENTY], levels: LONG, events: [{t: 600, op: "clear"}]},
        // the speed of 16 beacons from the bonus of the force alone: 5 x 0.4 x (1 + 221.25) = 444.5
        {name: "force60", research: [SIXTY], levels: LONG, speed: 221.25},
        {name: "force120", research: [HUNDRED_TWENTY], levels: LONG, speed: 221.25},
        // levels that end in the run: 2,000, 3,000 and 4,000 units
        {name: "alone", research: [SIXTY], levels: {[SIXTY]: 4},
            events: [2000, 3000, 4000].flatMap((units, index) => [{t: 980 + 1500 * index, op: "resume" as const, technologies: [SIXTY]},
                {t: 1000 + 1500 * index, op: "progress" as const, value: nearly(units)}])},
        {name: "queued", research: [SIXTY], levels: {[SIXTY]: 4},
            events: [2000, 3000, 4000].flatMap((units, index) => [{t: 980 + 1500 * index, op: "resume" as const, technologies: [SIXTY]},
                {t: 990 + 1500 * index, op: "add" as const, technology: SIXTY},
                {t: 1000 + 1500 * index, op: "progress" as const, value: nearly(units)}])},
        {name: "last", research: [FINITE], unresearched: [FINITE], events: [{t: 1000, op: "progress", value: nearly(2000)}]},
    ],
    cells: [
        ...steady("s60"),
        ...steady("s120"),
        // no inserter: the probe puts 5 normal packs, later 3 legendary ones, into a lab that lacks only them
        {name: "s60-order", force: "s60", beacons: 16, modules: PRODUCTIVITY, hand: 0, source: "none", others: OTHERS, mode: "run",
            events: [{t: 1000, op: "insert", count: 5}, {t: 2000, op: "insert", count: 3, quality: "legendary"}]},
        ...idle("never", 20, true),
        ...idle("after60", 700, false),
        ...idle("after120", 700, false),
        {name: "force60-chest-16", force: "force60", beacons: 0, modules: PRODUCTIVITY, hand: 16, source: "chest", count: 20, others: OTHERS, mode: "run"},
        {name: "force120-chest-16", force: "force120", beacons: 0, modules: PRODUCTIVITY, hand: 16, source: "chest", count: 20, others: OTHERS, mode: "run"},
        ending("alone"), ending("queued"), ending("last"),
    ],
}];
