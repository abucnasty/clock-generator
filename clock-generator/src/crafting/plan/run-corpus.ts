/**
 * The run codec: how a run's input and result are written as text, for the run backend (run-backend.ts), which sends a run to
 * another simulator and reads its answer, and for the corpus dumps its offline tests read (scripts/blast/corpus-dump.ts).
 * It holds the fields a run is compared by and the codec, and nothing of Node's. It reads only; it changes no result.
 *
 * Two texts of the codec are compared by their values (`sameCodecValue`), not their text.
 *
 * The codec is the run store's (`encodeStored`, run-store measurement) widened: JSON text, members in their order, with marker
 * objects for what JSON has not: `{"~":"u"}` undefined, `{"~":"-0"}`, `{"~":"NaN"}`, `{"~":"+Inf"}`, `{"~":"-Inf"}`, a Map as
 * `{"~map":[[key,value],...]}` and a Set as `{"~set":[...]}` in their order, a function as `{"~fn":"function"}` (decoded to a
 * function that does nothing), and anything else that is no plain data as `{"~live":"<class>"}`, which decodes to nothing:
 * a value that holds one cannot be made again. A plain object that looks like a marker is written as live too.
 */
import type { BuildRun } from "./unclocked-run-types";

/**
 * The fields a run is compared by: the plain-data fields a caller reads off a run (the live objects, the histories and the
 * recordings left out), and what the output dropped on the first tick
 */
export const CORPUS_FIELDS = ["stability_check", "state_repeat", "disturbance_trial", "ticks_simulated", "recorded_duration.ticks",
    "clock_tick_at_start", "every_clock_runs_through", "total_expected_output", "used_terminal_swing_count", "pickups_from_the_take",
    "inserter_clocks", "output_dropped_at_first_tick"] as const;
export type CorpusField = (typeof CORPUS_FIELDS)[number];

/** The values of `CORPUS_FIELDS` of a run; `inserterClocksOf` is the seam's own writer of the inserter clocks */
export function corpusFieldValues(run: BuildRun, inserterClocksOf: (clocks: BuildRun["inserter_clocks"]) => unknown): Record<CorpusField, unknown> {
    return {
        stability_check: run.stability_check,
        state_repeat: run.state_repeat,
        disturbance_trial: run.disturbance_trial,
        ticks_simulated: run.ticks_simulated,
        "recorded_duration.ticks": run.recorded_duration?.ticks,
        clock_tick_at_start: run.clock_tick_at_start,
        every_clock_runs_through: run.every_clock_runs_through,
        total_expected_output: run.total_expected_output,
        used_terminal_swing_count: run.used_terminal_swing_count,
        pickups_from_the_take: run.pickups_from_the_take,
        inserter_clocks: run.inserter_clocks === undefined ? undefined : inserterClocksOf(run.inserter_clocks),
        output_dropped_at_first_tick: run.output_dropped_at_first_tick,
    };
}

// ---- the codec ----

const MARKERS = new Set(["~", "~map", "~set", "~fn", "~live"]);
const MAX_DEPTH = 64;
const NUMBER_MARKS = new Map<string, number | undefined>([["u", undefined], ["-0", -0], ["NaN", NaN], ["+Inf", Infinity], ["-Inf", -Infinity]]);

/**
 * Writes a value in the corpus codec, piece by piece, to `emit`. Returns the paths of what it wrote as live (no plain data,
 * or nested deeper than 64): empty where the value can be made again from the text.
 */
export function writeCorpus(value: unknown, emit: (text: string) => void): string[] {
    const live: string[] = [];
    write(value, emit, "$", live, 0);
    return live;
}

/** A value as corpus text, and the paths of what it wrote as live */
export function encodeCorpus(value: unknown): { text: string; live: string[] } {
    const plain = plainText(value, 0);
    if (plain !== undefined) return { text: plain, live: [] };
    const out: string[] = [];
    const live = writeCorpus(value, text => out.push(text));
    return { text: out.join(""), live };
}

/**
 * The corpus text of a value that has no live member, the same as `write` gives; undefined where it has one. Most requests have
 * none, and naming the path of every member, as `write` does for the live ones, costs more than writing the text.
 */
