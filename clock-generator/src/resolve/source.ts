/** Where a build comes from: a pasted blueprint, or records. Both give their entities in one form, and from there on all is the same. */
import { writtenBlueprint } from "../blueprint-io/blueprint";
import { entityOfRecord } from "../blueprint-io/entity";
import type { StoredBuild } from "../build/build";
import type { FactorioData } from "../data/factorio-data-types";
import { recordKindOf } from "../entities/record/all";
import { own } from "../import/assemble-data";
import type { BuildSource } from "../import/assemble";
import type { BlueprintEntityRead } from "../import/blueprint-entities";
import { decodeParts, type DecodedBlueprint, type DecodeOutcome } from "../import/decode";
import { circuitsOfPaste, circuitsOfRecord, toEntity, type Circuits } from "./to-entity";

function sourceOf({ version, tiles, circuit_wires, entities }: DecodedBlueprint, circuitsOf: (read: BlueprintEntityRead) => Circuits | undefined, data: FactorioData): BuildSource {
    return { version, ...(tiles && { tiles }), ...(circuit_wires && { circuit_wires }),
        entities: entities.map(read => toEntity(read, circuitsOf(read), own(data.entity_footprint, read.name)?.type)) };
}

/** A paste has all of its entities, also combinators and a second one with the same number: the user gets a note on them */
export const sourceOfPaste = (decoded: DecodedBlueprint, data: FactorioData): BuildSource => sourceOf(decoded, circuitsOfPaste, data);

/** A build of records. The decoder of a paste reads the settings of each, so the defaults and the refusals are those of a paste. */
export function sourceOfBuild({ entities: records, tiles, blueprint_version, blueprint_rest }: StoredBuild, data: FactorioData): BuildSource | Extract<DecodeOutcome, { kind: "problem" }> {
    const { version, tiles: all_tiles, entities } = writtenBlueprint({ tiles, blueprint_version, blueprint_rest }, records.map(record => entityOfRecord(recordKindOf(record.kind), record)));
    const decoded = decodeParts({ version, tiles: all_tiles, entities });
    if (decoded.kind === "problem") return decoded;
    const circuits_of = new Map(records.map(record => [record.entity_number, circuitsOfRecord(record)]));
    return sourceOf(decoded, ({ entity_number }) => circuits_of.get(entity_number), data);
}
