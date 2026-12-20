import { openOrdinaryModel } from "../rank";
import type { PreferenceModel } from "../search/models/ordinary";
import type { AlwaysOnReason, AlwaysOnReasons } from "../enable-control-router";
import type { SerializableClockWindows } from "../clock";
import type { ClockStrategy, StrategyRef } from "../clock-strategy";
import { emitMakerLog, heldMakerLog, makerLogOn, reasonOf, type MakerReason } from "../maker-log";
import { listWithModel, type ClockRanking } from "../rank";

/**
 * The parts the per-branch clock is composed from (coordinated-sources.ts): every clock the other makers built for the build, with
 * its windows. A part gives windows to the groups of inserters it has; it never adds a window of its own. Plain data, so
 * that the runs of a generation can carry their parts from the workers that made them to the one that composes the clock.
 */
export interface CoordinatedSourcesPart {
    /** What made it, for the planning log: the alternative's id, or the way of the grouped hands rule */
    name: string;
    /** The listed alternative it is, where it is one; a way of a construction is none */
    alternative_id?: string;
    /** The alternative's verdict; absent for a way */
    verdict?: "stable" | "no recovery" | "unstable";
    /**
     * Whether the alternative's clock holds its expected output on one copy (`ClockAssessment.holds`), whatever its verdict: a clock
     * that is not stable gives windows where it holds; absent for a way
     */
    holds?: boolean;
    /**
     * The wakeups a minute the selection ranks the alternative by (`ClockRanking.wake_ups_per_minute`; null where they were not
     * counted); absent for a way, and for a part carried from before it was set
     */
    wake_ups_per_minute?: number | null;
    /**
     * The strategy of its clock (family and construction): set for an alternative by `coordinatedSourcesInputOf`, from the alternatives of the
     * runs; a way of the grouped hands rule has none and is Round-Robin Polling by the grouped hands construction
     */
    strategy?: StrategyRef;
    /** The ticks of its window cycle, the window cycle its windows are of */
    window_cycle_ticks: number;
    windows: SerializableClockWindows;
    /** Direct ingredient turns proved by the metered maker. Carried with the windows through worker composition. */
    metered_takers?: string[];
    /**
     * Whether its own clock's long run was counted as built (the as-built check's wake-ups): a part without a count gives no
     * windows. Absent where it is not known yet (the per-hand shape of a way): the composition counts it.
     */
    counted?: boolean;
    /** Why it leaves inserters always enabled, where it says */
    always_on?: AlwaysOnReasons;
    /** How the plan its clock runs on is made (output swings, cycles, fractional swings); set for an alternative */
    plan?: { terminal_swing_count?: number; lcm?: number; fractional_swings?: true; equal_output_shares?: true };
}

/** The original windows of a way checked on its own grouped replan. It has no listed clock. */
export type CheckedGroupedPart = Pick<CoordinatedSourcesPart, "name" | "window_cycle_ticks" | "windows" | "counted" | "always_on">
    & { alternative_id?: never };

/** What the per-branch clock is composed from: today's recommended clock (by its id) and every part */
export interface CoordinatedSourcesInput {
    recommended_id: string;
    /**
     * The clocks whose window cycles the per-branch clock is composed on, each around its own clock, best-ranked first: the
     * recommended clock, then the best-ranked stable clocks on other window cycles (`windowCycleClocksOf`). Absent: the recommended
     * clock's window cycle alone.
     */
    window_cycle_ids?: string[];
    parts: CoordinatedSourcesPart[];
    /** The same composition with full hand room on its time-study alternatives. */
    wider?: CoordinatedSourcesInput;
}

/** The most window cycles the per-branch clock is composed on: the recommended clock's and the others' (`windowCycleClocksOf`) */
export const COORDINATED_SOURCES_WINDOW_CYCLES = 2;

/**
 * The clocks whose window cycles the per-branch clock is composed on, from the ids of the clocks in the selection's order (the
 * recommended clock first): the recommended clock, whatever its verdict, then, in that order, each stable clock with a whole
 * window cycle no longer than the recommended clock's that none taken before it has, up to COORDINATED_SOURCES_WINDOW_CYCLES. Of
 * the clocks on one window cycle only the best-ranked is taken. A longer window cycle is left out because a composition's checks
 * grow with it: the productivity module build's 72-tick clock beside a stable clock of 26,136 ticks ran out of memory.
 */
export function windowCycleClocksOf(parts: readonly CoordinatedSourcesPart[], ranked_ids: readonly string[]): CoordinatedSourcesPart[] {
    const of = (id: string) => parts.find(part => part.alternative_id === id);
    const recommended = of(ranked_ids[0]);
    if (recommended === undefined) return [];
    const taken = [recommended];
    for (const id of ranked_ids.slice(1)) {
        if (taken.length >= COORDINATED_SOURCES_WINDOW_CYCLES) break;
        const part = of(id);
        if (part === undefined || part.verdict !== "stable" || !Number.isInteger(part.window_cycle_ticks)
            || part.window_cycle_ticks > recommended.window_cycle_ticks
            || taken.some(it => it.window_cycle_ticks === part.window_cycle_ticks)) continue;
        taken.push(part);
    }
    return taken;
}

