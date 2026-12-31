/** What the tests of the entity records share: the entities of a kind in the sample blueprints, and one entity read, stored as text and written again */
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { decodeBlueprintFileBrowser } from "../../src/blueprints/serde-browser";
import { entityOfRecord, recordOfEntity, type RecordRead } from "../../src/blueprint-io/entity";
import { readRecord } from "../../src/build/read-record";
import type { CommonRecord } from "../../src/entities/record/common";
import type { RecordKind } from "../../src/entities/record/kind";
import { kindOf } from "../../src/entities/record/kinds";
import { isCircuitWire } from "../../src/import/decode";
import { at, DATA, type RawEntity } from "./layout-builds";

export const SAMPLES = path.resolve(__dirname, "../../resources/config-samples");

export interface SampleEntity { file: string; raw: RawEntity; wired: boolean }

export interface SampleBlueprint { file: string; blueprint: { entities: RawEntity[]; wires?: number[][]; [key: string]: unknown } }

let blueprints: SampleBlueprint[] | undefined;
/** Every sample blueprint */
export const sampleBlueprints = (): SampleBlueprint[] => blueprints ??= (fs.readdirSync(SAMPLES, { recursive: true }) as string[])
    .filter(file => /\.(scaffold|blueprint)$/.test(file)).sort()
    .map(file => ({ file, ...decodeBlueprintFileBrowser(fs.readFileSync(path.join(SAMPLES, file), "utf8").trim()) as unknown as Pick<SampleBlueprint, "blueprint"> }));

let samples: SampleEntity[] | undefined;
/** Every entity of every sample blueprint */
export const sampleEntities = (): SampleEntity[] => samples ??= sampleBlueprints().flatMap(({ file, blueprint: { entities, wires = [] } }) => {
    const wired = new Set(wires.filter(isCircuitWire).flatMap(([from, , to]) => [from, to]));
    return entities.map(raw => ({ file, raw, wired: wired.has(raw.entity_number) }));
});

/** The type in the game data of what an entity is, if it is there */
export const typeOf = ({ name }: RawEntity): string | undefined => DATA.entity_footprint[name]?.type;

/** The entities of the samples that are of this kind */
export const samplesOf = ({ kind }: RecordKind): SampleEntity[] => sampleEntities().filter(({ raw }) => kindOf(raw.name, typeOf(raw)) === kind);

/** The record of an entity. It throws where the entity has none. */
export function readEntity<Record extends CommonRecord>(kind: RecordKind<Record>, raw: unknown, wired = false): RecordRead<Record> {
    const read = recordOfEntity(kind, raw, { wired });
    if (read.kind === "refused") throw new Error(read.reason);
    return read;
}

/** The entity that a blueprint gets back after its record was saved as text and opened. It throws where the reader refuses the record. */
export function throughRecord<Record extends CommonRecord>(kind: RecordKind<Record>, raw: unknown, wired = false): unknown {
    const opened = readRecord(kind, JSON.parse(JSON.stringify(readEntity(kind, raw, wired).record)));
    if (opened.kind === "refused") throw new Error(opened.reason);
    return entityOfRecord(kind, opened.record);
}

/** An entity without what a record may change: circuits, and the order and grouping of requests */
export function comparable({ control_behavior: _circuit, items, ...entity }: Record<string, unknown>): unknown {
    if (!Array.isArray(items)) return { ...entity, ...(items !== undefined && { items }) };
    const requests = items.flatMap(({ id, items: places, ...more }) => (places?.in_inventory ?? [null]).map((place: object | null) =>
        JSON.stringify([id, more, { ...places, in_inventory: undefined }, place], (_key, value) =>
            typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value)));
    return { ...entity, items: requests.sort() };
}

/** Expects each of these sample entities back from its record as its blueprint had it, with no wrong value */
export function expectThroughRecord<Record extends CommonRecord>(kind: RecordKind<Record>, entities: readonly SampleEntity[]): void {
    for (const { file, raw, wired } of entities) {
        expect(readEntity(kind, raw, wired).wrong, file).toEqual([]);
        expect(comparable(throughRecord(kind, raw, wired) as typeof raw), file).toEqual(comparable(raw));
    }
}

/** A stored entity with only what each record needs, and `more` */
export const storedOf = ({ kind }: RecordKind, prototype: string, more: object = {}) => ({ entity_number: 5, kind, prototype, position: { x: 0.5, y: 0.5 }, ...more });

/** Expects that a blueprint can have each of these values, that its record has them under the same keys, and that nothing is added */
export function expectOwned<Record extends CommonRecord>(kind: RecordKind<Record>, name: string, values: readonly object[]): void {
    for (const more of [{}, ...values]) {
        const raw = at(5, name, 0.5, 0.5, { ...more });
        expect(readEntity(kind, raw), JSON.stringify(more)).toStrictEqual({ kind: "record", wrong: [], record: storedOf(kind, name, more) });
        expect(throughRecord(kind, raw)).toStrictEqual(raw);
    }
}

/** Expects that each of these keys of a blueprint is wrong, and that it comes back all the same */
export function expectWrong<Record extends CommonRecord>(kind: RecordKind<Record>, name: string, values: readonly object[]): void {
    for (const more of values) {
        const raw = at(5, name, 0.5, 0.5, { ...more });
        const { record, wrong } = readEntity(kind, raw);
        expect(record, JSON.stringify(more)).toStrictEqual(storedOf(kind, name, { blueprint_rest: more }));
        expect(wrong).toEqual(Object.entries(more).map(([key, value]) => ({ path: [key], value })));
        expect(throughRecord(kind, raw)).toStrictEqual(raw);
    }
}

/** Expects that a saved build can have each of these fields, and that opening it changes nothing */
export function expectStored<Record extends CommonRecord>(kind: RecordKind<Record>, prototype: string, values: readonly object[]): void {
    for (const more of values) expect(readRecord(kind, storedOf(kind, prototype, more))).toStrictEqual({ kind: "record", record: storedOf(kind, prototype, more) });
}

/** The path at which a saved build with these fields is refused, and in which words: `wrong`, `unknown`, `missing` or `misplaced` */
export function refusedAt<Record extends CommonRecord>(kind: RecordKind<Record>, prototype: string, more: object): string {
    const read = readRecord(kind, storedOf(kind, prototype, more));
    if (read.kind !== "refused") return "opened";
    const words = { "has a wrong value": "wrong", "does not know": "unknown", "does not have the field": "missing", "is in the wrong place": "misplaced" };
    return `${Object.entries(words).find(([text]) => read.reason.includes(text))?.[1] ?? read.reason} ${read.path}`;
}
