import {test} from "vitest";
import {FUEL_RUNS} from "./cases";
import {DETAIL_RUNS} from "./detail-cases";
import {playRun} from "./play-run";

/**
 * Burner machines and drills, many to a game run, logged every tick (probe.lua). Each run's recording is written to
 * FUEL_CAPTURE_DIR/<run>/<run>.json.zst when it is named; recordings/ holds the ones the offline checks (recordings.test.ts) read.
 * See README.md.
 */
for (const run of [...FUEL_RUNS, ...DETAIL_RUNS]) test(`burners: ${run.name}`, context => playRun(run, context), 1_000_000);
