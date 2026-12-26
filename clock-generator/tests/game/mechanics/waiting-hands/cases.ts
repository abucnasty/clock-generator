/**
 * An inserter that sleeps at a container or a belt with its hand empty or part full, and that a circuit switches off there or
 * whose machine refuses the item (probe.lua). Many cells to a game run. Ticks are counted from the one the cells are built in.
 *
 * W is the inserter the cell asks about and V its rival: both come to one last item, or to one last place, in the same tick.
 * See README.md for how the winner answers the question.
 */
const IRON = "iron-plate", COPPER = "copper-plate", STEEL = "steel-plate", CABLE = "copper-cable";
type Side = "north" | "east" | "south" | "west";

export interface Arm {
    id: string;
    x: number;
    y: number;
    takes_from: Side;
    /** The items of a full hand, set as its stack size */
    stack: number;
    quality: "normal" | "legendary";
    filter?: string;
    hand?: [string, number];
    /** Fills the chest behind the inserter without end */
    source?: string;
    /** Held still by the script until this tick */
    held?: number;
    /** The script stops it as soon as its hand is full */
    once?: boolean;
    /** Its circuit condition is false from the update of tick `off` until the update of tick `on` */
    switched?: {off: number; on: number};
}
interface Container {name: "steel-chest" | "cargo-wagon"; x: number; y: number; contents: [string, number][]}
/** `made`: finished circuits in the output. `raise`: plates the script puts in later */
export interface Machine {id: "M" | "N"; x: number; y: number; plates: number; made?: number; raise?: {tick: number; plates: number}}
interface Stacks {lane: 1 | 2; item: string; from: number; to: number}
/** What the probe builds. The arms and machines are listed in build order */
export interface HandsCell {
    name: string;
    container?: Container;
    /** A turbo belt running east to a dead end. Places are counted from the end in 1/256 tile */
    belt?: {name: "turbo-transport-belt"; tiles: number; stacks: Stacks[]};
    machines?: Machine[];
    arms: Arm[];
}
export interface ContainerCase extends HandsCell {what: string; container: Container}
/** `craft`: the tick in which the cell wants its machines to start their one craft */
export interface BeltCase extends HandsCell {what: string; craft: number; belt: NonNullable<HandsCell["belt"]>; machines: Machine[]}
export interface HandsRun {name: string; end: number; containers: ContainerCase[]; belts: BeltCase[]}

const arm = (id: string, [x, y, takes_from]: [number, number, Side], more: Partial<Arm> = {}): Arm =>
    ({id, x, y, takes_from, stack: 1, quality: "legendary", ...more});

/** The tick in which the last item or the last place comes to a container */
export const EVENT = 80;
const OPPOSITE: Record<Side, Side> = {west: "east", east: "west", north: "south", south: "north"};

