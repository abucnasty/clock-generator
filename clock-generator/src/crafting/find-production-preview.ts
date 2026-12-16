import type { WindowCycle } from "../common/subtick-window-cycle";
import { windowCycleTicks } from "../common/subtick-window-cycle";
import type { Config } from "../config";
import { rateDecimal } from "../config/setpoint-rate";
import type { OpenRange } from "../data-types";
import { EntityId } from "../entities/entity-id";
import type { ClockAlternative, ClockAlternativeRun } from "./alternatives";
import { shiftRangesForCircuitLatency, type SerializableClockWindows } from "./clock";
import { findTopologyOf } from "./find-topology";
import type { OutputSwingPass } from "./output-swing-pass";
import { canRecommendClock, qualifiesForFind, TARGET_RATE_TOLERANCE } from "./rank";
import { ticksSoFar } from "./tick-ledger";
import type { AsBuiltStabilityCheck } from "./trial";

import { type FindConfirmation, type FindPreviewEvent, type FindPreviewIssued, type FindWithdrawal } from "./find-preview-events";

export interface FindPreviewObserver {
    run: string;
    pass?: number;
    task?: string;
    on_preview?: (event: FindPreviewEvent) => void;
    on_confirmed?: (clock: FindConfirmation) => void;
    on_examined?: (clock: { id: string; qualifies: boolean; copies_not_judged?: number[] }) => void;
}

interface PreviewScope {
    observer: FindPreviewObserver;
    pass: number;
    next: number;
    maker?: string;
    find_done: boolean;
    trial: boolean;
    previews: Map<string, FindPreviewIssued>;
    checks: WeakMap<AsBuiltStabilityCheck, FindPreviewIssued>;
    judged: WeakMap<SerializableClockWindows, { config: Config; pass?: OutputSwingPass }>;
}

let scope: PreviewScope | undefined;

export function withFindPreview<T>(observer: FindPreviewObserver | undefined, work: () => T): T {
    if (observer === undefined) return work();
    const previous = scope;
    scope = { observer, pass: observer.pass ?? 0, next: 0, find_done: false, trial: false,
        previews: new Map(), checks: new WeakMap(), judged: new WeakMap() };
    try {
        const result = work();
        withdrawFindPreviews("dropped");
        return result;
    } catch (error) {
        withdrawFindPreviews("exception");
        throw error;
    } finally {
        scope = previous;
    }
}

export function nextFindPreviewPass(): void {
    if (scope === undefined) return;
    withdrawFindPreviews("replaced");
    scope.pass++;
}

/** Keep the ordinary arrival callback while the Find observer is outside the current stage. */
export function withoutFindPreview<T>(work: () => T): T {
    const previous = scope;
    scope = undefined;
    try {
        return work();
    } finally {
        scope = previous;
    }
}

/** Only the makers' clock checks issue previews. Quick probes and nested checks use their regular paths. */
export function inFindMaker<T>(maker: string, work: () => T): T {
    if (scope === undefined) return work();
    const previous = scope.maker;
    scope.maker = maker;
    try {
        return work();
    } finally {
        scope.maker = previous;
    }
}

export function withFindProductionTrial<T>(work: () => T): T {
    if (scope?.observer.on_preview === undefined || scope.find_done) return work();
    const previous = scope.trial;
    scope.trial = true;
    try {
        return work();
    } finally {
        scope.trial = previous;
    }
}

function windowKey(windows: SerializableClockWindows, cycle: WindowCycle): string {
    const period = typeof cycle !== "number" && cycle.denominator > 1 ? [cycle.numerator, cycle.denominator] : windowCycleTicks(cycle);
    return JSON.stringify([period, Object.keys(windows).sort().map(entity => [entity, windows[entity].map(({ start, end }) => [start, end])])]);
}

