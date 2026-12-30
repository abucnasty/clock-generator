/**
 * What the import of a sample's own blueprint (`<sample>-build.blueprint`) gives otherwise than the sample states. Each row of the
 * sample is paired, for each of its copies, with a row of the import: by its place where every row states one, else by what joins
 * the rows (`sample-rows.mts`). Only a value that the sample states counts: the import also gives directions, tiles and lane
 * settings that a sample can leave out.
 */
import { SIDE_LOAD_POINT } from "../../src/entities/belt/join/join-rules";
import type { ImportBuild } from "../../src/import";
import { LIST_OF, pairRows, type RowPairs } from "./sample-rows.mjs";
import type { Point } from "./paste-clock/paste-clock-helpers";

type Raw = Record<string, unknown>;
type End = Raw & { type: string; id: number };
type Row = Raw & { id?: number; position?: Point; source?: End; sink?: End; target?: End; result_target?: End };
type Belt = Raw & { id: number; lanes: Raw[] };
export interface SampleFile {
    setpoint: { item: ImportBuild["machines"][number]["recipe"]; copies: number; items_per_second: unknown; counts?: unknown; copy_offset?: Point };
    machines: Row[];
    inserters: Row[];
    belts: Belt[];
    chests?: Row[];
    drills?: { configs?: Row[] };
}
export interface SampleLayout {
    /** From a copy to the next, where the sample states no `copy_offset` */
    step?: Point;
    /** The blueprint holds the build turned over a diagonal: its east is the sample's north */
    over_diagonal?: boolean;
}

const PLACED = ["machines", "drills", "chests"] as const;
const LISTS = [...PLACED, "inserters"] as const;
const ENDS = ["source", "sink", "target", "result_target"] as const;
type Rows = Record<(typeof LISTS)[number], Row[]>;
/** An inserter of the sample can stand this many tiles from where the build has it */
const NEAR = 8;
/** What it costs to pair rows on belts with other items: more than all that the two lanes can differ in when they have changed places */
const OTHER_ITEMS = 20;

const placeOf = ({ x, y }: Point) => `${x},${y}`;
const distance = (a: Point, b: Point) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
/** A value as text that does not depend on the order of its fields; an item of normal quality is its name */
function text(value: unknown): string {
    if (typeof value !== "object" || value === null) return value === undefined ? "nothing" : String(value);
    if (Array.isArray(value)) return `[${value.map(text).join(", ")}]`;
    const { name, quality, ...rest } = value as Raw;
    if (name !== undefined && quality === "normal" && Object.keys(rest).length === 0) return String(name);
    return `{ ${Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)).map(([field, it]) => `${field}: ${text(it)}`).join(", ")} }`;
}
/** A sample can state a speed rounded to its eighth digit */
const same = (a: unknown, b: unknown) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-8 * Math.max(1, Math.abs(a)) : text(a) === text(b);

/** Pairs by place: the sample's rows are laid out copy by copy. `placeIn` is where a place of the sample lies in a copy. */
function pairByPlace(mine: Rows, theirs: Rows, copies: number[], placeIn: (copy: number, position: Point) => Point): RowPairs<Row> {
    const open = new Map(LISTS.map(list => [list, new Set(theirs[list])]));
    const pairs = Object.fromEntries(LISTS.map(list => [list, copies.map(copy => mine[list].map(row => {
        const place = placeOf(placeIn(copy, row.position!));
        const given = [...open.get(list)!].find(it => placeOf(it.position!) === place);
        if (given !== undefined) open.get(list)!.delete(given);
        return given;
    }))])) as RowPairs<Row>;
    // an inserter can stand elsewhere between the same two ends
    const partnerOf = (copy: number, { type, id }: End) => type === "belt" ? type : pairs[LIST_OF[type]][copy][mine[LIST_OF[type]].findIndex(it => it.id === id)]?.id;
    for (const copy of copies) mine.inserters.forEach((row, index) => {
        if (pairs.inserters[copy][index] !== undefined) return;
        const place = placeIn(copy, row.position!), far = (it: Row) => distance(it.position!, place);
        const joinsAlike = (it: Row) => (["source", "sink"] as const).every(end => it[end]!.type === row[end]!.type
            && (it[end]!.type === "belt" || it[end]!.id === partnerOf(copy, row[end]!)));
        const given = [...open.get("inserters")!].filter(it => far(it) <= NEAR && joinsAlike(it)).sort((a, b) => far(a) - far(b))[0];
        if (given === undefined) return;
        pairs.inserters[copy][index] = given;
        open.get("inserters")!.delete(given);
    });
    return pairs;
}

