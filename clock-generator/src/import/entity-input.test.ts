// The steps of the import take an entity by its kind, or as the decoder read it. The user gets the same rows from both.
import { describe, expect, it } from "vitest";
import { sampleBlueprints } from "../../tests/import/entity-records";
import { arm, at, belts, blueprintOf, DATA, encode, importOf, RESEARCH, type Raw } from "../../tests/import/layout-builds";
import { assembleWhole } from "./assemble";
import { flowsDataOf, geometryDataOf, idsDataOf, labsRefused, notClockedOf, speedDataOf, worldDataOf } from "./assemble-data";
import { buildEntityOf, type EntityInput } from "./build-entity";
import { decodeBlueprint, decodeBlueprintJson, type DecodedBlueprint } from "./decode";
import { drillBeltsOf } from "./drill-belts";
import { flowsOf } from "./flows";
import { resolveInserterFilters } from "./flows-helpers";
import { fluidTopologyOf } from "./fluid-topology";
import { geometryOf } from "./geometry";
import { idsOf } from "./ids";
import { cutLaneRoles, suppliedCutLanes } from "./parts";
import { siloBlockersOf } from "./silo-blockers";
import { singleItemFeedersOf } from "./single-item-lanes";
import { speedsOf } from "./speeds";
import { splitterFeedsOf } from "./splitter-feeds";
import { throttlesOf } from "./throttles";
import { withSlotsBehindRedBarBlocked } from "./wagon-red-bar";
import { admitWorldEntities, worldOf } from "./world";

/** What each step gives for `entities`, whether read from a blueprint or projected by kind. */
function stepsOf(entities: readonly EntityInput[], decoded: DecodedBlueprint, build: ReturnType<typeof importOf>) {
    const flows_data = flowsDataOf(DATA);
    const { entities: admitted, duplicates, invalid } = admitWorldEntities(entities);
    const world = worldOf(admitted, worldDataOf(DATA)), entity_of = new Map(admitted.map(entity => [entity.entity_number, entity]));
    const geometry = geometryOf(world, admitted, geometryDataOf(DATA)), filters = resolveInserterFilters(admitted);
    const speeds = speedsOf(admitted, world, speedDataOf(DATA));
    const singleItemFeeders = singleItemFeedersOf(world, geometry, entity_of, DATA);
    const drill_belts = drillBeltsOf({ world, geometry, entity_of, speeds, singleItemFeeders, inputs: { research: RESEARCH }, data: DATA });
    const flows = flowsOf(world, geometry, admitted, { answers: {}, drill_belts }, flows_data);
    const ids = idsOf(world, admitted, geometry, flows, idsDataOf(DATA));
    const inserters = new Set(ids.inserters.map(({ entity_number }) => entity_number));
    const whole = assembleWhole({ ...decoded, entities }, { research: RESEARCH, answers: {} }, DATA);
    const { entity: _entity, piece: _piece, entityAt: _at, lineAfter: _after, inputsOf: _inputs, laneOfDrop: _lane, ...placed } = world;
    return {
        duplicates, invalid, placed, geometry, filters, speeds, drill_belts, flows, ids,
        not_clocked: notClockedOf(world, admitted, flows, ids),
        labs_refused: labsRefused(world, admitted, DATA),
        fluid_topology: fluidTopologyOf({ world, entities: admitted, machines: [], version: decoded.version, tiles: decoded.tiles, data: DATA }),
        cut_roles: cutLaneRoles(geometry, flows, admitted, DATA, inserters, filters),
        cut_supplied: suppliedCutLanes(geometry, flows, admitted, DATA, inserters, filters),
        feeders: geometry.lines.map(({ first }) => [singleItemFeeders(first, 1), singleItemFeeders(first, 2)]),
        throttles: throttlesOf(world, geometry, admitted, () => [1, 2]),
        splitter_feeds: splitterFeedsOf(world, geometry, flows.drop_hands, ids.belts, ids.inserters, entity_of),
        silo_blockers: siloBlockersOf(build, ids.chests, entity_of, DATA, flows_data),
        whole: "kind" in whole ? whole : whole.build,
    };
}

describe("the steps of the import", () => {
    it.each(sampleBlueprints().map(({ file, blueprint }) => [file, blueprint] as const))("give the same for the entities of %s by their kind", (_, blueprint) => {
        const decoded = decodeBlueprintJson(blueprint);
        if (decoded.kind === "problem") throw new Error(decoded.problem);
        const build = importOf(encode(blueprint)), reads = decoded.entities;
        const by_kind = reads.map(read => buildEntityOf(read, DATA.entity_footprint[read.name]?.type));
        expect(stepsOf(by_kind, decoded, build)).toStrictEqual(stepsOf(reads, decoded, build));
    });
});

it("gives the same build for a chosen circuit recipe, extra circuit flags, a combinator and a wagon red bar", () => {
    const raw = blueprintOf([
        at(1, "assembling-machine-3", 1.5, 1.5, { control_behavior: { set_recipe: true, circuit_set_filters: true } }),
        at(2, "decider-combinator", 5.5, 1.5),
        at(3, "cargo-wagon", 10, 1.5, { orientation: 0, inventory: { bar: 2, filters: [{ index: 1, name: "iron-plate", quality: "normal", comparator: "=" }] } }),
    ]);
    const decoded = decodeBlueprint(encode({ ...raw, wires: [[1, 1, 2, 1]] }));
    if (decoded.kind === "problem") throw new Error(decoded.problem);
    const by_kind = decoded.entities.map(read => buildEntityOf(read, DATA.entity_footprint[read.name]?.type));
    const inputs = { research: RESEARCH, answers: {}, circuit_recipes: { 1: { name: "iron-gear-wheel", quality: "normal" as const } } };
    const from_old = assembleWhole(decoded, inputs, DATA);
    const from_new = assembleWhole({ ...decoded, entities: by_kind }, inputs, DATA);
    if ("kind" in from_old || "kind" in from_new) throw new Error("expected a build");
    expect(from_new.build).toStrictEqual(from_old.build);
    expect(from_new.build.machines).toHaveLength(1);
    expect(from_new.build.notes.map(({ code }) => code)).toContain("circuit:removed");
    expect(from_new.build.notes.map(({ code }) => code)).toContain("circuit:filters");
    expect(from_new.build.notes.map(({ code }) => code)).not.toContain("circuit:wired-recipe");
    const wagon_old = decoded.entities[2], wagon_new = by_kind[2];
    expect(withSlotsBehindRedBarBlocked([], wagon_new, DATA)).toStrictEqual(withSlotsBehindRedBarBlocked([], wagon_old, DATA));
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