export function observeFindProduction(
    check: AsBuiltStabilityCheck, config: Config, cycle: WindowCycle,
    windows: ReadonlyMap<string, OpenRange[]>,
    measured: { keeps_up: boolean; output_items_per_window_cycle: number; built: Config } | null,
): void {
    if (scope?.observer.on_preview === undefined || !scope.trial || scope.find_done || scope.maker === undefined
        || !canRecommendClock(scope.maker) || measured?.keeps_up !== true) return;
    const copies = config.setpoint.copies ?? 1;
    const rate = measured.output_items_per_window_cycle * 60 / windowCycleTicks(cycle);
    if (!(Math.abs(rate * copies - rateDecimal(config.setpoint.items_per_second)) <= TARGET_RATE_TOLERANCE)) return;
    const actual = [
        ...measured.built.inserters.map((entity, index) => [EntityId.forInserter(entity.id ?? index + 1).id, entity.overrides?.enable_control] as const),
        ...(measured.built.drills?.configs ?? []).map(entity => [EntityId.forDrill(entity.id).id, entity.overrides?.enable_control] as const),
    ];
    if (!actual.some(([, control]) => control?.mode === "CLOCKED")) return;
    // Own clocks and export wiring can give an arm controls absent from the candidate's windows.
    if (actual.some(([entity, control]) => {
        const ranges = windows.get(entity);
        return ranges?.length ? control?.mode !== "CLOCKED"
            || JSON.stringify(control.ranges) !== JSON.stringify(shiftRangesForCircuitLatency(ranges, windowCycleTicks(cycle)))
            : control?.mode !== "ALWAYS";
    })) return;
    const task = scope.observer.task ?? scope.maker;
    const controls = Object.fromEntries(Array.from(windows, ([entity, ranges]) => [entity,
        ranges.map(range => ({ start: range.start_inclusive, end: range.end_inclusive }))]));
    const id = { run: scope.observer.run, pass: scope.pass, task, attempt: ++scope.next, windows: windowKey(controls, cycle) };
    withdrawFindPreview(scope.previews.get(task), "replaced");
    const preview: FindPreviewIssued = { type: "issued", id, copies, items_per_second: rate, ticks: ticksSoFar() };
    scope.previews.set(task, preview);
    scope.checks.set(check, preview);
    scope.observer.on_preview(preview);
}

export function carryFindPreview(from: AsBuiltStabilityCheck, to: AsBuiltStabilityCheck): void {
    const preview = scope?.checks.get(from);
    if (preview !== undefined) scope?.checks.set(to, preview);
}

export function withdrawFindCheck(check: AsBuiltStabilityCheck, reason: FindWithdrawal): void {
    withdrawFindPreview(scope?.checks.get(check), reason);
}

export function withdrawFindMaker(maker: string, reason: FindWithdrawal): void {
    withdrawFindPreview(scope?.previews.get(scope?.observer.task ?? maker), reason);
}

function withdrawFindPreviews(reason: FindWithdrawal): void {
    scope?.previews.forEach(preview => withdrawFindPreview(preview, reason));
}

function withdrawFindPreview(preview: FindPreviewIssued | undefined, reason: FindWithdrawal): void {
    if (scope === undefined || preview === undefined || scope.previews.get(preview.id.task) !== preview) return;
    scope.previews.delete(preview.id.task);
    scope.observer.on_preview?.({ type: "withdrawn", id: preview.id, reason });
}

export function noteFindJudgement(result: ClockAlternative["result"], config: () => Config, pass?: OutputSwingPass): void {
    if (scope !== undefined) scope.judged.set(result.clock_windows, { config: config(), pass });
}

export function publishFindRun(run: ClockAlternativeRun | null): void {
    if (scope === undefined || run === null) return;
    for (const clock of run.alternatives) {
        const judged = scope.judged.get(clock.result.clock_windows);
        if (judged === undefined) continue;
        const check = clock.result.stability_check.as_built;
        const preview = check === undefined ? undefined : scope.checks.get(check);
        const qualifies = qualifiesForFind(clock, findTopologyOf(judged.config), judged.pass);
        scope.observer.on_examined?.({ id: clock.id, qualifies, copies_not_judged: clock.assessment.disturbance_trial?.on_copies?.copies_not_judged });
        const cycle = clock.result.simulation_duration;
        const key = () => windowKey(clock.result.clock_windows, cycle.exact_ticks ?? cycle.ticks);
        if (qualifies && !scope.find_done) {
            scope.find_done = true;
            scope.observer.on_confirmed?.({ clock: clock.id, windows: key(), ticks: ticksSoFar() });
        }
        if (preview === undefined || scope.previews.get(preview.id.task) !== preview) continue;
        if (preview.id.windows !== key()) {
            withdrawFindPreview(preview, "export changed");
        } else if (qualifies) {
            scope.previews.delete(preview.id.task);
            scope.observer.on_preview?.({ type: "promoted", id: preview.id, clock: clock.id, ticks: ticksSoFar() });
        } else {
            const reason = clock.assessment.shared_lane_losses?.length ? "shared losses"
                : clock.verdict === "no recovery" ? "no recovery"
                    : clock.assessment.start_dependence?.verdict === "start-dependent" ? "start failed" : "checks incomplete";
            withdrawFindPreview(preview, reason);
        }
    }
    run.also?.forEach(publishFindRun);
}
