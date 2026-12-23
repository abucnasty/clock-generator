import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { parseConfig } from "../../config/loader";
import { withoutOutsideSupply } from "../../config/outside-supply";
import type { Config } from "../../config/schema";
import type { SerializableClockWindows } from "../../crafting/clock";
import type { FactorioData } from "../../data/factorio-data-types";
import { clockFromWindows } from "../../crafting/plan/unclocked-run";
import { judgeSharedLanes } from "../../crafting/shared-lane-verdict";
import { importBlueprint, type ImportInputs } from "../index";
import { pasteConfigOf, type RecordedClock } from "../../../tests/import/paste-clock/paste-clock-helpers";

const engine = path.resolve(__dirname, "../../..");
const read = (relative: string) => fs.readFileSync(path.join(engine, relative), "utf8");
const setpoint = { item: { name: "flying-robot-frame", quality: "normal" as const }, copies: 1, items_per_second: 80 };
const cycle = 288;
const spans = (...pairs: [start: number, end: number][]) => pairs.map(([start, end]) => ({ start, end }));
const output = spans([1, 13], [117, 129]);
const battery_circuit = spans([14, 43], [130, 147]);
const steel_engine = spans([14, 33]);
const quiet = { log() {}, info() {}, warn() {}, error() {}, debug() {} };

describe("a pasted flying robot frame build", () => {
    let config: Config;
    let hand_windows: SerializableClockWindows;

    beforeAll(async () => {
        const build = importBlueprint(
            read("resources/config-samples/intermediates/flying-robot-frame/flying-robot-frame-80.scaffold").trim(),
            { research: JSON.parse(read("src/import/fixtures/parts/all-research.json")) as ImportInputs["research"], answers: {}, setpoint },
            JSON.parse(read("resources/data-filtered.json")) as FactorioData,
        );
        expect(build.kind).toBe("build");
        if (build.kind !== "build") throw new Error(build.problem);
        expect(build.questions).toEqual([]);
        expect(build.output_lines?.fallbacks).toEqual([]);
        expect(build.output_lines && "drops" in build.output_lines ? build.output_lines.drops : []).toHaveLength(12);
        config = withoutOutsideSupply(await parseConfig(JSON.stringify(pasteConfigOf(build, setpoint))));
        // The clock's outputs are unwired. The pairing is derived from the three signals and inserter networks.
        hand_windows = Object.fromEntries(config.inserters.map(({ id, source }) => [
            `inserter:${id}`, source.type === "machine" ? output : source.id === 1 ? battery_circuit : steel_engine,
        ]));
    });

    it("holds the recorded clock's windows on all twelve machines", () => {
        const record = JSON.parse(read("record/config-FLYING_ROBOT_FRAME_80.json")) as RecordedClock;
        const windowsOf = (inserter: number) => record.selected_windows[`inserter:${inserter}`].split(",").map(range => {
            const [start, end] = range.split("-").map(Number);
            return { start, end };
        });
        const windows = Object.fromEntries(config.inserters.map(({ id, source }) => [`inserter:${id}`, windowsOf(source.type === "machine" ? 1 : source.id === 2 ? 2 : 3)]));
        expect(Object.keys(windows)).toHaveLength(36);
        expect(record.alternatives.find(({ id }) => id === record.selected)).toMatchObject({ verdict: "stable", rate: 80, window_cycle_ticks: cycle });
        expect(clockFromWindows(config, windows, cycle, quiet).stability_check).toMatchObject({ actual_output_items: 384, expected_output_items: 384, holds: true });
        expect(judgeSharedLanes(config, windows, cycle, quiet).losses).toHaveLength(0);
    });

    it("holds abucnasty's 288-tick clock with the pickups in path order", () => {
        const trial = clockFromWindows(config, hand_windows, cycle, quiet);
        expect(trial.stability_check).toMatchObject({ actual_output_items: 384, expected_output_items: 384, holds: true });
        const judged = judgeSharedLanes(config, hand_windows, cycle, quiet);
        expect(judged.losses).toHaveLength(0);
        expect(judged.output_lines?.statuses).toHaveLength(12);
        expect(judged.output_lines?.statuses.every(({ status }) => status === "graph")).toBe(true);
        expect(judged.output_lines?.misses ?? []).toHaveLength(0);
    });

    it("reproduces the 48 shared-lane losses when path positions are omitted", () => {
        const map_positions = { ...config, inserters: config.inserters.map(inserter => {
            if (inserter.source.type !== "belt") return inserter;
            const { path_position: _position, ...source } = inserter.source;
            return { ...inserter, source };
        }) };
        expect(judgeSharedLanes(map_positions, hand_windows, cycle, quiet).losses).toHaveLength(48);
    });
});
