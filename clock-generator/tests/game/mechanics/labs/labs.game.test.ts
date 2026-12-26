import {expect, test} from "vitest";
import {LAB_RUNS} from "./cases";
import {playLabRun} from "./play";
import {parseRecording} from "./recording";

/**
 * Biolabs and the inserters that fill them, many to a game, read in every tick (probe.lua). Each run's recording is written to
 * LABS_CAPTURE_DIR/<run>/<run>.json.zst when it is named; recordings/ holds the ones the offline checks (recordings.test.ts)
 * read. See README.md.
 */
for (const run of LAB_RUNS) test(`labs: ${run.name}`, async context => {
    const recording = parseRecording(await playLabRun(run, context));
    expect(recording.problem).toBeUndefined();
    expect(recording.ticks).toBe(run.ticks);
    for (const cell of run.cells) {
        expect(recording.cells[cell.name].t.length, cell.name).toBeGreaterThanOrEqual(cell.until ?? run.ticks);
        if (cell.mode !== "run") expect(recording.trials[cell.name].length, cell.name).toBe(run.stocks.length);
    }
    for (const row of run.rows ?? []) expect(recording.rows![row.name].t.length, row.name).toBeGreaterThanOrEqual(row.until ?? run.ticks);
}, 2_000_000);
