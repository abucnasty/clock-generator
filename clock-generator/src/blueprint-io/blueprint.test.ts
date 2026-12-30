// A user pastes a blueprint, saves the build and takes the blueprint again: all that it had is there, but its circuits.
import { describe, expect, it } from "vitest";
import { comparable, sampleBlueprints, throughRecord, typeOf } from "../../tests/import/entity-records";
import { at, blueprintOf, DATA, encode, type Raw, type RawEntity } from "../../tests/import/layout-builds";
import { BEACON } from "../entities/beacon/record";
import { BELT } from "../entities/belt/record";
import { CHEST } from "../entities/chest/record";
import { DRILL } from "../entities/drill/record";
import { FLUID } from "../entities/fluid/record";
import { INSERTER } from "../entities/inserter/record";
import { LOADER } from "../entities/loader/record";
import { MACHINE } from "../entities/machine/record";
import { isCombinator, OTHER } from "../entities/other/record";
import type { RecordKind } from "../entities/record/kind";
import { ROCKET_SILO } from "../entities/rocket-silo/record";
import { SPLITTER } from "../entities/splitter/record";
import { UNDERGROUND_BELT } from "../entities/underground-belt/record";
import { VEHICLE } from "../entities/vehicle/record";
import { decodeBlueprint, isCircuitWire } from "../import/decode";
import { readBlueprint, writtenBlueprint, type BlueprintRead } from "./blueprint";
import { recordOfEntity } from "./entity";

const KINDS: RecordKind[] = [BELT, UNDERGROUND_BELT, SPLITTER, LOADER, FLUID, MACHINE, INSERTER, DRILL, BEACON, CHEST, VEHICLE, ROCKET_SILO];
/** A name counts before the type, for an entity that the game data does not have. Each type has a kind (last test of this file). */
const kindOf = (raw: RawEntity): RecordKind => KINDS.find(({ names }) => names.includes(raw.name)) ?? (typeOf(raw) === undefined ? OTHER : KINDS.find(({ types }) => types.includes(typeOf(raw)!))!);

function read(blueprint: unknown): BlueprintRead {
    const outcome = readBlueprint(blueprint);
    if (outcome.kind === "refused") throw new Error(outcome.reason);
    return outcome;
}
/** The blueprint after a save, with the entities as they were */
function written(blueprint: Raw): Raw {
    const { head, entities } = read(blueprint);
    return writtenBlueprint(JSON.parse(JSON.stringify(head)), entities.map(({ raw }) => raw));
}

describe("a blueprint of the samples", () => {
    it("comes back from what the build keeps, with only its circuits gone", () => {
        const samples = sampleBlueprints();
        expect(samples.length).toBeGreaterThan(80);
        for (const { file, blueprint } of samples) {
            const { head, entities, repeated, wrong } = read(blueprint);
            expect([repeated, wrong], file).toEqual([[], []]);
            const back = writtenBlueprint(JSON.parse(JSON.stringify(head)), entities.map(({ raw, wired }) => throughRecord(kindOf(raw as RawEntity), raw, wired)));
            expect({ ...back, entities: back.entities.map(entity => comparable(entity as Raw)) }, file).toEqual({
                ...blueprint, entities: blueprint.entities.filter(({ name }) => !isCombinator(name)).map(comparable),
                ...(blueprint.wires && { wires: blueprint.wires.filter(wire => !isCircuitWire(wire)) }),
            });
        }
    });
});

const poles = [at(1, "medium-electric-pole", 0.5, 0.5), at(2, "medium-electric-pole", 5.5, 0.5)];
const trains = [at(3, "locomotive", 10, 0, { orientation: 0.25 }), at(4, "cargo-wagon", 17, 0, { orientation: 0.25 })];
const lists = {
    tiles: [{ name: "concrete", position: { x: 0, y: -1 } }, { name: "a-mod-tile", position: { x: 1, y: 0 }, new: 1 }],
    wires: [[1, 5, 2, 5]],
    stock_connections: [{ stock: 3, back: 4 }, { stock: 4, front: 3, new: 1 }],
    schedules: [{ locomotives: [3], schedule: { records: [{ station: "A" }] } }, { schedule: {} }],
};

