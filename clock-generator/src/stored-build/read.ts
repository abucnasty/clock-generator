/**
 * The reader of a build that is saved as records. It gives the entities back to the import of a pasted blueprint as that
 * blueprint had them, so all rules, defaults and refusals are those of the import (docs/maintainer/entity-records.md).
 */
import { writtenBlueprint } from "../blueprint-io/blueprint";
import { entityOfRecord } from "../blueprint-io/entity";
import { readBuild, type StoredBuild, type TypeOf } from "../build/build";
import type { FactorioData } from "../data/factorio-data-types";
import { recordKindOf } from "../entities/record/all";
import { byNumber, own } from "../import/assemble-data";
import { decodeBlueprintJson } from "../import/decode";
import { CIRCUIT_FLAGS, withCircuitSet } from "../layout-build/circuits";
import { readDecoded, type LayoutBuildOutcome } from "../layout-build/read";
import { hasUnusedFilters, statementsOf } from "./statements";

export const typesIn = (data: FactorioData): TypeOf => prototype => own(data.entity_footprint, prototype)?.type;

function readRecords({ setpoint, research, section, advanced, tiles, wires, stock_connections, schedules, blueprint_version, blueprint_rest, entities: records }: StoredBuild, data: FactorioData): LayoutBuildOutcome {
    const decoded = decodeBlueprintJson(writtenBlueprint({ tiles, wires, stock_connections, schedules, blueprint_version, blueprint_rest }, records.map(record => entityOfRecord(recordKindOf(record.kind), record))));
    if (decoded.kind === "problem") {
        return decoded.problem === "not-a-blueprint" ? { kind: "refused", reason: "The build has a value that the game does not write.", path: "entities" } : decoded;
    }
    const circuit_set = Object.fromEntries(records.flatMap(record => {
        const set = "circuit_set" in record ? record.circuit_set ?? {} : {};
        return [[record.entity_number, CIRCUIT_FLAGS.filter(flag => flag in set)]];
    }));
    const { setpoint_swing_count, ...settings } = advanced ?? {};
    const read = readDecoded({ ...decoded, entities: withCircuitSet(decoded.entities, circuit_set) }, {
        setpoint, research, section, ...statementsOf(records),
        ...(advanced !== undefined && { advanced: { ...settings, ...(setpoint_swing_count !== undefined && { terminal_swing_count: setpoint_swing_count }) } }),
    }, data);
    const unused = records.filter(hasUnusedFilters).map(({ entity_number }) => ({ entity_number, field: "filters" as const }));
    return read.kind !== "read" || unused.length === 0 ? read : { ...read, unused: [...read.unused, ...unused].sort((a, b) => byNumber(a.entity_number, b.entity_number)) };
}

/** The rows, questions and configuration of a build of records, or why there are none. It takes any value and never throws. */
export function readStoredBuild(value: unknown, data: FactorioData): LayoutBuildOutcome {
    try {
        const read = readBuild(value, typesIn(data));
        if (read.kind === "refused") return read;
        const outcome = readRecords(read.build, data);
        const given = (value as { entities: readonly { kind: unknown }[] }).entities;
        const lifted = read.build.entities.filter(({ kind }, index) => kind !== given[index].kind);
        return outcome.kind !== "read" || lifted.length === 0 ? outcome : { ...outcome, lifted };
    } catch {
        // data nested deeper than the checks can follow
        return { kind: "refused", reason: "The build cannot be read." };
    }
}
