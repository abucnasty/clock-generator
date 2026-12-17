/**
 * The hash of what a check of the shared lanes judged (`judged_config_sha256` on each lane row, checked-lanes.ts): the SHA-256 of
 * the check's own key (`sharedLaneJudgedKeyOf`, shared-lane-trial.ts), which is the run memo's key of the check wherever the run
 * memo keeps one. So two rows with one hash ran the same check: the same judged config (its output swings among them), the same
 * feeders, the same order of the window deciders (its wiring), the same windows and the same window cycle. Where the key cannot be
 * built, there is no hash, and the row says why (`judged_config_unavailable`): two different checks never share one. Plain
 * TypeScript with no Node import (common/sha256.ts), so the browser's worker gives the same hash. It runs no simulator: 0 ticks.
 */
import type { Config } from "../config";
import { sha256 } from "../common/sha256";
import type { WindowCycle } from "../common/subtick-window-cycle";
import type { SerializableClockWindows } from "./clock";
import type { LaneFeeders } from "./shared-lane-model";
import { type JudgedCheckKey, type JudgedKeyUnavailable, sharedLaneJudgedKeyOf } from "./shared-lane-trial";

/** Why a row has no hash: building the key of its check threw, or the key holds a value it cannot write */
export type JudgedConfigUnavailable = JudgedKeyUnavailable;

/** The hash of a check of the shared lanes, or why it has none: spread onto a lane row as it is */
export type JudgedConfigHash = { judged_config_sha256: string; judged_config_unavailable?: undefined }
    | { judged_config_unavailable: JudgedConfigUnavailable; judged_config_sha256?: undefined };

/** What a check of the shared lanes is given: the judged config, the windows, the window cycle and the feeders of the lanes */
export interface JudgedConfigInput {
    config: Config;
    windows: SerializableClockWindows;
    window_cycle: WindowCycle;
    feeders?: LaneFeeders;
}

/** The hashes of the latest keys: a clock is judged by several makers in a generation, and its key is long */
const CACHE_SIZE = 64;
const hashes = new Map<string, string>();

/** The SHA-256 of a key, kept for the latest keys */
function hashOfKey(key: string): string {
    const known = hashes.get(key);
    if (known !== undefined) return known;
    const made = sha256(key);
    if (hashes.size >= CACHE_SIZE) hashes.delete(hashes.keys().next().value!);
    hashes.set(key, made);
    return made;
}

/** The hash of a check from its key (`sharedLaneJudgedKeyOf`), or why it has none */
export function judgedConfigHashOfKey(key: JudgedCheckKey): JudgedConfigHash {
    return "key" in key ? { judged_config_sha256: hashOfKey(key.key) } : { judged_config_unavailable: key.unavailable };
}

/** The hash of the check of the shared lanes given `input` (see the module's description); never throws */
export function judgedConfigHashOf(input: JudgedConfigInput): JudgedConfigHash {
    return judgedConfigHashOfKey(sharedLaneJudgedKeyOf(input.config, input.windows, input.window_cycle, input.feeders));
}
