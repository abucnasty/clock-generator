import { itemLabel, sameItem, type ItemRef } from "../data/item-ref";
/**
 * The walk of a pasted build's output lines: from the inserters that drop the target item onto belts, downstream to where
 * the items leave the build, into the `output_lines` section (config/output-lines.ts) that the writer (`writeOutputLines`,
 * assemble.ts) writes.
 *
 * The steps, in this order:
 * 1. Every transport line of every belt piece, and where each goes on: it feeds a line in-line, it is the sender of a side
 *    load (`world.side_loads`, lone exits included), it is a splitter's input, or it ends (a loader, a dead end, or a drain
 *    where the build's belt goes on outside the blueprint).
 * 2. The trigger: a component of lines is walked only where the stream of a target drop reaches a sender lane that passes
 *    onto its receiver (`passing`), or where the streams of two or more target drops come onto one belt piece, on one lane or
 *    on both. A drop whose stream reaches a lane the hood of an underground shuts does not count for the second.
 * 3. The component's closure: every line downstream of its drops to each end; every line that feeds one of its lines
 *    in-line or as a sender, both lanes of a side belt included; the other transport line of a walked piece where a drop,
 *    a feed or a side load uses it or where its end stands for a lane of the config (one rule for an unused lane).
 * 4. The lane of the config that each end stands for: its own piece's. Belts past a splitter that no inserter touches have
 *    no belt row, so an end there stands for a lane of a row before the splitter (`endSourcesOf`). A component with an
 *    entrance that has no exit takes no such row: it would then be read, and the import would ask where the entrance goes.
 * 5. Each component is a graph, or its drops are fallbacks with the rule that stopped it and one sentence in plain words
 *    that says what is not modelled (no rule id, no entity number, the game's names of items and belts). A component that no
 *    side load triggered is a graph or is left out: its drops get no fallback.
 * 6. The marked drops (`drop_capture`) that no component holds are fallbacks too, each with a sentence about the drop.
 *
 * Pure: it reads only its arguments.
 */
import type { OutputLinesFallback, OutputLinesLine, OutputLinesSideLoad, OutputLinesSplitter } from "../config/output-lines";
import type { OutputLineFallbackCause } from "../config/output-line-advisories";
import { OUTPUT_LINE_FALLBACK_RULES } from "../config/output-lines";
import {
    CURVE_INNER_LINE_LENGTH, CURVE_OUTER_LINE_LENGTH, LOADER_LINE_LENGTH, SPLITTER_INPUT_LINE_LENGTH, SPLITTER_OUTPUT_LINE_LENGTH,
    STRAIGHT_LINE_LENGTH, TILE_MIDDLE, TUNNEL_LINE_LENGTH_A_TILE, UNDERGROUND_END_LINE_LENGTH, dropSpotOn,
} from "../entities/belt/join/join-rules";
import { buildEntitiesOf, ofKind, type BuildEntity, type EntityInput } from "./build-entity";
import type { BuildFlows } from "./flows-helpers";
import { loaderVoids, type BuildGeometry, type GeometryData } from "./geometry-paths";
import type { OutputLineSource, OutputLinesWalk } from "./assemble-output-lines";
import { OUTPUT_END_DEFAULT, type OutputEndAnswer } from "./outcome";
import type { BeltPiece, BuildWorld, Tile } from "./world";

type FallbackRule = (typeof OUTPUT_LINE_FALLBACK_RULES)[number];

/** The belt names the join model takes: the recordings of the belt join family are of turbo belts only */
const MODELLED_BELTS: readonly string[] = ["turbo-transport-belt", "turbo-underground-belt", "turbo-splitter"];
/** The stack size on a belt that the join model takes */
const MODELLED_STACK = 4;

const RUN: Record<number, [number, number]> = { 0: [0, -1], 4: [1, 0], 8: [0, 1], 12: [-1, 0] };
const behind = (d: number) => (d + 8) % 16;
const turnLeft = (d: number) => (d + 12) % 16;
const step = (tile: Tile, d: number): Tile => ({ x: tile.x + RUN[d][0], y: tile.y + RUN[d][1] });
const lineId = (entity: number, line: number) => `${entity}/${line}`;
const DRAIN = "drain/";

