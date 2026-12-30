/** What the tests of the entity records share: the entities of a kind in the sample blueprints, and one entity read, stored as text and written again */
import fs from "node:fs";
import path from "node:path";
import { decodeBlueprintFileBrowser } from "../../src/blueprints/serde-browser";
import { entityOfRecord, recordOfEntity, type RecordRead } from "../../src/blueprint-io/entity";
import { readRecord } from "../../src/build/read-record";
import type { CommonRecord } from "../../src/entities/record/common";
import type { RecordKind } from "../../src/entities/record/kind";
import { isCircuitWire } from "../../src/import/decode";
import { DATA, type RawEntity } from "./layout-builds";

const SAMPLES = path.resolve(__dirname, "../../resources/config-samples");

export interface SampleEntity { file: string; raw: RawEntity; wired: boolean }

let samples: SampleEntity[] | undefined;
/** Every entity of every sample blueprint */
function sampleEntities(): SampleEntity[] {
    samples ??= (fs.readdirSync(SAMPLES, { recursive: true }) as string[]).filter(file => /\.(scaffold|blueprint)$/.test(file)).sort().flatMap(file => {
        const { blueprint } = decodeBlueprintFileBrowser(fs.readFileSync(path.join(SAMPLES, file), "utf8").trim()) as unknown as { blueprint: { entities: RawEntity[]; wires?: number[][] } };
        const wired = new Set((blueprint.wires ?? []).filter(isCircuitWire).flatMap(([from, , to]) => [from, to]));
        return blueprint.entities.map(raw => ({ file, raw, wired: wired.has(raw.entity_number) }));
    });
    return samples;
}

/** The entities of the samples that are of this kind */
export const samplesOf = ({ types, names }: RecordKind): SampleEntity[] =>
    sampleEntities().filter(({ raw: { name } }) => names.includes(name) || types.includes(DATA.entity_footprint[name]?.type));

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

/** An entity without what a record may change: circuits, a stated quality "normal" of a request, a stated count of 1, and the order and grouping of requests */
export function comparable({ control_behavior: _circuit, items, ...entity }: Record<string, unknown>): unknown {
    if (!Array.isArray(items)) return { ...entity, ...(items !== undefined && { items }) };
    const requests = items.flatMap(({ id, items: places, ...more }) => (places?.in_inventory ?? [null]).map((place: object | null) =>
        JSON.stringify([id.name, id.quality ?? "normal", { ...id, name: undefined, quality: undefined }, more, { ...places, in_inventory: undefined }, place && { count: 1, ...place }], (_key, value) =>
            typeof value === "object" && value !== null && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1)) : value)));
    return { ...entity, items: requests.sort() };
}
