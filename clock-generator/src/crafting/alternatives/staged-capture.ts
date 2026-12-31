/**
 * What a staged generation (`staged.ts`) observes of the makers it runs: every clock a maker made, captured before any alias filter drops
 * it, and a row for every slot of every pass, saying whether it ran and why not. Off unless a staged generation opens it
 * (`withStagedCapture`), as the maker log is: with none open nothing is captured, no row is built, and nothing a generation computes
 * changes. It only reads what the makers made; it never asks for a run, so it adds no tick.
 */
import { withTickBucket } from "../run-log/tick-ledger";
import type { ClockAlternative, ClockAlternativeRun } from "./alternatives-types";
import type { BlueprintGenerationResult } from "../plan/unclocked-run-types";

/** The layer of an exhaustive generation: 1 is the deeper run as it is, 2 the passes added to it */
export type StagedLayer = 1 | 2;

/**
 * The pass a capture or a tick belongs to: an output-wait pass (`wait:<ticks>`), the pass with no wait restriction (`unrestricted`, also
 * the one pass of a build with no output swing limit), or the work around the
 * passes (`outside`: the shared preflight before them and the selected clock's proof after them)
 */
export type StagedPass = `wait:${number}` | "unrestricted" | "outside";

export type StagedSlotStatus = "attempted" | "inapplicable" | "duplicate" | "deferred" | "excluded";

/** A row of the manifest: one slot in one pass */
export interface StagedSlotRow {
    /** The maker's slot: a definition's id, `primary`, or one of the steps after the definitions (composition, region, witness, tightening) */
    slot: string;
    layer: StagedLayer;
    pass: StagedPass;
    status: StagedSlotStatus;
    /** Why a slot that is not `attempted` did not run, or for a `duplicate`, which slot listed the clock first; null for an attempted slot */
    reason: string | null;
    /** For an attempted or duplicate slot: whether it gave a run (a slot can run and make nothing) */
    made?: boolean;
    /** The definition that ran in the slot, where it is not the slot's own name: the primary slot's (`planned-belt-slack`, `full-hand`, ...) */
    maker?: string;
}

/**
 * What a capture was:
 * - `made`: a clock a maker made and assessed, listed or not;
 * - `alias`: a clock a maker made again that an earlier run had assessed (`assessed` in `runAlternativeOf`): assessed again only where a
 *   check asks for it (`made_assessed`), otherwise an unassessed record of its raw output;
 * - `window_merge`: a verified window merge, the replacement of the exact clock it was made from;
 * - `tightened`: the clock tightening put in place of the selected clock, which stays in the pool.
 */
export type StagedCaptureKind = "made" | "alias" | "window_merge" | "tightened";

export interface StagedCapture {
    kind: StagedCaptureKind;
    /** The slot running when the clock was made (the maker, `timedMaker`) */
    slot: string;
    /** The id of the definition that made it: a child run's (`<id>-per-hand`, `<id>-shared`) differs from its slot */
    maker: string;
    layer: StagedLayer;
    pass: StagedPass;
    /** The run signature the clock was made with (`clockVerificationSignature`) */
    signature: string;
    /** The assessed clock; absent for an alias that was not assessed */
    clock?: ClockAlternative;
    /** The raw output of an alias that was not assessed */
    raw?: BlueprintGenerationResult;
    /** For an alias: the signature of the clock it is the same as */
    aliases?: string;
    /** For a window merge or a tightened clock: the clock it replaces */
    replaces?: ClockAlternative;
}

/** The runs one pass ranked, before tightening: what the selection of that pass chose from (`noteStagedRanked`) */
export interface StagedRanked {
    layer: StagedLayer;
    pass: StagedPass;
    runs: (ClockAlternativeRun | null)[];
}

/** What a staged generation is given */
export interface StagedObserver {
    onCapture(capture: StagedCapture): void;
    onSlot(row: StagedSlotRow): void;
    /** The runs each pass ranked, before tightening */
    onRanked?(ranked: StagedRanked): void;
    /** The output wait of the pass whose selection the generation returned; null where it ended on the pass with no wait */
    onActiveWait?(wait: number | null): void;
}

interface Scope {
    observer: StagedObserver;
    layer: StagedLayer;
    pass: StagedPass;
    slot: string | null;
    /** The definition that ran in a slot of a pass, where the slot named it (`inStagedSlot`) */
    makers: Map<string, string>;
}

let scope: Scope | undefined;

/** Whether a staged generation is observing: where none is, build nothing */
export function stagedCaptureOn(): boolean {
    return scope !== undefined;
}

/** Runs `work` observed by `observer`, in `layer`, its ticks in the bucket `outside` until a pass names its own. Not nested. */
export function withStagedCapture<T>(observer: StagedObserver, layer: StagedLayer, work: () => T): T {
    if (scope !== undefined) throw new Error("A staged generation is already observing.");
    scope = { observer, layer, pass: "outside", slot: null, makers: new Map() };
    try {
        return work();
    } finally {
        scope = undefined;
    }
}

/** Runs `work` with its staged capture calls held so a caller can replay only the winning attempt */
export function heldStagedCaptures<T>(work: () => T): { value: T; flush: () => void } {
    const outer = scope;
    if (outer === undefined) return { value: work(), flush: () => {} };
    const replayed: (() => void)[] = [];
    scope = {
        ...outer,
        observer: {
            onCapture: capture => replayed.push(() => outer.observer.onCapture(capture)),
            onSlot: row => replayed.push(() => outer.observer.onSlot(row)),
            ...(outer.observer.onRanked && { onRanked: ranked => replayed.push(() => outer.observer.onRanked!(ranked)) }),
            ...(outer.observer.onActiveWait && { onActiveWait: wait => replayed.push(() => outer.observer.onActiveWait!(wait)) }),
        },
    };
    try {
        return { value: work(), flush: () => replayed.forEach(run => run()) };
    } finally {
        scope = outer;
    }
}