export interface OutputWalkInputs {
    world: BuildWorld;
    geometry: BuildGeometry;
    flows: BuildFlows;
    /** The blueprint's entities, by entity number: loader and chest settings, a splitter's filter */
    read: ReadonlyMap<number, EntityInput>;
    geometry_data: GeometryData;
    /** The item the walk follows: the setpoint's, else the one the machines suggest */
    target: ItemRef | null;
    /** The stack size of a config belt's lane, or the researched one where the piece has none */
    stackOf: (source: OutputLineSource) => number;
    /** The import's kept inserters: config id and entity number, and whether their drop has a side-load mark */
    inserters: readonly { id: number; entity_number: number; marked: boolean }[];
    /** The config belt and lane that a piece's transport line 1 or 2 stands for (null where none) */
    sourceOf: (piece: number, physical: 1 | 2) => OutputLineSource;
    /** Whether the config belt's lane has an item: a row also lists a lane that carries nothing */
    carriesItem: (source: OutputLineSource) => boolean;
    /**
     * The game's name of an item or entity id for the middle of a sentence ("fast transport belt"); without it, the id with
     * its dashes as spaces
     */
    nameOf?: (id: string) => string;
    /**
     * Where the paste is a cut: the `<entity>/<transport line>` of each line that has a way on in the whole paste. A line of
     * the cut with no way on drains where the whole paste shows one; else it ends as a line of a whole paste does
     */
    whole_edges?: ReadonlySet<string>;
    /** Where the paste is a cut: the lines that end as a dead end in the whole paste (`deadEndEdges`) */
    whole_dead_ends?: ReadonlySet<string>;
    /** Answers to `output-end:<entrance>` questions, by entrance entity number (default: "drain"). */
    output_end_answers?: ReadonlyMap<number, OutputEndAnswer>;
}

/** One component's lines for the writer */
export interface WalkedComponent {
    walk: OutputLinesWalk;
    terminal_sources: Map<string, OutputLineSource>;
    /** The loaders that end its lines, by entity number: their chests are the lines' ends */
    loaders: number[];
    /** Unpaired underground entrances ending this component's lines (not already continued in `whole_edges`), by entity number */
    unpaired_entrances: number[];
    /** Its drops' inserters: config id and entity number */
    drops: { inserter: number; entity: number }[];
}

export interface OutputWalk {
    /** The components that triggered and met no fallback rule, each to be written and checked on its own */
    components: WalkedComponent[];
    /** The fallbacks of the components that met a rule, and of the marked drops that no component holds */
    fallbacks: OutputLinesFallback[];
}

// ---------------------------------------------------------------- the lines of every belt piece

type Next =
    | { kind: "feeds"; line: string }
    | { kind: "side"; receiver: string; piece: number; lane: 1 | 2; passing: boolean; side: "downstream" | "upstream"; onto: OutputLinesSideLoad["onto"] }
    | { kind: "splitter"; splitter: number }
    | { kind: "end"; end: "shut" }
    | { kind: "drain" }
    | { kind: "loader"; loader: number; voids: boolean };

interface Line {
    id: string;
    piece: number;
    line: number;
    length: number;
    next: Next;
}

