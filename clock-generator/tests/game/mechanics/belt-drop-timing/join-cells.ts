import type {OutputLinesGraph} from "../../../../src/config/output-lines";
import {
    CURVE_INNER_LINE_LENGTH as INNER, CURVE_OUTER_LINE_LENGTH as OUTER, STRAIGHT_LINE_LENGTH as BELT, UNDERGROUND_END_LINE_LENGTH as HALF,
} from "../../../../src/entities/belt/join/join-rules";
import {type DropCase, type DropRun, GO, keptScenarios, NAMED_RUNS} from "./cases";
import {spotOf} from "./lane";

/**
 * The scenarios of `joins-turbo` and `close-turbo` as the core runs them: a config with the lines of the cell, and what the probe's script does
 * to them. All of it comes from cases.ts and from what probe.lua builds, none of it from a recording. Every tick counts from the fill.
 */
interface JoinCell {
    run: string;
    name: string;
    /** The tick of the fill on the recording's clock */
    go: number;
    /** The last tick logged */
    ticks: number;
    config: object;
    /** The recording's slot of each piece; the id of a line is `<piece, from 1>/<transport line index>` */
    slots: number[];
    /** The script's stacks in its order: the tick, the line, and the place it asks for from the line's end */
    puts: [tick: number, line: string, place: number][];
    /** The last belt is emptied in every tick before `before`, then in these */
    emptied: {before: number; ticks: number[]};
    /** The ticks in which the script takes the stacks nearest to the lane's end, and how many */
    taken: [tick: number, count: number][];
}

const JOIN_RUNS = ["joins-turbo", "close-turbo"] as const;
/** The probe's clock of streams starts this long before the fill */
const BEFORE_FILL = GO;
/** Free tiles between the underground ends of a receiving belt */
const TUNNEL = 2;

type Lane = 1 | 2;
interface Piece {slot: number; /** -1 a turn to the left, 1 to the right */ turn?: -1 | 1; end?: "input" | "output"; onto?: true}

/** The pieces in the order probe.lua `pieces_of` builds them */
function piecesOf({name, approach, onto}: DropCase): Piece[] {
    if (approach === "back" || approach === "front") return Array.from({length: 8}, (_, slot) => ({slot}));
    const [, side, from] = /^bend-(left|right)-(beside|facing|over|behind)$/.exec(approach) ?? [];
    if (from === undefined || onto === undefined) throw new Error(`${name}: not a cell at a join`);
    const turn = side === "right" ? 1 : -1;
    const receiving: Piece[] = onto.entity === "entrance" ? [{slot: 17}, {slot: 18}, {slot: 19}, {slot: 20, end: "input"}, {slot: 23, end: "output"}, {slot: 24}]
        : onto.entity === "exit" ? [{slot: 16}, {slot: 17, end: "input"}, {slot: 20, end: "output"}, {slot: 21}, {slot: 22}, {slot: 23}]
        : [17, 18, 19, 20, 21, 22, 23].map(slot => ({slot}));
    // behind a bend that the arm reaches over the feed, the line has turned the other way
    return [{slot: 0}, {slot: 1}, {slot: 2, ...(from === "behind" && {turn: -turn as -1 | 1})}, {slot: 3, turn}, ...(onto.gap ? [{slot: 4}] : []),
        ...receiving.map((piece): Piece => ({...piece, onto: true}))];
}

const lengthOf = ({turn, end}: Piece, lane: Lane) => end ? HALF : turn === undefined ? BELT : (turn === 1) === (lane === 2) ? INNER : OUTER;

/**
 * The lines of a cell, a line a piece, and the drop. Of the receiving belt only the lane that the side load reaches. The lane with the drop
 * comes before the other one, as the import writes them: the model takes the stacks of two senders in the order of the lines.
 */
