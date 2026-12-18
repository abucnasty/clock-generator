import { countsUntilFull } from "../../helpers/pickup-trace";
import fs from "fs";
import path from "path";
import { BELT_SPEEDS, blueprintAtSpeed, configAtSpeed, speedCapture } from "../../helpers/belt-speed-fixtures";
import { compactFrontEntranceAtSpeed, compactFrontUndergroundRouting, connectFrontPickupGate, front_pickup_phases, frontPickupReleaseDelays } from "./front-speed-fixtures";
import { assessSameItemPickups } from "./same-item-pickup-probe";
import { expect, test } from "vitest";
import { Config } from "../../../../src/config";
import { loadConfigFromFile } from "../../../../src/config/loader";
import { withEveryLaneEnd } from "../../../../src/entities/traits/lane-ends";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";
import { game_fixture_paths } from "../../helpers/fixture-paths";
import { composeProbeSource } from "../../helpers/probe-source";
import { backUpFrontUndergroundEntrance, flipFrontUndergroundInput, swapElectromagneticIngredientFeeds } from "./belt-pickup-fixtures";

interface Sample {
    tick: number; held: number; held_item?: string;
    lanes: { length: number; stacks: { item: string; count: number; at: number; id: number }[] }[];
    inputs: unknown; output: unknown; crafting_progress: number;
}

function simulatedHand(config: Config, start: number, item: string) {
    return countsUntilFull(config, "inserter:2", start, 40, item);
}