/** The lines of each piece and where each goes on */
function linesOf(inputs: OutputWalkInputs, read: ReadonlyMap<number, BuildEntity>): Map<string, Line> {
    const { world, geometry_data } = inputs;
    const lines = new Map<string, Line>();
    const add = (piece: number, line: number, length: number, next: Next) => lines.set(lineId(piece, line), { id: lineId(piece, line), piece, line, length, next });
    const tileOf = (p: BeltPiece) => world.entity(p.entity_number)!.tiles[0];
    const tunnelTiles = (a: BeltPiece, b: BeltPiece) => {
        const pa = world.entity(a.entity_number)!.position, pb = world.entity(b.entity_number)!.position;
        return Math.round(Math.abs(pb.x - pa.x) + Math.abs(pb.y - pa.y));
    };

    /** Where lane `t` of a piece that pushes in direction `d` from `tile` goes: into `receiver`, or past the blueprint's edge */
    const pushOf = (from: BeltPiece, t: 1 | 2, self: number, d: number, tile: Tile, receiver: BeltPiece | undefined): Next => {
        if (receiver === undefined) {
            // past the blueprint's edge the line drains; a cut line drains where the whole paste goes on;
            // an entity in front of the line that takes nothing from it stops it (a dead end)
            // a cut's line that ends in the whole paste too ends as it does there
            const id = lineId(from.entity_number, self);
            if (inputs.whole_edges?.has(id) === true) return { kind: "drain" };
            if (inputs.whole_dead_ends?.has(id) === true) return { kind: "end", end: "shut" };
            return world.entityAt(step(tile, d)) === undefined ? { kind: "drain" } : { kind: "end", end: "shut" };
        }
        const load = from.side_loads.find((s) => s.receiver === receiver.entity_number);
        if (load !== undefined) {
            // the sender's lane 1 stands to its left: on the receiver's downstream side where that is the way the receiver runs
            const offset = t === 1 ? turnLeft(d) : (d + 4) % 16;
            const side = offset === receiver.direction ? "downstream" : offset === behind(receiver.direction) ? "upstream" : "downstream";
            const onto = receiver.kind === "underground" ? (receiver.end === "output" ? "underground-exit" : "underground-entrance") : "belt";
            return { kind: "side", receiver: lineId(receiver.entity_number, load.lane), piece: receiver.entity_number, lane: load.lane, passing: load.passing.includes(t), side, onto };
        }
        if (receiver.kind === "splitter") {
            const half = receiver.splitter!.inputs[0] === from.entity_number ? 0 : 1;
            return { kind: "feeds", line: lineId(receiver.entity_number, 2 * half + t) };
        }
        return { kind: "feeds", line: lineId(receiver.entity_number, t) };
    };

    for (const p of world.pieces) {
        const n = p.entity_number;
        const lanes = [1, 2] as const;
        switch (p.kind) {
            case "belt": {
                const after = world.lineAfter(p)[0];
                for (const t of lanes) {
                    const curved = p.shape === "left" || p.shape === "right";
                    const length = curved ? ((p.shape === "right") === (t === 1) ? CURVE_OUTER_LINE_LENGTH : CURVE_INNER_LINE_LENGTH) : STRAIGHT_LINE_LENGTH;
                    add(n, t, length, pushOf(p, t, t, p.direction, tileOf(p), after));
                }
                break;
            }
            case "underground": {
                if (p.end === "input") {
                    const exit = p.partner === null ? undefined : world.piece(p.partner);
                    for (const t of lanes) {
                        if (exit === undefined) {
                            const edge = inputs.whole_edges?.has(lineId(n, t)) === true;
                            const end_choice = edge ? "drain" : (inputs.output_end_answers?.get(n) ?? OUTPUT_END_DEFAULT);
                            add(n, t, UNDERGROUND_END_LINE_LENGTH, end_choice === "shut" ? { kind: "end", end: "shut" } : { kind: "drain" });
                            continue;
                        }
                        add(n, t, UNDERGROUND_END_LINE_LENGTH, { kind: "feeds", line: lineId(n, t + 2) });
                        add(n, t + 2, TUNNEL_LINE_LENGTH_A_TILE * tunnelTiles(p, exit), { kind: "feeds", line: lineId(exit.entity_number, t) });
                    }
                } else {
                    const after = world.lineAfter(p)[0];
                    for (const t of lanes) add(n, t, UNDERGROUND_END_LINE_LENGTH, pushOf(p, t, t, p.direction, tileOf(p), after));
                }
                break;
            }
            case "loader": {
                if (p.end !== "input") break;
                const before = world.inputsOf(p)[0];
                const voids = before !== undefined && loaderVoids(world, read, geometry_data, p, before);
                for (const t of lanes) add(n, t, LOADER_LINE_LENGTH, { kind: "loader", loader: n, voids });
                break;
            }
            case "splitter": {
                const s = p.splitter!;
                for (const line of [1, 2, 3, 4]) add(n, line, SPLITTER_INPUT_LINE_LENGTH, { kind: "splitter", splitter: n });
                ([0, 1] as const).forEach((half) => {
                    const tile = half === 0 ? s.left : s.right;
                    const receiver = s.outputs[half] === null ? undefined : world.piece(s.outputs[half]!);
                    for (const t of lanes) add(n, 4 + 2 * half + t, SPLITTER_OUTPUT_LINE_LENGTH, pushOf(p, t, 4 + 2 * half + t, p.direction, tile, receiver));
                });
                break;
            }
        }
    }
    return lines;
}

/** Where each lane of a piece that pushes into the tile in front goes in a whole paste: a way on, a dead end, or past the edge */
function wholeEdgesOf(world: BuildWorld): { on: Set<string>; dead: Set<string> } {
    const on = new Set<string>(), dead = new Set<string>();
    const lanes = [1, 2] as const;
    /** Lane `t` (written as line `self`) of `from`, pushing from `tile` in direction `d` into `receiver` */
    const push = (from: BeltPiece, t: 1 | 2, self: number, d: number, tile: Tile, receiver: BeltPiece | undefined) => {
        const id = lineId(from.entity_number, self);
        if (receiver === undefined) {
            if (world.entityAt(step(tile, d)) !== undefined) dead.add(id);
            return;
        }
        // a side load goes on only on the lanes that pass the receiver's hood
        const load = from.side_loads.find((s) => s.receiver === receiver.entity_number);
        (load === undefined || load.passing.includes(t) ? on : dead).add(id);
    };
    for (const p of world.pieces) {
        const n = p.entity_number;
        if (p.kind === "belt" || (p.kind === "underground" && p.end === "output")) {
            const after = world.lineAfter(p)[0];
            for (const t of lanes) push(p, t, t, p.direction, world.entity(n)!.tiles[0], after);
        } else if (p.kind === "underground") {
            if (p.partner !== null) for (const t of lanes) on.add(lineId(n, t));
        } else if (p.kind === "splitter" && p.splitter !== null) {
            const s = p.splitter;
            ([0, 1] as const).forEach((half) => {
                const receiver = s.outputs[half] === null ? undefined : world.piece(s.outputs[half]!);
                for (const t of lanes) push(p, t, 4 + 2 * half + t, p.direction, half === 0 ? s.left : s.right, receiver);
            });
        }
    }
    return { on, dead };
}

/**
 * The lines of a whole paste that have a way on, as `<entity>/<transport line>`: a belt's or an exit's lane into the piece in
 * front (of a side load, only the lanes that pass the receiver's hood), an entrance's into its tunnel, a splitter output's
 * into the piece its half feeds
 */
export function wayOnEdges(world: BuildWorld): Set<string> {
    return wholeEdgesOf(world).on;
}

