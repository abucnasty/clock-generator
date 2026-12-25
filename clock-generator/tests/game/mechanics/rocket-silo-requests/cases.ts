/**
 * Rocket silos that a space platform's request launches, and silos set to "Automatic requests from space platforms": one silo a
 * cell, the cells of a run in one game (probe.lua). Every request has an item of its own, because any silo that holds a requested item may serve it.
 * Times are ticks after the start, at which every cell has stood with its rocket ready for 150 ticks.
 */
export interface SiloInserter {
    /** Tiles east of the silo's middle, on its north edge: -4 to 4 */
    x: number;
    /** What it brings from a chest; the cell's item when it is left out */
    item?: string;
    /** A hand put in by script while the cell is prepared */
    hand?: number;
    /** Held still by script until this tick; without it the inserter is free from the start */
    release?: number;
}

export interface SiloCell {
    name: string;
    /** The cargo's item */
    item: string;
    /** The cargo put in while the cell is prepared, as a part of a full rocket */
    cargo?: number;
    /** Each ingredient slot's items: a count, or "full" for as many as a script can put in. The silo crafts its next parts with them */
    ingredients?: number | "full";
    inserters?: SiloInserter[];
    /** The tick of an order by script */
    script_order?: number;
    /** "Automatic requests from space platforms", changed at these ticks: on until then, or off if the first change turns it on */
    automatic?: {t: number; on: boolean}[];
    /** Ticks at which script stops the inserters and the drill, to free them a tick later: one that only sleeps then acts */
    wake?: number[];
    /** A big mining drill with 4 legendary speed modules 3 on iron ore, held still until `release` */
    drill?: {release: number};
    /** The silo gets no rocket */
    no_rocket?: true;
    /** A roboport with this many logistic robots and a provider chest with a rocket of the item, emptied by script at `emptied` */
    robots?: {count: number; emptied?: number};
}

/** A platform over the planet and its one request, in full rockets, between the ticks given */
export interface PlatformRequest {name: string; item: string; rockets: number; during: [from: number, to?: number][]}

const nine = [-4, -3, -2, -1, 0, 1, 2, 3, 4];
const group = (name: string, count: number, cell: Omit<SiloCell, "name">): SiloCell[] =>
    Array.from({length: count}, (_, k) => ({name: `${name}-${k + 1}`, ...cell}));
/** The tick at which full silos get their request, and one its order by script */
export const REQUEST = 100;
export const SWITCH_OFF = 460;
export const SWITCH_ON = 900;
export const PULSE = 333;
export const REQUEST_ENDS = 250;
export const REQUEST_AGAIN = 900;

export const CELLS: SiloCell[] = [
    // the request stands and inserters fill the rocket: the launch follows the last item
    {name: "request-one", item: "iron-plate", ingredients: "full", inserters: [{x: 0, release: 0}]},
    {name: "request-nine", item: "copper-plate", ingredients: "full", inserters: nine.map(x => ({x, release: 0}))},
    // the same two states launched by a request and by script in the same tick: a full rocket and a full hand
    {name: "request-waiting", item: "iron-stick", cargo: 1, ingredients: "full", inserters: [{x: 0, hand: 16}]},
    {name: "script-waiting", item: "solid-fuel", cargo: 1, ingredients: "full", inserters: [{x: 0, hand: 16}], script_order: REQUEST},
    ...group("several", 10, {item: "advanced-circuit", cargo: 1}),
    ...group("one-for-many", 4, {item: "battery", cargo: 1}),
    ...group("pulse", 3, {item: "steel-plate", cargo: 1}),
    {name: "request-ends", item: "iron-gear-wheel", inserters: [{x: 0, release: 0}]},
    {name: "partly", item: "plastic-bar", cargo: 0.5},
    // the switch: a full hand, and an empty one freed later
    {name: "switch-off", item: "sulfur", inserters: [{x: -2, hand: 16}, {x: 2, release: 50}]},
    {name: "switch-on", item: "sulfur", automatic: [], inserters: [{x: -2, hand: 16}, {x: 2, release: 50}], wake: [200]},
    {name: "switch-turned", item: "sulfur", automatic: [{t: SWITCH_OFF, on: false}, {t: SWITCH_ON, on: true}],
        inserters: [{x: -2, hand: 16}, {x: 2, release: 50}], wake: [200, 600, 1000]},
    {name: "switch-requested", item: "coal", automatic: [], inserters: [{x: -2, hand: 16}, {x: 2, release: 50}], wake: [200]},
    {name: "switch-robots", item: "electronic-circuit", automatic: [], robots: {count: 50}, inserters: [{x: -2, hand: 16}, {x: 2, release: 50}], wake: [200]},
    {name: "switch-ingredients", item: "sulfur", automatic: [], ingredients: 1, inserters: [{x: 0, item: "rocket-fuel", hand: 16, release: 50}]},
    {name: "drill-switch-off", item: "iron-ore", drill: {release: 0}, no_rocket: true},
    {name: "drill-switch-turned", item: "iron-ore", drill: {release: 0}, no_rocket: true, automatic: [{t: SWITCH_OFF, on: false}], wake: [200, 600]},
];

