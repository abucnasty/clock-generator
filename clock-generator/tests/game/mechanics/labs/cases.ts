/** What the probe does to a force in a tick, after it read that tick */
export interface ForceEvent {
    t: number;
    op: "queue" | "add" | "cancel" | "clear" | "progress";
    /** queue: the whole research queue, the first is the current research */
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
    /** The bonus of the force for lab productivity, as research productivity gives it; without it what `levels` gives */
    productivity?: number;
    events?: ForceEvent[];
    /**
     * The first biolab of the force sets this research by circuit: on a signal that is always there, or on one made from the level it
     * reads. loop: a decider gives the signal while the level reads 0; loop2: one more combinator behind it; relay: the signal is the level
     */
    circuit?: {technology: string; level?: number; wiring?: "loop" | "loop2" | "relay"};
    /**
     * What happens at each tick of the run's `ends`. level: the level ends in the update of that tick; change: after that update the
     * probe makes the other technology of the pair the research. next: what is queued behind the current research before that.
     * gap: nothing is queued, and after so many updates without a research the probe starts it again (or the other one, with next: other).
     * every: only each so many-th end, from the first on
     */
    ends?: {kind: "level" | "change"; next?: "same" | "other"; pair: [string, string]; count?: number; gap?: number; every?: number};
}

/** The update of tick end + fall takes a pack from the lab and leaves `count` */
export interface LabTest {
    count: number;
    fall: number;
}

/** One lab with its beacons, an inserter and a source of one kind of pack (probe.lua) */
export interface LabCell {
    name: string;
    force: string;
    /** A lab of normal quality; a legendary biolab without it */
    lab?: "lab";
    /** Legendary beacons with two legendary speed modules 3 each; 12 fit around a lab */
    beacons: 16 | 14 | 12 | 0;
    /** Legendary modules in the lab */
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
    /** The other kinds come only in this tick */
    others_from?: number;
    /** run: the lab uses its packs; arm and set: trials at chosen counts, see probe.lua */
    mode: "run" | "arm" | "set";
    trials_from?: number;
    /** One for each tick of the run's `ends` */
    tests?: LabTest[];
    /** The last tick of the log */
    until?: number;
    /** With the run's `brief`: the log has the started pack up to this tick */
    bars?: number;
    /** The inserter is enabled by this clock of the run; the update of tick `opens`, or a whole cycle later, is the first of a window */
    clock?: {name: string; opens: number};
    /** A second kind of pack on the right lane of the belt, with its packs in the lab at the start; the tested kind is on the left lane */
    second?: {name: string; count: number};
    events?: {t: number; op: "insert" | "count" | "bar" | "others" | "spoil" | "clear-trash"; count?: number; quality?: string; bar?: number; spoils?: number}[];
    /** The tick at which the packs spoil that lie in the lab at the start */
    spoils?: number;
    /** The tick at which the packs of the chest or the belt spoil */
    source_spoils?: number;
    /** A belt that stops in front of the arm gets only `count` packs, which spoil at tick `spoils`; from tick `again` on it is kept full */
    supply?: {count: number; spoils: number; again: number};
    /** The first full hand on its way to the lab from this tick on is made to spoil in the next tick */
    spoil_hand?: number;
    /** It is made to spoil as soon as it is full, two updates before it arrives */
    spoil_early?: boolean;
    /** From this tick on a bulk inserter takes from the lab into a chest, with a filter on this item or without */
    out?: {from: number; filter?: string};
}

/**
 * Labs in a row from left to right, a tile apart, with a legendary stack inserter between each two that takes from the left one
 * (probe.lua). Lab 1 gets its packs from a full belt
 */
export interface LabRow {
    name: string;
    force: string;
    lab: "lab" | "biolab";
    /** The quality of the labs, normal without it */
    quality?: "legendary";
    /** Legendary modules in every lab */
    modules?: {name: string; count: number};
    /** A line of legendary beacons above and one below the row: 10 reach every biolab, 6 every lab of three tiles */
    beacons?: boolean;
    labs: number;
    hand: number;
    /** The packs under test: the first two come on a belt left of lab 1, one on each lane, the next two on one above it, a fifth is only logged */
    kinds: string[];
    source: "belt" | "none";
    /** An inserter takes from the last lab into a chest */
    sink?: boolean;
    /** Packs of every kind under test in each lab at the start; without it the labs start empty */
    fill?: number;
    /** The packs of each lab at the start */
    fills?: Record<string, number>[];
    /** What is left of the started packs under test at the start, 1 without it */
    bar?: number;
    /** Legendary packs of every other kind in each lab, enough for the whole run */
    others?: number;
    /** The last tick of the log */
    until?: number;
    /** The log has the started packs up to this tick */
    bars?: number;
}

/** One legendary biolab with 16 beacons that gets all 12 kinds, each from a belt and an inserter of its own (probe.lua) */
export interface FullLab {
    name: string;
    force: string;
    /**
     * kinds: the clock has a position for each kind of pack, which moves only while the lab reports that the research uses that kind;
     * shared: one position for all kinds. Without it the inserters are always enabled
     */
    clock?: "kinds" | "shared";
    /** The packs in the lab at the start, empty without it */
    count?: Record<string, number>;
    /** The last tick of the log */
    until?: number;
}

export interface LabClock {
    cycle: [number, number];
    window: number;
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
    /** The ticks in which a level ends or the research changes */
    ends?: number[];
    /** So many ticks before an end the probe sets the progress and the started packs; 10 without it, and more than any `fall` before it */
    lead?: number;
    /** The research speed of the biolabs with `tests`, from which the probe sets the started pack */
    speed?: number;
    /** The technology price multiplier, and the units every level must have so that it lasts for the whole run */
    price?: number;
    units?: number;
    /** The pack under test, red science without it */
    pack?: string;
    /** The researches whose times the log describes */
    technologies?: string[];
    /** The pack under test spoils, and `control` is a kind beside it that does not: the log has when each stack spoils */
    spoiling?: {control: string};
    /** A shorter log: see options.brief in probe.lua */
    brief?: boolean;
    /** Window cycles of p / q ticks, in which an inserter is enabled for `window` ticks */
    clocks?: Record<string, LabClock>;
    /** So many ticks after the position of the clock is in the window the inserter is enabled */
    clock_delay?: number;
    forces: LabForce[];
    cells: LabCell[];
    rows?: LabRow[];
    full?: FullLab[];
    /** The clock of the labs in `full`: a position goes from 0 to cycle, by the step of its pack in a tick at 120 seconds and by twice that at 60 */
    positions?: {cycle: number; window: number; steps: Record<string, number>};
}

