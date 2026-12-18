import { describe, it, expect } from "vitest";
import { BlueprintBuilder } from "../blueprint";
import { Entity, EntityType } from "./entity";
import { Position } from "./position";
import { BlueprintWire, wire } from "./wire";

function combinator(x: number): Entity {
    return { name: EntityType.DECIDER_COMBINATOR, position: Position.fromXY(x, 0) };
}

describe("Wire", () => {
    const a = combinator(0);
    const b = combinator(1);
    const numbers = new Map([[a, 1], [b, 2]]);
    const toBlueprint = (connection: ReturnType<typeof wire.green>): BlueprintWire =>
        wire.toBlueprintWire(connection, entity => numbers.get(entity)!);

    it("maps green input/output to connectors 2/4", () => {
        expect(toBlueprint(wire.green(wire.input(a), wire.output(b)))).toEqual([1, 2, 2, 4]);
        expect(toBlueprint(wire.green(wire.output(a), wire.input(b)))).toEqual([1, 4, 2, 2]);
    });

    it("maps red input/output to connectors 1/3", () => {
        expect(toBlueprint(wire.red(wire.input(a), wire.output(b)))).toEqual([1, 1, 2, 3]);
        expect(toBlueprint(wire.red(wire.output(a), wire.input(b)))).toEqual([1, 3, 2, 1]);
    });

    it("can connect an entity's input to its own output", () => {
        expect(toBlueprint(wire.green(wire.input(a), wire.output(a)))).toEqual([1, 2, 1, 4]);
    });

    it("chains each endpoint to the next in order", () => {
        const c = combinator(2);
        const chain = wire.greenChain([wire.output(a), wire.input(b), wire.input(c)]);
        expect(chain).toEqual([
            wire.green(wire.output(a), wire.input(b)),
            wire.green(wire.input(b), wire.input(c)),
        ]);
        expect(wire.redChain([wire.input(a), wire.input(b)])).toEqual([wire.red(wire.input(a), wire.input(b))]);
    });

    it("chains fewer than two endpoints to nothing", () => {
        expect(wire.greenChain([])).toEqual([]);
        expect(wire.greenChain([wire.input(a)])).toEqual([]);
    });
});

describe("BlueprintBuilder wires", () => {
    it("numbers wired entities by their order in setEntities", () => {
        const [a, b, c] = [combinator(0), combinator(1), combinator(2)];
        const blueprint = new BlueprintBuilder()
            .setWires([
                wire.green(wire.output(c), wire.input(a)),
                ...wire.greenChain([wire.input(a), wire.input(b)]),
            ])
            .setEntities([a, b, c])
            .build();
        expect(blueprint.wires).toEqual([[3, 4, 1, 2], [1, 2, 2, 2]]);
    });

    it("tells apart entities with identical properties", () => {
        const [a, b] = [combinator(0), combinator(0)];
        const blueprint = new BlueprintBuilder()
            .setEntities([a, b])
            .setWires([wire.green(wire.output(b), wire.input(a))])
            .build();
        expect(blueprint.wires).toEqual([[2, 4, 1, 2]]);
    });

    it("throws when a wired entity is not in the blueprint", () => {
        const builder = new BlueprintBuilder()
            .setEntities([combinator(0)])
            .setWires([wire.green(wire.output(combinator(5)), wire.input(combinator(0)))]);
        expect(() => builder.build()).toThrow(/at \(5, 0\) is not in the blueprint/);
    });

    it("defaults to no wires", () => {
        expect(new BlueprintBuilder().setEntities([combinator(0)]).build().wires).toEqual([]);
    });
});
