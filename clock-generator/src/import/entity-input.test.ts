// The steps of the import take an entity by its kind, or as the decoder read it. The user gets the same rows from both.
import { describe, expect, it } from "vitest";
import { sampleBlueprints } from "../../tests/import/entity-records";
import { arm, at, belts, blueprintOf, DATA, encode, importOf, RESEARCH, type Raw } from "../../tests/import/layout-builds";
import { flowsDataOf, geometryDataOf, idsDataOf, speedDataOf, worldDataOf } from "./assemble-data";
import type { BlueprintEntityRead } from "./blueprint-entities";
import { buildEntityOf, type EntityInput } from "./build-entity";
import { decodeBlueprintJson } from "./decode";
import { drillBeltsOf } from "./drill-belts";
import { flowsOf } from "./flows";
import { resolveInserterFilters } from "./flows-helpers";
import { geometryOf } from "./geometry";
import { idsOf } from "./ids";
import { siloBlockersOf } from "./silo-blockers";
import { singleItemFeedersOf } from "./single-item-lanes";
import { speedsOf } from "./speeds";
import { splitterFeedsOf } from "./splitter-feeds";
import { throttlesOf } from "./throttles";
import { admitWorldEntities, worldOf } from "./world";

/** What each step gives for `entities`. The steps that take only read entities so far get `reads`. */
function stepsOf(entities: readonly EntityInput[], reads: readonly BlueprintEntityRead[], build: ReturnType<typeof importOf>) {
    const flows_data = flowsDataOf(DATA);
    const { entities: admitted, duplicates, invalid } = admitWorldEntities(entities);
    const world = worldOf(admitted, worldDataOf(DATA)), entity_of = new Map(admitted.map(entity => [entity.entity_number, entity]));
    const geometry = geometryOf(world, admitted, geometryDataOf(DATA)), filters = resolveInserterFilters(admitted);
    const singleItemFeeders = singleItemFeedersOf(world, geometry, entity_of, DATA);
    const drill_belts = drillBeltsOf({ world, geometry, entity_of, speeds: speedsOf(reads, world, speedDataOf(DATA)), singleItemFeeders, inputs: { research: RESEARCH }, data: DATA });
    const flows = flowsOf(world, geometry, admitted, { answers: {}, drill_belts }, flows_data);
    const ids = idsOf(world, reads, geometry, flows, idsDataOf(DATA));
    const { entity: _entity, piece: _piece, entityAt: _at, lineAfter: _after, inputsOf: _inputs, laneOfDrop: _lane, ...placed } = world;
    return {
        duplicates, invalid, placed, geometry, filters, drill_belts, flows,
        feeders: geometry.lines.map(({ first }) => [singleItemFeeders(first, 1), singleItemFeeders(first, 2)]),
        throttles: throttlesOf(world, geometry, admitted, () => [1, 2]),
        splitter_feeds: splitterFeedsOf(world, geometry, flows.drop_hands, ids.belts, ids.inserters, entity_of),
        silo_blockers: siloBlockersOf(build, ids.chests, entity_of, DATA, flows_data),
    };
}

describe("the steps of the import", () => {
    it.each(sampleBlueprints().map(({ file, blueprint }) => [file, blueprint] as const))("give the same for the entities of %s by their kind", (_, blueprint) => {
        const decoded = decodeBlueprintJson(blueprint);
        if (decoded.kind === "problem") throw new Error(decoded.problem);
        const build = importOf(encode(blueprint)), reads = decoded.entities;
        const by_kind = reads.map(read => buildEntityOf(read, DATA.entity_footprint[read.name]?.type));
        expect(stepsOf(by_kind, reads, build)).toStrictEqual(stepsOf(reads, reads, build));
    });
});

it("says that the copies are not alike where two tanks have different logistic requests", () => {
    const requests = (quality: string): Raw => ({ request_filters: { sections: [{ index: 1, filters: [{ index: 1, name: "iron-plate", quality, comparator: "=", count: 5 }] }] } });
    const notesWith = (first: Raw, second: Raw) => importOf(encode(blueprintOf([
        ...belts(1, 20, 0.5, 0.5), arm(31, 3.5, 1.5), at(32, "tank", 3.5, 3.5, first), arm(41, 13.5, 1.5), at(42, "tank", 13.5, 3.5, second),
    ]))).notes.map(({ code }) => code);
    expect(notesWith(requests("rare"), requests("rare"))).not.toContain("unread:copy-offset");
    expect(notesWith(requests("rare"), requests("normal"))).toContain("unread:copy-offset");
    expect(notesWith(requests("rare"), {})).toContain("unread:copy-offset");
});
