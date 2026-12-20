import { openOrdinaryModel } from "./rank";
import type { PreferenceModel } from "./search/models/ordinary";
/**
 * Layer 2 of an exhaustive staged generation (staged.ts): a worklist of output waits after layer 1, today's deeper run, and the comparison
 * of the union's pick with layer 1's.
 *
 * The worklist starts with every wait layer 1 reached: the waits of its passes and each untightened clock's judged wait. The pass with no
 * wait restriction runs once, first, with each clock's judged wait read; then the waits not yet visited run in ascending order. Every wait a
 * pass's clocks expose joins the list, whatever its value. Qualifying at a wait does not end the list: it ends when no pass exposes a wait
 * not visited. A build with no output swing limit runs no pass at a wait: its waits are recorded, with the reason, and nothing more.
 *
 * Every pass is new work: a fresh backend job (`freshRunBackend`), its own plan, primary and verification cache, and every slot the open
 * gates admit (`stagedGatesOpen`). Nothing is tightened.
 */
import { generateStagedLayerTwoPass, type ClockAlternative, type ClockAlternativeRun } from "./alternatives";
import { qualifiesAtOutputWait, outputSwingRanking, type OutputSwingLimit } from "./output-swing-pass";
import { freshRunBackend } from "./plan/run-backend";
import type { GenerateClockOptions } from "./plan/unclocked-run";
import { rankWithModel, canRecommendClock, listWithModel, type ClockRanking } from "./rank";
import { inStagedLayer, type StagedCapture, type StagedLayer, type StagedPass, type StagedRanked, type StagedSlotRow } from "./staged-capture";
import { TIGHTEN_SELECTED_MAKER } from "./tighten-selected-task";
import type { Config } from "../config/schema";

/** Why a wait got no pass of its own */
export type StagedWaitReason = "no_swing_limit" | "fractional_swings";

export interface StagedWaits {
    /** The waits layer 1 reached: those of its passes and its clocks' judged waits, read before tightening; ascending */
    layer1: number[];
    /** The waits each layer 2 pass exposed (its clocks' judged waits), in the order the passes ran */
    exposed: { pass: StagedPass; waits: number[] }[];
    /** The layer 2 passes, in the order they ran */
    passes: StagedPass[];
    /** The waits of a build no pass at a wait can run on, with the reason; empty where the passes ran */
    unrun: { wait: number; reason: StagedWaitReason }[];
}

/** A pick of the legacy selection rule, by value */
export interface StagedPick {
    /** The layer and pass of the run it was listed in */
    layer: StagedLayer;
    pass: StagedPass;
    id: string;
    /** Its value key and result key (`valueKeyOf`), as in the pool */
    key: string;
    result_key: string;
    wake_ups_per_minute: number | null;
    /** Whether it qualifies at the wait it was picked at; null where the wait is none */
    qualifies: boolean | null;
}

export interface StagedComparison {
    /** The wait of layer 1's selection: the accepted pass's wait, or null where layer 1 ended on the pass with no wait */
    stated_wait: number | null;
    /** Layer 1's pick: the legacy rule over the runs of its active pass, before tightening */
    layer1_pick: StagedPick | null;
    /** The union's pick: the legacy rule over the runs of every pass of both layers, at the stated wait, before tightening */
    union_pick: StagedPick | null;
    /** By the rule's keys (the output-wait preference at the stated wait, then the ranking), never by the order of the input */
    verdict: "better" | "tie" | "worse" | "no_pick";
    /** Whether the gate passes: the union's pick ranks better or ties; also where neither layer picked a clock */
    passes: boolean;
    /** A diagnostic: the two picks tie on every key and differ by value */
    tie_value_differs: boolean;
    /** Diagnostics: the legacy rule over the union at every other wait of the worklist */
    other_waits: { wait: number; pick: StagedPick | null }[];
    /** Diagnostics: each pass's own pick, at its own wait */
    per_pass: { layer: StagedLayer; pass: StagedPass; pick: StagedPick | null }[];
}

export interface StagedExhaustive {
    waits: StagedWaits;
    comparison: StagedComparison;
}