function plainText(value: unknown, level: number): string | undefined {
    switch (typeof value) {
        case "string": return JSON.stringify(value);
        case "number":
            if (Number.isFinite(value) && !Object.is(value, -0)) return String(value);
            return `{"~":"${Object.is(value, -0) ? "-0" : Number.isNaN(value) ? "NaN" : value > 0 ? "+Inf" : "-Inf"}"}`;
        case "boolean": return value ? "true" : "false";
        case "undefined": return '{"~":"u"}';
        case "function": return '{"~fn":"function"}';
        case "object": break;
        default: return undefined;
    }
    if (value === null) return "null";
    if (level >= MAX_DEPTH) return undefined;
    const listed = Array.isArray(value);
    if (listed || value instanceof Map || value instanceof Set) {
        let text = listed ? "[" : value instanceof Map ? '{"~map":[' : '{"~set":[';
        let first = true;
        for (const entry of value) {
            const part = plainText(entry, level + 1);
            if (part === undefined) return undefined;
            text += first ? part : "," + part;
            first = false;
        }
        return text + (listed ? "]" : "]}");
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return undefined;
    const members = Object.keys(value);
    if (members.length === 1 && MARKERS.has(members[0])) return undefined;
    let text = "{";
    for (let index = 0; index < members.length; index++) {
        const part = plainText((value as Record<string, unknown>)[members[index]], level + 1);
        if (part === undefined) return undefined;
        text += (index > 0 ? "," : "") + JSON.stringify(members[index]) + ":" + part;
    }
    return text + "}";
}

function write(value: unknown, emit: (text: string) => void, at: string, live: string[], level: number): void {
    switch (typeof value) {
        case "undefined": emit('{"~":"u"}'); return;
        case "boolean": emit(value ? "true" : "false"); return;
        case "string": emit(JSON.stringify(value)); return;
        case "number":
            if (Object.is(value, -0)) emit('{"~":"-0"}');
            else if (Number.isNaN(value)) emit('{"~":"NaN"}');
            else if (value === Infinity) emit('{"~":"+Inf"}');
            else if (value === -Infinity) emit('{"~":"-Inf"}');
            else emit(JSON.stringify(value));
            return;
        case "function": emit('{"~fn":"function"}'); return;
        case "object": break;
        default: liveAt(`<${typeof value}>`, emit, at, live); return;
    }
    if (value === null) { emit("null"); return; }
    if (level >= MAX_DEPTH) { liveAt("<deep>", emit, at, live); return; }
    if (Array.isArray(value)) {
        emit("[");
        for (let index = 0; index < value.length; index++) {
            if (index > 0) emit(",");
            write(value[index], emit, `${at}[${index}]`, live, level + 1);
        }
        emit("]");
        return;
    }
    if (value instanceof Map || value instanceof Set) {
        emit(value instanceof Map ? '{"~map":[' : '{"~set":[');
        let index = 0;
        for (const entry of value instanceof Map ? value.entries() : value.values()) {
            if (index > 0) emit(",");
            write(entry, emit, `${at}<${index}>`, live, level + 1);
            index++;
        }
        emit("]}");
        return;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        liveAt(prototype?.constructor?.name ?? "<object>", emit, at, live);
        return;
    }
    const members = Object.keys(value);
    if (members.length === 1 && MARKERS.has(members[0])) {
        liveAt("<marker-like object>", emit, at, live);
        return;
    }
    emit("{");
    members.forEach((member, index) => {
        if (index > 0) emit(",");
        emit(JSON.stringify(member));
        emit(":");
        write((value as Record<string, unknown>)[member], emit, `${at}.${member}`, live, level + 1);
    });
    emit("}");
}

function liveAt(name: string, emit: (text: string) => void, at: string, live: string[]): void {
    live.push(at);
    emit(`{"~live":${JSON.stringify(name)}}`);
}

/** A value in the corpus codec cannot be made again: it holds a live marker */
export class LiveMemberError extends Error {
    constructor(readonly what: string) {
        super(`The corpus text holds a live member (${what})`);
    }
}

/** The function a `~fn` marker decodes to: it does nothing */
const doesNothing = (): void => { };

/** The value of a corpus text, made new each time it is read. Throws LiveMemberError on a live marker */
export function decodeCorpus(text: string): unknown {
    return decodeCorpusValue(JSON.parse(text));
}

/**
 * Whether two decoded values of the codec are the same value: numbers by Object.is (the double's bits, -0 apart from 0),
 * strings, booleans, null and undefined by ===, arrays, Maps and Sets in their order, a plain object's members by key in
 * any order (a member holding undefined is not an absent one), a function as any function
 */
export function sameCodecValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (typeof a === "function" && typeof b === "function") return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((item, index) => sameCodecValue(item, b[index]));
    }
    if (a instanceof Map || b instanceof Map || a instanceof Set || b instanceof Set) {
        if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
        return sameCodecValue([...(a as Map<unknown, unknown> | Set<unknown>).entries()], [...(b as Map<unknown, unknown> | Set<unknown>).entries()]);
    }
    const xs = Object.keys(a), ys = Object.keys(b);
    return xs.length === ys.length && xs.every(key => Object.prototype.hasOwnProperty.call(b, key)
        && sameCodecValue((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

/**
 * As `decodeCorpus`, of a value that is parsed already. The value itself stays as it is: a part that holds a marker is made
 * new, and a part that holds none is given back itself, not a copy. So every caller that reads one value shares its objects
 * and lists: only read them, never write to them. A caller that has to change something copies it first.
 */
export function decodeCorpusValue(value: unknown): unknown {
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) {
        let made: unknown[] | undefined;
        for (let index = 0; index < value.length; index++) {
            const entry = value[index];
            if (entry === null || typeof entry !== "object") continue;
            const read = decodeCorpusValue(entry);
            if (read !== entry) (made ??= value.slice())[index] = read;
        }
        return made ?? value;
    }
    const object = value as Record<string, unknown>;
    const members = Object.keys(object);
    if (members.length === 1 && MARKERS.has(members[0])) {
        const [marker] = members;
        const entry = object[marker];
        if (marker === "~" && typeof entry === "string" && NUMBER_MARKS.has(entry)) return NUMBER_MARKS.get(entry);
        if (marker === "~map" && Array.isArray(entry)) return new Map(entry.map(pair => decodeCorpusValue(pair) as [unknown, unknown]));
        if (marker === "~set" && Array.isArray(entry)) return new Set(entry.map(decodeCorpusValue));
        if (marker === "~fn") return doesNothing;
        if (marker === "~live") throw new LiveMemberError(String(entry));
        throw new Error(`An unknown corpus marker: ${JSON.stringify(object)}`);
    }
    let made: Record<string, unknown> | undefined;
    for (const member of members) {
        const entry = object[member];
        if (entry === null || typeof entry !== "object") continue;
        const read = decodeCorpusValue(entry);
        // assigned over the copy: a member set to undefined stays a member, in its place
        if (read !== entry) (made ??= { ...object })[member] = read;
    }
    return made ?? object;
}
