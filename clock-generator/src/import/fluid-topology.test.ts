import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FactorioBlueprintFile } from "../blueprints/blueprint";
import { encodeBlueprintFileBrowser } from "../blueprints/serde-browser";
import { withConfigFormat } from "../config/format";
import { loadConfigFromFile } from "../config/loader";
import { FactorioDataService } from "../data/factorio-data-service";
import type { FactorioData } from "../data/factorio-data-types";
import { importBlueprint, type ImportInputs } from "./index";
import type { BlueprintTile } from "./decode";

const DATA = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../resources/data-filtered.json"), "utf8")) as FactorioData;
const research: ImportInputs["research"] = {
    profile: "No research",
    template: "no-research",
    bonuses: { mining_drill_productivity_bonus: 0, inserter_stack_size_bonus: 0, bulk_inserter_capacity_bonus: 0, belt_stack_size_bonus: 0, recipes: {} },
};

const entity = (entity_number: number, name: string, x: number, y: number, fields?: object) =>
    ({ entity_number, name, position: { x, y }, ...fields });

type Fixture = { item: string; version: number; entities: ReturnType<typeof entity>[]; tiles?: BlueprintTile[] };
const read = (name: string): { blueprint: Fixture } =>
    JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/fluid-rate", name + ".json"), "utf8"));
const iron = read("iron");
const copper = read("copper");
const selection_cut = { reason: "selection-cut", entity_number: 20, other_entity_number: 30, port: "20:1:1:1", box: "20:1" };

function paste(blueprint: Fixture, selection?: number[]) {
    const text = encodeBlueprintFileBrowser({ blueprint } as unknown as FactorioBlueprintFile);
    const build = importBlueprint(text, { research, selection, answers: {} }, DATA);
    if (build.kind === "problem") throw new Error(build.problem);
    return build;
}

const topologyOf = (build: ReturnType<typeof paste>) => build.fluid_topology;
const volume = (amount: number) => ({ kind: "known", volume: amount, source: "prototype" });
const problems = (...reasons: string[]) => expect.arrayContaining(reasons.map(reason => expect.objectContaining({ reason })));

