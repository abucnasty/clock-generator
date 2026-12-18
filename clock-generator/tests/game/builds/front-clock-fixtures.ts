import fs from "fs";
import path from "path";
import zlib from "zlib";
import {expect} from "vitest";
import {Config, ConfigSchema} from "../../../src/config";
import {itemRef} from "../../../src/data/item-ref";
import {loadConfigFromFile} from "../../../src/config/loader";
import {withEveryLaneEnd} from "../../../src/entities/traits/lane-ends";
import {FactorioBlueprintFile} from "../../../src/blueprints/blueprint";
import {encodeBlueprintFile} from "../../../src/blueprints/serde";
import {game_fixture_paths} from "../helpers/fixture-paths";
import {blueprintAtSpeed, CLOCK_TEST_SPEEDS, configAtSpeed, FixtureBeltSpeed} from "../helpers/belt-speed-fixtures";
import {flipFrontUndergroundInput} from "../mechanics/belt-pickup/belt-pickup-fixtures";
import {compactFrontEntranceAtSpeed, compactFrontUndergroundRouting} from "../mechanics/belt-pickup/front-speed-fixtures";
import {PickupClockScenario} from "./pickup-clock-capture";
import {assertPickupClockHardware} from "./pickup-clock-speed-hardware";

type Family = "different-items" | "same-item";
/**
 * `backed` is the config's supply. The front exit's inserter stands on the exit's output tile, so its belt is backed up
 * in the game whatever the config says; its moving-config cases run that physically backed build on a moving config.
 */
export interface FrontClockCase {name: string; endpoint: "entrance" | "exit"; family: Family; speed: FixtureBeltSpeed;
    mirrored: boolean; backed: boolean}

/** The front entrance on the compact assembler scaffold, at every tier, mirroring state, supply and family. */
export function frontEntranceClockCases(family: Family): FrontClockCase[] {
    return CLOCK_TEST_SPEEDS.flatMap(speed => [false, true].flatMap(mirrored => [false, true].map(backed => ({
        name: `front-entrance-${speed.name}-${mirrored ? "mirrored" : "unmirrored"}-${backed ? "backed" : "moving"}-${family}`,
        endpoint: "entrance" as const, family, speed, mirrored, backed,
    }))));
}

/** The front exit on the electromagnetic plant: backed up, and the same build on a moving config. */
export function frontExitClockCases(backed: boolean): FrontClockCase[] {
    return CLOCK_TEST_SPEEDS.flatMap(speed => [false, true].map(mirrored => ({
        name: `front-exit-${speed.name}-${mirrored ? "mirrored" : "unmirrored"}-${backed ? "backed" : "moving-config"}-different-items`,
        endpoint: "exit" as const, family: "different-items" as const, speed, mirrored, backed,
    })));
}

/** The compact scaffold's assembler 3 with two speed modules and four beacons of two, all legendary, as the game reports it. */
const COMPACT_CRAFTING_SPEED = 50;

function frontEntranceClockConfig(variant: FrontClockCase): Config {
    const product = variant.family === "different-items" ? "electronic-circuit" : "iron-gear-wheel";
    const type = `${variant.speed.prefix}transport-belt`;
    // every lane backed up, or every lane moving
    const lane_end = {kind: variant.backed ? "dead_end" : "infinite"};
    return ConfigSchema.parse({
        setpoint: {item: itemRef(product), items_per_second: 6, copies: 1},
        machines: [{id: 1, prototype: product === "iron-gear-wheel" ? "assembling-machine-3" : "electromagnetic-plant", recipe: { name: product, quality: 'normal' as const }, crafting_speed: COMPACT_CRAFTING_SPEED, productivity: 0}],
        inserters: [
            {id: 1, source: {type: "machine", id: 1}, sink: {type: "belt", id: 1}, stack_size: 16},
            {id: 2, source: {type: "belt", id: 2, near_lane: variant.mirrored ? 2 : 1,
                pickup_layout: "front-entrance", pickup_length: 0.5}, sink: {type: "machine", id: 1}, stack_size: 16},
        ],
        belts: [
            {id: 1, type, lanes: [{ingredient: itemRef(product), stack_size: 4, lane_end}, {ingredient: null, stack_size: 4, lane_end}]},
            {id: 2, type, lanes: [{ingredient: itemRef("iron-plate"), stack_size: 4, lane_end},
                {ingredient: itemRef(variant.family === "different-items" ? "copper-cable" : "iron-plate"), stack_size: 4, lane_end}]},
        ],
        chests: [],
    });
}

