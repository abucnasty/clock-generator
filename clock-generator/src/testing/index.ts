/**
 * Test-support entry, Node only: what the UI's tests need from the compiled engine and that no product entry gives.
 * Product code never loads it. Unlike the root entry, it sets no default game data and installs no native simulator.
 */

import * as trial_long_run from "../crafting/trial/trial-long-run";
import * as unclocked_run from "../crafting/plan/unclocked-run";
import * as trial_as_built from "../crafting/trial/trial-as-built";
import * as generate_clock from "../crafting/generate/generate-clock";
import * as tighten_verified_clock from "../crafting/generate/tighten-verified-clock";
import * as priced_proof from "../crafting/trial/priced-proof";
import * as disturbance_trial from "../crafting/trial/disturbance-trial";
import * as copies_verdict from "../crafting/shared-lanes/copies-verdict";
import { buildAsBuiltConfig } from "../crafting/trial/trial-core";
import { requestOf } from "../crafting/plan/run-backend";
import type { RunOptions } from "../crafting/plan/unclocked-run-types";
import type { Config } from "../config/schema";
import { OpenRange } from "../data-types";

/** The named example configs, and the Node loader that reads a config file as the engine's own tests do */
export { config_paths } from "../config/config-paths";
export { loadConfigFromFile, parseConfig } from "../config/loader";
export { closedWindowsOfClock } from "../config/outside-supply";
export { carriedItemsOf } from "../entities/traits/build-traits";

/**
 * The engine functions that the worker tests replace with spies or call directly.
 * Each value is the module's own exports object: the compiled engine calls through it, so a spy on it changes what the
 * worker runs. Load this entry with Node's `require` (or `createRequire`) to get the modules the built worker engine
 * runs. The types name only the functions the tests use.
 */
export interface EngineSeams {
    trial: Pick<typeof trial_long_run, "wakeUpsFromStartsOf" | "disturbanceTrialOf">;
    plan: Pick<typeof unclocked_run, "clockFromWindows">;
    checks: Pick<typeof trial_as_built, "verifiedCheck">;
    generator: Pick<typeof generate_clock, "generateClockWithSwingBackoff">;
    tightener: Pick<typeof tighten_verified_clock, "tightenInPasses">;
    proof: Pick<typeof priced_proof, "hasPricedProof">;
    disturbance: Pick<typeof disturbance_trial, "reportOf">;
    copies: Pick<typeof copies_verdict, "verdictWithCopies" | "buildFeeders">;
}

export function engineSeams(): EngineSeams {
    return {
        trial: trial_long_run,
        plan: unclocked_run,
        checks: trial_as_built,
        generator: generate_clock,
        tightener: tighten_verified_clock,
        proof: priced_proof,
        disturbance: disturbance_trial,
        copies: copies_verdict,
    };
}

/**
 * The config wired the way the blueprint wires the given decider windows, as a recording names them:
 * for each decider id, open ranges "start-end" separated by commas.
 */
export function asBuiltConfigOf(config: Config, windows: Readonly<Record<string, string>>, window_cycle_ticks: number): Config {
    const decider_windows = new Map(Object.entries(windows).map(([id, spec]) => [
        id, spec.split(",").map(part => {
            const [start, end] = part.split("-").map(Number);
            return OpenRange.from(start, end);
        }),
    ]));
    return buildAsBuiltConfig(config, decider_windows, window_cycle_ticks);
}

/** The request text the core runs for the config: the Node add-on and the browser WASM take the same text. */
export function coreRequestOf(config: Config, options: RunOptions, members?: Record<string, boolean>): string {
    return requestOf(config, options, members).text;
}