/** An infinite research of 60 seconds a unit with 4 kinds of packs: 1,000 units more a level, 1,000 at level 3 */
export const SIXTY = "mining-productivity-3";
/** The only research of 120 seconds a unit, with 12 kinds of packs */
export const HUNDRED_TWENTY = "research-productivity";
/** A research of 60 seconds a unit that is done after its one level of 2,000 units; nothing follows from it */
export const FINITE = "foundation";

/** A kind of pack that both researches use, for the inserters that bring two kinds */
const SECOND = "logistic-science-pack";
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

const at = (counts: number[], fall = 0): LabTest[] => counts.map(count => ({count, fall}));
const falls = (count: number, ticks: number[]): LabTest[] => ticks.map(fall => ({count, fall}));
/** The tests of the ends of two kinds that take turns, the first kind first */
const turns = (first: LabTest[], second: LabTest[]): LabTest[] => first.flatMap((test, index) => second[index] ? [test, second[index]] : [test]);

const tested = (force: string, name: string, hand: number, source: LabCell["source"], tests: LabTest[], until?: number): LabCell => ({
    name: `${force}-${name}`, force, beacons: 16, modules: PRODUCTIVITY, hand, source, count: 20, others: OTHERS, mode: "run", tests, ...(until && {until})});

/** Every count around a level that ends, then every tick around it at one count; `limit` is that of the research */
const levels = (force: string, limit: number): LabCell[] => [
    tested(force, "low", 16, "chest", at([4, 5, 6, 7, 8, 9, 10, 11, 12])),
    tested(force, "high", 16, "chest", at([13, 14, 15, 16, 17, 18, 19, 20, 21])),
    tested(force, "ticks", 16, "chest", falls(14, [-4, -3, -2, -1, 1, 2, 3, 4, 5])),
    tested(force, "on-its-way", 16, "chest", falls(limit - 1, [-6, -5, -4, -3, -2, -1, 1, 2, 3])),
    tested(force, "hand-4", 4, "chest", at([4, 6, 8, 9, 10, 12, 14, 17, 18])),
    tested(force, "hand-1", 1, "chest", at([4, 6, 8, 9, 10, 12, 14, 17, 18])),
    tested(force, "belt", 16, "belt", at([4, 9, 10, 12, 14, 16, 17, 18, 19])),
    tested(force, "belt-ticks", 16, "belt", falls(14, [-4, -3, -2, -1, 1, 2, 3, 4, 5])),
    tested(force, "belt-hand-4", 4, "belt", at([4, 6, 9, 10, 12, 14, 17, 18, 19])),
    tested(force, "moving", 16, "moving", at([4, 9, 10, 12, 14, 16, 17, 18, 19])),
];

/** From 60 to 120 seconds at the first end, back at the second, and so on */
const changes = (force: string): LabCell[] => {
    const some = turns(at([5, 6, 7, 9, 10]), at([5, 7, 9, 10]));
    return [
        tested(force, "low", 16, "chest", turns(at([4, 5, 6, 7, 8]), at([4, 5, 6, 7]))),
        tested(force, "high", 16, "chest", turns(at([9, 10, 11, 14, 18]), at([8, 9, 10, 14]))),
        tested(force, "ticks", 16, "chest", turns(falls(7, [-4, -2, -1, 1, 3]), falls(7, [-4, -1, 1, 3]))),
        tested(force, "on-its-way", 16, "chest", turns(falls(9, [-5, -4, -3, -2, -1]), falls(5, [-5, -3, -2, -1]))),
        tested(force, "hand-4", 4, "chest", some),
        tested(force, "hand-1", 1, "chest", some),
        tested(force, "belt", 16, "belt", some),
        tested(force, "belt-on-its-way", 16, "belt", turns(falls(9, [-5, -4, -3, -2, -1]), falls(5, [-5, -3, -2, -1]))),
        tested(force, "belt-hand-4", 4, "belt", some),
        tested(force, "moving", 16, "moving", some),
    ];
};

/** One end each: nothing is researched after it, so there is no second */
const nothing = (force: string): LabCell[] => ([["14", 16, "chest", 14, 0], ["18", 16, "chest", 18, 0], ["19", 16, "chest", 19, 0], ["asleep", 16, "chest", 14, 5],
    ["low-asleep", 16, "chest", 10, 5], ["hand-4", 4, "chest", 14, 0], ["hand-1", 1, "chest", 14, 0], ["belt", 16, "belt", 14, 0],
    ["belt-asleep", 16, "belt", 14, 5], ["moving-asleep", 16, "moving", 14, 5]] as const)
    .map(([name, hand, source, count, fall]) => tested(force, name, hand, source, [{count, fall}], 1700));

const PAIR: [string, string] = [SIXTY, HUNDRED_TWENTY];
/** Levels of so many units that none ends before its time */
const TWENTY = {[SIXTY]: 20, [HUNDRED_TWENTY]: 20};

const until = (last: number, length: number) => Array.from({length}, (_, index) => last - length + 1 + index);

/**
 * Every cell of a force whose level ends 7 times at 60 seconds. Labs are updated in the order they were built or the reverse, and the probe
 * lets the lab in the middle of its force end the level: `zero` is that lab and takes a pack in the same update, its neighbours too
 */
const around = (force: string): LabCell[] => [
    tested(force, "asleep", 16, "chest", at([10, 11, 12, 14, 16, 18, 19], 5)),
    tested(force, "on-its-way", 16, "chest", falls(9, until(0, 7))),
    tested(force, "belt-on-its-way", 16, "belt", falls(9, until(0, 7))),
    tested(force, "back-4-early", 4, "chest", falls(9, until(-7, 7))),
    tested(force, "back-8-early", 8, "chest", falls(9, until(-7, 7))),
    tested(force, "back-1-early", 1, "chest", falls(9, until(-7, 7))),
    tested(force, "before-zero", 16, "chest", at([10, 11, 12, 14, 16, 18, 19])),
    tested(force, "zero", 16, "chest", at([14, 9, 10, 9, 12, 18, 14])),
    tested(force, "after-zero", 16, "belt", at([10, 9, 12, 14, 9, 16, 18])),
    tested(force, "back-1-late", 1, "chest", falls(9, until(0, 7))),
    tested(force, "back-4-late", 4, "chest", falls(9, until(0, 7))),
    tested(force, "back-8-late", 8, "chest", falls(9, until(0, 7))),
    tested(force, "belt-back-4", 4, "belt", falls(9, until(-3, 7))),
    tested(force, "belt-back-8-early", 8, "belt", falls(9, until(-7, 7))),
    tested(force, "belt-back-8-late", 8, "belt", falls(9, until(0, 7))),
];

