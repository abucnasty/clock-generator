/**
 * The whole paste's transport edges (output-walk.ts `wayOnEdges`, `deadEndEdges`), which a cut's line ends follow: read on a
 * small readable mock blueprint that the test encodes.
 */
import fs from "fs";
import path from "path";
import * as pako from "pako";
import { describe, expect, it } from "vitest";
import type { FactorioData } from "../data/factorio-data-types";
import { worldDataOf } from "./assemble-data";
import { decodeBlueprint } from "./decode";
import { deadEndEdges, wayOnEdges } from "./output-walk";
import { worldOf } from "./world";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../..", "resources", "data-filtered.json"), "utf8")) as FactorioData;
const pack = (json: unknown): string => "0" + Buffer.from(pako.deflate(new TextEncoder().encode(JSON.stringify(json)))).toString("base64");

describe("the whole paste's transport edges, which a cut's ends follow", () => {
    /** A belt from the south onto an exit: the exit's hood shuts the belt's lane 1, and only its lane 2 passes */
    const hood = [
        { entity_number: 1, name: "turbo-underground-belt", position: { x: 1.5, y: 0.5 }, direction: 4, type: "input" },
        { entity_number: 2, name: "turbo-underground-belt", position: { x: 4.5, y: 0.5 }, direction: 4, type: "output" },
        { entity_number: 3, name: "turbo-transport-belt", position: { x: 5.5, y: 0.5 }, direction: 4 },
        { entity_number: 6, name: "turbo-transport-belt", position: { x: 4.5, y: 1.5 }, direction: 0 },
    ];

    it("gives a side load's sender only the lanes that pass the receiver's hood a way on, and ends the shut lane", () => {
        const decoded = decodeBlueprint(pack({ blueprint: { item: "blueprint", label: "a belt onto an exit's hood", version: 562954250027018, entities: hood } }));
        if (decoded.kind !== "blueprint") throw new Error("no blueprint");
        const world = worldOf(decoded.entities, worldDataOf(DATA));
        expect(world.piece(6)!.side_loads.map((s) => [s.receiver, s.passing])).toEqual([[2, [2]]]);
        expect([...wayOnEdges(world)].filter((id) => id.startsWith("6/")).sort()).toEqual(["6/2"]);
        expect([...deadEndEdges(world)].filter((id) => id.startsWith("6/")).sort()).toEqual(["6/1"]);
    });
});