/** Runs the generation of another build unobserved and with its gates as they are outside a staged generation; its ticks still count to the pass */
export function withoutStagedCapture<T>(work: () => T): T {
    const outer = scope;
    scope = undefined;
    try {
        return work();
    } finally {
        scope = outer;
    }
}

/**
 * Runs `work` in `layer` of the staged generation observing. In layer 2 the gates are open (`stagedGatesOpen`): its passes run every slot
 * the policy's definitional caps allow.
 */
export function inStagedLayer<T>(layer: StagedLayer, work: () => T): T {
    const own = scope;
    if (own === undefined) throw new Error("No staged generation is observing.");
    const before = own.layer;
    own.layer = layer;
    try {
        return work();
    } finally {
        own.layer = before;
    }
}

/**
 * Whether the gates of a generation are open: in layer 2 of an exhaustive generation, every search, fallback and wake-less fallback runs,
 * the region step and the witness run wherever they are eligible, no confirmation cut ends a search, and nothing is tightened
 */
export function stagedGatesOpen(): boolean {
    return scope?.layer === 2;
}

/** The tick bucket of a layer and pass (`withTickBucket`), as the `stage_ticks` event names it */
export function tickBucketOf(layer: StagedLayer, pass: StagedPass): string {
    return `layer${layer}:${pass}`;
}

/**
 * Runs `work` as the work around the passes, where a staged generation observes: its captures and ticks go to the pass `outside`.
 * Without one it runs `work` as it is.
 */
export function inStagedOutside<T>(work: () => T): T {
    return inStagedPass("outside", work);
}

/** Runs `work` as one pass, where a staged generation observes: its captures, rows and ticks go to that pass. Without one it runs `work` as it is. */
export function inStagedPass<T>(pass: StagedPass, work: () => T): T {
    const own = scope;
    if (own === undefined) return work();
    const before = own.pass;
    own.pass = pass;
    try {
        return withTickBucket(tickBucketOf(own.layer, pass), work);
    } finally {
        own.pass = before;
    }
}

/**
 * Runs `work` as a slot: the clocks made in it are credited to that slot. The scopes nest; the innermost slot is the one credited.
 * `maker` names the definition that runs in it where that is not the slot's own name; the slot's row in the pass names it.
 */
export function inStagedSlot<T>(slot: string, work: () => T, maker?: string): T {
    const own = scope;
    if (own === undefined) return work();
    const before = own.slot;
    own.slot = slot;
    if (maker !== undefined && maker !== slot) own.makers.set(`${own.layer}:${own.pass}:${slot}`, maker);
    try {
        return work();
    } finally {
        own.slot = before;
    }
}

/** Captures what a maker made, where a staged generation observes */
export function captureStaged(capture: Omit<StagedCapture, "slot" | "layer" | "pass">): void {
    const own = scope;
    if (own === undefined) return;
    own.observer.onCapture({ ...capture, slot: own.slot ?? capture.maker, layer: own.layer, pass: own.pass });
}

/** A row of the manifest for a slot of the pass running, where a staged generation observes */
export function noteStagedSlot(slot: string, status: StagedSlotStatus, reason: string | null, made?: boolean): void {
    const own = scope;
    if (own === undefined) return;
    const maker = own.makers.get(`${own.layer}:${own.pass}:${slot}`);
    own.observer.onSlot({ slot, layer: own.layer, pass: own.pass, status, reason, ...(made !== undefined && { made }), ...(maker !== undefined && { maker }) });
}

/**
 * The rows of the slots that ran in the pass running, from its runs in the order the selection lists them (`combineClockAlternativeRuns`):
 * a run whose every clock merged away as the same as an earlier run's, or whose signature an earlier run of the list has, is a `duplicate`;
 * any other run, and a slot that ran and gave none, is `attempted`.
 */
export function noteStagedRuns(slots: readonly { slot: string; run: ClockAlternativeRun | null; ran: boolean }[]): void {
    if (scope === undefined) return;
    const first = new Map<string, string>();
    const signatures = (run: ClockAlternativeRun): string[] => [run.signature, ...(run.also ?? []).flatMap(signatures)];
    for (const { slot, run, ran } of slots) {
        if (!ran) continue;
        if (run === null) {
            noteStagedSlot(slot, "attempted", null, false);
            continue;
        }
        const earlier = first.get(run.signature);
        if (earlier !== undefined) noteStagedSlot(slot, "duplicate", `the same run signature as slot ${earlier}, listed first`, true);
        else if (run.merged_away !== undefined && run.alternatives.length === 0 && (run.also?.length ?? 0) === 0) {
            noteStagedSlot(slot, "duplicate", "every clock it made is one an earlier run assessed (merged away)", true);
        } else noteStagedSlot(slot, "attempted", null, true);
        for (const signature of signatures(run)) if (!first.has(signature)) first.set(signature, slot);
    }
}

/** The runs the pass running ranked, before tightening, where a staged generation observes */
export function noteStagedRanked(runs: readonly (ClockAlternativeRun | null)[]): void {
    const own = scope;
    if (own === undefined) return;
    own.observer.onRanked?.({ layer: own.layer, pass: own.pass, runs: [...runs] });
}

/** The output wait of the pass whose selection the generation returns, where a staged generation observes */
export function noteStagedActiveWait(wait: number | null): void {
    scope?.observer.onActiveWait?.(wait);
}