/**
 * The lines of a whole paste that end as a dead end, as `<entity>/<transport line>`: a lane with an entity in front that
 * takes nothing from it, a sender's lane that the receiver's hood shuts, an unpaired entrance. A cut's line that ends here
 * ends as it does in the whole paste, whatever the cut leaves out in front of it
 */
export function deadEndEdges(world: BuildWorld): Set<string> {
    return wholeEdgesOf(world).dead;
}

/** The lines that go on into each line: by feed, as a sender, as a splitter's input (to its outputs) */
function feedersOf(lines: ReadonlyMap<string, Line>): Map<string, string[]> {
    const into = new Map<string, string[]>();
    const add = (to: string, from: string) => into.set(to, [...(into.get(to) ?? []), from]);
    for (const line of lines.values()) {
        if (line.next.kind === "feeds") add(line.next.line, line.id);
        if (line.next.kind === "side") add(line.next.receiver, line.id);
        if (line.next.kind === "splitter") for (const out of [5, 6, 7, 8]) add(lineId(line.piece, out), line.id);
    }
    return into;
}

/** The lines a line goes on into */
function nextsOf(line: Line): string[] {
    switch (line.next.kind) {
        case "feeds": return [line.next.line];
        case "side": return [line.next.receiver];
        case "splitter": {
            // an input lane goes to the same lane of both outputs
            const lane = (line.line - 1) % 2 + 1;
            return [lineId(line.piece, 4 + lane), lineId(line.piece, 6 + lane)];
        }
        default: return [];
    }
}

/** The transport line, 1 or 2, of the lane that a line is part of: a tunnel's and a splitter's lines count on from 3 */
const physicalOf = (line: Line) => ((line.line - 1) % 2 + 1) as 1 | 2;

/** Whether the line is on an entrance with no exit that the import asks about: in a cut, the whole paste can show its way on */
function isOpenEntrance(inputs: OutputWalkInputs, line: Line): boolean {
    const piece = inputs.world.piece(line.piece);
    return piece?.kind === "underground" && piece.end === "input" && piece.partner === null && inputs.whole_edges?.has(line.id) !== true;
}

/**
 * The config lane that a line with an end stands for. Belts past a splitter that no inserter touches have no belt row, and
 * the splitter passes each lane on to the same lane of both outputs. So a row before the splitter stands for such an end:
 * one with an item on the end's lane, then one with items on more lanes, then the lowest id. An empty lane stands only for
 * an end that no drop reaches, since the items of a drop come onto the belt past that row. `drop_lines` are the lines that
 * the drops land on.
 */
function endSourcesOf(inputs: OutputWalkInputs, lines: ReadonlyMap<string, Line>, feeders: ReadonlyMap<string, string[]>, drop_lines: Iterable<string>): (line: Line) => OutputLineSource {
    const reached = new Set<string>();
    const ahead = [...drop_lines];
    while (ahead.length > 0) {
        const id = ahead.pop()!;
        if (reached.has(id) || !lines.has(id)) continue;
        reached.add(id);
        ahead.push(...nextsOf(lines.get(id)!));
    }
    /** The lanes of the nearest rows upstream of a line, by belt id: a side load brings items of another belt, so it is no way up */
    const rowsBefore = (start: string): Map<number, OutputLineSource> => {
        const rows = new Map<number, OutputLineSource>();
        const seen = new Set<string>();
        const stack = [start];
        while (stack.length > 0) {
            const id = stack.pop()!;
            if (seen.has(id)) continue;
            seen.add(id);
            for (const from of feeders.get(id) ?? []) {
                const line = lines.get(from)!;
                // a splitter's output lists all four input lines as its feeders, and only those of its own lane go on into it
                if (line.next.kind === "side" || !nextsOf(line).includes(id)) continue;
                const source = inputs.sourceOf(line.piece, physicalOf(line));
                if (source.belt === null) stack.push(from);
                else rows.set(source.belt, source);
            }
        }
        return rows;
    };
    const carries = (source: OutputLineSource | undefined) => source !== undefined && source.lane !== null && inputs.carriesItem(source);
    const sourceOfEnd = (line: Line): OutputLineSource => {
        const own = inputs.sourceOf(line.piece, physicalOf(line));
        if (own.belt !== null || isOpenEntrance(inputs, line)) return own;
        const rows = rowsBefore(line.id);
        const beside = rowsBefore(lineId(line.piece, physicalOf(line) === 1 ? line.line + 1 : line.line - 1));
        const full = (source: OutputLineSource) => Number(carries(source)) + Number(carries(beside.get(source.belt!)));
        const best = [...rows.values()].filter((source) => source.lane !== null)
            .sort((a, b) => Number(carries(b)) - Number(carries(a)) || full(b) - full(a) || a.belt! - b.belt!)[0];
        return best === undefined || (!carries(best) && reached.has(line.id)) ? own : best;
    };
    // the closure asks for the same ends each time it grows
    const known = new Map<string, OutputLineSource>();
    return (line) => {
        const source = known.get(line.id) ?? sourceOfEnd(line);
        known.set(line.id, source);
        return source;
    };
}