for (const compact_destination of [false, true]) for (const speed of BELT_SPEEDS) for (const swapped of [false, true]) for (const { mirrored, preferred, item: original_item } of [
    { mirrored: false, preferred: 1, item: "accumulator" },
    { mirrored: true, preferred: 2, item: "supercapacitor" },
] as const) for (const backed_up of [false, true]) for (const release_delay of frontPickupReleaseDelays(speed, compact_destination, backed_up)) {
    test(`${speed.name} ${compact_destination ? "compact" : "original plant"} front underground entrance ${swapped ? "swapped" : "original"}, ${backed_up ? "backed-up" : "moving"} supply release ${release_delay}: mirrored=${mirrored} selects lane ${preferred}`, async context => {
        const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
        context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
        context.skip(speed.name === "normal" && !backed_up && !compact_destination, "The original plant requires a tunnel longer than normal underground range; use the compact destination control");
        const selected_item = swapped ? (original_item === "accumulator" ? "supercapacitor" : "accumulator") : original_item;
        const item = compact_destination ? (selected_item === "accumulator" ? "iron-plate" : "copper-cable") : selected_item;
        const fixture = game_fixture_paths.FRONT_UNDERGROUND_ENTRANCE;
        const capture = speedCapture(`front-entrance-${compact_destination ? "compact" : "plant"}-${speed.name}-${backed_up}-${mirrored}-${swapped}-release-${release_delay}`);
        const scratch = capture.directory;
        try {
            const config = withEveryLaneEnd(await loadConfigFromFile(path.join(fixture, "config.json")), backed_up ? "dead_end" : "infinite");
            configAtSpeed(config, speed);
            if (swapped) config.belts.find(belt => belt.id === 2)!.lanes.reverse();
            if (compact_destination) {
                config.setpoint.item = { name: "electronic-circuit", quality: "normal" };
                config.belts.find(belt => belt.id === 1)!.lanes[0].ingredient = { name: "electronic-circuit", quality: "normal" };
                config.machines[0] = {...config.machines[0], recipe: { name: "electronic-circuit", quality: 'normal' as const }, productivity: 0, crafting_speed: 1.25};
                for (const lane of config.belts.find(belt => belt.id === 2)!.lanes) lane.ingredient = lane.ingredient?.name === "accumulator" ? { name: "iron-plate", quality: "normal" } : { name: "copper-cable", quality: "normal" };
            }
            const source = config.inserters[1].source;
            if (source.type !== "belt") throw new Error("expected belt input");
            source.near_lane = preferred;
            const original_source = fs.readFileSync(path.join(fixture, "scaffold.scaffold"), "utf8");
            const original = swapped ? swapElectromagneticIngredientFeeds(original_source) : original_source;
            const mirrored_blueprint = mirrored ? flipFrontUndergroundInput(original, "entrance") : original;
            const supply_blueprint = backed_up ? backUpFrontUndergroundEntrance(mirrored_blueprint) : mirrored_blueprint;
            const routed_blueprint = compact_destination
                ? compactFrontEntranceAtSpeed(fs.readFileSync(path.join(fixture, "compact-normal.scaffold"), "utf8"), speed, {mirrored, backed_up, swapped})
                : blueprintAtSpeed(compactFrontUndergroundRouting(supply_blueprint, "entrance", speed), speed);
            const blueprint = release_delay ? connectFrontPickupGate(routed_blueprint) : routed_blueprint;
            fs.writeFileSync(path.join(scratch, "scaffold.txt"), blueprint);
            const result = await recordInFactorio({
                factorio: factorio!, save: save!, config,
                blueprint,
                lua: composeProbeSource(path.join(fixture, "probe.lua"), { mirrored, speed: speed.units / 32, compact_destination, release_delay, require_pair: compact_destination || speed.name !== "normal" }),
                out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"),
                // Let back-pressure reach the entrance through the long underground and downstream belts.
                ticks: 60, warmup_ticks: 0, staged_start: { build_order: "ascending", saturation_ticks: 600 },
                settle_ticks: 0, seed: [], unclocked: true, game_speed: 1000, watch: false,
                timeout_seconds: 180, log() {},
            });
            const report = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/front-pickup.json"), "utf8")) as {
                initial: Record<string, unknown>; samples: Sample[];
            };
            expect(report.initial).toMatchObject({
                inputs: {}, output: {}, machine_active: true,
                recipe: compact_destination ? "electronic-circuit" : "electromagnetic-science-pack", belt_direction: 4, endpoint: "input",
                mirrored, inserter_direction: 12, use_filters: false,
            });
            expect(report.samples).toHaveLength(30);
            expect(report.samples.filter(sample => sample.tick <= release_delay).every(sample => sample.held === 0)).toBe(true);
            const first = report.samples[0];
            expect(first.held).toBe(0);
            for (const [index, item] of (swapped ? ["supercapacitor", "accumulator"] : ["accumulator", "supercapacitor"]).entries()) {
                expect(first.lanes[index].length).toBe(0.5);
                expect(first.lanes[index].stacks).toHaveLength(2);
                expect(first.lanes[index].stacks.every(s => s.item === (compact_destination ? (item === "accumulator" ? "iron-plate" : "copper-cable") : item) && s.count === 4)).toBe(true);
            }
            const full = report.samples.find(s => s.held === 16);
            expect(full).toBeDefined();
            const hand = report.samples.filter(s => s.tick <= full!.tick);
            expect(hand.every(s => JSON.stringify(s.inputs) === "{}" && JSON.stringify(s.output) === "{}" && s.crafting_progress === 0)).toBe(true);
            const grabs = hand.filter((s, index) => s.held > (hand[index - 1]?.held ?? 0));
            expect(grabs[0].tick).toBeGreaterThan(release_delay);
            expect(grabs.map(s => s.held_item)).toEqual(Array(4).fill(item));
            expect(grabs.map(s => s.held)).toEqual([4, 8, 12, 16]);
            const offsets = grabs.map(s => s.tick - grabs[0].tick);
            const lane_phase = Math.round(grabs[0].lanes[2 - preferred].stacks[0].at * 256) % 64;
            if (compact_destination && !backed_up) expect(lane_phase).toBe(front_pickup_phases[speed.name][release_delay]);
            fs.writeFileSync(path.join(scratch, "observed.json"), JSON.stringify({speed: speed.name, compactDestination: compact_destination, backedUp: backed_up, mirrored, swapped, releaseDelay: release_delay, item, offsets, lanePhase: lane_phase}, null, 2));
            const counts = hand.filter(s => s.tick >= grabs[0].tick).map(s => s.held);
            const other_lane = 2 - preferred;
            if (backed_up) {
                expect(hand.every(s => JSON.stringify(s.lanes[other_lane]) === JSON.stringify(first.lanes[other_lane]))).toBe(true);
                expect(simulatedHand(config, 0, item)).toEqual(counts);
            } else {
                expect(grabs[0].lanes[other_lane]).not.toEqual(first.lanes[other_lane]);
                // The engine does not infer the initial stream phase from a blueprint. Check phase-compatible
                // first-hand timing, including pauses, rather than claiming absolute arrival/phase calibration.
                const assessment = assessSameItemPickups({endpoint: "input", stack_size: 16, samples: hand}, speed.units, preferred, 0, preferred);
                expect(assessment.hands).toBeGreaterThan(0);
                expect(assessment.differences).toEqual([]);
                expect(Array.from({length: 8}, (_, phase) => simulatedHand(config, phase, item))).toContainEqual(counts);
            }
            // Check actual recorder capture and Sidecar's exported config, independently of the supplied config.
            const captured = result.recording.inserters.find(i => i.source.type === "belt" && i.sink.type === "machine")!;
            expect(captured.stack_size).toBe(16);
            expect(captured.source).toMatchObject({ near_lane: preferred, pickup_length: 0.5, pickup_layout: "front-entrance" });
            const exported = result.recording.config.inserters.find(i => i.source.type === "belt" && i.sink.type === "machine")!;
            expect(exported.source).toMatchObject({ near_lane: preferred, pickup_length: 0.5, pickup_layout: "front-entrance",
                pickup_capture: {status: "supported", model: "belt", model_version: 2, entity_type: "underground-belt"} });
            expect(result.recording.config.pickup_warnings).toBeUndefined();
        } finally {
            capture.cleanup();
        }
    }, 240_000);
}