/** The same at 120 seconds, with 4 ends: a hand that is stuck there needs up to 300 ticks */
const around120 = (force: string): LabCell[] => {
    const some = (tests: LabTest[]) => tests.flatMap(test => [test, {count: 60, fall: 0}]).slice(0, 7);
    return [
        tested(force, "asleep", 16, "chest", some(at([6, 9, 14, 18], 5))),
        tested(force, "on-its-way", 16, "chest", some(falls(5, until(0, 4)))),
        tested(force, "belt-on-its-way", 16, "belt", some(falls(5, until(0, 4)))),
        tested(force, "back-4-early", 4, "chest", some(falls(5, until(-8, 4)))),
        tested(force, "back-8-early", 8, "chest", some(falls(5, until(-8, 4)))),
        tested(force, "zero", 16, "chest", some(at([14, 5, 6, 18]))),
        tested(force, "back-4-late", 4, "chest", some(falls(5, until(-4, 4)))),
        tested(force, "back-8-late", 8, "chest", some(falls(5, until(-4, 4)))),
        tested(force, "back-1", 1, "chest", some(falls(5, until(-6, 4)))),
        tested(force, "belt-back-8-early", 8, "belt", some(falls(5, until(-8, 4)))),
        tested(force, "belt-back-8-late", 8, "belt", some(falls(5, until(-4, 4)))),
    ];
};

/** From 120 to 60 seconds at the first end, back at the second, with updates without a research between: what wakes a sleeping arm */
const swapped = (force: string): LabCell[] => {
    const back = turns(at([6, 7, 9, 10], 5), at([10, 12, 14], 5));
    return [
        tested(force, "asleep-16", 16, "chest", back),
        tested(force, "asleep-4", 4, "chest", back),
        tested(force, "asleep-belt", 16, "belt", back),
        tested(force, "zero", 16, "chest", turns(at([6, 9, 10, 14]), at([9, 10, 14]))),
        tested(force, "asleep-1", 1, "chest", back),
    ];
};

/** Window cycles beside the 230400 / 889 = 259.168 ticks that a hand of 16 lasts at 60 seconds: A is that cycle, C is too short by 0.168 ticks */
export const CLOCKS: Record<string, LabClock> = {
    A: {cycle: [230400, 889], window: 20},
    B: {cycle: [240, 1], window: 120},
    C: {cycle: [259, 1], window: 20},
    D: {cycle: [240, 1], window: 90},
};
/** The updates in which a level ends: every fourth cycle of the clocks of 240 ticks */
const LEVELS = Array.from({length: 12}, (_, index) => 960 * (index + 1));
/** From 60 to 120 seconds at the first of these ticks, back at the second, and so on; the update of the tick has the new research */
export const SHIFTS = Array.from({length: 9}, (_, index) => 1200 * (index + 1) + 3);

/** Inserters with a hand of 16 on a clock, or always enabled; two: a second kind of pack on the belt */
const clocked = (force: string, source: "belt" | "chest" | "two", clocks: [name: string, opens?: number][]): LabCell[] => clocks.map(([clock, opens]) => ({
    name: `${force}-${source}-${clock}${opens === undefined ? "" : `-${opens}`}`, force, beacons: 16, modules: PRODUCTIVITY, hand: 16,
    source: source === "chest" ? "chest" : "belt", count: 20, others: OTHERS, mode: "run",
    ...(opens !== undefined && {clock: {name: clock, opens}}), ...(source === "two" && {second: {name: SECOND, count: 20}})}));

/** The only pack that spoils */
export const SPOILS = "agricultural-science-pack";
/** The ticks in which a fresh one spoils */
export const SPOIL_TICKS = 216_000;
/** An infinite research of 60 seconds that takes it, with 7 kinds of packs */
export const SIXTY_SPOILS = "asteroid-productivity";
const FAR = {[SIXTY_SPOILS]: 20, [HUNDRED_TWENTY]: 40};
const RESEARCH = {60: SIXTY_SPOILS, 120: HUNDRED_TWENTY} as const;
const TIMES = [60, 120] as const;
/** The tick at which packs spoil that are `percent` fresh at the start */
const freshly = (percent: number) => percent * SPOIL_TICKS / 100;
export const FRESHNESS = [100, 95, 90, 80, 50, 10];

const spoiling = (name: string, force: string, more: Partial<LabCell>): LabCell => ({name, force, beacons: 16, modules: PRODUCTIVITY, hand: 16,
    source: "none", count: 200, spoils: freshly(100), others: OTHERS, mode: "run", ...more, events: [{t: 3000, op: "others"}, ...more.events ?? []]});

/** One lab to a force, so that the progress is that of the lab */
const ages = TIMES.flatMap(time => FRESHNESS.map(percent => spoiling(`age-${time}-${percent}`, `age-${time}-${percent}`, {spoils: freshly(percent)})));

const limits = TIMES.flatMap(time => (["chest", "belt"] as const).flatMap(source => [100, 80, 50].map(percent =>
    spoiling(`limit-${time}-${source}-${percent}`, `s${time}`, {source, count: 20, spoils: freshly(percent), source_spoils: freshly(percent)}))));

/** The lab gets 20 packs of its own freshness three times, and hands of the other one go in */
const mixes = TIMES.flatMap(time => [[50, 100], [100, 50]].map(([lab, source]) => spoiling(`mix-${time}-${lab}-gets-${source}`, `s${time}`, {source: "chest",
    count: 20, spoils: freshly(lab), source_spoils: freshly(source), events: [2000, 4000].map(t => ({t, op: "insert" as const, count: 20, spoils: freshly(lab)}))})));

