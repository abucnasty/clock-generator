import { composeProbeSource } from "../../helpers/probe-source";
import { game_fixture_paths } from "../../helpers/fixture-paths";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, expect, test } from "vitest";
import { recordInFactorio } from "../../../../src/harness/factorio-harness";
import { makeInputBeltBackedUp } from "./belt-pickup-fixtures";
import { BACKED_UP_GEOMETRIES, BACKED_UP_ITEMS, backedUpPickupConfig, simulatedHand } from "./backed-up-hand";

const SAMPLE = game_fixture_paths.DIFFERENT_ITEMS;
interface Stack { at: number; count: number; item: string; id: number }
interface Sample { tick: number; held: number; held_item?: string; lanes: { length: number; stacks: Stack[] | Record<string, never> }[] }
interface Probe { endpoint: string; item: string; samples: Sample[] }

function fullHands(samples: Sample[]): string[] {
    const hands: string[] = [];
    let grabs: number[] | null = null;
    for (let index = 1; index < samples.length; index++) {
        const previous = samples[index - 1], current = samples[index];
        if (current.held === 0) grabs = null;
        if (current.held <= previous.held) continue;
        if (previous.held === 0) grabs = [];
        if (grabs === null) continue; // The recording can start in the middle of a hand.
        grabs.push(current.tick);
        if (current.held === 16) {
            const first = grabs[0];
            hands.push(grabs.map(tick => tick - first).join(","));
            grabs = null;
        }
    }
    return hands;
}

describe("backed-up pickup geometry", { concurrent: false }, () => {
    for (const name of BACKED_UP_GEOMETRIES) {
        for (const item of BACKED_UP_ITEMS) {
            test(`${name}, ${item}: backed-up stacks fill a hand in consecutive ticks`, async context => {
                const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
                context.skip(!factorio || !save || !fs.existsSync(save), "Factorio harness is not configured");
                const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "backed-up-pickup-"));
                try {
                    const config = await backedUpPickupConfig(name, item);
                    const input = config.inserters.find(inserter => inserter.source.type === "belt")!;
                    if (input.source.type !== "belt") throw new Error("expected belt input");
                    const pickup_length = input.source.pickup_length;
                    const scaffold = fs.readFileSync(path.join(SAMPLE, `${name}.scaffold`), "utf8");
                    const result = await recordInFactorio({
                        factorio: factorio!, save: save!, config, blueprint: makeInputBeltBackedUp(scaffold),
                        out: path.join(scratch, "recording.json"), work_dir: path.join(scratch, "game"),
                        ticks: 1400, warmup_ticks: 3600, settle_ticks: 0, seed: [], unclocked: true,
                        lua: composeProbeSource(path.join(SAMPLE, "backed-up-probe.lua"), { item }),
                        game_speed: 1000, watch: false, timeout_seconds: 180, log() {},
                    });
                    const recorded_input = result.recording.inserters.find(inserter => inserter.source.type === "belt" && inserter.sink.type === "machine")!;
                    expect(recorded_input.source.pickup_length).toBe(input.source.pickup_length);
                    expect(recorded_input.stack_size).toBe(16);
                    const probe = JSON.parse(fs.readFileSync(path.join(scratch, "game/script-output/backed-up-pickups.json"), "utf8")) as Probe;
                    expect(probe.endpoint).toBe(name === "straight-belt" ? "straight" : name === "underground-entrance" ? "input" : "output");
                    expect(probe.item).toBe(item);
                    expect(probe.samples).toHaveLength(1200);
                    expect(probe.samples.filter(sample => sample.held > 0).every(sample => sample.held_item === item)).toBe(true);
                    expect(probe.samples.every(sample => sample.lanes.every(lane => lane.length === pickup_length))).toBe(true);
                    // The lane not being collected must actually remain still, not stream past the pickup.
                    const idle_lane = item === "accumulator" ? 1 : 0;
                    const snapshots = probe.samples.map(sample => JSON.stringify(sample.lanes[idle_lane].stacks));
                    expect(new Set(snapshots).size).toBe(1);
                    expect(Array.isArray(probe.samples[0].lanes[idle_lane].stacks)).toBe(true);
                    const hands = fullHands(probe.samples);
                    expect(hands.length).toBeGreaterThan(90);
                    expect(new Set(hands)).toEqual(new Set(["0,1,2,3"]));
                    expect(new Set(hands)).toEqual(new Set([simulatedHand(config)]));
                } finally {
                    fs.rmSync(scratch, { recursive: true, force: true });
                }
            }, 240_000);
        }
    }
});
