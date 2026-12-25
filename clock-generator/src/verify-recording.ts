import fs from "fs/promises";
import { argValue } from "./cli-arguments";
import { loadConfigFromFile } from "./config/loader";
import "./data/factorio-data-file";
import { EntityId } from "./entities";
import { generateClockAlternatives } from "./crafting/alternatives/alternatives";
import { withExportedWiring } from "./crafting/trial/trial-core";
import { compareWithExportedClocks, formatExportedClockReport } from "./verification/compare";
import { compareRecordings, formatRecordingComparison } from "./verification/compare-recordings";
import { matchRecordingToConfig } from "./verification/entity-matching";
import { parseRecording } from "./verification/recording";
import { matchOfSimulatedRecording, simulateRecording } from "./verification/simulated-recording";

/** The simulated run is this many times as long as the recording, and its first third is left out as its start-up */
const SIMULATED_TO_RECORDED_TICKS = 1.5;
const SIMULATED_SETTLE_SHARE = 3;

async function main() {
    const config_path = argValue(process.argv, "config");
    const recording_path = argValue(process.argv, "recording");
    if (!config_path || !recording_path) {
        console.error("Usage: npm run verify -- --config=<config.json> --recording=<recording.json> [--alternative=<id, label or index>] [--overrides='{\"terminal_swing_count\":2}'] [--items-tolerance=0.5] [--state-agreement=0.95]");
        console.error("  --alternative: the clock that was built, as listed by the UI (default: the one it selects), e.g. planned-belt-slack or 'Takt Batches: 5 output swings each output cycle'");
        console.error("  --items-tolerance: items a period an inserter or machine may differ by between the game and the simulator");
        console.error("  --state-agreement: share of the time an entity has to show the same state in both not to be marked DIFF");
        process.exit(2);
    }
    const options = {
        items_tolerance: Number(argValue(process.argv, "items-tolerance") ?? 0.5),
        state_agreement: Number(argValue(process.argv, "state-agreement") ?? 0.95),
    };

    const loaded = await loadConfigFromFile(config_path);
    // e.g. the swing count of the clock alternative that was built in game
    const overrides = argValue(process.argv, "overrides");
    const config = overrides ? { ...loaded, overrides: { ...loaded.overrides, ...JSON.parse(overrides) } } : loaded;
    const recording = parseRecording(JSON.parse(await fs.readFile(recording_path, "utf-8")));

    // Keep generator messages out of the recording comparison report.
    const log = console.log;
    const warn = console.warn;
    console.log = () => {};
    console.warn = () => {};
    const quietly = <T>(run: () => T): T => {
        console.log = () => {};
        console.warn = () => {};
        try {
            return run();
        } finally {
            console.log = log;
            console.warn = warn;
        }
    };
    const alternatives = quietly(() =>
        generateClockAlternatives(config, { verify_as_built: true, logger: { log: () => {}, warn: () => {}, error: console.error, debug: () => {} } }));
    const wanted = argValue(process.argv, "alternative");
    const alternative = wanted === undefined
        ? alternatives.alternatives[alternatives.selected_index]
        : alternatives.alternatives.find((it, index) => it.id === wanted || it.label === wanted || it.label.startsWith(wanted) || String(index) === wanted);
    if (!alternative) {
        console.error(`No clock alternative "${wanted}". Alternatives: ${alternatives.alternatives.map((it, index) => `${index}: ${it.id} (${it.label})`).join("; ")}`);
        process.exit(2);
    }
    console.log(`Clock alternative: ${alternative.label} (${alternative.id}), ${alternative.verdict} as built`);
    const result = alternative.result;

    // The clock that was built: the subtick clock counts the whole ticks a fractional window cycle repeats after, and the
    // clock rounded down runs every window cycle that much short
    const planned_window_cycle = result.simulation_duration.ticks;
    const subtick = alternative.id.endsWith("-subtick") ? result.subtick : undefined;
    const window_cycle_ticks = subtick || Number.isInteger(planned_window_cycle) ? planned_window_cycle : Math.floor(planned_window_cycle);
    const clock_ticks = subtick ? subtick.clock.window_cycle_ticks : window_cycle_ticks;
    const expected_output_per_window_cycle = result.stability_check.expected_output_items * clock_ticks / planned_window_cycle;

    // the settled clock on its own, as the blueprint runs it in the game, and not the plan the windows were taken from
    const replay = withExportedWiring(config, result, subtick === undefined);
    const simulated = quietly(() =>
        simulateRecording(replay, result.clock_windows, window_cycle_ticks, Math.ceil(recording.sample_count * SIMULATED_TO_RECORDED_TICKS), clock_ticks));
    const match = matchRecordingToConfig(recording, config);
    const free_running_inserter_ids = new Set(config.inserters.map((inserter, index) => inserter.id ?? index + 1)
        .filter(id => result.unplanned_inserter_clocks?.[EntityId.forInserter(id).id]?.own_clock));

    console.log("");
    console.log("Entity mapping (recorded -> config):");
    console.log(`  machines:  ${Array.from(match.machines).map(([r, c]) => `${r}->${c}`).join(", ")}`);
    console.log(`  inserters: ${Array.from(match.inserters).map(([r, c]) => `${r}->${c}`).join(", ")}`);
    console.log("");

    const exported = compareWithExportedClocks(recording, config, result, match);
    formatExportedClockReport(exported).forEach(line => console.log(line));

    const report = compareRecordings(
        { recording, match },
        { recording: simulated, match: matchOfSimulatedRecording(simulated), from_sample: Math.floor(simulated.sample_count / SIMULATED_SETTLE_SHARE) },
        config,
        { ...options, expected_output_per_window_cycle, free_running_inserter_ids },
    );
    report.issues.push(...exported.issues);
    formatRecordingComparison(report, options).forEach(line => console.log(line));
    process.exit(report.issues.length === 0 ? 0 : 1);
}

main().catch(error => {
    console.error(error);
    process.exit(2);
});
