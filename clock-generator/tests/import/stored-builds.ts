/** What the tests of a build saved as records share: the paste, saved and opened again, against the paste alone */
import { expect } from "vitest";
import { readBuild } from "../../src/build/build";
import type { ImportBuild, ImportInputs } from "../../src/import";
import type { PasteChoices } from "../../src/layout-build/of-paste";
import type { LayoutBuildRead } from "../../src/layout-build/read";
import { storedBuildOfPaste } from "../../src/stored-build/of-paste";
import { readStoredBuild, typesIn } from "../../src/stored-build/read";
import { DATA, encode, importOf, RESEARCH, saved, type Blueprint } from "./layout-builds";

interface GoneNote { code: string; entity_number: number }

/** The JSON of a paste that is saved as records */
export function storedJson(text: string, inputs: ImportInputs, build: ImportBuild, choices: Partial<PasteChoices> = {}): Record<string, unknown> {
    const stored = storedBuildOfPaste(text, inputs, build, DATA, { items_per_second: 10, ...choices });
    if ("kind" in stored) throw new Error(stored.problem);
    return JSON.parse(JSON.stringify(stored));
}

export function readJson(json: unknown): LayoutBuildRead {
    const read = readStoredBuild(json, DATA);
    if (read.kind !== "read") throw new Error(JSON.stringify(read));
    return read;
}

const COMBINATOR = /-combinator$/;
const isCircuitWire = ([, from, , to]: number[]): boolean => from <= 4 || to <= 4;

/**
 * What the import gives for a paste, without what a build of records cannot give, since it is saved without its circuits: the
 * combinators, and that they and the circuit wires were removed. Each must be there once, so that nothing else can hide here.
 * `gone` are the other notes that this paste has and its build has not.
 */
function withoutCircuits(paste: ImportBuild, { entities, wires = [] }: Blueprint, gone: readonly GoneNote[]): ImportBuild {
    const combinators = entities.filter(({ name }) => COMBINATOR.test(name));
    const numbers = new Set(combinators.map(({ entity_number }) => entity_number));
    const left_out = [
        ...(combinators.length > 0 || wires.some(isCircuitWire) ? [{ code: "circuit:removed", entity_number: 0 }] : []),
        ...combinators.map(({ entity_number }) => ({ code: "world:unknown-name", entity_number })), ...gone,
    ];
    const notes = [...paste.notes];
    for (const { code, entity_number } of left_out) {
        const at = notes.findIndex(note => note.code === code && note.entity_number === entity_number);
        expect(at, `the paste has the note ${code} for entity ${entity_number}`).toBeGreaterThanOrEqual(0);
        notes.splice(at, 1);
    }
    const kept = <Entity extends { entity_number: number }>(rows: readonly Entity[]): Entity[] => rows.filter(({ entity_number }) => !numbers.has(entity_number));
    expect(paste.entities.length - kept(paste.entities).length).toBe(numbers.size);
    expect(paste.ignored.filter(({ name }) => COMBINATOR.test(name)).reduce((sum, { count }) => sum + count, 0)).toBe(numbers.size);
    return { ...paste, notes, entities: kept(paste.entities), ignored: paste.ignored.filter(({ name }) => !COMBINATOR.test(name)),
        whole: paste.whole && { ...paste.whole, entities: kept(paste.whole.entities) } };
}

/**
 * Expects from the build of records all that the import gives for the paste, in the same order and with nothing more. The
 * expected side is the import of the text. Its rows get the numbers of a saved build, which come from the text too.
 * `change` says where the two differ in another way than by a note.
 */
export function expectPasteAgain(blueprint: Blueprint, change: Partial<ImportInputs> = {}, { gone = [], differs }: { gone?: readonly GoneNote[]; differs?: (paste: ImportBuild) => void } = {}): ImportBuild {
    const text = encode(blueprint), inputs = { research: RESEARCH, answers: {}, ...change };
    const build = importOf(text, inputs);
    const paste = importOf(text, { ...inputs, numbers: saved(text, inputs, build).numbers as ImportInputs["numbers"] });
    differs?.(paste);
    const json = storedJson(text, inputs, build), read = readJson(json);
    expect({ ...read.build, questions: read.questions }).toStrictEqual(withoutCircuits(paste, blueprint, gone));
    expect(read.stated.filter(e => e.state === "unused" && e.field !== "override_stack_size")).toEqual([]);
    // the file that is read is written again as it was
    const opened = readBuild(json, typesIn(DATA));
    expect(opened.kind === "build" && opened.build).toStrictEqual(json);
    return build;
}