function containers(kind: "chest" | "wagon"): Omit<ContainerCase, "name">[] {
    const box = kind === "chest" ? {name: "steel-chest", x: 0.5, y: 0.5} as const : {name: "cargo-wagon", x: 1, y: 0.5} as const;
    const slots = kind === "chest" ? 48 : 40;
    const at = (loads: boolean, k: number): [number, number, Side] => {
        if (kind === "wagon") return [loads ? -0.5 : 2.5, [-0.5, 0.5][k % 2], "west"];
        const [x, y, side] = ([[-0.5, 0.5, "west"], [0.5, 1.5, "south"], [1.5, 0.5, "east"], [0.5, -0.5, "north"]] as [number, number, Side][])[k];
        return [x, y, loads ? side : OPPOSITE[side]];
    };
    const switches: [string, Partial<Arm>][] = [["always-on", {}],
        ...[60, 35].flatMap(off => [80, 81, 82].map((on): [string, Partial<Arm>] => [`off-${off}-on-${on}`, {switched: {off, on}}]))];
    return [
        // V and W wait for a plate at an empty container. MC drops one steel plate in 50, MA one iron plate in 80
        ...switches.map(([form, switched]) => ({what: `${kind}-items-${form}`, container: {...box, contents: []}, arms: [
            arm("V", at(false, 0), {filter: IRON, held: 10}), arm("W", at(false, 1), {filter: IRON, held: 20, ...switched}),
            arm("MC", at(true, 2), {hand: [STEEL, 1], held: 47}), arm("MA", at(true, 3), {hand: [IRON, 1], held: 77})]})),
        // V and W drop a plate each, which fills it, and wait over their source with an empty hand. MC takes a steel plate in 50, MA an iron plate in 80
        ...switches.map(([form, switched]) => ({what: `${kind}-room-${form}`, container: {...box, contents: [[IRON, (slots - 1) * 100 - 2], [STEEL, 10]] as [string, number][]}, arms: [
            arm("V", at(true, 0), {hand: [IRON, 1], source: IRON, held: 16}), arm("W", at(true, 1), {hand: [IRON, 1], source: IRON, held: 17, ...switched}),
            arm("MC", at(false, 2), {filter: STEEL, held: 50, once: true}), arm("MA", at(false, 3), {filter: IRON, held: 80, once: true})]})),
        // W has dropped 8 of its 16 and waits with 8. MA frees the slot of the one steel plate, which V and W both want
        {what: `${kind}-part`, container: {...box, contents: [[COPPER, 100], [IRON, (slots - 2) * 100 - 8], [STEEL, 1]]}, arms: [
            arm("V", at(true, 0), {stack: 16, hand: [COPPER, 16]}), arm("W", at(true, 1), {stack: 16, quality: "normal", hand: [IRON, 16], switched: {off: 35, on: 81}}),
            arm("MA", at(false, 3), {filter: STEEL, held: 80, once: true})]},
    ];
}

/** X, further up the belt, begins to take in this tick, and the lane first moves a tick later */
export const FIRST = 450;
/** The last place of a lane, and the places of the plate W and V want and of the one P and Q want */
const LANE = 5056, NEAR = 1152, FAR = 896;

function belt(filler: string, plates: number[]): BeltCase["belt"] {
    const stacks: Stacks[] = [];
    let from = 0;
    for (const place of plates) {
        stacks.push({lane: 2, item: filler, from, to: place - 64}, {lane: 2, item: IRON, from: place, to: place});
        from = place + 64;
    }
    return {name: "turbo-transport-belt", tiles: 20, stacks: [...stacks, {lane: 2, item: filler, from, to: LANE}, {lane: 1, item: STEEL, from: 0, to: LANE}]};
}
const cables = (id: string, y: number, tick: number): Arm => arm(id, [-1.5, y, "east"], {stack: 3, hand: [CABLE, 3], held: tick - 3});
const taker = (item: string): Arm => arm("X", [-9.5, -0.5, "south"], {stack: 12, filter: item, held: FIRST, once: true});

interface OneForm {part?: boolean; moves?: boolean; free?: number; rival?: boolean}
/** W at a belt of plates, its machine full of plates. The craft makes room for one, and V, set free 2 ticks before it, brings one too */
function one(what: string, craft: number, early: number, {part = false, moves = true, free = 410, rival = true}: OneForm = {}): Omit<BeltCase, "name"> {
    return {what, craft, belt: belt(IRON, [NEAR]), machines: [{id: "M", x: -3.5, y: 3.5, ...(part ? {plates: 0, raise: {tick: 411, plates: 3}} : {plates: 3})}], arms: [
        arm("W", [-3.5, 1.5, "north"], {stack: part ? 2 : 1, filter: IRON, held: free}),
        ...(rival ? [arm("V", [-5.5, 3.5, "west"], {hand: [IRON, 1], held: craft - 2})] : []),
        cables("MG", 3.5, craft - early), ...(moves ? [taker(IRON)] : [])]};
}