// ---------------------------------------------------------------- the drops

type Approach = "beside" | "upstream" | "downstream";

interface Drop {
    inserter: number;
    entity: number;
    marked: boolean;
    piece: number;
    /** The transport line of the piece it lands on (1 to 4 on a splitter) */
    lane: number;
    items: ItemRef[];
}

/** Where the inserter stands from the piece: beside it, or in line with it upstream or downstream */
function approachOf(world: BuildWorld, inserter: number, piece: BeltPiece): Approach {
    const a = world.entity(inserter)!.position, b = world.entity(piece.entity_number)!.position;
    const [rx, ry] = RUN[piece.direction];
    const along = (a.x - b.x) * rx + (a.y - b.y) * ry;
    const across = (a.x - b.x) * -ry + (a.y - b.y) * rx;
    if (Math.abs(along) < 0.25) return "beside";
    if (Math.abs(across) >= 0.25) return "beside";
    return along < 0 ? "upstream" : "downstream";
}

/**
 * The line and spot of a drop by the table of the drop places (the spot in 1/256 tile from the line's downstream end), or why
 * there is none. Beside a straight belt: the middle of its tile. On a belt curve, by its lane (transport line 1 is the left lane,
 * 2 the right one), and in line with a straight belt: `dropSpotOn`. On an underground end: `dropSpotOn`, moved onto the end's own
 * line (an entrance's line is the upstream half of its tile, an exit's the downstream half).
 */
function dropPlaceOf(world: BuildWorld, drop: Drop): { line: string; spot: number } | { refusal: string } {
    const piece = world.piece(drop.piece)!;
    const approach = approachOf(world, drop.entity, piece);
    if (piece.kind === "splitter") return { refusal: "An inserter of this line drops onto a splitter; that is not modelled." };
    if (piece.kind === "loader") return { refusal: "An inserter of this line drops onto a loader; that is not modelled." };
    const line = lineId(piece.entity_number, drop.lane);
    const lane = drop.lane === 1 ? "left" : "right";
    if (piece.kind === "belt") {
        if (piece.shape === "left" || piece.shape === "right") return { line, spot: dropSpotOn({ curve: piece.shape }, lane) };
        if (approach === "beside") return { line, spot: TILE_MIDDLE };
        return { line, spot: dropSpotOn({ belt: "straight", inserter: approach }, lane) };
    }
    const underground = piece.end === "input" ? "entrance" : "exit";
    const spot = dropSpotOn({ underground, inserter: approach }, lane);
    return { line, spot: underground === "entrance" ? spot - TILE_MIDDLE : spot };
}

// ---------------------------------------------------------------- the walk

interface Component {
    lines: Set<string>;
    drops: Drop[];
}