export const REQUESTS: PlatformRequest[] = [
    {name: "one", item: "iron-plate", rockets: 3, during: [[-100]]},
    {name: "nine", item: "copper-plate", rockets: 3, during: [[-100]]},
    {name: "waiting", item: "iron-stick", rockets: 1, during: [[REQUEST]]},
    {name: "several", item: "advanced-circuit", rockets: 10, during: [[REQUEST]]},
    {name: "one-for-many", item: "battery", rockets: 1, during: [[REQUEST]]},
    {name: "pulse", item: "steel-plate", rockets: 3, during: [[PULSE, PULSE + 1]]},
    {name: "ends", item: "iron-gear-wheel", rockets: 1, during: [[-100, REQUEST_ENDS], [REQUEST_AGAIN]]},
    {name: "partly", item: "plastic-bar", rockets: 1, during: [[-100]]},
    {name: "switch", item: "coal", rockets: 1, during: [[-100]]},
    {name: "robots", item: "electronic-circuit", rockets: 1, during: [[-100]]},
];

/** Fillers freed while the robots bring the cargo, and one long after they are done */
export const FREED = 150;
export const FREED_AFTER = 1200;
/** The provider chest of `stopped` is emptied, its fillers are freed while the request stands, the request ends, one more is freed */
export const STOPPED = {emptied: 150, freed: 500, request_ends: 700, freed_after: 800};

export const DELIVERY_CELLS: SiloCell[] = [
    {name: "hands", item: "coal", automatic: [], robots: {count: 20}, inserters: [
        {x: -4, hand: 16}, {x: -2, hand: 16, release: FREED}, {x: 0, item: "sulfur", hand: 16, release: FREED}, {x: 2, release: FREED},
        {x: 4, hand: 16, release: FREED_AFTER}]},
    {name: "stopped", item: "stone", automatic: [], robots: {count: 20, emptied: STOPPED.emptied}, inserters: [
        {x: -2, hand: 16, release: STOPPED.freed}, {x: 0, release: STOPPED.freed}, {x: 2, hand: 16, release: STOPPED.freed_after}]},
    {name: "drill", item: "iron-ore", automatic: [], robots: {count: 20}, drill: {release: FREED}},
    {name: "drill-other", item: "copper-ore", automatic: [], robots: {count: 20}, drill: {release: FREED}},
    // a cargo loaded with the switch off, and the switch turned on
    {name: "turned-on-full", item: "explosives", cargo: 1, automatic: [{t: REQUEST, on: true}]},
    // a full hand at a launch by request: stopped and freed again in the middle of it, or freed only then
    {name: "hand-woken", item: "solid-fuel", cargo: 1, ingredients: "full", inserters: [{x: 0, hand: 16}], wake: [300]},
    {name: "hand-freed", item: "iron-stick", cargo: 1, ingredients: "full", inserters: [{x: 0, hand: 16, release: 300}]},
];

/** Full silos, each with a platform of its own that asks from this tick on, or for some ticks, while `others` more platforms ask for what no silo has */
export const TURNS: {name: string; item: string; others: number; from: number; to?: number}[] = [
    {name: "alone-1", item: "iron-plate", others: 0, from: 1200},
    {name: "alone-2", item: "copper-plate", others: 0, from: 1237},
    {name: "alone-3", item: "steel-plate", others: 0, from: 1291},
    {name: "alone-pulse", item: "iron-gear-wheel", others: 0, from: 1350, to: 1351},
    {name: "nine-1", item: "battery", others: 9, from: 1500},
    {name: "nine-2", item: "plastic-bar", others: 9, from: 1537},
    {name: "nine-3", item: "sulfur", others: 9, from: 1591},
    {name: "nine-pulse", item: "advanced-circuit", others: 9, from: 1650, to: 1651},
    {name: "many-1", item: "electronic-circuit", others: 29, from: 2000},
    {name: "many-2", item: "copper-cable", others: 29, from: 2037},
    {name: "many-3", item: "stone-brick", others: 29, from: 2091},
    {name: "many-pulse-10", item: "pipe", others: 29, from: 2150, to: 2160},
    {name: "many-pulse-40", item: "engine-unit", others: 29, from: 2250, to: 2290},
];
const others = (from: number, count: number, during: [number, number?]): PlatformRequest[] =>
    Array.from({length: count}, (_, k) => ({name: `other-${from + k}`, item: "uranium-238", rockets: 1, during: [during]}));

export const DELIVERY_REQUESTS: PlatformRequest[] = [
    {name: "hands", item: "coal", rockets: 1, during: [[0]]},
    {name: "stopped", item: "stone", rockets: 1, during: [[0, STOPPED.request_ends]]},
    {name: "drill", item: "iron-ore", rockets: 1, during: [[0]]},
    {name: "drill-other", item: "copper-ore", rockets: 1, during: [[0]]},
    {name: "hand-woken", item: "solid-fuel", rockets: 1, during: [[REQUEST]]},
    {name: "hand-freed", item: "iron-stick", rockets: 1, during: [[REQUEST]]},
    ...TURNS.map(({name, item, from, to}): PlatformRequest => ({name, item, rockets: 1, during: [to === undefined ? [from] : [from, to]]})),
    ...others(1, 9, [1400]), ...others(10, 20, [1900]),
];

/** The run's ticks: `start` is counted from the start of the probe, everything else from `start` */
export interface SiloRun {name: string; start: number; log_from: number; parts_again: number; end: number; cells: SiloCell[]; requests: PlatformRequest[]}

const ticks = {start: 1100, log_from: -140, parts_again: 1200};
export const REQUESTED: SiloRun = {name: "requests", ...ticks, end: 3700, cells: CELLS, requests: REQUESTS};
export const DELIVERED: SiloRun = {name: "delivery", ...ticks, end: 2450, requests: DELIVERY_REQUESTS,
    cells: [...DELIVERY_CELLS, ...TURNS.map(({name, item}): SiloCell => ({name, item, cargo: 1}))]};
/** The checks of a run's setup alone: stops before the first loader is free */
export const auditOf = (run: SiloRun): SiloRun => ({...run, name: `audit-${run.name}`, end: -1});