const waitOf = (pass: StagedPass): number | null => pass.startsWith("wait:") ? Number(pass.slice("wait:".length)) : null;
const ascending = (waits: Iterable<number>) => [...new Set(waits)].sort((a, b) => a - b);
const judgedWaits = (captures: readonly StagedCapture[]) =>
    captures.flatMap(capture => typeof capture.clock?.judged_output_wait === "number" ? [capture.clock.judged_output_wait] : []);

/**
 * Runs layer 2 after layer 1, in the staged generation observing: from layer 1's captures and manifest, read as they stand, and appending
 * to the captures as it runs. Gives the waits and the build's output swing limit.
 */
export function runLayerTwo(config: Config, options: GenerateClockOptions, captures: StagedCapture[], manifest: readonly StagedSlotRow[], model: PreferenceModel = openOrdinaryModel(), original = config):
    { waits: StagedWaits; limit: OutputSwingLimit | undefined } {
    const layer1 = ascending([
        ...manifest.filter(row => row.layer === 1).flatMap(row => { const wait = waitOf(row.pass); return wait === null ? [] : [wait]; }),
        // before tightening: no clock the tightening slot captured, its trials (made or window-merged) included, gives a wait
        ...judgedWaits(captures.filter(capture => capture.layer === 1 && capture.slot !== TIGHTEN_SELECTED_MAKER && capture.kind !== "tightened")),
    ]);
    const listed = new Set(layer1);
    const visited = new Set<number>();
    const waits: StagedWaits = { layer1, exposed: [], passes: [], unrun: [] };
    const run = (wait: number | null) => {
        // new work: nothing the backend's job kept from layer 1 or an earlier pass answers this one
        if (!freshRunBackend()) throw new Error("generateStaged: the exhaustive coverage needs a backend that can start a fresh job (Node's native session)");
        const from = captures.length;
        const { limit } = generateStagedLayerTwoPass(config, options, wait, model, original);
        const pass: StagedPass = wait === null ? "unrestricted" : `wait:${wait}`;
        const exposed = ascending(judgedWaits(captures.slice(from).filter(capture => capture.layer === 2 && capture.pass === pass)));
        waits.passes.push(pass);
        waits.exposed.push({ pass, waits: exposed });
        exposed.forEach(it => listed.add(it));
        return limit;
    };
    const limit = inStagedLayer(2, () => {
        const limit = run(null);
        if (limit === undefined || options.fractional_swings === true) {
            const reason: StagedWaitReason = limit === undefined ? "no_swing_limit" : "fractional_swings";
            waits.unrun = ascending(listed).map(wait => ({ wait, reason }));
            return limit;
        }
        for (;;) {
            const next = ascending([...listed].filter(wait => !visited.has(wait)))[0];
            if (next === undefined) return limit;
            visited.add(next);
            run(next);
        }
    });
    return { waits, limit };
}

interface Listed {
    clock: ClockAlternative;
    layer: StagedLayer;
    pass: StagedPass;
}

/** The runs of `ranked`, each pass's signatures its own: the legacy listing dedupes runs within a pass, never across passes */
function runsOf(ranked: readonly StagedRanked[]): { runs: (ClockAlternativeRun | null)[]; places: { layer: StagedLayer; pass: StagedPass }[] } {
    const runs: (ClockAlternativeRun | null)[] = [];
    const places: { layer: StagedLayer; pass: StagedPass }[] = [];
    for (const { layer, pass, runs: own } of ranked) {
        const prefix = `${layer}:${pass}:`;
        const renamed = (run: ClockAlternativeRun): ClockAlternativeRun => ({ ...run, signature: prefix + run.signature, ...(run.also !== undefined && { also: run.also.map(renamed) }) });
        // the places in the order combineClockAlternativeRuns lists the clocks: a run once by signature, then its runs with shared windows
        const seen = new Set<string>();
        const list = (run: ClockAlternativeRun | null) => {
            if (run === null || seen.has(run.signature)) return;
            seen.add(run.signature);
            run.alternatives.forEach(() => places.push({ layer, pass }));
            run.also?.forEach(list);
        };
        own.forEach(list);
        runs.push(...own.map(run => run === null ? null : renamed(run)));
    }
    return { runs, places };
}