/** The output lines of the build, its fallbacks and the words of each fallback's note */
export function walkOutputLines(inputs: OutputWalkInputs): OutputWalk {
    const { world, geometry, flows, target } = inputs;
    const read = buildEntitiesOf(world, inputs.read.values());
    const lines = linesOf(inputs, read);
    const feeders = feedersOf(lines);
    const hands = new Map(flows.drop_hands.map((h) => [h.inserter, h.items]));
    const kept = new Map(inputs.inserters.map((i) => [i.entity_number, i]));

    // the drops onto belt pieces by kept inserters, with their items
    const drops: Drop[] = [];
    for (const d of geometry.drops) {
        const ins = kept.get(d.inserter);
        if (ins === undefined || d.line.value === null || world.piece(d.piece) === undefined) continue;
        drops.push({ inserter: ins.id, entity: d.inserter, marked: ins.marked, piece: d.piece, lane: d.line.value, items: hands.get(d.inserter) ?? [] });
    }
    const isTarget = (d: Drop) => target !== null && d.items.length === 1 && sameItem(d.items[0], target);
    const dropLine = (d: Drop) => lineId(d.piece, d.lane);

    // the trigger: a target drop's stream reaches a sender lane that lands, or a piece that another target drop's stream is on;
    // a stream onto a shut lane is kept for its note
    const shut_by = new Map<number, Line>();
    const side_loaded = new Set<Drop>();
    const streams = new Map<number, Set<Drop>>();
    for (const d of drops.filter(isTarget)) {
        const seen = new Set<string>();
        const queue = [dropLine(d)];
        while (queue.length > 0) {
            const id = queue.shift()!;
            const line = lines.get(id);
            if (line === undefined || seen.has(id)) continue;
            seen.add(id);
            if (!streams.has(line.piece)) streams.set(line.piece, new Set());
            streams.get(line.piece)!.add(d);
            if (line.next.kind === "side") {
                if (line.next.passing) side_loaded.add(d);
                else if (!shut_by.has(d.entity)) shut_by.set(d.entity, line);
                continue;
            }
            queue.push(...nextsOf(line));
        }
    }
    const together = new Set([...streams.values()].map((on) => [...on].filter((d) => !shut_by.has(d.entity)))
        .filter((on) => on.length > 1).flat());
    const seeds = drops.filter((d) => side_loaded.has(d) || together.has(d));

    // the closure of the triggered drops' lines
    const taken = new Set<string>();
    const used_lines = new Set(drops.map(dropLine));
    const piece_lines = new Map<number, string[]>();
    for (const line of lines.values()) piece_lines.set(line.piece, [...(piece_lines.get(line.piece) ?? []), line.id]);
    const grow = (start: string) => {
        const stack = [start];
        while (stack.length > 0) {
            const id = stack.pop()!;
            if (taken.has(id) || !lines.has(id)) continue;
            taken.add(id);
            const line = lines.get(id)!;
            stack.push(...nextsOf(line), ...(feeders.get(id) ?? []));
            if (line.next.kind === "splitter") stack.push(...piece_lines.get(line.piece)!);
        }
    };
    /** The lines from a line downstream to its ends, and every line that goes into them: what a lane of a walked piece would add */
    const reach = (start: string): Set<string> => {
        const out = new Set<string>();
        const stack = [start];
        while (stack.length > 0) {
            const id = stack.pop()!;
            if (out.has(id) || !lines.has(id)) continue;
            out.add(id);
            stack.push(...nextsOf(lines.get(id)!), ...(feeders.get(id) ?? []));
        }
        return out;
    };
    const sourceOfEnd = endSourcesOf(inputs, lines, feeders, used_lines);
    const endSource = (id: string): OutputLineSource | null => {
        const line = lines.get(id)!;
        return line.next.kind === "loader" || line.next.kind === "end" || line.next.kind === "drain" ? sourceOfEnd(line) : null;
    };
    for (const d of seeds) grow(dropLine(d));
    // the other lines of each walked piece: kept where a drop or a side load uses them, or where an end stands for a lane of the config
    for (let changed = true; changed;) {
        changed = false;
        for (const id of [...taken]) {
            for (const other of piece_lines.get(lines.get(id)!.piece) ?? []) {
                if (taken.has(other)) continue;
                const added = reach(other);
                const used = [...added].some((x) => used_lines.has(x) || lines.get(x)!.next.kind === "side");
                const mapped = [...added].some((x) => { const s = endSource(x); return s !== null && s.belt !== null && s.lane !== null; });
                if (used || mapped) {
                    grow(other);
                    changed = true;
                }
            }
        }
    }

    // the components: lines joined by a way on, a splitter or a piece
    const parent = new Map([...taken].map((id) => [id, id]));
    const root = (id: string): string => { let at = id; while (parent.get(at) !== at) at = parent.get(at)!; return at; };
    const join = (a: string, b: string) => { if (parent.has(a) && parent.has(b)) parent.set(root(a), root(b)); };
    for (const id of taken) {
        const line = lines.get(id)!;
        for (const next of nextsOf(line)) join(id, next);
        for (const other of piece_lines.get(line.piece) ?? []) join(id, other);
    }
    const by_root = new Map<string, Component>();
    for (const id of taken) {
        const r = root(id);
        if (!by_root.has(r)) by_root.set(r, { lines: new Set(), drops: [] });
        by_root.get(r)!.lines.add(id);
    }
    for (const d of drops) {
        const id = dropLine(d);
        if (taken.has(id)) by_root.get(root(id))!.drops.push(d);
    }
    const components = [...by_root.values()].filter((c) => c.drops.some((d) => seeds.includes(d)));

    const fallbacks: OutputLinesFallback[] = [];
    const walked: WalkedComponent[] = [];
    const fallback = (d: Drop, rule: FallbackRule, reason: string, cause?: OutputLineFallbackCause) =>
        fallbacks.push({ inserter: d.inserter, copy: 1, entity: d.entity, rule, reason, ...(cause !== undefined && { cause }) });
    const nameOf = nameInSentence(inputs);
    const held = new Set<number>();

    for (const component of components) {
        // straight drops alone that cannot be modelled stay out of the section, as a single one does: the build is judged as without lines
        const refuse = (rule: FallbackRule, reason: string, cause?: OutputLineFallbackCause) => {
            if (!component.drops.some((d) => side_loaded.has(d))) return;
            for (const d of component.drops) { held.add(d.entity); fallback(d, rule, reason, cause); }
        };
        const refusal = componentRefusal(inputs, read, lines, component, drops);
        if (refusal !== null) {
            refuse(refusal.rule, refusal.reason, refusal.cause);
            continue;
        }
        const placed = component.drops.map((d) => ({ d, place: dropPlaceOf(world, d) }));
        const unplaced = placed.find((p) => "refusal" in p.place);
        if (unplaced !== undefined) {
            refuse("drop-no-rule", (unplaced.place as { refusal: string }).refusal, "splitter-or-loader-drop");
            continue;
        }
        const graph = graphOf(lines, component, inputs, sourceOfEnd, placed.map(({ d, place }) => ({ inserter: d.inserter, copy: 1, ...(place as { line: string; spot: number }) })));
        // a line with an end that stands for no lane of the config refuses the component, as the writer does
        const unmapped = [...graph.terminal_sources].find(([, source]) => source.belt === null || source.lane === null);
        if (unmapped !== undefined) {
            const [, source] = unmapped;
            const reason = source.belt === null ? "This line ends on no belt of the config, so it is not modelled."
                : `This line ends on Belt ${source.belt}, which has no lane for it, so it is not modelled.`;
            refuse("graph-refused", reason, "missing-exit");
            continue;
        }
        for (const d of component.drops) held.add(d.entity);
        walked.push({ walk: graph.walk, terminal_sources: graph.terminal_sources, loaders: graph.loaders, unpaired_entrances: graph.unpaired_entrances, drops: component.drops.map((d) => ({ inserter: d.inserter, entity: d.entity })) });
    }

    // the marked drops that no component holds
    for (const d of drops) {
        if (!d.marked || held.has(d.entity)) continue;
        if (!isTarget(d)) {
            const item = d.items.length === 0 ? "an item the site cannot read" : d.items.map(item => itemLabel(item, nameOf)).join(" or ");
            const read = target === null ? "the paste has no target item, so the site read no output line" : `the site read only the output lines of ${itemLabel(target, nameOf)}`;
            fallback(d, "drop-no-rule", `It drops ${item} onto a belt that side-loads, and ${read}.`, "other-item");
            continue;
        }
        const shut = shut_by.get(d.entity);
        if (shut !== undefined && shut.next.kind === "side") {
            const receiver = world.piece(shut.next.piece)!;
            fallback(d, "drop-no-rule", `It drops onto a belt whose lane ${shut.line} side-loads onto lane ${shut.next.lane} of ${withArticle(nameOf(receiver.name))}, which the underground's hood shuts: no item passes.`, "shut-lane");
            continue;
        }
        fallback(d, "drop-no-rule", "It drops onto a belt that side-loads, and the site found no lane of it that passes onto another belt.");
    }
    fallbacks.sort((a, b) => a.inserter - b.inserter || a.copy - b.copy);
    return { components: walked, fallbacks };
}