const gone = TIMES.flatMap(time => [
    // a lab at work whose packs are about to spoil: 100 ticks before that, 1,000, 2,500 and 5,000
    spoiling(`gone-${time}-working`, `s${time}`, {spoils: 100,
        events: [[1000, 1000], [2000, 2500], [4000, 5000]].map(([t, left]) => ({t, op: "insert" as const, count: 200, spoils: t + left}))}),
    // a lab that lacks the other packs until tick 600, with fresh packs in the chest; later its packs are made to spoil, 200 at a time at last
    spoiling(`gone-${time}-idle`, `s${time}`, {source: "chest", count: 30, others_from: 600, spoils: 300, source_spoils: freshly(100), events: [
        {t: 1500, op: "spoil", spoils: 1501}, {t: 2300, op: "spoil", spoils: 2301},
        ...[3100, 3900, 4700].flatMap(t => [{t, op: "insert" as const, count: 200, spoils: freshly(100)}, {t: t + 1, op: "spoil" as const, spoils: t + 2}])]}),
    spoiling(`gone-${time}-hand-over-lab`, `s${time}`, {source: "chest", count: 20, source_spoils: freshly(100), spoil_hand: 300}),
    // 8 packs on the belt, so the hand waits over it for more; fresh ones follow at tick 1,000
    spoiling(`gone-${time}-hand-over-belt`, `s${time}`, {source: "belt", count: 5, source_spoils: freshly(100), supply: {count: 8, spoils: 500, again: 1000}}),
]);

/** Slow labs (speed 2) whose started pack lasts for long; the packs behind it change their freshness on the way */
const slow = TIMES.map(time => spoiling(`slow-${time}`, `slow${time}`, {beacons: 0, count: 20, spoils: freshly(50),
    events: [{t: 1000, op: "spoil", spoils: freshly(80)}]}));

/** 200 packs that spoil at tick 10 in a lab that lacks the other packs fill its trash; those come at tick 20 */
const FULL: Partial<LabCell> = {count: 200, spoils: 10, others_from: 20, source_spoils: freshly(100)};
/** Hands of spoilage, and a lab whose trash is full */
const stuck = [
    ...TIMES.flatMap(time => [
        // a few packs above the limit, so that the first hand starts soon
        spoiling(`way-${time}`, `s${time}`, {source: "chest", count: time === 60 ? 12 : 7, source_spoils: freshly(100), spoil_hand: 5, spoil_early: true}),
        spoiling(`way-${time}-full`, `s${time}`, {...FULL, source: "chest", spoil_hand: 5, spoil_early: true, events: [{t: 900, op: "clear-trash"}]}),
        spoiling(`belt-${time}-full`, `s${time}`, {...FULL, source: "belt", supply: {count: 8, spoils: 400, again: 700}, events: [{t: 900, op: "clear-trash"}]}),
    ]),
    // the trash is full and spoilage lies in the slot of the pack; packs that spoil once more at tick 900
    ...[undefined, "spoilage"].map(filter => spoiling(`clear-60-${filter ? "filter" : "any"}`, "s60", {...FULL, source: "chest", others_from: 200,
        out: {from: 300, ...(filter && {filter})}, events: [{t: 100, op: "insert", count: 60, spoils: 102}, {t: 900, op: "spoil", spoils: 901}]})),
];

/** The four kinds of packs of the 60 second research, in the order of the slots of a lab */
export const FOUR_KINDS = ["automation-science-pack", SECOND, "chemical-science-pack", "production-science-pack"];
export const ALL_KINDS = [FOUR_KINDS[0], SECOND, "military-science-pack", "chemical-science-pack", "production-science-pack", "utility-science-pack",
    "space-science-pack", "metallurgic-science-pack", SPOILS, "electromagnetic-science-pack", "cryogenic-science-pack", "promethium-science-pack"];

/**
 * The labs of the rows. start60 and start120: the count written down before the game as the highest at which a hand starts, 1.166 x speed /
 * seconds rounded up. fast: the speed of 16 beacons, for which a row has no room, from the bonus of the force alone
 */
export const ROW_LABS = {
    fast: {lab: "biolab", quality: "legendary", modules: PRODUCTIVITY, force: "fast", start60: 9, start120: 5},
    beaconed: {lab: "biolab", quality: "legendary", modules: PRODUCTIVITY, beacons: true, force: "s", start60: 7, start120: 4},
    normal: {lab: "lab", quality: "legendary", modules: {...PRODUCTIVITY, count: 2}, beacons: true, force: "s", start60: 3, start120: 2},
    plain: {lab: "lab", force: "s", start60: 1, start120: 1},
} as const;
type RowLab = keyof typeof ROW_LABS;

/** A row that starts empty, and with `filled` the same with one pack over that count and a whole started pack in every lab */
function rowOf(kind: RowLab, seconds: 60 | 120, labs: number, hand: number, kinds: string[], filled: boolean): LabRow {
    const {force, start60, start120, ...build} = ROW_LABS[kind];
    return {name: `${kind}-${seconds}-${labs}-h${hand}${kinds.length > 1 ? `-k${kinds.length}` : ""}-${filled ? "filled" : "empty"}`, ...build,
        force: `${force}${seconds}`, labs, hand, kinds, source: "belt", others: OTHERS, ...(filled && {fill: (seconds === 60 ? start60 : start120) + 1})};
}
const both = (...args: [RowLab, 60 | 120, number, number, string[]]): LabRow[] => [rowOf(...args, false), rowOf(...args, true)];
const LENGTHS: [number, number][] = [[3, 16], [3, 4], [3, 1], [6, 16], [6, 4], [6, 1], [10, 16]];
const ONE_KIND = [FOUR_KINDS[0]];

const each = (count: number): Record<string, number> => Object.fromEntries(ALL_KINDS.map(name => [name, count]));
/** One lab full of every kind, and an inserter that takes from it into a chest or into a second lab */
const single = (name: string, force: string, more: Partial<LabRow>): LabRow => ({name, lab: "biolab", quality: "legendary", modules: PRODUCTIVITY, force,
    labs: 1, hand: 16, kinds: ALL_KINDS, source: "none", fills: [each(40), each(0)], bar: 0.5, until: 900, bars: 900, ...more});
/** Below the count at which a hand starts for every kind, with and without a research: the kinds differ in slot, count and need */
const MIXED = {...each(4), [FOUR_KINDS[0]]: 6, [FOUR_KINDS[1]]: 2, [FOUR_KINDS[2]]: 0, [FOUR_KINDS[3]]: 5};

