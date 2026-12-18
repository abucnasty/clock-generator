import { askCorePart, type PartHand } from "../../../core/core-part";
import fs from "fs";
import path from "path";
import {expect, test} from "vitest";
import {loadConfigFromFile} from "../../../../src/config/loader";
import {withEveryLaneEnd} from "../../../../src/entities/traits/lane-ends";
import {recordInFactorio} from "../../../../src/harness/factorio-harness";
import {game_fixture_paths} from "../../helpers/fixture-paths";
import {composeProbeSource} from "../../helpers/probe-source";
import {BELT_SPEEDS, configAtSpeed, speedCapture} from "../../helpers/belt-speed-fixtures";
import {makeInputBeltBackedUp, swapElectromagneticIngredientFeeds} from "./belt-pickup-fixtures";
import {ordinaryAtSpeed} from "./ordinary-speed-fixtures";

for (const speed of BELT_SPEEDS) for (const [swapped, near_count] of [[false, 13], [true, 13], [true, 14]] as const) {
    const name = `demand-${speed.name}-${swapped}-${near_count}`;
    test(name, async context => {
        const factorio = process.env.FACTORIO_PATH, save = process.env.FACTORIO_HARNESS_SAVE;
        const replay = process.env.BELT_SPEED_REPLAY_DIR;
        context.skip(!replay && (!factorio || !save || !fs.existsSync(save)), "Factorio harness is not configured");
        const capture = replay ? {directory: path.resolve(replay, name), cleanup() {}} : speedCapture(name);
        try {
            const fixture = game_fixture_paths.DIFFERENT_ITEMS;
            const config = withEveryLaneEnd(await loadConfigFromFile(path.join(fixture, "config.json")), "dead_end");
            configAtSpeed(config, speed);
            const configured = config.inserters.find(i => i.source.type === "belt")!;
            if (configured.source.type !== "belt") throw new Error("Expected belt input");
            configured.source.pickup_length = 1;
            configured.source.pickup_layout = "side-straight";
            const near_item = swapped ? "supercapacitor" : "accumulator";
            const far_item = swapped ? "accumulator" : "supercapacitor";
            let blueprint = fs.readFileSync(path.join(fixture, "straight-belt.scaffold"), "utf8");
            if (swapped) {
                blueprint = swapElectromagneticIngredientFeeds(blueprint);
                config.belts.find(b => b.id === configured.source.id)!.lanes.forEach(lane => {
                    lane.ingredient = lane.ingredient?.name === "accumulator" ? { name: "supercapacitor", quality: "normal" } : { name: "accumulator", quality: "normal" };
                });
            }
            blueprint = ordinaryAtSpeed(makeInputBeltBackedUp(blueprint), speed);
            if (!replay) {
                fs.writeFileSync(path.join(capture.directory, "blueprint.txt"), blueprint + "\n");
                await recordInFactorio({factorio: factorio!, save: save!, config, blueprint,
                    out: path.join(capture.directory, "recording.json"), work_dir: path.join(capture.directory, "game"),
                    ticks: 110, warmup_ticks: 0, staged_start: {build_order: "ascending", saturation_ticks: 600},
                    settle_ticks: 0, seed: [], unclocked: true,
                    lua: composeProbeSource(path.join(fixture, "demand-probe.lua"), {nearItem: near_item, nearCount: near_count}),
                    game_speed: 1000, watch: false, timeout_seconds: 180, log() {}});
            }
            const report = JSON.parse(fs.readFileSync(path.join(capture.directory, "game/script-output/ingredient-demand.json"), "utf8")) as {
                initial: {crafting_speed: number}; samples: {tick: number; held: number; held_item?: string; crafting_progress: number}[];
            };
            expect(report.initial.crafting_speed).toBe(109.475);
            expect(report.samples.slice(0, 64).every(s => s.held === 0 && s.crafting_progress === 0)).toBe(true);
            const first = report.samples.find(s => s.held > 0)!;
            expect(first).toMatchObject({held: 4, held_item: near_count === 13 ? near_item : far_item});
            const input = config.inserters.find(i => i.id === 2)!;
            const machine = `machine:${input.sink.id}`;
            const {answers} = askCorePart(config, [{set: {machine, item: { name: near_item, quality: "normal" }, quantity: near_count}},
                {pickup: {inserter: "inserter:2", tick: 0}}]);
            const hand = answers[1] as PartHand;
            const held = {item_name: hand.item?.name ?? null, quantity: hand.quantity};
            expect(held).toEqual({item_name: first.held_item, quantity: first.held});
            fs.writeFileSync(path.join(capture.directory, "findings.json"), JSON.stringify({name, first_grab: first,
                simulator: held}, null, 2) + "\n");
        } finally {capture.cleanup();}
    }, 240_000);
}