/** The name of an item or entity id in the middle of a sentence: the walk's `nameOf`, else the id with its dashes as spaces */
function nameInSentence(inputs: OutputWalkInputs): (id: string) => string {
    return inputs.nameOf ?? ((id) => id.replace(/-/g, " "));
}

/** A name with "a" or "an" before it */
function withArticle(name: string): string {
    return `${/^[aeiou]/i.test(name) ? "an" : "a"} ${name}`;
}

/** The first fallback rule a component meets, in the order of the rules, or null */
function componentRefusal(inputs: OutputWalkInputs, read: ReadonlyMap<number, BuildEntity>, lines: ReadonlyMap<string, Line>, component: Component, drops: readonly Drop[]): { rule: FallbackRule; reason: string; cause?: OutputLineFallbackCause } | null {
    const { world, geometry, target } = inputs;
    const ids = [...component.lines];
    const pieces = [...new Set(ids.map((id) => lines.get(id)!.piece))].sort((a, b) => a - b);
    const piece_set = new Set(pieces);
    const nameOf = nameInSentence(inputs);
    const refuse = (rule: FallbackRule, reason: string) => ({ rule, reason });

    // a loop that reaches no end
    const ends = (id: string) => { const k = lines.get(id)!.next.kind; return k === "loader" || k === "end" || k === "drain"; };
    const reaches_end = new Set<string>(ids.filter(ends));
    for (let changed = true; changed;) {
        changed = false;
        for (const id of ids) {
            if (reaches_end.has(id)) continue;
            if (nextsOf(lines.get(id)!).some((x) => reaches_end.has(x))) { reaches_end.add(id); changed = true; }
        }
    }
    const loop = ids.find((id) => !reaches_end.has(id));
    if (loop !== undefined) return refuse("cycle-no-end", "Only lines that reach an end are modelled there; this line goes round in a loop.");

    const splitters = pieces.filter((n) => world.piece(n)!.kind === "splitter");
    for (const n of splitters) {
        const s = world.piece(n)!.splitter!;
        if (s.input_priority === "none" || s.output_priority === "none") {
            const which = s.input_priority === "none" ? "input" : "output";
            return refuse("splitter-priority-none", `Only splitters with a left or right ${which} priority are modelled there; this line's splitter has no ${which} priority.`);
        }
    }
    if (splitters.length > 1) return refuse("splitter-several", `Only one splitter on a line is modelled there; this line has ${splitters.length} splitters.`);
    for (const n of splitters) {
        if (ofKind(read.get(n), "splitter")?.filter !== undefined) return refuse("splitter-filtered", "Only splitters with no filter are modelled there; this line's splitter has a filter.");
    }
    const not_turbo = pieces.find((n) => world.piece(n)!.kind !== "loader" && !MODELLED_BELTS.includes(world.piece(n)!.name));
    if (not_turbo !== undefined) return refuse("belt-not-modelled", `Only turbo belts are modelled there; this line uses ${nameOf(world.piece(not_turbo)!.name)}s.`);
    const stack = ids.map((id) => lines.get(id)!).map((line) => inputs.stackOf(inputs.sourceOf(line.piece, physicalOf(line))))
        .find((size) => size !== MODELLED_STACK);
    if (stack !== undefined) return { ...refuse("belt-not-modelled", `Only belts with stacks of ${MODELLED_STACK} items are modelled there; this line has stacks of ${stack}.`), cause: "belt-stack-size" };
    const loader = ids.map((id) => lines.get(id)!.next).find((next) => next.kind === "loader" && !next.voids);
    if (loader !== undefined && loader.kind === "loader") {
        return refuse("loader-end-not-modelled", "Only loader ends that take every item into an infinity chest that removes them are modelled there; this line's loader end does not.");
    }
    const pickup = geometry.pickups.find((p) => piece_set.has(p.piece));
    if (pickup !== undefined) return refuse("pickup-from-line", "Only lines that no inserter takes from are modelled there; an inserter takes from this line.");
    // any other feed: a loader that puts items onto a walked piece, a drop of another item or of an inserter the import leaves out
    for (const p of world.pieces) {
        if (p.kind !== "loader" || p.end !== "output" || p.loader?.chest == null) continue;
        if (piece_set.has(p.loader.chest)) return refuse("other-feed", "A loader puts items onto this line; that is not modelled.");
    }
    const own_drops = new Set(drops.map((d) => d.entity));
    for (const d of geometry.drops) {
        if (!piece_set.has(d.piece)) continue;
        if (!own_drops.has(d.inserter)) return refuse("other-feed", "An inserter that the site leaves out drops onto this line; that is not modelled.");
    }
    const other = component.drops.find((d) => !(d.items.length === 1 && sameItem(d.items[0], target)));
    if (other !== undefined && target !== null) {
        const item = other.items.length === 1 ? itemLabel(other.items[0], nameOf) : "an item the site cannot read";
        return refuse("other-feed", `Only drops of ${itemLabel(target, nameOf)} are modelled there; an inserter drops ${item} onto this line.`);
    }
    return null;
}