const rows: LabRow[] = [
    ...([60, 120] as const).flatMap(seconds => LENGTHS.flatMap(([labs, hand]) => both("fast", seconds, labs, hand, ONE_KIND))),
    ...([60, 120] as const).flatMap(seconds => LENGTHS.flatMap(([labs, hand]) => both("normal", seconds, labs, hand, ONE_KIND))),
    ...LENGTHS.flatMap(([labs, hand]) => both("plain", 60, labs, hand, ONE_KIND)),
    ...([60, 120] as const).flatMap(seconds => [3, 10].map(labs => rowOf("beaconed", seconds, labs, 16, ONE_KIND, false))),
    ...(["fast", "plain"] as const).flatMap(kind => [2, 4].flatMap(kinds => both(kind, 60, 3, 16, FOUR_KINDS.slice(0, kinds)))),
    ...both("fast", 60, 10, 16, FOUR_KINDS),
    ...([["60", "fast60"], ["none", "none"]] as const).flatMap(([name, force]) => [
        single(`one-${name}-chest-h16`, force, {sink: true}),
        single(`one-${name}-chest-h1`, force, {sink: true, hand: 1}),
        single(`one-${name}-lab-h16`, force, {labs: 2}),
        single(`one-${name}-mixed-h4`, force, {labs: 2, hand: 4, fills: [each(40), MIXED]}),
    ]),
];

/** Researches of 15 and 30 seconds a unit that take only red science, and one of 45 seconds that takes three kinds */
const FIFTEEN = "fast-inserter", THIRTY = "heavy-armor", FORTY_FIVE = "low-density-structure";
export type ResearchTime = 15 | 30 | 45 | 60 | 120 | "none";
export const RESEARCH_TIMES: ResearchTime[] = [15, 30, 45, 60, 120, "none"];
const RESEARCH_OF = {15: FIFTEEN, 30: THIRTY, 45: FORTY_FIVE, 60: SIXTY, 120: HUNDRED_TWENTY};
/** The factor of the formula: a hand starts at 1.166 x speed / seconds, rounded up, or below; without a research as at 30 seconds */
const FACTOR = 1.166;
/** So far below and above a step of the formula, as a part of the speed */
const NEAR = 0.0002;
/** The step of a lab at each research time; the same force gives a biolab, five times as fast, a step five times as high */
export const STEPS: [ResearchTime, number][] = [[15, 4], [30, 3], [45, 2], [60, 7], [120, 5], ["none", 6]];
/** 1.166 x speed / seconds near the upper end of the limit, and past it */
export const UPPER = [["97-below", 98 * (1 - NEAR / 2)], ["98-above", 98 * (1 + NEAR / 2)], ["99-above", 99 * (1 + NEAR / 2)], ["150", 150]] as const;

const speedAt = (time: ResearchTime, value: number) => value * (time === "none" ? 30 : time) / FACTOR;
/** A force whose bonus alone gives a lab of base speed `base` this speed */
const forceAt = (name: string, time: ResearchTime, speed: number, base: number): LabForce => ({name, speed: speed / base - 1,
    levels: {[SIXTY]: 10, [HUNDRED_TWENTY]: 5}, ...(time !== "none" && {research: [RESEARCH_OF[time]], unresearched: [FIFTEEN, THIRTY, FORTY_FIVE]})});
const PLAIN = {lab: "lab", beacons: 0} as const, BIOLAB = {beacons: 0} as const;
const BEACONED = {lab: "lab", beacons: 12, modules: {...PRODUCTIVITY, count: 2}} as const;

/** A lab that uses its packs down to the limit, or without a research one with trials at chosen counts */
function limitOf(name: string, time: ResearchTime, build: Pick<LabCell, "lab" | "beacons" | "modules">, hand: number, more: Partial<LabCell>): LabCell {
    const cell: LabCell = {name: `${name}-h${hand}`, force: name, ...build, hand, source: "chest", mode: "run", bars: 60, others: OTHERS, ...more};
    return time === "none" ? {...cell, mode: "arm", trials_from: 20, count: 60, quality: "normal", bar: undefined, until: 2000} : cell;
}
const named = (cell: LabCell, name: string): LabCell => ({...cell, name});

const limit_cells: LabCell[] = [
    // the started pack is almost used up, so the count falls soon; at speed 1 and 120 seconds a pack lasts 7,200 ticks
    ...RESEARCH_TIMES.map(time => named(limitOf(`bare-${time}`, time, PLAIN, 16, {count: time === 120 ? 2 : 3, bar: 0.05}), `bare-${time}-lab-h16`)),
    ...RESEARCH_TIMES.flatMap(time => [16, ...(time === 60 || time === "none" ? [1] : [])]
        .map(hand => named(limitOf(`all-${time}`, time, PLAIN, hand, {count: 3, bar: 0.05}), `all-${time}-lab-h${hand}`))),
    ...RESEARCH_TIMES.flatMap(time => [16, ...(time === 15 || time === 60 || time === "none" ? [1] : [])]
        .map(hand => named(limitOf(`all-${time}`, time, BEACONED, hand, {count: 12}), `all-${time}-beaconed-h${hand}`))),
    ...STEPS.flatMap(([time, step]) => ["below", "above"].flatMap(side => [
        named(limitOf(`${side}-${time}`, time, PLAIN, 16, {count: step + 7, quality: "normal", until: 2500}), `${side}-${time}-lab-h16`),
        ...[16, ...(time === 60 ? [1] : [])].map(hand => named(limitOf(`${side}-${time}`, time, BIOLAB, hand,
            {count: 5 * step + 7, quality: "legendary", until: 2500}), `${side}-${time}-biolab-h${hand}`)),
    ])),
    // legendary packs: the lab takes at most one in 2 ticks, so every count shows
    ...UPPER.map(([name]) => named(limitOf(`upper-${name}`, 15, BIOLAB, 16, {count: 170, quality: "legendary", until: 1500}), `upper-${name}-biolab-h16`)),
    named(limitOf("upper-lab", 15, PLAIN, 16, {count: 170, quality: "legendary", until: 1500}), "upper-lab-lab-h16"),
    named(limitOf("upper-60", 60, BIOLAB, 16, {count: 170, quality: "legendary", until: 900}), "upper-60-biolab-h16"),
];

