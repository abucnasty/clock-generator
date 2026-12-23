/**
 * A pasted build held to its sample without a clock: every value of the pasted configuration that the sample does not state the
 * same way, by the sample's ids. A configuration that differs only as its test lists is the sample's, whose clock is in the record.
 */
import { ConfigSchema, type Config } from "../../../src/config/schema";
import { itemLabel, type ItemRef } from "../../../src/data/item-ref";
import type { Kind, Pairing } from "./paste-clock-helpers";

type Row = { id?: number } & Record<string, unknown>;
type End = { type: string; id: number } & Record<string, unknown>;
type Values = Record<string, string>;

/** Where a row stands and which way it faces, with its id: the pairing compares the places, and an id is the sample's by the pairing */
const PLACE = /^(id|position|direction)(\.|$)/;

/** Every value of a row by its path. Twelve digits: a speed computed from the build and one written in a sample differ in the last. */
function valuesOf(value: unknown, at = "", into: Values = {}): Values {
    if (value !== null && typeof value === "object" && Object.keys(value).length > 0) {
        for (const [key, inner] of Object.entries(value)) if (inner !== undefined) valuesOf(inner, at === "" ? key : `${at}.${key}`, into);
    } else into[at] = typeof value === "number" ? String(Number(value.toPrecision(12))) : JSON.stringify(value) ?? "undefined";
    return into;
}

const rowsOf = (config: Config): Record<Kind | "belt", Row[]> => ({
    machine: config.machines as unknown as Row[],
    drill: (config.drills?.configs ?? []) as unknown as Row[],
    inserter: config.inserters.map((it, index) => ({ ...it, id: it.id ?? index + 1 })) as unknown as Row[],
    chest: (config.chests ?? []) as unknown as Row[],
    belt: config.belts as unknown as Row[],
});

/** The setpoint and the overrides: all of a configuration that belongs to no row, but its research block and its output lines */
const wholeOf = ({ setpoint, overrides }: Config) => ({ setpoint, overrides });

/**
 * The values that differ, as "<kind> <path>: <pasted>, sample <stated>", each with the sample's ids of the rows it holds on. Belts
 * pair through the inserters that reach them. Rows of no pair are not compared: the pairing names them.
 */
export function differencesFromSample(pasted: Config, stated: Config, pairing: Pairing): Record<string, number[]> {
    const mine = rowsOf(pasted);
    const theirs = rowsOf(stated);
    const found: Record<string, number[]> = {};
    const compare = (kind: string, id: number, own: unknown, other: unknown) => {
        const [a, b] = [valuesOf(own), valuesOf(other)];
        for (const path of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (a[path] === b[path] || PLACE.test(path)) continue;
            (found[`${kind} ${path}: ${a[path] ?? "none"}, sample ${b[path] ?? "none"}`] ??= []).push(id);
        }
    };
    const row = (rows: Row[], id: number) => rows.find((it) => it.id === id)!;
    const ids: Record<string, Map<number, number>> = { ...pairing.ids, belt: new Map() };
    for (const [own, other] of pairing.ids.inserter) {
        for (const side of ["source", "sink"]) {
            const [a, b] = [row(mine.inserter, own)[side] as End, row(theirs.inserter, other)[side] as End];
            if (a.type !== "belt" || b.type !== "belt") continue;
            const before = ids.belt.get(a.id);
            if (before !== undefined && before !== b.id) throw new Error(`belt ${a.id} is the sample's belts ${before} and ${b.id}`);
            ids.belt.set(a.id, b.id);
        }
    }
    const mapped = (end: unknown) => {
        const { type, id, ...rest } = end as End;
        return { type, ...rest, to: ids[type]?.get(id) ?? `an entity outside the sample (${type})` };
    };
    compare("whole", 0, wholeOf(pasted), wholeOf(stated));
    for (const kind of ["machine", "drill", "inserter", "chest", "belt"] as const) {
        for (const [own, other] of [...ids[kind]].sort(([, a], [, b]) => a - b)) {
            const [a, b] = [{ ...row(mine[kind], own) }, { ...row(theirs[kind], other) }];
            for (const side of ["source", "sink", "target"]) {
                if (a[side] !== undefined) a[side] = mapped(a[side]);
                if (b[side] !== undefined) { const { id, ...rest } = b[side] as End; b[side] = { ...rest, to: id }; }
            }
            compare(kind, other, a, b);
        }
    }
    return found;
}

const items = (all: readonly (ItemRef | null | undefined)[]) => all.map((it) => (it ? itemLabel(it) : "nothing")).join(" and ");

/**
 * What a configuration is made of, with no id and no place: each kind of row in words, with how many there are. For a blueprint that
 * holds several units of its sample, whose rows have no single partner.
 */
export function madeOf(config: Config): Record<string, number> {
    const { machine, drill, inserter, chest, belt } = rowsOf(config);
    const endOf = ({ type, id }: End): string => {
        if (type === "machine") return `the ${(machine.find((it) => it.id === id) as unknown as Config["machines"][number]).recipe.name} machine`;
        if (type === "chest") return `a chest (${(chest.find((it) => it.id === id) as Row).type as string})`;
        const lanes = (belt.find((it) => it.id === id) as unknown as Config["belts"][number]).lanes;
        return `a belt of ${items([...new Set(lanes.map((lane) => lane.ingredient))])}`;
    };
    const counts: Record<string, number> = {};
    const count = (text: string) => { counts[text] = (counts[text] ?? 0) + 1; };
    for (const it of config.machines) count(`machine ${it.recipe.name}: speed ${Number(it.crafting_speed.toPrecision(12))}, productivity ${it.productivity}`);
    for (const it of inserter as unknown as Config["inserters"]) {
        count(`inserter from ${endOf(it.source as End)} to ${endOf(it.sink as End)}: hand ${it.stack_size}, filters ${items(it.filters ?? [])}`);
    }
    for (const it of drill) count(`drill ${JSON.stringify(it)}`);
    return counts;
}

export const parsed = (config: unknown): Config => ConfigSchema.parse(JSON.parse(JSON.stringify(config)));