/** The walk of one component for the writer, with its terminal sources, its loader ends and the validator's problems */
function graphOf(lines: ReadonlyMap<string, Line>, component: Component, inputs: OutputWalkInputs, sourceOfEnd: (line: Line) => OutputLineSource, drops: OutputLinesWalk["drops"]) {
    const { world } = inputs;
    const walk_lines: OutputLinesLine[] = [];
    const side_loads: OutputLinesSideLoad[] = [];
    const terminal_sources = new Map<string, OutputLineSource>();
    const loaders: number[] = [];
    const unpaired_entrances = new Set([...component.lines].map((id) => lines.get(id)!).filter((line) => isOpenEntrance(inputs, line)).map((line) => line.piece));
    // with such an entrance, an end with no row of its own keeps the lines unread: read, they would make the import ask where the entrance goes
    const terminalOf = (line: Line) => unpaired_entrances.size > 0 ? inputs.sourceOf(line.piece, physicalOf(line)) : sourceOfEnd(line);
    for (const id of component.lines) {
        const line = lines.get(id)!;
        const base = { id, length: line.length };
        const named = { entity: line.piece, line: line.line };
        switch (line.next.kind) {
            case "feeds": walk_lines.push({ ...base, feeds: line.next.line, ...named }); break;
            case "side":
                walk_lines.push({ ...base, ...named });
                side_loads.push({ sender: id, receiver: line.next.receiver, side: line.next.side, onto: line.next.onto });
                break;
            case "splitter": walk_lines.push({ ...base, ...named }); break;
            case "end":
                walk_lines.push({ ...base, end: "shut", ...named });
                terminal_sources.set(id, terminalOf(line));
                break;
            case "loader":
                walk_lines.push({ ...base, end: "loader", ...named });
                terminal_sources.set(id, terminalOf(line));
                loaders.push(line.next.loader);
                break;
            case "drain": {
                const drain = `${DRAIN}${id}`;
                walk_lines.push({ ...base, feeds: drain, ...named }, { id: drain, length: LOADER_LINE_LENGTH, end: "loader" });
                terminal_sources.set(id, terminalOf(line));
                break;
            }
        }
    }
    const splitters: OutputLinesSplitter[] = [...new Set([...component.lines].map((id) => lines.get(id)!.piece))]
        .filter((n) => world.piece(n)!.kind === "splitter")
        .map((n) => {
            const s = world.piece(n)!.splitter!;
            const pair = (a: number, b: number): [string, string] => [lineId(n, a), lineId(n, b)];
            return {
                inputs: { left: pair(1, 2), right: pair(3, 4) }, outputs: { left: pair(5, 6), right: pair(7, 8) },
                input_priority: s.input_priority as OutputLinesSplitter["input_priority"], output_priority: s.output_priority as OutputLinesSplitter["output_priority"],
            };
        });
    const walk: OutputLinesWalk = { lines: walk_lines, side_loads, splitters, drops, copies: 1, fallbacks: [] };
    return { walk, terminal_sources, loaders, unpaired_entrances: [...unpaired_entrances].sort((a, b) => a - b) };
}