describe("fluid topology read from a pasted blueprint", () => {
    it("puts the iron melter and caster on one segment and counts one surface pipe", () => {
        expect(topologyOf(paste(iron.blueprint))).toMatchObject({
            prototype_version: "2.1.24",
            blueprint_version: "2.1.24.0",
            systems: [{ id: "system:10:1", fluid: "molten-iron", segments: ["segment:20:1"] }],
            segments: [{
                id: "segment:20:1", system: "system:10:1", fluid: "molten-iron",
                boxes: ["10:1", "30:1"],
                storage: [{ id: "20:1", entity_number: 20, prototype: "pipe", capacity: volume(100) }],
                capacity: volume(100),
            }],
            machines: [
                { entity_number: 10, machine_id: 1, recipe: "iron-ore-melting", quality: "normal", crafting_speed: 4, productivity: 50,
                    boxes: [{ id: "10:1", index: 1, role: "output", fluid: "molten-iron", live_ports: 1, capacity: { kind: "unresolved" },
                        ports: [{ position: { x: -0.5, y: -1.5 }, direction: 0 }, { position: { x: 1.5, y: -1.5 }, direction: 0 }] }] },
                { entity_number: 30, machine_id: 2, recipe: "casting-iron", quality: "normal", crafting_speed: 4, productivity: 50,
                    boxes: [{ id: "30:1", index: 1, role: "input", fluid: "molten-iron", live_ports: 1 }] },
            ],
            diagnostics: problems("machine-capacity-unknown"),
        });
    });

    it("follows facing underground endpoints and a rotated mirrored caster through one copper tank", () => {
        expect(topologyOf(paste(copper.blueprint))).toMatchObject({
            systems: [{ id: "system:10:1", fluid: "molten-copper", segments: ["segment:20:1"] }],
            segments: [{
                id: "segment:20:1", boxes: ["10:1", "30:1"], capacity: volume(25300),
                storage: [
                    { entity_number: 20, capacity: volume(100) },
                    { entity_number: 21, capacity: volume(100) },
                    { entity_number: 22, capacity: volume(100) },
                    { entity_number: 23, capacity: volume(25000) },
                ],
            }],
            machines: [
                { entity_number: 10, boxes: [{ live_ports: 1 }] },
                { entity_number: 30, direction: 4, mirror: true, boxes: [{ live_ports: 1, ports: [
                    { position: { x: 11.5, y: 1.5 }, direction: 12 },
                    { position: { x: 11.5, y: -0.5 }, direction: 12 },
                ] }] },
            ],
        });
    });

    it("recomputes the kept branch and marks the selected-out caster edge unresolved", () => {
        const cut = paste(iron.blueprint, [10]);
        expect(cut.selection?.units).toEqual([10]);
        expect(topologyOf(cut)).toMatchObject({
            machines: [{ entity_number: 10, boxes: [{ id: "10:1", live_ports: 1 }] }],
            segments: [{ id: "segment:20:1", boxes: ["10:1"] }],
            diagnostics: expect.arrayContaining([selection_cut]),
        });
        expect(cut.whole).toMatchObject({ fluid_topology: topologyOf(paste(iron.blueprint)) });
    });

    it("reloads the cut build with its full fluid topology and cut marker", async () => {
        FactorioDataService.initialize(DATA);
        const { machines, inserters, belts, chests, research, fluid_topology } = paste(iron.blueprint, [10]);
        const config = withConfigFormat({ setpoint: { item: { name: "molten-iron", quality: "normal" }, items_per_second: 1, copies: 1 },
            machines, inserters, belts, chests, research, fluid_topology });
        const directory = await fs.promises.mkdtemp(path.join(os.tmpdir(), "fluid-cut-"));
        try {
            const file = path.join(directory, "build.json");
            await fs.promises.writeFile(file, JSON.stringify(config));
            const loaded = await loadConfigFromFile(file);
            expect(loaded.fluid_topology).toEqual(fluid_topology);
            expect(loaded.fluid_topology?.diagnostics).toContainEqual(selection_cut);
        } finally {
            await fs.promises.rm(directory, { recursive: true, force: true });
        }
    });

    it("does not join accidental edge contact or disconnected lookalikes", () => {
        const blueprint = { ...iron.blueprint, entities: [
            iron.blueprint.entities[0], entity(20, "pipe", 0.5, -2.5), iron.blueprint.entities[2],
            ...iron.blueprint.entities.map(row => ({ ...row, entity_number: row.entity_number + 100, position: { ...row.position, x: row.position.x + 20 } })),
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            systems: [
                { id: "system:10:1" }, { id: "system:20:1" }, { id: "system:30:1" },
                { id: "system:110:1", fluid: "molten-iron" },
            ],
            segments: expect.arrayContaining([
                expect.objectContaining({ id: "segment:20:1", boxes: [] }),
                expect.objectContaining({ id: "segment:120:1", boxes: ["110:1", "130:1"] }),
            ]),
            diagnostics: problems("unconnected-box"),
        });
    });

    it("keeps different active recipe boxes separate on a single foundry", () => {
        const blueprint = { ...iron.blueprint, entities: [
            entity(30, "foundry", 0.5, -5.5, { recipe: "casting-low-density-structure", mirror: true }),
            entity(20, "pipe", -0.5, -2.5), entity(40, "pipe", 1.5, -2.5),
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            segments: [
                { id: "segment:20:1", boxes: ["30:2"], fluid: "molten-copper" },
                { id: "segment:40:1", boxes: ["30:1"], fluid: "molten-iron" },
            ],
            machines: [
                { entity_number: 30, boxes: [
                    { id: "30:1", role: "input", fluid: "molten-iron", live_ports: 1 },
                    { id: "30:2", role: "input", fluid: "molten-copper", live_ports: 1 },
                ] },
            ],
        });
    });

    it("diagnoses incompatible fluid and retains the infinity filter without a draw rate", () => {
        const blueprint = { ...iron.blueprint, entities: [
            iron.blueprint.entities[0], entity(20, "infinity-pipe", -0.5, -2.5,
                { infinity_settings: { name: "molten-copper", mode: "at-least", percentage: 1, temperature: 1500 } }),
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            machines: [{ entity_number: 10, boxes: [{ live_ports: 0 }] }],
            boundaries: [{ entity_number: 20, kind: "infinity-pipe", filter: {
                name: "molten-copper", mode: "at-least", percentage: 1, temperature: 1500,
            } }],
            diagnostics: problems("incompatible-fluid", "external-rate-unknown"),
        });
    });

    it("reports missing placement geometry without inventing a connection", () => {
        const blueprint = { ...iron.blueprint, entities: [
            iron.blueprint.entities[0], entity(20, "pipe", -0.5, -2.25), iron.blueprint.entities[2],
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            machines: [{ boxes: [{ live_ports: 0 }] }, { boxes: [{ live_ports: 0 }] }],
            diagnostics: problems("missing-geometry"),
        });
    });

    it("counts a tank once when both live ports of one machine box feed it", () => {
        const blueprint = { ...copper.blueprint, entities: [
            ...copper.blueprint.entities,
            entity(101, "pipe", 10.5, 0.5), entity(102, "pipe", 10.5, 1.5),
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            machines: [{ entity_number: 10 }, { entity_number: 30, boxes: [{ id: "30:1", live_ports: 2 }] }],
            segments: [{ capacity: volume(25500), boxes: ["10:1", "30:1"] }],
        });
    });

    it.each(["unpaired", "blocked", "unknown", "out-of-reach"] as const)("diagnoses a %s underground span", mode => {
        const blueprint = { ...copper.blueprint, entities: copper.blueprint.entities.filter(row => mode !== "unpaired" || row.entity_number !== 22),
            tiles: copper.blueprint.tiles!.flatMap(tile => tile.position.x !== 3 ? [tile] : mode === "unknown" ? [] : [{ ...tile, name: mode === "blocked" ? "lava" : tile.name }]),
        };
        if (mode === "out-of-reach") blueprint.entities = blueprint.entities.map(row =>
            row.entity_number >= 22 ? { ...row, position: { ...row.position, x: row.position.x + 5 } } : row);
        const reason = { unpaired: "unpaired-underground", blocked: "underground-tile-blocked",
            unknown: "underground-tiles-unknown", "out-of-reach": "unpaired-underground" }[mode];
        expect(topologyOf(paste(blueprint))).toMatchObject({
            ...(mode !== "unknown" && { systems: [
                expect.objectContaining({ id: "system:10:1", fluid: "molten-copper" }),
                expect.objectContaining({ fluid: "molten-copper" }),
            ] }),
            diagnostics: problems(reason),
        });
    });

    it("reports possible extent obstruction for one overlong geometrical route", () => {
        const blueprint = { ...iron.blueprint, entities: [
            iron.blueprint.entities[0],
            ...Array.from({ length: 322 }, (_, i) => entity(100 + i, "pipe", -0.5, -2.5 - i)),
            { ...iron.blueprint.entities[2], position: { x: 0.5, y: -326.5 } },
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({ diagnostics: problems("pipeline-extent") });
    });

    it.each(["forward", "reversed", "circuit-dependent"] as const)("requires transfer evidence for a %s pump", mode => {
        const blueprint = { ...iron.blueprint, entities: [
            iron.blueprint.entities[0], iron.blueprint.entities[1],
            entity(25, "pump", -0.5, -4, { direction: mode === "reversed" ? 8 : 0,
                ...(mode === "circuit-dependent" && { control_behavior: { circuit_enabled: true } }) }),
            entity(26, "pipe", -0.5, -5.5),
            { ...iron.blueprint.entities[2], position: { x: 0.5, y: -8.5 } },
        ], ...(mode === "circuit-dependent" && { wires: [[25, 1, 50, 1]] }) };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            systems: [{ id: "system:10:1", segments: ["segment:20:1", "segment:26:1"] }],
            segments: [
                { id: "segment:20:1", boxes: ["10:1"], capacity: volume(100) },
                { id: "segment:26:1", boxes: ["30:1"], capacity: volume(100) },
            ],
            pumps: [{ entity_number: 25, from: mode === "reversed" ? "segment:26:1" : "segment:20:1",
                to: mode === "reversed" ? "segment:20:1" : "segment:26:1",
                control: mode === "circuit-dependent" ? "circuit-dependent" : "always-on" }],
            diagnostics: problems("pump-transfer-unverified"),
        });
    });

    it("names each segment and system by its earliest node regardless of entity order or flow direction", () => {
        const blueprint = { ...iron.blueprint, entities: [
            { ...iron.blueprint.entities[0], entity_number: 40 },
            entity(36, "pipe", -0.5, -2.5),
            entity(35, "pipe", -0.5, -5.5),
            { ...iron.blueprint.entities[2], entity_number: 30, position: { x: 0.5, y: -10.5 } },
            entity(28, "pump", -0.5, -4, { direction: 0 }),
            entity(25, "pipe", -0.5, -6.5),
            entity(15, "pipe", -0.5, -7.5),
            ...iron.blueprint.entities.slice(3).map(row => row.entity_number >= 44
                ? { ...row, position: { ...row.position, y: row.position.y - 5 } } : row),
        ] };
        expect(topologyOf(paste(blueprint))).toMatchObject({
            systems: [{ id: "system:15:1", fluid: "molten-iron", segments: ["segment:15:1", "segment:36:1"] }],
            segments: [
                {
                    id: "segment:15:1", system: "system:15:1", fluid: "molten-iron", boxes: ["30:1"],
                    storage: [{ id: "15:1", entity_number: 15 }, { id: "25:1", entity_number: 25 }, { id: "35:1", entity_number: 35 }],
                    capacity: volume(300),
                },
                {
                    id: "segment:36:1", system: "system:15:1", fluid: "molten-iron", boxes: ["40:1"],
                    storage: [{ id: "36:1", entity_number: 36 }],
                    capacity: volume(100),
                },
            ],
            machines: [
                { entity_number: 30, boxes: [{ id: "30:1", system: "system:15:1", segments: ["segment:15:1"] }] },
                { entity_number: 40, boxes: [{ id: "40:1", system: "system:15:1", segments: ["segment:36:1"] }] },
            ],
            pumps: [{ entity_number: 28, system: "system:15:1", from: "segment:36:1", to: "segment:15:1" }],
        });
    });
});