function sectionOf(scenario: DropCase, pieces: Piece[]): OutputLinesGraph {
    const {approach, onto} = scenario, drop_lane = scenario.lane!;
    const lines: OutputLinesGraph["lines"] = [];
    const lane = (of: Piece[], index: Lane) => {
        const own = of.flatMap(piece => {
            const number = pieces.indexOf(piece) + 1;
            return [{id: `${number}/${index}`, length: lengthOf(piece, index)}, ...(piece.end === "input" ? [{id: `${number}/${index + 2}`, length: (TUNNEL + 1) * BELT}] : [])];
        });
        own.forEach((line, at) => lines.push({...line, ...(at + 1 < own.length && {feeds: own[at + 1]!.id})}));
        return own.at(-1)!.id;
    };
    const line = pieces.filter(piece => !piece.onto), receiving = pieces.filter(piece => piece.onto);
    const near = onto && nearLane(scenario), joining = onto ? [drop_lane, 3 - drop_lane as Lane] : [drop_lane];
    const last = joining.map(index => lane(line, index)), end = near ? lane(receiving, near) : last[0]!;
    lines.find(({id}) => id === end)!.end = "shut";
    const slot = approach === "back" ? 0 : approach === "front" ? 7 : 3, piece = pieces.find(it => it.slot === slot)!;
    return {
        lines, splitters: [], copies: 1, fallbacks: [],
        side_loads: near ? last.map((sender, at) => ({
            sender, receiver: `${pieces.findIndex(it => it.slot === 20) + 1}/${near}`, side: joining[at] === near ? "downstream" : "upstream",
            onto: onto.entity ? `underground-${onto.entity}` as const : "belt",
        })) : [],
        drops: [{inserter: 1, copy: 1, entity: null, line: `${pieces.indexOf(piece) + 1}/${drop_lane}`, spot: lengthOf(piece, drop_lane) - spotOf(approach)}],
        terminal_lanes: [{line: end, belt: 1, lane: 2, physical: near ?? drop_lane}],
    };
}

/** probe.lua `near`: the lane of the receiving belt on the bend's side */
const nearLane = ({approach, onto}: DropCase): Lane => approach.startsWith("bend-right") === (onto!.way === "along") ? 1 : 2;

function cellOf(run: DropRun, scenario: DropCase): JoinCell {
    const {name, onto, drain, take} = scenario, pieces = piecesOf(scenario), ticks = scenario.ticks ?? run.ticks;
    const put = (tick: number, ahead: number, lane: Lane, piece: Piece): JoinCell["puts"][number] =>
        [tick - BEFORE_FILL, `${pieces.indexOf(piece) + 1}/${lane}`, lengthOf(piece, lane) - 1 - ahead];
    const iron = {name: "iron-plate", quality: "normal"}, stack_size = scenario.belt_stack ?? run.force!.belt_stack_size_bonus! + 1;
    // the dead end that a script takes from is the one line without a sink
    const sink = drain ?? (scenario.dead_end ? {free: -BEFORE_FILL, ticks: []} : {free: ticks + 1, ticks: []});
    let taking = (take?.first ?? 0) - BEFORE_FILL;
    return {
        run: run.name, name, go: scenario.go ?? run.go, ticks,
        config: {
            setpoint: {item: iron, items_per_second: 1, copies: 1},
            machines: [],
            belts: [{id: 1, type: "turbo-transport-belt", lanes: [{ingredient: {...iron, name: "copper-plate"}, stack_size}, {ingredient: iron, stack_size}]}],
            chests: [{id: 1, type: "infinity-chest", item_filter: [{item_name: iron, request_count: scenario.items!}]}],
            inserters: [{id: 1, prototype: scenario.inserter, quality: scenario.quality, ...(scenario.hand !== undefined && {stack_size: scenario.hand}),
                source: {type: "chest", id: 1}, sink: {type: "belt", id: 1}, filters: [iron]}],
            output_lines: sectionOf(scenario, pieces),
        },
        slots: pieces.map(({slot}) => slot),
        puts: [
            ...(scenario.puts ?? []).map(([tick, ahead, lane, slot = 0]) => put(tick, ahead, lane, pieces.find(it => it.slot === slot)!)),
            ...(onto?.puts ?? []).map(([tick, ahead]) => put(tick, ahead, nearLane(scenario), pieces.find(it => it.onto)!)),
        ],
        emptied: {before: sink.free, ticks: sink.ticks},
        taken: (take?.counts ?? []).map((count, at) => { const tick = taking; taking += take!.gaps[at]!; return [tick, count]; }),
    };
}

export const joinCells = (): JoinCell[] => JOIN_RUNS.flatMap(name => {
    const run = NAMED_RUNS.find(it => it.name === name)!;
    return keptScenarios(run).map(scenario => cellOf(run, scenario));
});
