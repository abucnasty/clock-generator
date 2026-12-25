import type { Config, ConfigOverrides } from "../../config";
import type { ClockInsight } from "../explain/insights-core";
import type { ClockRanking } from "../search";
import type { OutputLinesEvidence } from "../plan/core-result";

export interface OutputSwingPlacement {
    belt: number;
    tiles: number;
    sender: string;
    receiver: string;
    copy: number;
    upstream_copy: number;
}

export interface OutputSwingLimit {
    through_count: number;
    wait: number;
    swing_ticks: number;
    placement: OutputSwingPlacement;
}

export type JudgedOutputWait = number | "open";

export interface OutputSwingListing {
    swings: number;
    planned_swings?: number;
    window_cycle_ticks: number;
}

export interface OutputSwingPass {
    limit: OutputSwingLimit;
    wait: number;
    listing?: OutputSwingListing;
}

export function outputSwingListingOf({ swings, planned_swings, window_cycle_ticks }: OutputSwingListing): OutputSwingListing {
    return { swings, planned_swings, window_cycle_ticks };
}

export interface OutputSwingReport {
    wait: number | null;
    skipped: number[];
    placement: OutputSwingPlacement;
}

export function maximumOutputWait(evidence: OutputLinesEvidence | undefined): JudgedOutputWait | undefined {
    if (evidence === undefined || !evidence.statuses.some(status => status.status === "graph")) return undefined;
    let maximum = 0;
    for (const wait of evidence.waits) {
        if (wait.recovery === "open") return "open";
        maximum = Math.max(maximum, wait.recovery - wait.start);
    }
    return maximum;
}

interface JudgedClock {
    verdict?: string;
    judged_output_wait?: JudgedOutputWait;
}

export function qualifiesAtOutputWait(clock: JudgedClock, wait: number): boolean {
    return clock.verdict !== undefined && clock.verdict !== "unstable"
        && typeof clock.judged_output_wait === "number" && clock.judged_output_wait <= wait;
}

export function outputSwingRanking(clock: JudgedClock & { ranking: ClockRanking }, pass: OutputSwingPass | undefined): ClockRanking {
    return pass === undefined || qualifiesAtOutputWait(clock, pass.wait) ? clock.ranking :
        { ...clock.ranking, meets_target_rate: false, stable_above_target: false };
}

export function preferOutputSwingClock<T extends JudgedClock>(
    ranked: { alternatives: T[]; order: number[]; selected_index: number }, pass: OutputSwingPass | undefined,
): typeof ranked {
    if (pass === undefined) return ranked;
    const qualifies = (index: number) => qualifiesAtOutputWait(ranked.alternatives[index], pass.wait);
    const eligible = ranked.order.filter(qualifies);
    if (eligible.length === 0) return ranked;
    return { ...ranked, selected_index: eligible[0], order: [...eligible, ...ranked.order.filter(index => !qualifies(index))] };
}

/** The same retry rule is used after a Node pass and after the browser pool has finished its tasks. */
export function nextOutputSwingPass(pass: OutputSwingPass, clocks: readonly JudgedClock[], seen: Set<number>): number | null {
    seen.add(pass.limit.wait);
    for (const clock of clocks) {
        if (typeof clock.judged_output_wait === "number") seen.add(clock.judged_output_wait);
    }
    const next = Math.min(...[...seen].filter(wait => wait > pass.wait && wait <= pass.limit.swing_ticks));
    return Number.isFinite(next) ? next : null;
}

let scope: { section: Config["output_lines"]; pass: OutputSwingPass } | undefined;
let observed_section: Config["output_lines"];

export function withOutputWaitEvidence<T>(config: Config, run: () => T): T {
    const previous = observed_section;
    observed_section = config.output_lines;
    try {
        return run();
    } finally {
        observed_section = previous;
    }
}

export function readsOutputWait(config: Config): boolean {
    return activeOutputSwingPass(config) !== undefined || (observed_section !== undefined && observed_section === config.output_lines);
}

export function withOutputSwingPass<T>(config: Config, pass: OutputSwingPass | undefined, run: () => T): T {
    const previous = scope;
    scope = pass === undefined ? undefined : { section: config.output_lines, pass };
    try {
        return run();
    } finally {
        scope = previous;
    }
}

const internal_count = Symbol("internalTerminalSwingCount");
type InternalCountOverrides = ConfigOverrides & { [internal_count]?: true };

export function internalTerminalSwingCount(overrides: ConfigOverrides | undefined): boolean {
    return (overrides as InternalCountOverrides | undefined)?.[internal_count] === true;
}

export function userForcedTerminalSwingCount(config: Config): boolean {
    return config.overrides?.terminal_swing_count !== undefined && !internalTerminalSwingCount(config.overrides);
}

export function withInternalTerminalSwingCount(config: Config, count: number): Config {
    const overrides: InternalCountOverrides = config.output_lines === undefined
        ? { ...config.overrides, terminal_swing_count: count }
        : { ...config.overrides, terminal_swing_count: count, [internal_count]: true };
    return { ...config, overrides };
}

export function withoutInternalTerminalSwingCount(overrides: ConfigOverrides | undefined): ConfigOverrides | undefined {
    if (!internalTerminalSwingCount(overrides)) return overrides;
    const { [internal_count]: _dropped, ...plain } = overrides as InternalCountOverrides;
    return plain;
}

export function activeOutputSwingPass(config: Config): OutputSwingPass | undefined {
    return scope?.section === config.output_lines && !userForcedTerminalSwingCount(config) ? scope?.pass : undefined;
}

/** The pass a run plans by: none from a cold start or with fractional swings, whose request to the core names no wait */
export function outputSwingPassOfRun(config: Config, options: { cold_start?: boolean; fractional_swings?: boolean }): OutputSwingPass | undefined {
    return options.cold_start || options.fractional_swings === true ? undefined : activeOutputSwingPass(config);
}

export function swingCountAllowed(pass: OutputSwingPass | undefined, count: number): boolean {
    return pass === undefined || !Number.isInteger(count) || count < 1 || count > pass.limit.through_count || pass.wait >= pass.limit.wait;
}

export function skippedOutputSwingCounts(pass: OutputSwingPass, through: number): number[] {
    return Array.from({ length: Math.max(0, Math.min(through, pass.limit.through_count)) }, (_, index) => index + 1)
        .filter(count => !swingCountAllowed(pass, count));
}

export class NoAllowedOutputSwingCount extends Error {
    constructor() {
        super("NO_ALLOWED_OUTPUT_SWING_COUNT");
    }
}

export function outputSwingLimitInsights({ wait, placement }: OutputSwingReport): ClockInsight[] {
    const { belt, tiles, receiver, copy, upstream_copy } = placement;
    const buffer = `Copy ${copy} uses a ${tiles}-tile buffer on belt ${belt} at ${receiver}. Stacks from copy ${upstream_copy} reach the same join.`;
    const what = wait === null
        ? "No clock held with a wait within one swing. The search tried all listed swing counts."
        : `This clock holds with up to ${wait === 1 ? "1 tick" : `${wait} ticks`} of wait.`;
    return [{ id: "output-swing-limit", scope: "clock", title: "Output belt wait", what, why: buffer, explanation: "" }];
}