/** The parts being collected, innermost last: a part offered goes to every one */
const collecting: { parts: CoordinatedSourcesPart[]; checked_grouped_parts: CheckedGroupedPart[] }[] = [];

/** Offers a part to the collections open now (`collectingParts`); nothing where none is open */
export function offerPart(part: CoordinatedSourcesPart): void {
    for (const collection of collecting) collection.parts.push(part);
}

export function offerCheckedGroupedPart(part: CheckedGroupedPart): void {
    for (const collection of collecting) {
        collection.parts.push(part);
        collection.checked_grouped_parts.push(part);
    }
}

/** Whether a part offered now would be collected: where none is, a maker does not prepare one */
export function partsWanted(): boolean {
    return collecting.length > 0;
}

/** Runs `work` and gives what it returned with the parts offered while it ran */
export function collectingParts<T>(work: () => T): { value: T; parts: CoordinatedSourcesPart[]; checked_grouped_parts: CheckedGroupedPart[] } {
    const collection = { parts: [], checked_grouped_parts: [] };
    collecting.push(collection);
    try {
        return { value: work(), ...collection };
    } finally {
        collecting.pop();
    }
}

/** The `part` event of the maker log (`scripts/blast/MAKER-LOG.md`): a part, what became of it, and the fields of its outcome */
export function partEvent(part: CoordinatedSourcesPart, outcome: string, extra: Record<string, unknown> = {}): void {
    emitMakerLog(() => ({ event: "part", part: part.alternative_id ?? part.name, kind: part.alternative_id === undefined ? "way" : "clock", window_cycle_ticks: part.window_cycle_ticks,
        wake_ups: part.wake_ups_per_minute ?? null, verdict: part.verdict ?? null, outcome, ...extra }));
}

/** The `part` event of a way of the grouped hands rule that was refused before it was offered, or dropped after: its window cycle, and the reason as a code */
export function wayEvent(way: string, window_cycle_ticks: number, outcome: "refused" | "dropped", reason: MakerReason): void {
    emitMakerLog(() => ({ event: "part", part: way, kind: "way", window_cycle_ticks, wake_ups: null, verdict: null, outcome, reasons: [reason] }));
}

/** A part's key: its window cycle and its windows, inserter by inserter in the order of their ids */
export function partKey(part: Pick<CoordinatedSourcesPart, "window_cycle_ticks" | "windows">): string {
    const ids = Object.keys(part.windows).filter(id => part.windows[id].length > 0).sort();
    return `${part.window_cycle_ticks}|${ids.map(id => `${id}:${part.windows[id].map(range => `${range.start}-${range.end}`).join(",")}`).join(";")}`;
}

/** One shared plan, one observation per distinct clock. Admission, local passes and copy retries
 * share the same trial. A different composition must earn its own evidence even if every part held.
 */
export function sourceObservations<T>(
    window_cycle_ticks: number,
    observe: (windows: SerializableClockWindows, left_open: ReadonlyMap<string, AlwaysOnReason>) => T,
) {
    const trials = new Map<string, T>();
    const trialOf = (windows: SerializableClockWindows, left_open: ReadonlyMap<string, AlwaysOnReason>): T => {
        const key = partKey({ window_cycle_ticks, windows });
        const known = trials.get(key);
        if (known !== undefined) return known;
        const trial = observe(windows, left_open);
        trials.set(key, trial);
        return trial;
    };
    return { trialOf, get size() { return trials.size; } };
}

/** The strategy of a way: the grouped hands rule makes every way, so each is Round-Robin Polling by the grouped hands construction */
const WAY_STRATEGY: StrategyRef = { id: "round_robin_polling", tuning_method: "calculated" };

/** What `coordinatedSourcesInputOf` reads of a run: its parts, the alternatives it lists (for their strategies), and the runs listed after it */
interface CompositionAlternative {
    id: string;
    strategy: ClockStrategy;
    ranking?: ClockRanking;
}

export interface WiderCompositionRun {
    signature: string;
    parts?: CoordinatedSourcesPart[];
    alternatives: (CompositionAlternative & { ranking: ClockRanking })[];
}

interface RunWithParts {
    signature?: string;
    parts?: CoordinatedSourcesPart[];
    alternatives?: readonly CompositionAlternative[];
    also?: RunWithParts[];
    wider_composition?: WiderCompositionRun;
}

/**
 * The input of the per-branch clock from the runs of a generation and the ids of their clocks in the selection's order: the parts of
 * every run, the stable alternatives first in the order they are listed, then the ways of the constructions in the order
 * they were made, then the alternatives that hold on one copy and are not stable (the copies or a disturbance trial make them
 * so), in the order they are listed, each set of windows once (a counted one before one not yet counted), and the recommended
 * clock itself where it is not among them. An alternative that does not hold on one copy is a part only where it is the
 * recommended one. The clocks that are not stable come last, so that a set of windows a stable clock or a way gives keeps its part.
 * `ranked_ids` are the ids of the runs' clocks in the selection's order, the recommended clock first: the clocks whose window cycles
 * the per-branch clock is composed on are read from them (`windowCycleClocksOf`), and each is a part.
 */