async function frontExitClockConfig(variant: FrontClockCase): Promise<Config> {
    const config = withEveryLaneEnd(await loadConfigFromFile(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "config.json")),
        variant.backed ? "dead_end" : "infinite");
    configAtSpeed(config, variant.speed);
    config.setpoint.items_per_second = 30 * variant.speed.units / 4;
    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
    if (input.source.type !== "belt") throw new Error("Expected the front exit's belt input");
    input.source.near_lane = variant.mirrored ? 2 : 1;
    return config;
}

export function frontClockConfig(variant: FrontClockCase): Config | Promise<Config> {
    return variant.endpoint === "entrance" ? frontEntranceClockConfig(variant) : frontExitClockConfig(variant);
}

function frontEntranceClockScaffold(variant: FrontClockCase): string {
    interface Entity {entity_number: number; name: string; recipe?: string}
    const text = fs.readFileSync(path.join(game_fixture_paths.FRONT_UNDERGROUND_ENTRANCE, "compact-normal.scaffold"), "utf8");
    const routed = compactFrontEntranceAtSpeed(text, variant.speed,
        {mirrored: variant.mirrored, backed_up: variant.backed, same_item: variant.family === "same-item"});
    if (variant.family === "different-items") return routed;
    const decoded = JSON.parse(zlib.inflateSync(Buffer.from(routed.trim().slice(1), "base64")).toString()) as {blueprint: {entities: Entity[]}};
    const machine = decoded.blueprint.entities.find(entity => entity.entity_number === 17)!;
    expect(machine.name).toBe("assembling-machine-3");
    machine.recipe = "iron-gear-wheel";
    return encodeBlueprintFile(decoded as unknown as FactorioBlueprintFile);
}

function frontExitClockScaffold(variant: FrontClockCase): string {
    let blueprint = fs.readFileSync(path.join(game_fixture_paths.FRONT_UNDERGROUND_EXIT, "scaffold.scaffold"), "utf8");
    if (!variant.mirrored) blueprint = flipFrontUndergroundInput(blueprint);
    return blueprintAtSpeed(compactFrontUndergroundRouting(blueprint, "exit", variant.speed), variant.speed);
}

export function frontClockScaffold(variant: FrontClockCase): string {
    return variant.endpoint === "entrance" ? frontEntranceClockScaffold(variant) : frontExitClockScaffold(variant);
}

export function frontClockScenario(variant: FrontClockCase): PickupClockScenario {
    const ingredients = variant.endpoint === "exit" ? undefined
        : ["iron-plate", variant.family === "different-items" ? "copper-cable" : "iron-plate"] as const;
    return {
        // the front exit is backed up in the game whatever its config says
        name: variant.name, speed: variant.speed, backed: variant.endpoint === "exit" || variant.backed,
        config: () => frontClockConfig(variant), scaffold: () => frontClockScaffold(variant),
        // ruling 60's start: the harness's backpressure start (`staged_start.backpressure`), not a free warm-up
        staged: true, backpressure: true,
        probe: variant.endpoint === "entrance"
            ? {family: "compact", machine_name: "assembling-machine-3", output_to_belt: true, ingredients}
            : {family: "electromagnetic"},
        controls: path.join(__dirname, "front-clock-controls.json"),
        // Sidecar exports the exit's lanes as dead ends, as they stand in the game: a moving config's run is audited against that
        ...(variant.endpoint === "exit" && !variant.backed && {
            assertHardware: (recording, config, blueprint) =>
                assertPickupClockHardware(recording, withEveryLaneEnd(config, "dead_end"), blueprint),
        }),
        validateRecording(recording) {
            const input = recording.inserters.find(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine")!;
            expect(input.source).toMatchObject({near_lane: variant.mirrored ? 2 : 1, pickup_layout: `front-${variant.endpoint}`,
                pickup_length: 0.5, pickup_capture: {status: "supported", model: "belt", model_version: 2}});
        },
    };
}