/** V and W want one plate, each for its own machine, and so do P and Q one tile further down. Both machines start a craft in 490, W is off from 440 and on for 491 */
function pair(what: string, early: number, m_first: boolean, {moves = false, taken = false, rival = true}: {moves?: boolean; taken?: boolean; rival?: boolean} = {}): Omit<BeltCase, "name"> {
    const m: Machine = {id: "M", x: -3.5, y: 3.5, plates: 3, ...(taken ? {made: 1} : {})}, n: Machine = {id: "N", x: -3.5, y: -2.5, plates: 3};
    const take = (id: string, x: number, y: number, more: Partial<Arm> = {}) => arm(id, [x, y, y > 0 ? "north" : "south"], {filter: IRON, held: 410, ...more});
    return {what, craft: 490, belt: belt(COPPER, [FAR, NEAR]), machines: m_first ? [m, n] : [n, m], arms: [
        ...(rival ? [take("V", -3.5, -0.5)] : []), take("W", -3.5, 1.5, {switched: {off: 440, on: 491}}), take("P", -2.5, 1.5), take("Q", -2.5, -0.5),
        cables("MG", 3.5, 490 - early), cables("NG", -2.5, 490 - early),
        ...(taken ? [arm("T", [-5.5, 3.5, "east"], {held: 460, once: true})] : []), ...(moves ? [taker(COPPER)] : [])]};
}

const switchedOff = (early: number) => [
    pair("off-before-run-alone", early, true, {moves: true, rival: false}),
    ...([["off-before-run", {moves: true}], ["off-no-run", {}], ["off-taken", {taken: true}]] as const)
        .flatMap(([what, form]) => [pair(`${what}-m-first`, early, true, form), pair(`${what}-n-first`, early, false, form)])];
const first_belts = [0, 1].flatMap(early => [
    ...[0, 1, 2, 8].map(ticks => one(`empty-runs-${ticks}`, FIRST + ticks + 2, early)),
    one("empty-still", 460, early, {moves: false}), one("empty-never-slept", 460, early, {free: 452}), one("empty-stopped", 490, early),
    one("empty-alone", 460, early, {rival: false}), one("empty-stopped-alone", 490, early, {rival: false}),
    one("part-runs-8", 460, early, {part: true}), one("part-still", 460, early, {part: true, moves: false}), one("part-stopped", 490, early, {part: true}),
    one("part-alone", 460, early, {part: true, rival: false}), one("part-stopped-alone", 490, early, {part: true, rival: false}),
    ...switchedOff(early)].map(cell => early ? {...cell, what: `${cell.what}-early`} : cell));
const second_belts = Array.from({length: 8}, (_, k) => [
    one("empty-still", 460, 0, {moves: false}), one("empty-stopped", 490, 0), one("empty-stopped-alone", 490, 0, {rival: false}),
    one("part-runs-8", 460, 0, {part: true}), one("part-still", 460, 0, {part: true, moves: false}), one("part-alone", 460, 0, {part: true, rival: false}),
    ...switchedOff(0)].map(cell => ({...cell, what: `${cell.what} ${k + 1}`}))).flat();

const named = <T extends object>(cells: T[], digits: number, before = 0): (T & {name: string})[] =>
    cells.map((cell, k) => ({name: `cell-${String(before + k + 1).padStart(digits, "0")}`, ...cell}));
const boxes = [...containers("chest"), ...containers("wagon")];
/** 72 cells. In those that end in -early the cables come a tick before the one the cell wants its craft in */
export const HANDS: HandsRun = {name: "hands", end: 520, containers: named(boxes, 2), belts: named(first_belts, 2, boxes.length)};
/** 13 of the cells at a belt, each at 8 places */
export const COPIES: HandsRun = {name: "copies", end: 520, containers: [], belts: named(second_belts, 3)};
/** The run as the probe takes it */
export const probeOptions = ({end, containers, belts}: HandsRun): {end: number; cells: HandsCell[]} =>
    ({end, cells: [...containers, ...belts].map(({name, container, belt, machines, arms}: HandsCell) => ({name, container, belt, machines, arms}))});