describe("what a build keeps beside the entities", () => {
    it("has each list and the version, and all else in the rest", () => {
        const blueprint = blueprintOf([...poles, ...trains], { ...lists, label: "Name", icons: [], "snap-to-grid": { x: 1, y: 1 }, new: null });
        expect(read(blueprint)).toStrictEqual({
            kind: "blueprint", repeated: [], wrong: [], entities: [...poles, ...trains].map(raw => ({ raw, wired: false })),
            head: {
                tiles: [lists.tiles[0], { name: "a-mod-tile", position: { x: 1, y: 0 }, blueprint_rest: { new: 1 } }],
                wires: lists.wires,
                stock_connections: [{ stock: 3, back: 4 }, { stock: 4, front: 3, blueprint_rest: { new: 1 } }],
                schedules: [{ locomotives: [3], blueprint_rest: { schedule: { records: [{ station: "A" }] } } }, { blueprint_rest: { schedule: {} } }],
                blueprint_version: 562954248388608,
                blueprint_rest: { item: "blueprint", label: "Name", icons: [], "snap-to-grid": { x: 1, y: 1 }, new: null },
            },
        });
        expect(written(blueprint)).toStrictEqual(blueprint);
    });

    it("states nothing that the blueprint leaves out, and keeps an empty list", () => {
        expect(read({ entities: poles }).head).toStrictEqual({});
        const empty = { entities: poles, tiles: [], wires: [], stock_connections: [], schedules: [{ locomotives: [] }] };
        expect(written(empty)).toStrictEqual(empty);
    });

    it("has no circuit, and what the circuits set is with the entities", () => {
        const splitter = at(5, "splitter", 1, 9.5, { filter: { name: "coal" }, output_priority: "left" }), belt = at(6, "transport-belt", 1.5, 10.5, { direction: 4 });
        const blueprint = blueprintOf([
            at(7, "decider-combinator", 9, 9, { control_behavior: { decider_conditions: {} } }), { ...splitter, control_behavior: { set_filter: true } }, { ...belt, control_behavior: { circuit_enabled: true } }, ...poles, at(12, "ee-infinity-loader", 5.5, 9.5, { control_behavior: {} }),
            ...["arithmetic", "constant", "selector"].map((name, index) => at(8 + index, `${name}-combinator`, 9, 12 + index)),
        ], { wires: [[7, 4, 5, 1], [5, 1, 6, 2], [1, 5, 2, 5], [7, 3, 7, 1], [1, 2, 8, 1]] });
        const { head, entities, wrong } = read(blueprint);
        expect([head.wires, wrong]).toEqual([[[1, 5, 2, 5]], []]);
        const records = entities.map(({ raw, wired }) => recordOfEntity(kindOf(raw as RawEntity), raw, { wired })).map(read => read.kind === "record" && read.record);
        expect(records).toMatchObject([{ kind: "splitter", circuit_set: { filter: true } }, { kind: "belt", circuit_set: { enabled: true } }, { kind: "other" }, { kind: "other" }, { kind: "loader", circuit_set: { enabled: true } }]);
        expect(JSON.stringify([head, records])).not.toMatch(/combinator|control_behavior|decider/);
        expect(written(blueprint)).toMatchObject({ wires: [[1, 5, 2, 5]] });
    });
});

