import type { Config } from '../../config';
import type { Logger } from '../../common/logger';
import type { OpenRange } from '../../data-types';
import { Entity } from '../../entities';
import { withWitnessDeciderOrder } from '../installation';
import type { FractionalSwings } from '../plan/unclocked-run-types';
import { createEntityRegistryFromConfig } from '../sequence/config-registry';
import { quietLogger, runClockOnBuild, type ClockTrialOptions } from './trial-core';
import { FREE_RUNNING_CHECK_TICKS, longRunOfFreeRunningBuild, withLongRunsEndedWhereTheyFail } from './trial-long-run';

/**
 * The last check of the selected clock (docs/stability.md): a longer run from the start every clock is judged from, then runs
 * from a build that filled up without its clock, with the clock at places spread evenly over its window cycle. A clock can
 * hold in every check before it and fall short here: it loses a hand only every hundred window cycles, or only when the
 * build is full as the clock starts. The places are a sample, so the check proves nothing of the places between them.
 */

/** One tick more than the usual long run, which is what lifts its cap of 120 window cycles (`longRunWindowCyclesOf`) */
const JUDGED_START_TICKS = FREE_RUNNING_CHECK_TICKS + 1;

/** Half an hour of game time: a loss from a full build can begin a hundred window cycles after the start */
const FULL_START_TICKS = 3 * FREE_RUNNING_CHECK_TICKS;

/** Places in the window cycle that the clock starts at on a full build */
const FULL_START_PLACES = 16;

/** The clock as it is exported, on the config its other checks run on */
export interface CheckedClock {
    config: Config;
    windows: Map<string, OpenRange[]>;
    window_cycle_ticks: number;
    /** What the clock counts before it starts again, in parts of a tick: `scale` window cycles in `ticks` whole ticks */
    counter: { ticks: number; scale: number };
    expected_output_items: number;
    swings: FractionalSwings;
    /** The clock was made from an output witness, whose deciders are built in an order of their own */
    witness_decider_order?: boolean;
}

/** How a run starts: `judged` is the start every clock is judged from (`overrides.judged_start`), `full` a build that filled until its output was blocked */
export interface CheckedStart {
    build: "judged" | "full";
    /** Where the clock stands at the first tick, in the parts of its counter */
    place: number;
}

export interface ClockLoss {
    start: CheckedStart["build"];
    /** The tick of its window cycle the clock stood at when the run started */
    clock_tick: number;
    /** What the clock makes from this start, a window cycle on average */
    output_items_per_window_cycle: number;
}

/** `none`: a run gave no answer, which says nothing about the clock */
export type SelectedClockCheck = { answer: "holds" } | { answer: "none" } | { answer: "falls_short"; loss: ClockLoss };

/** The places a clock starts at on a full build: evenly over its counter, or every one of a counter with fewer */
export function startPlacesOf(counter_ticks: number): number[] {
    const count = Math.min(FULL_START_PLACES, counter_ticks);
    return Array.from({ length: count }, (_, index) => Math.round(index * counter_ticks / count));
}

/**
 * Whether a clock that came up `missing` items short over a number of window cycles loses for good: more than a hand is
 * missing, and over twice as many window cycles more than half as much again. A dip that passes adds nothing to it.
 */
export function lossGoesOn(missing: number, missing_in_twice: number, hand: number): boolean {
    return missing > hand && missing_in_twice > 1.5 * missing;
}

/** What the clock loses from one start; null where it holds, `"none"` where it has no long run */
export function lossFrom(clock: CheckedClock, start: CheckedStart, logger: Logger): ClockLoss | null | "none" {
    const { config, windows, window_cycle_ticks, counter, expected_output_items } = clock;
    const full = start.build === "full";
    const quiet = quietLogger(logger);
    const options: ClockTrialOptions = {
        ...clock.swings,
        // the run that fills the build takes no exact window cycle, which says nothing of one of whole ticks
        ...(full && Number.isInteger(window_cycle_ticks) && { exact_window_cycle: undefined }),
        ...(full && { keep_output_buffers: true, cold_start: false }),
        main_clock_shift: (counter.ticks - start.place) % counter.ticks / counter.scale,
    };
    const check_ticks = full ? FULL_START_TICKS : JUDGED_START_TICKS;
    return withWitnessDeciderOrder(clock.witness_decider_order === true, () => {
        const run = withLongRunsEndedWhereTheyFail(() =>
            longRunOfFreeRunningBuild(config, windows, window_cycle_ticks, expected_output_items, quiet, check_ticks, options, "hands"));
        if (run === null) return "none";
        if (run.keeps_up) return null;
        const clock_tick = start.place / counter.scale;
        const at = `from the ${start.build} start with the clock at tick ${clock_tick}`;
        // a run that repeats does for good what it did
        if (run.proven) return { start: start.build, clock_tick, output_items_per_window_cycle: run.output_items_per_window_cycle };
        // counted again over whole counters, after as many window cycles as the run had
        const cycles = Math.ceil(check_ticks / window_cycle_ticks / counter.scale) * counter.scale;
        const missingIn = (window_cycles: number) => expected_output_items * window_cycles - runClockOnBuild(config, windows, window_cycle_ticks, quiet, {
            ...options, warmup_window_cycles: cycles, simulate_window_cycles: window_cycles, factorio_states: false, record_histories: false,
        }).stability_check.actual_output_items;
        const hand = Math.max(1, ...createEntityRegistryFromConfig(config).getAll().filter(Entity.isInserter).map(it => it.metadata.stack_size));
        const missing = missingIn(cycles);
        if (missing <= hand || !lossGoesOn(missing, missingIn(2 * cycles), hand)) {
            logger.log(`Longer run ${at}: it fell short, and the loss does not go on`);
            return null;
        }
        logger.log(`Longer run ${at}: ${missing} of ${expected_output_items * cycles} items missing over ${cycles} window cycles, and the loss goes on`);
        return { start: start.build, clock_tick, output_items_per_window_cycle: expected_output_items - missing / cycles };
    });
}

/** Tries the clock from each start until one falls short or gives no answer; `report` is told how many of them are done */
export function checkSelectedClock(clock: CheckedClock, logger: Logger, report?: (done: number, of: number) => void): SelectedClockCheck {
    const starts: CheckedStart[] = [{ build: "judged", place: 0 },
        ...startPlacesOf(clock.counter.ticks).map(place => ({ build: "full" as const, place }))];
    for (const [index, start] of starts.entries()) {
        const loss = lossFrom(clock, start, logger);
        if (loss === "none") return { answer: "none" };
        if (loss !== null) return { answer: "falls_short", loss };
        report?.(index + 1, starts.length);
    }
    return { answer: "holds" };
}