/**
 * The legacy selection rule's ranking of a clock at `wait` (`outputSwingRanking`, which reads the pass's wait alone); the clock's own
 * ranking where the wait is none. A build with no limit is ranked at its observed waits as a diagnostic, by the same rule
 */
function rankingAt(clock: ClockAlternative, wait: number | null, limit: OutputSwingLimit | undefined): ClockRanking {
    return wait === null ? clock.ranking : outputSwingRanking(clock, { limit: limit as OutputSwingLimit, wait });
}

/**
 * The legacy selection rule over `ranked` at `wait`: the final ranking of a pass (`combineClockAlternativeRuns` with the output-wait
 * preference and the merged windows), the short clock only where it can be recommended (`canRecommendClock`). Null where it lists nothing.
 */
function pickOf(model: PreferenceModel, ranked: readonly StagedRanked[], wait: number | null, limit: OutputSwingLimit | undefined): Listed | null {
    const { runs, places } = runsOf(ranked);
    const combined = listWithModel(model, runs, clock => rankingAt(clock, wait, limit), true,
        wait === null ? undefined : clock => qualifiesAtOutputWait(clock, wait));
    const index = combined.order.find(it => canRecommendClock(combined.alternatives[it].id));
    return index === undefined ? null : { clock: combined.alternatives[index], ...places[index] };
}

/** The rule's keys, compared: the output-wait preference at `wait`, then the ranking. The order of the input is not a key */
function compareByKeys(model: PreferenceModel, a: ClockAlternative, b: ClockAlternative, wait: number | null, limit: OutputSwingLimit | undefined): number {
    const preference = (clock: ClockAlternative) => wait === null || qualifiesAtOutputWait(clock, wait) ? 0 : 1;
    return preference(a) - preference(b) || rankWithModel(model, rankingAt(a, wait, limit), rankingAt(b, wait, limit));
}

/**
 * The comparison of layer 1's pick and the union's, both before tightening, at the wait of layer 1's selection; the other waits and each
 * pass's own pick as diagnostics. `keyOf` is the pool's value key.
 */
export function compareLayers(ranked: readonly StagedRanked[], stated_wait: number | null, waits: StagedWaits, limit: OutputSwingLimit | undefined,
    keyOf: (value: object) => string, model: PreferenceModel = openOrdinaryModel()): StagedComparison {
    const summary = (listed: Listed | null, wait: number | null): StagedPick | null => listed === null ? null : {
        layer: listed.layer, pass: listed.pass, id: listed.clock.id, key: keyOf(listed.clock), result_key: keyOf(listed.clock.result),
        wake_ups_per_minute: listed.clock.ranking.wake_ups_per_minute, qualifies: wait === null ? null : qualifiesAtOutputWait(listed.clock, wait),
    };
    const active: StagedPass = stated_wait === null ? "unrestricted" : `wait:${stated_wait}`;
    const layer1 = pickOf(model, ranked.filter(it => it.layer === 1 && it.pass === active), stated_wait, limit);
    const union = pickOf(model, ranked, stated_wait, limit);
    const order = layer1 === null || union === null ? null : compareByKeys(model, union.clock, layer1.clock, stated_wait, limit);
    const verdict = order === null ? (union === null && layer1 === null ? "no_pick" : union === null ? "worse" : "better")
        : order < 0 ? "better" : order === 0 ? "tie" : "worse";
    const layer1_pick = summary(layer1, stated_wait);
    const union_pick = summary(union, stated_wait);
    const other = ascending([...waits.layer1, ...waits.exposed.flatMap(it => it.waits)]).filter(wait => wait !== stated_wait);
    return {
        stated_wait, layer1_pick, union_pick, verdict, passes: verdict !== "worse",
        tie_value_differs: verdict === "tie" && layer1_pick!.key !== union_pick!.key,
        other_waits: other.map(wait => ({ wait, pick: summary(pickOf(model, ranked, wait, limit), wait) })),
        per_pass: ranked.map(it => {
            const wait = waitOf(it.pass);
            return { layer: it.layer, pass: it.pass, pick: summary(pickOf(model, [it], wait, limit), wait) };
        }),
    };
}