const limit_forces: LabForce[] = [
    ...RESEARCH_TIMES.map(time => forceAt(`bare-${time}`, time, 1, 1)),
    ...RESEARCH_TIMES.map(time => forceAt(`all-${time}`, time, 3.5, 1)),
    ...STEPS.flatMap(([time, step]) => [forceAt(`below-${time}`, time, speedAt(time, step * (1 - NEAR)), 1), forceAt(`above-${time}`, time, speedAt(time, step * (1 + NEAR)), 1)]),
    ...UPPER.map(([name, value]) => forceAt(`upper-${name}`, 15, speedAt(15, value), 5)),
    forceAt("upper-lab", 15, speedAt(15, 150), 1),
    forceAt("upper-60", 60, speedAt(60, 150), 5),
    // half a step over 3 at a lab, over 17 at a biolab
    forceAt("kinds", 60, speedAt(60, 3.5), 1),
];

/** A kind that the research of 60 seconds does not use, in a slot between those it uses */
export const UNUSED = "military-science-pack";
const COMING = [FOUR_KINDS[0], SECOND, FOUR_KINDS[2], UNUSED], MISSING = FOUR_KINDS[3];
const kindsRow = (name: string, hand: number, more: Partial<LabRow>): LabRow => ({name: `${name}-h${hand}`, force: "kinds", lab: "lab", labs: 1, hand,
    kinds: [...COMING, MISSING], source: "belt", until: 3000, bars: 200, ...more});
const kind_rows: LabRow[] = [
    // four kinds come, one of them unused, and one that the research needs never does
    ...[16, 1].map(hand => kindsRow("missing-lab", hand, {})),
    kindsRow("missing-biolab", 1, {lab: "biolab", quality: "legendary"}),
    // the same in a lab at work until its 3 packs of that kind are used
    ...[16, 1].map(hand => kindsRow("runs-out-lab", hand, {fills: [{[COMING[0]]: 6, [COMING[1]]: 6, [COMING[2]]: 6, [MISSING]: 3}]})),
    // every kind of the research is there, and the belt brings red science and the unused kind
    ...[16, 1].map(hand => kindsRow("unused-lab", hand, {kinds: [COMING[0], UNUSED], others: OTHERS})),
];

/** Researches of 60 seconds with 4 to 8 kinds, none of which takes promethium packs */
export const WITH_KINDS = {4: "steel-plate-productivity", 5: "processing-unit-productivity", 6: "health", 7: SIXTY_SPOILS, 8: "railgun-damage-1"} as const;
const OTHER_FIVE = "rocket-part-productivity", OTHER_SEVEN = "worker-robots-speed-7";
/** Levels so high that none ends in the run unless the probe ends it */
const HIGH = {[WITH_KINDS[4]]: 20, [WITH_KINDS[5]]: 20, [WITH_KINDS[6]]: 16, [WITH_KINDS[7]]: 20, [WITH_KINDS[8]]: 12, [OTHER_FIVE]: 20, [OTHER_SEVEN]: 17,
    [HUNDRED_TWENTY]: 40};
/** The same with a low level for the 60 seconds that end 12 times: at level 26 and above a tick adds so little that a level ended some ticks early */
const LOW = {...HIGH, [WITH_KINDS[7]]: 3};
/** The researches of the force `shift`, each from this tick on. At 6,859 and 25,655 a window of kinds
 *  that the next one does not use is open; at 14,668 one opens 2 ticks after the change, because the signals need some ticks to follow it */
export const PHASES: [number, string][] = [[50, WITH_KINDS[4]], [3217, HUNDRED_TWENTY], [6859, OTHER_SEVEN], [10533, HUNDRED_TWENTY], [14668, WITH_KINDS[8]],
    [18390, HUNDRED_TWENTY], [22300, WITH_KINDS[6]], [25655, OTHER_FIVE], [29001, HUNDRED_TWENTY], [33010, WITH_KINDS[4]]];
export const NOTHING_FROM = 35_500;
/** Ends of levels, some of them in a window of the force `loop60`, and one in a window of every kind of `loop120` */
const LEVEL_ENDS = [960, 1920, 2871, 3840, 4800, 5722, 6720, 7680, 8585, 9600, 10679, 11520];
/** Packs in a lab that ran before it got the clock: chosen between 5 and 25, so that the kinds are out of step with their positions */
const HELD = Object.fromEntries(ALL_KINDS.map((name, index) => [name, [12, 19, 8, 23, 15, 10, 21, 7, 17, 13, 24, 9][index]]));

/**
 * The clock with a position for each kind of pack. A hand of 16 normal packs lasts 230400 / 889 ticks at 60 seconds and speed 444.5, and
 * a position makes 1778 of 460800 in a tick then, 889 at 120 seconds. Agricultural packs get three windows a hand
 */