type Lines = Extract<NonNullable<ImportBuild["output_lines"]>, { drops: unknown }>;
type Drop = Lines["drops"][number];
/** The least step along a line, in tiles. An underground end is that much longer than its half tile. */
const SPOT = 1 / 256;
/** How many tiles a drop lies after another along the output lines, or nothing where no line leads from one to the other */
function tilesBetween({ lines, side_loads, splitters }: Lines, first: Drop, second: Drop): number | undefined {
    const length_of = new Map(lines.map(({ id, length }) => [id, length]));
    /** The lines after a line, each with how far from its end they are entered */
    const after = (line: string) => [
        ...lines.flatMap(({ id, feeds }) => id === line && feeds !== undefined ? [{ line: feeds, entry: length_of.get(feeds)! }] : []),
        ...side_loads.flatMap(({ sender, receiver, side, onto }) => sender === line ? [{ line: receiver, entry: SIDE_LOAD_POINT[onto][side]! }] : []),
        ...splitters.flatMap(({ inputs, outputs }) => [0, 1].flatMap(lane => inputs.left[lane] === line || inputs.right[lane] === line
            ? [outputs.left[lane], outputs.right[lane]].map(next => ({ line: next, entry: length_of.get(next)! })) : [])),
    ];
    const downstream = (from: Drop, to: Drop) => {
        const open = [{ line: from.line, entry: from.spot, gone: 0 }], seen = new Set<string>();
        for (const { line, entry, gone } of open) {
            if (line === to.line && entry >= to.spot) return gone + entry - to.spot;
            if (seen.has(line)) continue;
            seen.add(line);
            open.push(...after(line).map(next => ({ ...next, gone: gone + entry })));
        }
        return undefined;
    };
    const forward = downstream(first, second), back = downstream(second, first);
    return forward !== undefined ? forward / 256 : back !== undefined ? -back / 256 : undefined;
}

/**
 * Where the machines of the build repeat at another step than the sample states for its copies. The rows of two copies can have
 * changed places, so the step is that of all machines of a kind and not that of a row's partners.
 */
function otherStep(machines: Row[], pairs: (Row | undefined)[][], offset: Point): string[] {
    const placed = pairs.flatMap(copy => copy.flatMap((given, index) => given ? [{ kind: text(machines[index].recipe), ...given.position! }] : []));
    const taken = new Set(placed.map(({ kind, x, y }) => `${kind} ${x},${y}`));
    const repeats = ({ x, y }: Point) => placed.filter(it => taken.has(`${it.kind} ${it.x + x},${it.y + y}`)).length;
    // each machine but the first of its row repeats; the build can be turned
    const expected = placed.length - machines.filter((_, index) => pairs.some(copy => copy[index] !== undefined)).length;
    if (expected === 0 || [offset, { x: offset.y, y: offset.x }, { x: offset.y, y: -offset.x }].some(step => repeats(step) >= expected)) return [];
    const steps = placed.flatMap(a => placed.filter(b => b.kind === a.kind && b !== a).map(b => ({ x: b.x - a.x, y: b.y - a.y })));
    const none = { x: 0, y: 0 };
    const best = steps.map(step => ({ count: repeats(step), long: distance(step, none) })).reduce((a, b) => b.count > a.count || (b.count === a.count && b.long < a.long) ? b : a);
    return best.long === distance(offset, none) ? [] : [`copies ${distance(offset, none)} apart, built ${best.long} apart`];
}

