/** Where a build comes from: a pasted blueprint, or records. Both give their entities in one form, and from there on all is the same. */
import { writtenHead } from "../blueprint-io/blueprint";
import { entityOfRecord } from "../blueprint-io/entity";
import type { StoredBuild } from "../build/build";
import type { FactorioData } from "../data/factorio-data-types";
import { recordKindOf } from "../entities/record/all";
import { byNumber, own } from "../import/assemble-data";
import type { BuildSource } from "../import/assemble";
import { readEntity, readVersionAndTiles, type DecodedBlueprint, type DecodeOutcome } from "../import/decode";
import { circuitsOfPaste, circuitsOfRecord, toEntity } from "./to-entity";

const typeOf = (prototype: string, data: FactorioData): string | undefined => own(data.entity_footprint, prototype)?.type;

/** A paste has all of its entities, also combinators and a second one with the same number: the user gets a note on them */
export const sourceOfPaste = ({ version, tiles, circuit_wires, entities }: DecodedBlueprint, data: FactorioData): BuildSource =>
    ({ version, tiles, circuit_wires, entities: entities.map(read => toEntity(read, circuitsOfPaste(read), typeOf(read.name, data))) });

/** A build of records. Each value has the defaults and the refusals of a paste, since a record keeps the keys of the game as they are. */
export function sourceOfBuild({ entities: records, tiles, blueprint_version, blueprint_rest }: StoredBuild, data: FactorioData): BuildSource | Extract<DecodeOutcome, { kind: "problem" }> {
    try {
        const head = readVersionAndTiles(writtenHead({ tiles, blueprint_version, blueprint_rest }));
        if ("problem" in head) return head;
        if (records.length === 0) return { kind: "problem", problem: "no-entities" };
        const entities = [...records].sort((a, b) => byNumber(a.entity_number, b.entity_number))
            .map(record => toEntity(readEntity(entityOfRecord(recordKindOf(record.kind), record)), circuitsOfRecord(record), typeOf(record.prototype, data)));
        return { ...head, entities };
    } catch {
        // a wrong value in the rest of a record or of the head
        return { kind: "problem", problem: "not-a-blueprint" };
    }
}
