/**
 * Who watches the checks of the shared lanes a generation makes (`GenerateClockOptions.on_lane_check`): every call that makes a
 * clock's lane rows, those of the region layer, the tightening and the makers' own judgements among them, and the calls that make
 * none. Observer only: an event is made from what the call made already, at 0 simulated ticks, and changes no row, verdict or
 * ranking. With no observer, no event is made and nothing more is worked out. An error the observer throws goes to the logger.
 */
import { default_logger, type Logger } from "../../common/logger";
import type { CheckedLaneRow } from "./checked-lanes-types";
import type { OutputLinesStatus } from "../plan/core-result";
import type { CopiesFailureCause } from "../assessment";

/**
 * Where a check of the shared lanes was called: `main` a maker of the build, `region_cut` a maker of a region's cut group,
 * `region_lift` the listing of a region clock lifted to the whole build and the lift's own judgement, `tighten` the tightening
 * of the selected clock, `internal` a maker's own judgement of a clock it makes (Coordinated Sources)
 */
export type LaneCheckScope = "main" | "region_cut" | "region_lift" | "tighten" | "internal";

/** One call that made, or did not make, a clock's lane rows */
export interface LaneCheckEvent {
    scope: LaneCheckScope;
    /** The clock: the alternative's id at a maker, the windows and window cycle at a maker's own judgement */
    clock_id: string;
    maker: string;
    /** The hash of what the check judged (judged-config-hash.ts); absent where its key cannot be built */
    judged_config_sha256?: string;
    judged_config_unavailable?: CheckedLaneRow["judged_config_unavailable"];
    outcome: "rows" | "null";
    /**
     * Where no rows were made: `single_copy_no_shared_lanes` a build of one copy with no lane several of its inserters use;
     * `unjudged_rounded_output_lines` a clock rounded down and not run on its own window cycle, whose output lines are not judged;
     * `one_copy_does_not_hold` a clock a maker judges that does not hold on one copy, so its copies are not checked
     */
    null_reason?: "single_copy_no_shared_lanes" | "unjudged_rounded_output_lines" | "one_copy_does_not_hold";
    /** At a maker's own judgement whose clock does not hold with the copies: a swing lost on a shared lane, or a trial on the copies a copy is not back from */
    copies_failure_cause?: CopiesFailureCause;
    rows: CheckedLaneRow[];
    output_lines_statuses?: OutputLinesStatus[];
}

export type LaneCheckObserver = (event: LaneCheckEvent) => void;

let observer: { on: LaneCheckObserver; logger: Logger } | undefined;
let scope: LaneCheckScope = "main";

/**
 * Runs `work` with `on` watching its checks of the shared lanes, from the scope `main`. With no `on`, or the one already
 * watching, the watch and scope that are set stay: a generation inside another (a region's cut group) keeps the outer's.
 */
export function withLaneCheckObserver<T>(on: LaneCheckObserver | undefined, logger: Logger | undefined, work: () => T): T {
    if (on === undefined || observer?.on === on) return work();
    const outer = observer, outer_scope = scope;
    observer = { on, logger: logger ?? default_logger };
    scope = "main";
    try {
        return work();
    } finally {
        observer = outer;
        scope = outer_scope;
    }
}

/** Runs `work` with its checks of the shared lanes in `inner` (`LaneCheckScope`); the outer scope comes back after it */
export function withLaneCheckScope<T>(inner: LaneCheckScope, work: () => T): T {
    const outer = scope;
    scope = inner;
    try {
        return work();
    } finally {
        scope = outer;
    }
}

/** Whether an observer watches: only then is an event made */
export function laneCheckObserved(): boolean {
    return observer !== undefined;
}

/** Runs `work` with its lane check events held so a caller can replay only the winning attempt's events */
export function heldLaneChecks<T>(work: () => T): { value: T; flush: () => void } {
    const outer = observer;
    if (outer === undefined) return { value: work(), flush: () => {} };
    const events: LaneCheckEvent[] = [];
    observer = { on: event => events.push(event), logger: outer.logger };
    try {
        return { value: work(), flush: () => events.forEach(event => outer.on(event)) };
    } finally {
        observer = outer;
    }
}

/**
 * Gives the observer the event `make` makes, in the scope that is set. Nothing is made where none watches. An error of `make`
 * or of the observer goes to the logger and nowhere else.
 */
export function emitLaneCheck(make: () => Omit<LaneCheckEvent, "scope">): void {
    const watching = observer;
    if (watching === undefined) return;
    try {
        // a copy: what the observer does with the event never reaches the result
        watching.on(structuredClone({ scope, ...make() }));
    } catch (error) {
        watching.logger.error(`The observer of the lane checks failed: ${error instanceof Error ? error.message : String(error)}`);
    }
}
