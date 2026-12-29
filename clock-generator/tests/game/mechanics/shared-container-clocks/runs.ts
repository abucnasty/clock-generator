import fs from "node:fs";
import path from "node:path";
import {expect, vi} from "vitest";
import {writeCommitted} from "../../../committed-data.cjs";
import {readRecordJob} from "../../builds/clock-controls";
import {capturePickupClockScenario} from "../../builds/pickup-clock-capture";
import {steelWagonCases, steelWagonScenario} from "../../builds/steel-plate-26-wagon-chest-clock-fixtures";
import {keptOf} from "../shortened-neighbour-clocks/runs";

/** The planned clock of the steel plate wagon build (clockHash) */
export const PLANNED_CLOCK = "815e12d5e1b342d6dc7e5bffccaf2694f82c0617ded56d15473a8b3f610fda8b";

/** Plays a case of ../../builds/steel-plate-26-wagon-chest-clock.game.test.ts and keeps `<name>.json.zst`. Whether the clock holds is not asserted here. */
export async function playSteelWagon(name: "steel-wagon-belt-slack" | "steel-wagon-belt-slack-fill-last") {
    const kept = process.env.SHARED_CONTAINER_CAPTURE_DIR, save = process.env.FACTORIO_HARNESS_SAVE;
    expect(kept, "SHARED_CONTAINER_CAPTURE_DIR names the folder the recording is kept in").toBeTruthy();
    if (!process.env.FACTORIO_PATH || !save || !fs.existsSync(save)) throw new Error("Factorio harness is not configured");
    const variant = steelWagonCases().find(it => it.name === name)!;
    const made = readRecordJob("config-STEEL_PLATE_26_WAGON_CHEST")!.alternatives.find(it => it.id === variant.alternative);
    expect(made?.clock_sha256, "the clock in the record is the one the run is for").toBe(PLANNED_CLOCK);
    const folder = path.resolve(kept!), directory = path.join(folder, name);
    if (fs.existsSync(directory)) throw new Error(`The case was run in ${folder} already: no run is repeated`);
    vi.stubEnv("BELT_SPEED_CAPTURE_DIR", folder);
    vi.stubEnv("BELT_CLOCK_CALIBRATE", "1");
    try {
        await capturePickupClockScenario(await steelWagonScenario(variant));
    } finally {
        vi.unstubAllEnvs();
        const result = keptOf(directory, "clock-speed.json");
        if (result) writeCommitted(path.join(folder, `${name}.json.zst`), JSON.stringify(result));
    }
}