export function coordinatedSourcesInputOf(runs: readonly (RunWithParts | null)[], ranked_ids: readonly string[],
    // The same slots as runs, so checked ways from a refused task take their place in task order.
    refused_parts: readonly (readonly CheckedGroupedPart[] | undefined)[] = []): CoordinatedSourcesInput {
    return coordinatedSourcesInputOfWithModel(openOrdinaryModel(), runs, ranked_ids, refused_parts);
}

export function coordinatedSourcesInputOfWithModel(model: PreferenceModel, runs: readonly (RunWithParts | null)[], ranked_ids: readonly string[],
    // The same slots as runs, so checked ways from a refused task take their place in task order.
    refused_parts: readonly (readonly CheckedGroupedPart[] | undefined)[] = []): CoordinatedSourcesInput {
    const input = compositionInputOf(runs, ranked_ids, refused_parts);
    if (!runs.some(run => run?.wider_composition !== undefined)) return input;
    const wider = runs.map(run => run?.wider_composition ?? run);
    function rankedRun(run: RunWithParts, position: string): WiderCompositionRun & { also?: WiderCompositionRun[] } {
        return {
            signature: run.signature ?? position, parts: run.parts,
            alternatives: (run.alternatives ?? []).flatMap(it => it.ranking === undefined ? [] : [{ ...it, ranking: it.ranking }]),
            also: run.also?.map((it, index) => rankedRun(it, `${position}:${index}`)),
        };
    }
    const ranked = listWithModel(model, wider.map((run, index) => run && rankedRun(run, String(index))), it => it.ranking);
    const wider_ids = ranked.order.map(index => ranked.alternatives[index].id);
    const { value } = heldMakerLog(() => compositionInputOf(wider, wider_ids, refused_parts));
    return { ...input, wider: value };
}

function compositionInputOf(runs: readonly (RunWithParts | null)[], ranked_ids: readonly string[],
    refused_parts: readonly (readonly CheckedGroupedPart[] | undefined)[]): CoordinatedSourcesInput {
    const recommended_id = ranked_ids[0];
    const all: CoordinatedSourcesPart[] = [];
    const strategies = new Map<string, StrategyRef>();
    const walk = (run: RunWithParts | null | undefined): void => {
        if (run === null || run === undefined) return;
        for (const { id, strategy } of run.alternatives ?? []) if (strategy.id !== null && strategy.tuning_method !== null) strategies.set(id, { id: strategy.id, tuning_method: strategy.tuning_method });
        all.push(...(run.parts ?? []));
        run.also?.forEach(walk);
    };
    runs.forEach((run, index) => {
        if (run === null) all.push(...(refused_parts[index] ?? []));
        else walk(run);
    });
    for (const [index, part] of all.entries()) {
        const strategy = part.alternative_id === undefined ? WAY_STRATEGY : strategies.get(part.alternative_id);
        if (strategy !== undefined) all[index] = { ...part, strategy };
    }
    const holdsNotStable = (part: CoordinatedSourcesPart) => part.alternative_id !== undefined && part.alternative_id !== recommended_id
        && part.verdict !== "stable" && part.holds === true;
    const ordered = [...all.filter(part => part.alternative_id !== undefined && part.verdict === "stable"),
        ...all.filter(part => part.alternative_id === undefined), ...all.filter(holdsNotStable)];
    if (makerLogOn()) {
        // the clocks that do not hold on one copy are parts only where the recommended one is: the others are left out
        for (const part of all) {
            if (part.alternative_id !== undefined && part.verdict !== "stable" && part.alternative_id !== recommended_id && !holdsNotStable(part)) {
                partEvent(part, "excluded", { reasons: [reasonOf("not_stable", { verdict: part.verdict })] });
            }
        }
    }
    const kept = new Map<string, CoordinatedSourcesPart>();
    for (const part of ordered) {
        const key = partKey(part);
        const known = kept.get(key);
        if (known === undefined) kept.set(key, part);
        else if (known.alternative_id === undefined && known.counted === undefined && part.counted !== undefined) {
            partEvent(known, "excluded", { reasons: [reasonOf("same_windows_as_part", { part: part.alternative_id ?? part.name })] });
            kept.set(key, part);
        } else partEvent(part, "excluded", { reasons: [reasonOf("same_windows_as_part", { part: known.alternative_id ?? known.name })] });
    }
    const parts = [...kept.values()];
    const centres = windowCycleClocksOf(all, ranked_ids);
    for (const centre of centres) if (!parts.includes(centre)) parts.push(centre);
    return { recommended_id, ...(centres.length > 1 && { window_cycle_ids: centres.map(it => it.alternative_id!) }), parts };
}