describe("a blueprint that the game did not write", () => {
    it.each([
        ["wires", {}], ["stock_connections", "none"], ["schedules", null], ["tiles", null], ["version", -1], ["version", "2.1"],
    ])("keeps wrong %s, and names them: %j", (key, value) => {
        const blueprint = { entities: [...poles, ...trains], [key]: value };
        const { head, wrong } = read(blueprint);
        expect([head, wrong[0].path[0]]).toEqual([{ blueprint_rest: { [key]: value } }, key]);
        expect(written(blueprint)).toStrictEqual(blueprint);
    });

    it("keeps a wrong key of one schedule in that schedule", () => {
        const blueprint = { entities: trains, schedules: [{ locomotives: 3 }, { locomotives: [3] }] };
        expect(read(blueprint)).toMatchObject({ head: { schedules: [{ blueprint_rest: { locomotives: 3 } }, { locomotives: [3] }] }, wrong: [{ path: ["schedules", 0, "locomotives"], value: 3 }] });
        expect(written(blueprint)).toStrictEqual(blueprint);
    });

    it.each([
        ["wires", [1, 5, 2, 5], [1, 5]], ["wires", [1, 5, 2, 5], null], ["stock_connections", { stock: 3 }, { front: 3 }], ["schedules", { locomotives: [3] }, 3],
        ["tiles", lists.tiles[0], { name: "concrete", position: { x: 0.5, y: 0 } }],
    ])("keeps the good rows of %s beside a wrong one: %j, %j", (key, good, bad) => {
        const { head, wrong } = read({ entities: [...poles, ...trains], [key]: [bad, good] });
        expect([head, wrong]).toEqual([{ [key]: [good], blueprint_rest: { [key]: [bad] } }, [{ path: [key, 0], value: bad }]]);
        expect(written({ entities: [...poles, ...trains], [key]: [good, bad] })).toStrictEqual({ entities: [...poles, ...trains], [key]: [good, bad] });
    });

    it.each([[["2", 1, 5, 1]], [[5, 1, "2", 1]], [[5, 1, null, 1]], [[5, 1, 1]]])("does not take a wrong wire for a circuit: %j", wire => {
        const splitter = at(5, "splitter", 1, 9.5, { control_behavior: { set_filter: true } });
        const { head, entities } = read({ entities: [...poles, splitter], wires: [wire] });
        expect([head, entities[2]]).toEqual([{ wires: [] }, { raw: splitter, wired: false }]);
        const imported = decodeBlueprint(encode(blueprintOf([...poles, splitter], { wires: [wire] })));
        expect(imported.kind === "blueprint" && imported.entities[2]).not.toHaveProperty("wired");
    });

    it.each([
        ["wires", [[1, 5, 90, 5], null], [null]], ["wires", [[1, 5, 90]], []], ["stock_connections", [{ stock: 3, back: 90 }, null], [{ stock: 3 }, null]], ["stock_connections", [{ front: 90 }], [{}]],
        ["schedules", [{ locomotives: [90] }, null], [null]], ["schedules", [{ locomotives: [90, null] }], [{ locomotives: [null] }]],
    ])("leaves out a missing entity beside what is wrong in %s too: %j", (key, value, back) => {
        const blueprint = { entities: [...poles, ...trains], [key]: value };
        expect(read(blueprint).wrong.filter(({ value }) => value === 90)).toHaveLength(1);
        expect(written(blueprint)[key]).toEqual(back);
    });

    it("takes the circuit wires out of wrong wires too", () => {
        expect(read({ entities: poles, wires: [[1, 1, 2, 1], "wire", [1, 5, 2, 5], [1, 1]] }).head).toEqual({ wires: [[1, 5, 2, 5]], blueprint_rest: { wires: ["wire"] } });
    });

    it("keeps each tile that the import takes, beside a wrong one", () => {
        const [first, second] = lists.tiles, wrong_tiles = [null, { name: "concrete" }, { name: 1, position: { x: 0, y: 0 } }];
        const blueprint = blueprintOf(poles, { tiles: [first, ...wrong_tiles, second] });
        const { head, wrong } = read(blueprint);
        expect([head.tiles, head.blueprint_rest?.tiles]).toEqual([[first, { ...second, new: undefined, blueprint_rest: { new: 1 } }], wrong_tiles]);
        expect(wrong).toEqual(wrong_tiles.map((value, index) => ({ path: ["tiles", index + 1], value })));
        expect(written(blueprint).tiles).toEqual([first, second, ...wrong_tiles]);
        const imported = decodeBlueprint(encode(blueprint));
        expect(imported.kind === "blueprint" && imported.tiles).toHaveLength(2);
    });

    it("leaves out a reference to an entity that is not there, and names it", () => {
        const { head, wrong } = read({ entities: [...poles, ...trains], wires: [[1, 5, 2, 5], [1, 5, 90, 5], [91, 5, 92, 5]],
            stock_connections: [{ stock: 3, front: 90, back: 4 }, { stock: 90, front: 91, back: 92 }], schedules: [{ locomotives: [3, 90] }, { locomotives: [90] }, { locomotives: [] }, {}] });
        expect(head).toStrictEqual({ wires: [[1, 5, 2, 5]], stock_connections: [{ stock: 3, back: 4 }], schedules: [{ locomotives: [3] }, { locomotives: [] }, {}] });
        expect(wrong.map(({ path, value }) => `${path.join(".")}=${value}`)).toEqual(["wires.1.2=90", "wires.2.0=91", "wires.2.2=92", "stock_connections.0.front=90", "stock_connections.1.stock=90", "stock_connections.1.front=91", "stock_connections.1.back=92", "schedules.0.locomotives.1=90", "schedules.1.locomotives.0=90"]);
    });

    it("takes the first of two entities with one number, as the import does", () => {
        const second = at(1, "small-lamp", 9.5, 9.5);
        expect(read({ entities: [...poles, second] })).toMatchObject({ entities: poles.map(raw => ({ raw })), repeated: [second] });
    });

    it("is refused without entities", () => {
        for (const blueprint of [null, [], {}, { entities: {} }]) expect(readBlueprint(blueprint)).toEqual({ kind: "refused", reason: "The blueprint has no entities." });
    });
});

it("gives each type of the game data to one kind", () => {
    const known = new Set(Object.values(DATA.entity_footprint).map(({ type }) => type));
    expect(KINDS.flatMap(({ types }) => types).sort()).toEqual([...known].sort());
});
