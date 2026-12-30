import type { Config } from 'clock-generator/browser';
import type { KeptBuildPicture } from './layoutBuildPicture';
import { generatedForOf, type GeneratedFor } from './resultsStaleness';

/** The offer under the clock table when the slower searches were left out */
export const DEEPER_SEARCH_OFFER = 'We stopped once we found a working clock. A deeper, slower search might find one with fewer wakeups.';

export const DEEPER_SEARCH_BUTTON = 'Search deeper';

export const DEEPER_SEARCH_KEEP_ON = 'Always search deeper for this build';

export const DEEPER_SEARCH_KEEP_ON_NOTE = 'With Search deeper, also turns on "Search for fewer wakeups" in Advanced.';

/** Said when Search deeper turns that switch on: with no Undo, which would put the results of its run out of date */
export const DEEPER_SEARCH_KEPT_ON = 'Search for fewer wakeups is on for this build.';

/** Said while a run that searches deeper goes */
export const DEEPER_SEARCH_SEARCHING = 'Searching deeper… this can take several times longer.';

/** " Recommended is now {label}." after a deeper search; nothing when no clock is recommended */
const recommendedNow = (label: string | null) => label === null ? '' : ` Recommended is now ${label}.`;

/** Said after a deeper search for one run */
export const deeperSearchDoneOnce = (label: string | null) =>
    `We searched deeper for this run. These clocks include the slower searches.${recommendedNow(label)}`;

/** Said after every run while "Search for fewer wake-ups" is on */
export const deeperSearchDoneKept = (label: string | null) =>
    `Deeper search is on for this build.${recommendedNow(label)} To stop it, turn off "Search for fewer wakeups" under Advanced.`;

/**
 * What the notice under the clock table says: nothing, the offer, that a run searching deeper is going, or that the
 * run searched deeper
 */
export type DeeperSearchNoticeKind = 'none' | 'offer' | 'searching' | 'searched-once' | 'searched-kept';

/** `config` with "Search for fewer wake-ups" on; a copy, and the same again when it already is */
export function withDeeperSearch(config: Config): Config {
    return { ...config, overrides: { ...config.overrides, search_for_fewer_wake_ups: true } };
}

/**
 * What a generation of the form's `config` runs: the config the engine is given (with the deeper search when
 * `searchDeeper`, for this run only), what the results are recorded as made for, and whether the searches run because
 * they were asked for. The record is the form's config, not the engine's, so a one-run deeper search does not make
 * the results look out of date the moment they arrive. `picture` is the build as it is drawn, kept with that record.
 */
export function planGenerationRun(
    config: Config,
    search_deeper: boolean,
    picture: KeptBuildPicture | null = null,
): { engine_config: Config; generated_for: GeneratedFor; searched_deeper: boolean } {
    const engine_config = search_deeper ? withDeeperSearch(config) : config;
    return {
        engine_config,
        generated_for: { ...generatedForOf(config), ...(picture !== null && { picture }) },
        searched_deeper: engine_config.overrides?.search_for_fewer_wake_ups === true,
    };
}

/**
 * Which notice shows under the clock table. Nothing while the results are out of date; while a generation runs, that
 * it searches deeper when it does, and otherwise nothing; after a run that searched deeper, whether it was for that run
 * or is kept on (`keptOn`, the form's switch); otherwise the offer when a search was left out.
 */
export function deeperSearchNoticeOf(state: {
    searches_skipped: boolean;
    searched_deeper: boolean;
    kept_on: boolean;
    is_running: boolean;
    stale: boolean;
}): DeeperSearchNoticeKind {
    if (state.stale) {
        return 'none';
    }
    if (state.is_running) {
        return state.searched_deeper ? 'searching' : 'none';
    }
    if (state.searched_deeper) {
        return state.kept_on ? 'searched-kept' : 'searched-once';
    }
    return state.searches_skipped ? 'offer' : 'none';
}
