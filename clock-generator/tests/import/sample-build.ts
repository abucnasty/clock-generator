/**
 * What the import of a sample's own blueprint (`<sample>-build.blueprint`) gives otherwise than the sample states. The sample's
 * rows are laid out for each of its copies, and each is compared with the row of the import at its place. Only a value that the
 * sample states counts: the import also gives directions, tiles and lane settings that a sample can leave out.
 */
import type { ImportBuild } from "../../src/import";
import type { Point } from "./paste-clock/paste-clock-helpers";

type Raw = Record<string, unknown>;
type End = Raw & { type: string; id: number };
type Row = Raw & { id?: number; position: Point; source?: End; sink?: End; target?: End; result_target?: End };
type Belt = Raw & { id: number; lanes: Raw[] };
export interface SampleFile {
    setpoint: { item: ImportBuild["machines"][number]["recipe"]; copies: number; items_per_second: unknown; copy_offset?: Point };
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
const LIST_OF: Record<string, (typeof PLACED)[number]> = { machine: "machines", drill: "drills", chest: "chests" };
/** An inserter of the sample can stand this many tiles from where the build has it */
const NEAR = 8;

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
const same = (a: unknown, b: unknown) => typeof a === "number" && typeof b === "number" ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) : text(a) === text(b);

/** The differences, each with the number of rows that have it, sorted */
export function differencesFromSample(sample: SampleFile, build: ImportBuild, { step, over_diagonal = false }: SampleLayout = {}): string[] {
    const counts = new Map<string, number>();
    const differ = (difference: string) => counts.set(difference, (counts.get(difference) ?? 0) + 1);
    const by = step ?? sample.setpoint.copy_offset ?? { x: 0, y: 0 };
    const placeIn = (copy: number, position: Point) => {
        const { x, y } = over_diagonal ? { x: -position.y, y: -position.x } : position;
        return { x: x + by.x * copy, y: y + by.y * copy };
    };
    const mine = { machines: sample.machines, drills: sample.drills?.configs ?? [], chests: sample.chests ?? [] };
    const theirs = build as unknown as Record<(typeof PLACED)[number] | "inserters", Row[]> & { belts: Belt[] };
    const copies = Array.from({ length: sample.setpoint.copies }, (_, copy) => copy);
    const compare = (what: string, stated: Raw, given: Raw, left_out: readonly string[]) => {
        for (const [field, value] of Object.entries(stated)) {
            if (left_out.includes(field)) continue;
            const here = over_diagonal && field.endsWith("direction") ? (20 - (value as number)) % 16 : value;
            if (!same(here, given[field])) differ(`${what} ${field}: ${text(here)}, imported ${text(given[field])}`);
        }
    };
    const mineAt = (copy: number, end: End | undefined) => end === undefined ? "nothing" : end.type === "belt" ? "belt"
        : `${end.type} at ${placeOf(placeIn(copy, mine[LIST_OF[end.type]].find(({ id }) => id === end.id)!.position))}`;
    const theirsAt = (end: End | undefined) => end === undefined ? "nothing" : end.type === "belt" ? "belt"
        : `${end.type} at ${placeOf(theirs[LIST_OF[end.type]].find(({ id }) => id === end.id)!.position)}`;

    /** The sample's belts, each with the belts of the import that its inserters and drills reach */
    const reached = new Map<number, Set<number>>();
    const onBelt = (what: string, stated: End, given: End, left_out: readonly string[]) => {
        reached.set(stated.id, (reached.get(stated.id) ?? new Set()).add(given.id));
        compare(`${what} on belt ${stated.id}`, stated, given, ["id", ...left_out]);
    };
    /** The drops that the output lines hold, by inserter: there the import writes no `drop` on the inserter itself */
    const line_drops = new Map(build.output_lines !== null && "drops" in build.output_lines
        ? build.output_lines.drops.map(({ inserter, line }) => [inserter, line] as const) : []);

    for (const list of PLACED) {
        const open = new Map(theirs[list].map(row => [placeOf(row.position), row]));
        for (const copy of copies) for (const row of mine[list]) {
            const place = placeOf(placeIn(copy, row.position)), given = open.get(place);
            open.delete(place);
            if (given === undefined) { differ(`${list}: only in the sample`); continue; }
            compare(list, row, given, ["id", "position", "target", "result_target"]);
            for (const end of ["target", "result_target"] as const) {
                if (row[end] === undefined) continue;
                if (mineAt(copy, row[end]) !== theirsAt(given[end])) differ(`${list} ${end}: another place`);
                else if (row[end].type === "belt") onBelt(`${list} ${end}`, row[end], given[end]!, []);
            }
        }
        open.forEach(() => differ(`${list}: only in the blueprint`));
    }

    const open = new Set(theirs.inserters);
    const paired = new Set<string>();
    for (const nearest of [0, NEAR]) for (const copy of copies) for (const row of sample.inserters) {
        const pair = `${copy} ${sample.inserters.indexOf(row)}`;
        if (paired.has(pair)) continue;
        const place = placeIn(copy, row.position), ends = [mineAt(copy, row.source), mineAt(copy, row.sink)];
        const alike = [...open].filter(it => distance(it.position, place) <= nearest && theirsAt(it.source) === ends[0] && theirsAt(it.sink) === ends[1]);
        const given = alike.sort((a, b) => distance(a.position, place) - distance(b.position, place))[0];
        if (given === undefined) { if (nearest > 0) differ("inserters: only in the sample"); continue; }
        paired.add(pair);
        open.delete(given);
        if (nearest > 0) differ("inserters: at another place");
        compare("inserters", row, given, ["id", "position", "source", "sink", "overrides"]);
        for (const end of ["source", "sink"] as const) if (row[end]!.type === "belt") {
            const line = end === "sink" ? line_drops.get(given.id!) : undefined;
            onBelt(`inserters ${end}`, row[end]!, given[end]!, line === undefined ? [] : ["drop"]);
            // how far along the belt it lands follows from the inserter's place, so the lane is what is left to compare
            const lane = (row[end]!.drop as Raw | undefined)?.lane;
            if (line !== undefined && lane !== undefined && !line.endsWith(`/${lane}`)) differ(`inserters sink on belt ${row[end]!.id} drop: lane ${lane}, imported line ${line}`);
        }
    }
    open.forEach(() => differ("inserters: only in the blueprint"));

    for (const belt of sample.belts) for (const id of reached.get(belt.id) ?? []) {
        const given = theirs.belts.find(it => it.id === id)!;
        compare(`belt ${belt.id}`, belt, given, ["id", "lanes"]);
        belt.lanes.forEach((lane, index) => compare(`belt ${belt.id} lane ${index + 1}`, lane, given.lanes[index] ?? {}, []));
    }
    for (const { id } of theirs.belts) if (![...reached.values()].some(ids => ids.has(id))) differ("belts: only in the blueprint");
    return [...counts].map(([difference, count]) => `${count} x ${difference}`).sort();
}