/** The differences, each with the number of rows that have it, sorted */
export function differencesFromSample(sample: SampleFile, build: ImportBuild, { step, over_diagonal = false }: SampleLayout = {}): string[] {
    const counts = new Map<string, number>();
    const differ = (difference: string) => counts.set(difference, (counts.get(difference) ?? 0) + 1);
    const by = step ?? sample.setpoint.copy_offset ?? { x: 0, y: 0 };
    const placeIn = (copy: number, position: Point) => {
        const { x, y } = over_diagonal ? { x: -position.y, y: -position.x } : position;
        return { x: x + by.x * copy, y: y + by.y * copy };
    };
    const mine: Rows = { machines: sample.machines, drills: sample.drills?.configs ?? [], chests: sample.chests ?? [], inserters: sample.inserters };
    const theirs = build as unknown as Rows & { belts: Belt[] };
    const compare = (what: string, stated: Raw, given: Raw, left_out: readonly string[]) => Object.entries(stated).flatMap(([field, value]) => {
        if (left_out.includes(field)) return [];
        const here = over_diagonal && field.endsWith("direction") ? (20 - (value as number)) % 16 : value;
        return same(here, given[field]) ? [] : [`${what} ${field}: ${text(here)}, imported ${text(given[field])}`];
    });

    /** The drops that the output lines hold, by inserter: there the import writes no `drop` on the inserter itself */
    const lines = build.output_lines !== null && "drops" in build.output_lines ? build.output_lines : undefined;
    const line_drops = new Map(lines?.drops.map(drop => [drop.inserter, drop]));
    const dropOf = (end: End | undefined) => end?.drop as { lane?: number; position?: number } | undefined;

    /** What two paired rows state otherwise, without the rows and belts at their ends */
    const compareRows = (list: keyof Rows, row: Row, given: Row) => [
        ...compare(list, row, given, ["id", "position", ...ENDS, ...(list === "inserters" ? ["overrides"] : [])]),
        ...ENDS.flatMap(end => {
            const stated = row[end], other = given[end];
            if (stated?.type !== "belt" || other?.type !== "belt") return [];
            const line = end === "sink" ? line_drops.get(given.id!)?.line : undefined, lane = dropOf(stated)?.lane;
            return [
                ...compare(`${list} ${end} on belt ${stated.id}`, stated, other, ["id", ...(line === undefined ? [] : ["drop"])]),
                ...(line === undefined || lane === undefined || line.endsWith(`/${lane}`) ? [] : [`${list} ${end} on belt ${stated.id} drop: lane ${lane}, imported line ${line}`]),
            ];
        }),
    ];
    const compareBelts = (belt: Belt, id: number) => {
        const given = theirs.belts.find(it => it.id === id)!;
        return [
            ...compare(`belt ${belt.id}`, belt, given, ["id", "lanes"]),
            ...belt.lanes.flatMap((lane, index) => compare(`belt ${belt.id} lane ${index + 1}`, lane, given.lanes[index] ?? {}, [])),
        ];
    };
    const itemsOn = ({ lanes }: Belt) => lanes.flatMap(({ ingredient }) => ingredient ? [text(ingredient)] : []);
    const haveNoItemInCommon = (belt: Belt, id: number) => {
        const given = itemsOn(theirs.belts.find(it => it.id === id)!);
        return given.length > 0 && !itemsOn(belt).some(item => given.includes(item));
    };
    const beltsOf = (row: Row, given: Row) => ENDS.flatMap(end => row[end]?.type === "belt" && given[end]?.type === "belt" ? [{ belt: row[end].id, id: given[end].id }] : []);
    const beltOf = (id: number) => sample.belts.find(belt => belt.id === id)!;

    const by_place = LISTS.every(list => mine[list].every(({ position }) => position !== undefined));
    const listOf = (row: Row) => LISTS.find(list => mine[list].includes(row))!;
    const pairs = by_place ? pairByPlace(mine, theirs, Array.from({ length: sample.setpoint.copies }, (_, copy) => copy), placeIn)
        : pairRows(sample, theirs, (row, given) => compareRows(listOf(row), row, given).length
            + beltsOf(row, given).reduce((sum, { belt, id }) => sum + compareBelts(beltOf(belt), id).length + (haveNoItemInCommon(beltOf(belt), id) ? OTHER_ITEMS : 0), 0));
    if (!by_place && sample.setpoint.copy_offset !== undefined) otherStep(mine.machines, pairs.machines, sample.setpoint.copy_offset).forEach(differ);

    /** The sample's belts, each with the belts of the import that its rows reach */
    const reached = new Map<number, Set<number>>(sample.belts.map(({ id }) => [id, new Set()]));
    for (const list of LISTS) {
        const open = new Set(theirs[list]);
        pairs[list].forEach((rows, copy) => rows.forEach((given, index) => {
            const row = mine[list][index];
            if (given === undefined) { differ(`${list}: only in the sample`); return; }
            open.delete(given);
            if (by_place && placeOf(given.position!) !== placeOf(placeIn(copy, row.position!))) differ(`${list}: at another place`);
            compareRows(list, row, given).forEach(differ);
            for (const end of ENDS) {
                const stated = row[end], other = given[end];
                if (stated === undefined || (stated.type === "belt" && other?.type === "belt")) continue;
                const at = LIST_OF[stated.type], partner = at && pairs[at][copy][mine[at].findIndex(({ id }) => id === stated.id)];
                if (other?.type === stated.type && other.id === partner?.id) continue;
                differ(`${list} ${end}: ${stated.type}, imported ${other === undefined ? "nothing" : other.type === stated.type ? `another ${other.type}` : other.type}`);
            }
            for (const { belt, id } of beltsOf(row, given)) reached.get(belt)!.add(id);
        }));
        open.forEach(() => differ(`${list}: only in the blueprint`));
    }

    // a place along a belt counts from another point in the sample than on the output lines, so what is left to compare is how far
    // the drops on a lane lie apart. Rows that are alike have no place of their own when they are paired by structure: there the
    // order along the lines is that of the build.
    for (const given_of of pairs.inserters) for (const belt of sample.belts) for (const lane of [1, 2, undefined]) {
        const drops = mine.inserters.flatMap((row, index) => {
            const drop = dropOf(row.sink), line = line_drops.get(given_of[index]?.id ?? 0);
            return row.sink!.type === "belt" && row.sink!.id === belt.id && drop?.position !== undefined && drop.lane === lane && line ? [{ position: drop.position, line }] : [];
        }).sort((a, b) => a.position - b.position);
        if (!by_place) {
            const along = drops.map(({ line }) => line).sort((a, b) => tilesBetween(lines!, b, a) ?? 0);
            drops.forEach((drop, index) => { drop.line = along[index]; });
        }
        drops.slice(1).forEach(({ position, line }, index) => {
            const apart = position - drops[index].position, built = tilesBetween(lines!, drops[index].line, line);
            if (built === undefined || Math.abs(apart - built) > SPOT) differ(`inserters sink on belt ${belt.id} drop: ${apart} after another, imported ${built === undefined ? "on another line" : `${built} after it`}`);
        });
    }

    for (const belt of sample.belts) for (const id of reached.get(belt.id)!) compareBelts(belt, id).forEach(differ);
    for (const ids of reached.values()) if (ids.size === 0) differ("belts: only in the sample");
    for (const { id } of theirs.belts) if (![...reached.values()].some(ids => ids.has(id))) differ("belts: only in the blueprint");
    return [...counts].map(([difference, count]) => `${count} x ${difference}`).sort();
}