export const FULL_RUN: LabRun = {
    name: "clock-by-pack",
    ticks: 36_000,
    columns: 1,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    ends: LEVEL_ENDS,
    brief: true,
    technologies: [...Object.values(WITH_KINDS), OTHER_FIVE, OTHER_SEVEN, HUNDRED_TWENTY],
    positions: {cycle: 460_800, window: 20, steps: {...Object.fromEntries(ALL_KINDS.map(name => [name, name === SPOILS ? 3 * 889 : 889])), shared: 889}},
    forces: [
        ...Object.entries(WITH_KINDS).map(([kinds, name]): LabForce => ({name: `s60-${kinds}`, levels: HIGH, events: [{t: 50, op: "queue", technologies: [name]}]})),
        {name: "s120", levels: HIGH, productivity: 0, events: [{t: 50, op: "queue", technologies: [HUNDRED_TWENTY]}]},
        {name: "s120-bonus", levels: HIGH, productivity: 1, events: [{t: 50, op: "queue", technologies: [HUNDRED_TWENTY]}]},
        {name: "shift", levels: HIGH, events: [...PHASES.map(([t, name]): ForceEvent => ({t, op: "queue", technologies: [name]})), {t: NOTHING_FROM, op: "clear"}]},
        {name: "queued60", levels: LOW, events: [{t: 50, op: "queue", technologies: [WITH_KINDS[7]]}], ends: {kind: "level", next: "same", pair: [WITH_KINDS[7], HUNDRED_TWENTY]}},
        {name: "queued120", levels: HIGH, events: [{t: 50, op: "queue", technologies: [HUNDRED_TWENTY]}], ends: {kind: "level", next: "same", pair: [WITH_KINDS[7], HUNDRED_TWENTY]}},
        {name: "loop60", levels: LOW, circuit: {technology: WITH_KINDS[7], wiring: "loop"}, ends: {kind: "level", pair: [WITH_KINDS[7], HUNDRED_TWENTY]}},
        {name: "loop120", levels: HIGH, circuit: {technology: HUNDRED_TWENTY, wiring: "loop"}, ends: {kind: "level", pair: [WITH_KINDS[7], HUNDRED_TWENTY]}},
    ],
    cells: [],
    full: [
        ...Object.keys(WITH_KINDS).map((kinds): FullLab => ({name: `s60-${kinds}`, force: `s60-${kinds}`, clock: "kinds", until: 6000})),
        {name: "s120", force: "s120", clock: "kinds", until: 8000},
        {name: "s120-bonus", force: "s120-bonus", clock: "kinds", until: 8000},
        {name: "shift-kinds", force: "shift", clock: "kinds"},
        {name: "shift-shared", force: "shift", clock: "shared"},
        {name: "shift-always", force: "shift"},
        {name: "shift-held", force: "shift", clock: "kinds", count: HELD},
        ...["queued60", "queued120", "loop60", "loop120"].map((force): FullLab => ({name: force, force, clock: "kinds", until: 12_000})),
    ],
};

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
        // levels that end in the run: 2,000, 3,000 and 4,000 units; the probe restarts nothing, so a force may be left without a research
        {name: "alone", research: [SIXTY], levels: {[SIXTY]: 4},
            events: [2000, 3000, 4000].map((units, index) => ({t: 1000 + 1500 * index, op: "progress" as const, value: nearly(units)}))},
        {name: "queued", research: [SIXTY], levels: {[SIXTY]: 4},
            events: [2000, 3000, 4000].flatMap((units, index) => [{t: 990 + 1500 * index, op: "add" as const, technology: SIXTY},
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
}, {
    name: "level-end-and-change",
    ticks: 6000,
    columns: 12,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    ends: Array.from({length: 9}, (_, index) => 600 * (index + 1)),
    speed: 444.5,
    forces: [
        {name: "circuit60", levels: TWENTY, circuit: {technology: SIXTY}, ends: {kind: "level", pair: PAIR}},
        {name: "circuit120", levels: TWENTY, circuit: {technology: HUNDRED_TWENTY}, ends: {kind: "level", pair: PAIR}},
        {name: "queued60", research: [SIXTY], levels: TWENTY, ends: {kind: "level", next: "same", pair: PAIR}},
        {name: "queued120", research: [HUNDRED_TWENTY], levels: TWENTY, ends: {kind: "level", next: "same", pair: PAIR}},
        {name: "nothing60", research: [SIXTY], levels: TWENTY, ends: {kind: "level", pair: PAIR, count: 1}},
        {name: "nothing120", research: [HUNDRED_TWENTY], levels: TWENTY, ends: {kind: "level", pair: PAIR, count: 1}},
        {name: "by-queue", research: [SIXTY], levels: TWENTY, ends: {kind: "level", next: "other", pair: PAIR}},
        {name: "mid-level", research: [SIXTY], levels: TWENTY, ends: {kind: "change", pair: PAIR}},
        // other ways to write the entry of the circuit: with a level, and with a research in the queue at the start
        {name: "circuit60-level", levels: TWENTY, circuit: {technology: SIXTY, level: 100}, ends: {kind: "level", pair: PAIR}},
        {name: "circuit60-started", research: [SIXTY], levels: TWENTY, circuit: {technology: SIXTY}, ends: {kind: "level", pair: PAIR}},
    ],
    cells: [
        ...levels("circuit60", 10), ...levels("circuit120", 6), ...levels("queued60", 10), ...levels("queued120", 6),
        ...nothing("nothing60"), ...nothing("nothing120"),
        ...changes("by-queue"), ...changes("mid-level"),
        tested("circuit60-level", "low", 16, "chest", at([4, 5, 6, 7, 8, 9, 10, 11, 12])),
        tested("circuit60-started", "high", 16, "chest", at([13, 14, 15, 16, 17, 18, 19, 20, 21])),
    ],
}, {
    name: "gap",
    ticks: 2400,
    columns: 12,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    ends: Array.from({length: 7}, (_, index) => 300 * (index + 1)),
    lead: 14,
    speed: 444.5,
    forces: [
        {name: "loop60", levels: TWENTY, circuit: {technology: SIXTY, wiring: "loop"}, ends: {kind: "level", pair: PAIR}},
        {name: "loop120", levels: TWENTY, circuit: {technology: HUNDRED_TWENTY, wiring: "loop"}, ends: {kind: "level", pair: PAIR, every: 2}},
        {name: "second60", levels: TWENTY, circuit: {technology: SIXTY, wiring: "loop2"}, ends: {kind: "level", pair: PAIR}},
        {name: "relay60", research: [SIXTY], levels: TWENTY, circuit: {technology: SIXTY, wiring: "relay"}, ends: {kind: "level", pair: PAIR}},
        {name: "constant60", levels: TWENTY, circuit: {technology: SIXTY}, ends: {kind: "level", pair: PAIR}},
        {name: "gap1", research: [SIXTY], levels: TWENTY, ends: {kind: "level", pair: PAIR, gap: 1}},
        {name: "gap2", research: [SIXTY], levels: TWENTY, ends: {kind: "level", pair: PAIR, gap: 2}},
        {name: "gap5", research: [SIXTY], levels: TWENTY, ends: {kind: "level", pair: PAIR, gap: 5}},
        {name: "swap", research: [HUNDRED_TWENTY], levels: TWENTY, ends: {kind: "level", next: "other", pair: PAIR, gap: 5}},
    ],
    cells: [
        ...around("loop60"), ...around120("loop120"), ...around("second60"), ...around("relay60"), ...around("constant60"),
        ...around("gap1"), ...around("gap2"), ...around("gap5"), ...swapped("swap"),
    ],
}, {
    name: "clock",
    ticks: 12000,
    columns: 8,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    ends: LEVELS,
    brief: true,
    clocks: CLOCKS,
    clock_delay: 2,
    forces: [
        {name: "s60", research: [SIXTY], levels: LONG},
        {name: "s120", research: [HUNDRED_TWENTY], levels: LONG},
        {name: "shift", research: [SIXTY], levels: LONG, events: SHIFTS.map((t, index) => ({t, op: "queue" as const, technologies: [index % 2 ? SIXTY : HUNDRED_TWENTY]}))},
        {name: "queued60", research: [SIXTY], levels: TWENTY, ends: {kind: "level", next: "same", pair: PAIR}},
        {name: "queued120", research: [HUNDRED_TWENTY], levels: TWENTY, ends: {kind: "level", next: "same", pair: PAIR}},
        {name: "loop60", levels: TWENTY, circuit: {technology: SIXTY, wiring: "loop"}, ends: {kind: "level", pair: PAIR}},
        {name: "loop120", levels: TWENTY, circuit: {technology: HUNDRED_TWENTY, wiring: "loop"}, ends: {kind: "level", pair: PAIR}},
    ],
    cells: [
        ...clocked("s60", "belt", [["A", 150], ["A", 144], ["B", 150], ["C", 150], ["D", 150], ["always"]]),
        ...clocked("s60", "chest", [["A", 138], ["B", 138], ["C", 150], ["D", 138], ["always"]]),
        ...clocked("s60", "two", [["A", 150], ["B", 150], ["always"]]),
        ...clocked("s120", "belt", [["A", 180], ["B", 180], ["C", 180], ["D", 180], ["always"]]),
        ...clocked("s120", "chest", [["A", 174], ["B", 180], ["C", 180], ["D", 180], ["always"]]),
        ...clocked("s120", "two", [["A", 180], ["B", 180], ["always"]]),
        // of clock A the worst phase of a change to 60 and to 120 seconds, and one in which a hand is loading at the first change; so for the others
        ...clocked("shift", "belt", [["A", 12], ["A", 237], ["A", 160], ["B", 112], ["B", 1], ["B", 60], ["C", 14], ["C", 173],
            ["D", 142], ["D", 1], ["D", 60], ["always"]]),
        ...clocked("shift", "chest", [["B", 110], ["D", 140]]),
        ...clocked("shift", "two", [["A", 12], ["B", 112], ["always"]]),
        ...clocked("queued60", "belt", [["A", 150], ["B", 1], ["always"]]),
        ...clocked("queued120", "belt", [["A", 180], ["B", 1]]),
        // windows of clock B that open in the update that finishes a level, in the 2 updates after it, and in the one after those
        ...clocked("loop60", "belt", [["B", 0], ["B", 1], ["B", 2], ["B", 3], ["A", 165], ["A", 154], ["always"]]),
        ...clocked("loop60", "chest", [["B", 1]]),
        ...clocked("loop120", "belt", [["B", 1], ["B", 2], ["A", 106]]),
    ],
}, {
    name: "clock-long",
    ticks: 30000,
    columns: 4,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    brief: true,
    clocks: CLOCKS,
    clock_delay: 2,
    forces: [
        {name: "s60", research: [SIXTY], levels: LONG},
        {name: "s120", research: [HUNDRED_TWENTY], levels: LONG},
    ],
    cells: [
        // the other kinds would run out near tick 19,400 at 60 seconds
        ...clocked("s60", "belt", [["A", 156], ["B", 156], ["C", 156], ["D", 156]]).map(cell => ({...cell, events: [{t: 12000, op: "others" as const}]})),
        ...clocked("s120", "belt", [["A", 186], ["B", 186], ["C", 186], ["D", 186]]),
    ],
}, {
    name: "spoiling",
    ticks: 6000,
    columns: 8,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    pack: SPOILS,
    technologies: [SIXTY_SPOILS, HUNDRED_TWENTY],
    spoiling: {control: "automation-science-pack"},
    forces: [
        ...TIMES.flatMap(time => FRESHNESS.map(percent => ({name: `age-${time}-${percent}`, research: [RESEARCH[time]], levels: FAR}))),
        ...TIMES.map(time => ({name: `s${time}`, research: [RESEARCH[time]], levels: FAR})),
        // without a bonus of the force: 5 x 0.4 = 2
        ...TIMES.map(time => ({name: `slow${time}`, research: [RESEARCH[time]], levels: FAR, speed: 0})),
    ],
    cells: [...ages, ...limits, ...mixes, ...gone, ...slow],
}, {
    name: "spoiled-hand",
    ticks: 1200,
    columns: 4,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    pack: SPOILS,
    technologies: [SIXTY_SPOILS, HUNDRED_TWENTY],
    spoiling: {control: "automation-science-pack"},
    forces: TIMES.map(time => ({name: `s${time}`, research: [RESEARCH[time]], levels: FAR})),
    cells: stuck,
}, {
    name: "rows",
    ticks: 12000,
    columns: 1,
    stocks: [],
    hold: 60,
    trial_ticks: 0,
    rest_ticks: 0,
    technologies: [SIXTY, HUNDRED_TWENTY],
    forces: [
        // the speed of 16 beacons from the bonus of the force alone: 5 x 0.4 x (1 + 221.25) = 444.5. Levels that do not end in the run
        {name: "fast60", research: [SIXTY], levels: {[SIXTY]: 5000, [HUNDRED_TWENTY]: 40}, speed: 221.25},
        {name: "fast120", research: [HUNDRED_TWENTY], levels: {[SIXTY]: 200, [HUNDRED_TWENTY]: 50}, speed: 221.25},
        {name: "s60", research: [SIXTY], levels: {[SIXTY]: 5000, [HUNDRED_TWENTY]: 40}},
        {name: "s120", research: [HUNDRED_TWENTY], levels: LONG},
        {name: "none", levels: LONG, speed: 221.25},
    ],
    cells: [],
    rows,
}, {
    name: "normal-labs",
    ticks: 6000,
    columns: 8,
    stocks: [1, 2, 3, 4, 5, 6, 7, 8, 9, 28, 29, 30, 31, 32, 33],
    hold: 60,
    trial_ticks: 40,
    rest_ticks: 5,
    brief: true,
    price: 1000,
    units: 30_000,
    technologies: [FIFTEEN, THIRTY, FORTY_FIVE, SIXTY, HUNDRED_TWENTY],
    forces: limit_forces,
    cells: limit_cells,
    rows: kind_rows,
}];
